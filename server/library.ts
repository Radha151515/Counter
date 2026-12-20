import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { PDFDocument } from 'pdf-lib';
import {
  db,
  getImportantDocumentSettings,
  getSettings,
  logAudit,
  type AccountingServiceType,
  type DirectPrintJobRow,
  type ImportantDocumentCategory,
  type ImportantDocumentPrintLinkRow,
  type ImportantDocumentRow,
  type ImportantDocumentVersionRow,
  type PvcPrintJobRow,
} from './db.ts';
import {
  AllowedMime,
  deletePrivateFileIfExists,
  detectMagicBytesMime,
  DIRECT_JOBS_DIR,
  LIBRARY_DOCS_DIR,
  PVC_EPHEMERAL_DIR,
  readPrivateFile,
  sha256Hex,
  writePrivateFile,
} from './security.ts';
import {
  computeActualSheets,
  isValidYmd,
  parseStrictPaymentMode,
  recordDirectJobAccounting,
  recordPvcJobAccounting,
  toIstDateString,
} from './accounting.ts';

export const LIBRARY_CATEGORIES: Array<{ id: ImportantDocumentCategory; en: string; hi: string }> = [
  { id: 'AADHAAR', en: 'Aadhaar', hi: 'आधार कार्ड' },
  { id: 'PAN', en: 'PAN', hi: 'पैन कार्ड' },
  { id: 'JAN_AADHAAR', en: 'Jan Aadhaar', hi: 'जन आधार' },
  { id: 'GOVT_CERTIFICATES', en: 'Government Certificates', hi: 'सरकारी प्रमाण पत्र' },
  { id: 'GST_UDYAM_FSSAI', en: 'GST / Udyam / FSSAI', hi: 'GST / उद्यम / FSSAI' },
  { id: 'BANKING', en: 'Banking', hi: 'बैंकिंग दस्तावेज़' },
  { id: 'APPLICATIONS_FORMS', en: 'Applications & Forms', hi: 'आवेदन व फॉर्म' },
  { id: 'PERSONAL', en: 'Personal', hi: 'व्यक्तिगत दस्तावेज़' },
  { id: 'OTHER', en: 'Other', hi: 'अन्य' },
];

const VALID_CATEGORIES = new Set<string>(LIBRARY_CATEGORIES.map((c) => c.id));

export function normalizeCategory(raw: unknown): ImportantDocumentCategory {
  const up = String(raw || 'OTHER').trim().toUpperCase();
  if (VALID_CATEGORIES.has(up)) return up as ImportantDocumentCategory;
  return 'OTHER';
}

/**
 * Masks sensitive reference numbers (Aadhaar, PAN, Account/ID numbers).
 * Raw numbers are NEVER persisted in plain text and NEVER logged in audit logs.
 */
export function processReferenceNumber(rawInput: unknown): {
  masked: string;
  hash: string;
  last4: string;
} {
  const cleaned = String(rawInput || '')
    .trim()
    .replace(/\s+/g, '')
    .toUpperCase()
    .slice(0, 64);

  if (!cleaned) {
    return { masked: '', hash: '', last4: '' };
  }

  const alnum = cleaned.replace(/[^A-Z0-9]/g, '');
  if (!alnum) {
    return { masked: '', hash: '', last4: '' };
  }

  const hash = sha256Hex(alnum);
  const last4 = alnum.slice(-4);

  // 12-digit Aadhaar -> XXXX-XXXX-1234
  if (/^\d{12}$/.test(alnum)) {
    return { masked: `XXXX-XXXX-${last4}`, hash, last4 };
  }
  // 10-char PAN (e.g. ABCDE1234F) -> XXXXXX234F
  if (/^[A-Z]{5}\d{4}[A-Z]$/.test(alnum)) {
    return { masked: `XXXXXX${last4}`, hash, last4 };
  }
  // Generic reference -> mask all but last 4 chars (or all but last 2 if short)
  if (alnum.length <= 4) {
    return { masked: `XX${alnum.slice(-2)}`, hash, last4 };
  }
  const maskedPrefix = 'X'.repeat(Math.min(10, alnum.length - 4));
  return { masked: `${maskedPrefix}-${last4}`, hash, last4 };
}

export function generateLibraryDocCode(): string {
  const ymd = toIstDateString(new Date()).replace(/-/g, '').slice(2);
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `DOC-${ymd}-${rand}`;
}

export async function inspectUploadedLibraryFile(bytes: Buffer, maxSizeMb: number): Promise<{
  mime: AllowedMime;
  ext: string;
  pageCount: number;
  sha256: string;
}> {
  const maxBytes = Math.max(1, Math.min(50, maxSizeMb)) * 1024 * 1024;
  const mime = detectMagicBytesMime(bytes, maxBytes);
  const ext = mime === 'application/pdf' ? 'pdf' : mime === 'image/png' ? 'png' : 'jpg';
  let pageCount = 1;

  if (mime === 'application/pdf') {
    try {
      const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: false });
      pageCount = Math.max(1, pdfDoc.getPageCount());
    } catch {
      // If PDF is encrypted or uses non-standard xref, allow saving in vault but keep pageCount=1 safely
      try {
        const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
        pageCount = Math.max(1, pdfDoc.getPageCount());
      } catch {
        throw new Error('CORRUPT_OR_UNREADABLE_PDF_FILE');
      }
    }
  }

  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  return { mime, ext, pageCount, sha256 };
}

export async function createLibraryDocument(params: {
  fileBuffer: Buffer;
  originalFilename: string;
  documentName: string;
  category: unknown;
  description?: string;
  customerReferenceName?: string;
  referenceNumber?: string;
  adminName: string;
}): Promise<{ document: ImportantDocumentRow; version: ImportantDocumentVersionRow }> {
  const libSettings = getImportantDocumentSettings();
  const inspected = await inspectUploadedLibraryFile(params.fileBuffer, libSettings.max_file_size_mb);
  const docCode = generateLibraryDocCode();
  const category = normalizeCategory(params.category);
  const docName =
    String(params.documentName || params.originalFilename || 'Untitled Document')
      .trim()
      .slice(0, 160) || 'Untitled Document';
  const description = String(params.description || '').trim().slice(0, 600);
  const customerRefName = String(params.customerReferenceName || '').trim().slice(0, 140);
  const ref = processReferenceNumber(params.referenceNumber);
  const uploadedDate = toIstDateString(new Date());
  const relpath = `${docCode}/v1_${crypto.randomBytes(4).toString('hex')}.${inspected.ext}`;

  // Write binary permanently to private disk storage BEFORE committing DB record
  writePrivateFile(LIBRARY_DOCS_DIR, relpath, params.fileBuffer);

  try {
    const tx = db.transaction(() => {
      const docInfo = db
        .prepare(
          `INSERT INTO important_documents (
            doc_code, document_name, category, description, customer_reference_name,
            reference_number_masked, reference_number_hash, reference_last4,
            current_version_number, uploaded_date, created_by_admin, updated_by_admin
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .run(
          docCode,
          docName,
          category,
          description,
          customerRefName,
          ref.masked,
          ref.hash,
          ref.last4,
          uploadedDate,
          params.adminName,
          params.adminName,
        );

      const documentId = Number(docInfo.lastInsertRowid);
      const verInfo = db
        .prepare(
          `INSERT INTO important_document_versions (
            document_id, version_number, original_filename, detected_mime,
            file_size_bytes, page_count, sha256_checksum, storage_relpath,
            change_note, uploaded_by_admin
          ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, 'Initial upload', ?)`,
        )
        .run(
          documentId,
          (params.originalFilename || `document.${inspected.ext}`).slice(0, 180),
          inspected.mime,
          params.fileBuffer.byteLength,
          inspected.pageCount,
          inspected.sha256,
          relpath,
          params.adminName,
        );

      const versionId = Number(verInfo.lastInsertRowid);
      db.prepare('UPDATE important_documents SET current_version_id = ? WHERE id = ?').run(versionId, documentId);

      // SECURITY: Never log raw reference numbers or file contents in audit log!
      logAudit('ADMIN', params.adminName, 'LIBRARY_DOC_UPLOADED', null, {
        document_id: documentId,
        doc_code: docCode,
        category,
        version_number: 1,
        mime: inspected.mime,
        page_count: inspected.pageCount,
        file_size_bytes: params.fileBuffer.byteLength,
      });

      const docRow = db.prepare('SELECT * FROM important_documents WHERE id = ?').get(documentId) as ImportantDocumentRow;
      const verRow = db.prepare('SELECT * FROM important_document_versions WHERE id = ?').get(versionId) as ImportantDocumentVersionRow;
      return { document: docRow, version: verRow };
    });

    return tx.immediate();
  } catch (err) {
    deletePrivateFileIfExists(LIBRARY_DOCS_DIR, relpath);
    throw err;
  }
}

export async function addLibraryDocumentVersion(params: {
  documentId: number;
  fileBuffer: Buffer;
  originalFilename: string;
  changeNote?: string;
  adminName: string;
}): Promise<{ document: ImportantDocumentRow; version: ImportantDocumentVersionRow }> {
  const existing = db.prepare('SELECT * FROM important_documents WHERE id = ?').get(params.documentId) as
    | ImportantDocumentRow
    | undefined;
  if (!existing) {
    throw new Error('LIBRARY_DOCUMENT_NOT_FOUND');
  }

  const libSettings = getImportantDocumentSettings();
  const inspected = await inspectUploadedLibraryFile(params.fileBuffer, libSettings.max_file_size_mb);
  const nextVerNum = existing.current_version_number + 1;
  const relpath = `${existing.doc_code}/v${nextVerNum}_${crypto.randomBytes(4).toString('hex')}.${inspected.ext}`;

  writePrivateFile(LIBRARY_DOCS_DIR, relpath, params.fileBuffer);

  try {
    const tx = db.transaction(() => {
      const verInfo = db
        .prepare(
          `INSERT INTO important_document_versions (
            document_id, version_number, original_filename, detected_mime,
            file_size_bytes, page_count, sha256_checksum, storage_relpath,
            change_note, uploaded_by_admin
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          existing.id,
          nextVerNum,
          (params.originalFilename || `document_v${nextVerNum}.${inspected.ext}`).slice(0, 180),
          inspected.mime,
          params.fileBuffer.byteLength,
          inspected.pageCount,
          inspected.sha256,
          relpath,
          String(params.changeNote || 'Replaced with updated version').trim().slice(0, 240),
          params.adminName,
        );

      const versionId = Number(verInfo.lastInsertRowid);
      db.prepare(
        `UPDATE important_documents
         SET current_version_number = ?,
             current_version_id = ?,
             updated_by_admin = ?,
             updated_at = datetime('now')
         WHERE id = ?`,
      ).run(nextVerNum, versionId, params.adminName, existing.id);

      logAudit('ADMIN', params.adminName, 'LIBRARY_DOC_VERSION_UPLOADED', null, {
        document_id: existing.id,
        doc_code: existing.doc_code,
        version_number: nextVerNum,
        mime: inspected.mime,
        page_count: inspected.pageCount,
        file_size_bytes: params.fileBuffer.byteLength,
      });

      const docRow = db.prepare('SELECT * FROM important_documents WHERE id = ?').get(existing.id) as ImportantDocumentRow;
      const verRow = db.prepare('SELECT * FROM important_document_versions WHERE id = ?').get(versionId) as ImportantDocumentVersionRow;
      return { document: docRow, version: verRow };
    });

    return tx.immediate();
  } catch (err) {
    deletePrivateFileIfExists(LIBRARY_DOCS_DIR, relpath);
    throw err;
  }
}

export function updateLibraryDocumentMetadata(params: {
  documentId: number;
  documentName?: string;
  category?: unknown;
  description?: string;
  customerReferenceName?: string;
  referenceNumber?: string;
  clearReferenceNumber?: boolean;
  adminName: string;
}): ImportantDocumentRow {
  const existing = db.prepare('SELECT * FROM important_documents WHERE id = ?').get(params.documentId) as
    | ImportantDocumentRow
    | undefined;
  if (!existing) throw new Error('LIBRARY_DOCUMENT_NOT_FOUND');

  const nextName =
    params.documentName !== undefined && params.documentName.trim()
      ? params.documentName.trim().slice(0, 160)
      : existing.document_name;
  const nextCategory = params.category !== undefined ? normalizeCategory(params.category) : existing.category;
  const nextDesc =
    params.description !== undefined ? params.description.trim().slice(0, 600) : existing.description;
  const nextCust =
    params.customerReferenceName !== undefined
      ? params.customerReferenceName.trim().slice(0, 140)
      : existing.customer_reference_name;

  let refMasked = existing.reference_number_masked;
  let refHash = existing.reference_number_hash;
  let refLast4 = existing.reference_last4;
  if (params.clearReferenceNumber) {
    refMasked = '';
    refHash = '';
    refLast4 = '';
  } else if (typeof params.referenceNumber === 'string' && params.referenceNumber.trim().length > 0) {
    const processed = processReferenceNumber(params.referenceNumber);
    refMasked = processed.masked;
    refHash = processed.hash;
    refLast4 = processed.last4;
  }

  db.prepare(
    `UPDATE important_documents
     SET document_name = ?,
         category = ?,
         description = ?,
         customer_reference_name = ?,
         reference_number_masked = ?,
         reference_number_hash = ?,
         reference_last4 = ?,
         updated_by_admin = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  ).run(nextName, nextCategory, nextDesc, nextCust, refMasked, refHash, refLast4, params.adminName, existing.id);

  logAudit('ADMIN', params.adminName, 'LIBRARY_DOC_UPDATED', null, {
    document_id: existing.id,
    doc_code: existing.doc_code,
    category: nextCategory,
  });

  return db.prepare('SELECT * FROM important_documents WHERE id = ?').get(existing.id) as ImportantDocumentRow;
}

export function searchLibraryDocuments(filters: {
  q?: string;
  category?: string;
  dateFrom?: string;
  dateTo?: string;
}) {
  const clauses: string[] = ['1 = 1'];
  const params: Array<string | number> = [];

  if (filters.category && filters.category !== 'ALL' && VALID_CATEGORIES.has(filters.category.toUpperCase())) {
    clauses.push('d.category = ?');
    params.push(filters.category.toUpperCase());
  }
  if (isValidYmd(filters.dateFrom)) {
    clauses.push('d.uploaded_date >= ?');
    params.push(filters.dateFrom);
  }
  if (isValidYmd(filters.dateTo)) {
    clauses.push('d.uploaded_date <= ?');
    params.push(filters.dateTo);
  }
  if (filters.q && filters.q.trim()) {
    const rawQ = filters.q.trim();
    const likeQ = `%${rawQ.toLowerCase()}%`;
    const alnumQ = rawQ.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const qHash = alnumQ ? sha256Hex(alnumQ) : '';
    const qLast4 = alnumQ.length >= 4 ? alnumQ.slice(-4) : alnumQ;

    clauses.push(
      `(LOWER(d.document_name) LIKE ? OR LOWER(d.doc_code) LIKE ? OR LOWER(d.customer_reference_name) LIKE ? OR LOWER(d.description) LIKE ? OR LOWER(d.reference_number_masked) LIKE ? OR (? != '' AND d.reference_number_hash = ?) OR (? != '' AND d.reference_last4 = ?))`,
    );
    params.push(likeQ, likeQ, likeQ, likeQ, likeQ, qHash, qHash, qLast4, qLast4);
  }

  const rows = db
    .prepare(
      `SELECT d.*,
              v.original_filename AS current_filename,
              v.detected_mime AS current_mime,
              v.file_size_bytes AS current_file_size_bytes,
              v.page_count AS current_page_count,
              v.sha256_checksum AS current_checksum,
              (SELECT COUNT(*) FROM important_document_versions iv WHERE iv.document_id = d.id) AS version_count
       FROM important_documents d
       LEFT JOIN important_document_versions v ON v.id = d.current_version_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY d.updated_at DESC, d.id DESC
       LIMIT 300`,
    )
    .all(...params) as Array<
    ImportantDocumentRow & {
      current_filename: string | null;
      current_mime: string | null;
      current_file_size_bytes: number | null;
      current_page_count: number | null;
      current_checksum: string | null;
      version_count: number;
    }
  >;

  return rows.map((r) => ({
    id: r.id,
    doc_code: r.doc_code,
    document_name: r.document_name,
    category: r.category,
    description: r.description,
    customer_reference_name: r.customer_reference_name,
    reference_number_masked: r.reference_number_masked,
    current_version_number: r.current_version_number,
    current_version_id: r.current_version_id,
    version_count: Number(r.version_count || 1),
    current_filename: r.current_filename || '',
    current_mime: r.current_mime || 'application/pdf',
    current_file_size_bytes: Number(r.current_file_size_bytes || 0),
    current_page_count: Number(r.current_page_count || 1),
    total_prints: r.total_prints,
    last_printed_at: r.last_printed_at,
    uploaded_date: r.uploaded_date,
    created_by_admin: r.created_by_admin,
    updated_by_admin: r.updated_by_admin,
    created_at: r.created_at,
    updated_at: r.updated_at,
  }));
}

export function getLibraryDocumentDetails(documentId: number) {
  const doc = db.prepare('SELECT * FROM important_documents WHERE id = ?').get(documentId) as
    | ImportantDocumentRow
    | undefined;
  if (!doc) return null;

  const versions = db
    .prepare('SELECT * FROM important_document_versions WHERE document_id = ? ORDER BY version_number DESC')
    .all(documentId) as ImportantDocumentVersionRow[];

  const printHistory = db
    .prepare('SELECT * FROM important_document_print_links WHERE document_id = ? ORDER BY id DESC LIMIT 50')
    .all(documentId) as ImportantDocumentPrintLinkRow[];

  return {
    document: {
      id: doc.id,
      doc_code: doc.doc_code,
      document_name: doc.document_name,
      category: doc.category,
      description: doc.description,
      customer_reference_name: doc.customer_reference_name,
      reference_number_masked: doc.reference_number_masked,
      current_version_number: doc.current_version_number,
      current_version_id: doc.current_version_id,
      total_prints: doc.total_prints,
      last_printed_at: doc.last_printed_at,
      uploaded_date: doc.uploaded_date,
      created_by_admin: doc.created_by_admin,
      updated_by_admin: doc.updated_by_admin,
      created_at: doc.created_at,
      updated_at: doc.updated_at,
    },
    versions: versions.map((v) => ({
      id: v.id,
      document_id: v.document_id,
      version_number: v.version_number,
      original_filename: v.original_filename,
      detected_mime: v.detected_mime,
      file_size_bytes: v.file_size_bytes,
      page_count: v.page_count,
      sha256_checksum: v.sha256_checksum,
      change_note: v.change_note,
      uploaded_by_admin: v.uploaded_by_admin,
      created_at: v.created_at,
    })),
    print_history: printHistory,
  };
}

function measureDirSizeBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += measureDirSizeBytes(full);
    } else if (entry.isFile()) {
      try {
        total += fs.statSync(full).size;
      } catch {
        // ignore transient file
      }
    }
  }
  return total;
}

export function getLibraryStorageStats() {
  const settings = getImportantDocumentSettings();
  const docCountRow = db.prepare('SELECT COUNT(*) AS cnt FROM important_documents').get() as { cnt: number };
  const verAgg = db
    .prepare('SELECT COUNT(*) AS cnt, COALESCE(SUM(file_size_bytes), 0) AS bytes FROM important_document_versions')
    .get() as { cnt: number; bytes: number };
  const completedPrintRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM important_document_print_links WHERE counted_in_doc_stats = 1")
    .get() as { cnt: number };
  const pendingPrintRow = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM important_document_print_links WHERE counted_in_doc_stats = 0 AND print_status NOT IN ('FAILED', 'CANCELLED')",
    )
    .get() as { cnt: number };
  const failedPrintRow = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM important_document_print_links WHERE print_status IN ('FAILED', 'CANCELLED')",
    )
    .get() as { cnt: number };
  const catRows = db
    .prepare('SELECT category, COUNT(*) AS cnt FROM important_documents GROUP BY category')
    .all() as Array<{ category: string; cnt: number }>;

  const diskBytes = measureDirSizeBytes(LIBRARY_DOCS_DIR);
  const categoryCounts: Record<string, number> = {};
  for (const r of catRows) categoryCounts[r.category] = r.cnt;

  return {
    total_documents: docCountRow.cnt,
    total_versions: verAgg.cnt,
    total_library_prints: completedPrintRow.cnt,
    pending_library_prints: pendingPrintRow.cnt,
    failed_library_prints: failedPrintRow.cnt,
    tracked_bytes: verAgg.bytes,
    disk_bytes: diskBytes,
    category_counts: categoryCounts,
    settings,
  };
}

/**
 * Updates Important Document Library print history status when a print job updates.
 * Increments important_documents.total_prints and last_printed_at ONLY ONCE on confirmed completion
 * (for PVC_JOB, requires physicalConfirmed === true). Never increments on QUEUED, FAILED, or CANCELLED.
 */
export function syncLibraryPrintLinkStatus(
  jobSource: 'DIRECT_JOB' | 'PVC_JOB',
  jobRefId: number,
  rawStatus: string,
  physicalConfirmed = false,
): void {
  const link = db
    .prepare('SELECT * FROM important_document_print_links WHERE job_source = ? AND job_ref_id = ? LIMIT 1')
    .get(jobSource, jobRefId) as ImportantDocumentPrintLinkRow | undefined;
  if (!link) return;

  const upper = (rawStatus || 'QUEUED').toUpperCase();
  const effectiveStatus = jobSource === 'PVC_JOB' && physicalConfirmed ? 'COMPLETED' : upper;

  const shouldCountCompleted =
    link.counted_in_doc_stats === 0 &&
    ((jobSource === 'DIRECT_JOB' && effectiveStatus === 'COMPLETED') ||
      (jobSource === 'PVC_JOB' && effectiveStatus === 'COMPLETED' && physicalConfirmed));

  const tx = db.transaction(() => {
    if (shouldCountCompleted) {
      db.prepare(
        `UPDATE important_document_print_links
         SET print_status = 'COMPLETED', counted_in_doc_stats = 1
         WHERE id = ? AND counted_in_doc_stats = 0`,
      ).run(link.id);
      db.prepare(
        `UPDATE important_documents
         SET total_prints = total_prints + 1, last_printed_at = datetime('now'), updated_at = datetime('now')
         WHERE id = ?`,
      ).run(link.document_id);
    } else if (link.counted_in_doc_stats === 0) {
      // Never overwrite a previously counted completion back to failed/pending
      db.prepare(
        `UPDATE important_document_print_links
         SET print_status = ?
         WHERE id = ? AND counted_in_doc_stats = 0`,
      ).run(effectiveStatus, link.id);
    }
  });
  tx();
}

/**
 * Parses page selection strings like "ALL", "1", "1,3,5", "2-4", "1-2,5".
 * Returns sorted unique 1-based page numbers within [1, totalPages].
 */
export function parsePageSelection(spec: string | undefined | null, totalPages: number): number[] {
  const safeTotal = Math.max(1, totalPages);
  const raw = String(spec || 'ALL').trim().toUpperCase();
  if (!raw || raw === 'ALL') {
    return Array.from({ length: safeTotal }, (_, i) => i + 1);
  }
  const selected = new Set<number>();
  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    if (part.includes('-')) {
      const [aStr, bStr] = part.split('-').map((s) => s.trim());
      const a = Number(aStr);
      const b = Number(bStr);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < 1 || a > safeTotal || b > safeTotal || a > b) {
        throw new Error(`INVALID_PAGE_RANGE_${part}_ALLOWED_1_TO_${safeTotal}`);
      }
      for (let p = a; p <= b; p++) selected.add(p);
    } else {
      const n = Number(part);
      if (!Number.isInteger(n) || n < 1 || n > safeTotal) {
        throw new Error(`INVALID_PAGE_NUMBER_${part}_ALLOWED_1_TO_${safeTotal}`);
      }
      selected.add(n);
    }
  }
  if (selected.size === 0) {
    throw new Error('NO_VALID_PAGES_SELECTED');
  }
  return Array.from(selected).sort((a, b) => a - b);
}

const PAPER_DIMENSIONS_PT: Record<string, [number, number]> = {
  A4: [595.28, 841.89],
  LETTER: [612, 792],
  LEGAL: [612, 1008],
  '4x6': [288, 432],
  CR80_86x54mm: [243.78, 153.07], // 86mm x 54mm landscape
};

export async function buildLibraryPrintPdf(params: {
  fileBytes: Buffer;
  mime: AllowedMime;
  pagesSelected: number[];
  paperSize: string;
  orientation: 'PORTRAIT' | 'LANDSCAPE';
}): Promise<{ pdfBytes: Buffer; pageCount: number }> {
  const outPdf = await PDFDocument.create();
  const baseDims = PAPER_DIMENSIONS_PT[params.paperSize] || PAPER_DIMENSIONS_PT.A4;
  let targetW = baseDims[0];
  let targetH = baseDims[1];

  if (params.paperSize === 'CR80_86x54mm') {
    // Always landscape 86x54mm for Epson L8050 PVC ID Card Tray
    targetW = 243.78;
    targetH = 153.07;
  } else if (params.orientation === 'LANDSCAPE' && targetH > targetW) {
    [targetW, targetH] = [targetH, targetW];
  } else if (params.orientation === 'PORTRAIT' && targetW > targetH) {
    [targetW, targetH] = [targetH, targetW];
  }

  const margin = params.paperSize === 'CR80_86x54mm' ? 0 : params.paperSize === '4x6' ? 6 : 16;

  if (params.mime === 'application/pdf') {
    const srcPdf = await PDFDocument.load(params.fileBytes, { ignoreEncryption: true });
    const zeroBased = params.pagesSelected.map((p) => p - 1);
    const srcPages = srcPdf.getPages();

    for (const idx of zeroBased) {
      const srcPage = srcPages[idx];
      if (!srcPage) continue;
      if (params.paperSize === 'CR80_86x54mm' || params.paperSize === '4x6') {
        try {
          const [ep] = await outPdf.embedPages([srcPage]);
          const page = outPdf.addPage([targetW, targetH]);
          const scale = Math.min((targetW - margin * 2) / ep.width, (targetH - margin * 2) / ep.height);
          const w = ep.width * scale;
          const h = ep.height * scale;
          page.drawPage(ep, { x: (targetW - w) / 2, y: (targetH - h) / 2, width: w, height: h });
        } catch {
          const [copied] = await outPdf.copyPages(srcPdf, [idx]);
          outPdf.addPage(copied);
        }
      } else {
        const [copied] = await outPdf.copyPages(srcPdf, [idx]);
        outPdf.addPage(copied);
      }
    }
  } else {
    const img =
      params.mime === 'image/png'
        ? await outPdf.embedPng(params.fileBytes)
        : await outPdf.embedJpg(params.fileBytes);
    const page = outPdf.addPage([targetW, targetH]);
    const boxW = targetW - margin * 2;
    const boxH = targetH - margin * 2;
    const scale = Math.min(boxW / img.width, boxH / img.height);
    const drawW = img.width * scale;
    const drawH = img.height * scale;
    page.drawImage(img, {
      x: (targetW - drawW) / 2,
      y: (targetH - drawH) / 2,
      width: drawW,
      height: drawH,
    });
  }

  const finalCount = outPdf.getPageCount();
  if (finalCount < 1) {
    throw new Error('FAILED_TO_BUILD_PRINT_PDF');
  }
  const saved = await outPdf.save();
  return { pdfBytes: Buffer.from(saved), pageCount: finalCount };
}

export async function dispatchLibraryDocumentPrint(params: {
  documentId: number;
  versionId?: number;
  copies: number;
  pagesSpec?: string;
  printerName?: string;
  paperSize: 'A4' | 'LETTER' | 'LEGAL' | '4x6' | 'CR80_86x54mm';
  orientation?: 'PORTRAIT' | 'LANDSCAPE';
  printMode?: 'SIMPLEX' | 'DUPLEX';
  colorMode?: 'MONOCHROME' | 'COLOR';
  serviceType?: AccountingServiceType;
  paymentMode: 'CASH' | 'UPI_QR' | 'UNPAID';
  cashConfirmed?: boolean;
  upiVerified?: boolean;
  pvcSide?: 'FRONT' | 'BACK';
  photosPerSheet?: number;
  idempotencyKey?: string;
  adminName: string;
}) {
  const doc = db.prepare('SELECT * FROM important_documents WHERE id = ?').get(params.documentId) as
    | ImportantDocumentRow
    | undefined;
  if (!doc) throw new Error('LIBRARY_DOCUMENT_NOT_FOUND');

  const targetVerId = params.versionId || doc.current_version_id;
  const version = db
    .prepare('SELECT * FROM important_document_versions WHERE id = ? AND document_id = ?')
    .get(targetVerId, doc.id) as ImportantDocumentVersionRow | undefined;
  if (!version) throw new Error('LIBRARY_DOCUMENT_VERSION_NOT_FOUND');

  const idempotencyKey =
    (params.idempotencyKey || `libprint-${doc.id}-${version.id}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`)
      .trim()
      .slice(0, 80);

  // Prevent duplicate print job submission for identical idempotency key across both queues
  const existingDirect = db
    .prepare('SELECT id, job_code, job_status FROM direct_print_jobs WHERE idempotency_key = ?')
    .get(idempotencyKey) as { id: number; job_code: string; job_status: string } | undefined;
  if (existingDirect) {
    const err = new Error('DUPLICATE_LIBRARY_PRINT_PREVENTED');
    (err as Error & { statusCode?: number }).statusCode = 409;
    throw err;
  }
  const existingPvc = db
    .prepare('SELECT id, job_code, spooler_status FROM pvc_print_jobs WHERE idempotency_key = ?')
    .get(idempotencyKey) as { id: number; job_code: string; spooler_status: string } | undefined;
  if (existingPvc) {
    const err = new Error('DUPLICATE_LIBRARY_PRINT_PREVENTED');
    (err as Error & { statusCode?: number }).statusCode = 409;
    throw err;
  }

  const fileBytes = readPrivateFile(LIBRARY_DOCS_DIR, version.storage_relpath);
  const pagesSelected = parsePageSelection(params.pagesSpec, version.page_count);
  const pagesSpecLabel =
    pagesSelected.length === version.page_count ? 'ALL' : String(params.pagesSpec || 'ALL').trim().slice(0, 60);

  const settings = getSettings();
  const copies = Math.max(1, Math.min(100, Math.floor(params.copies || 1)));
  // Strict validation: never silently default missing/invalid payment mode to CASH
  const paymentMode = parseStrictPaymentMode(params.paymentMode) as 'CASH' | 'UPI_QR' | 'UNPAID';

  // Route 1: PVC ID Card (CR80 86x54mm) -> Epson L8050 PVC Queue
  if (params.paperSize === 'CR80_86x54mm' || params.serviceType === 'PVC_CARD') {
    const selectedPage = [pagesSelected[0]];
    const built = await buildLibraryPrintPdf({
      fileBytes,
      mime: version.detected_mime,
      pagesSelected: selectedPage,
      paperSize: 'CR80_86x54mm',
      orientation: 'LANDSCAPE',
    });

    const assignedPrinter = (params.printerName || settings.pvc_printer_name || 'EPSON L8050 Series').trim().slice(0, 120);
    const side: 'FRONT' | 'BACK' = params.pvcSide === 'BACK' ? 'BACK' : 'FRONT';
    const jobCode = `LPVC-${toIstDateString(new Date()).replace(/-/g, '').slice(2)}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const relpath = `${jobCode}_${side.toLowerCase()}.pdf`;
    writePrivateFile(PVC_EPHEMERAL_DIR, relpath, built.pdfBytes);

    let accountingEntryCode: string | null = null;
    try {
      const tx = db.transaction(() => {
        const sessionGroupId = `lib-${doc.doc_code}-${Date.now()}`;
        const info = db
          .prepare(
            `INSERT INTO pvc_print_jobs (
              job_code, idempotency_key, session_group_id, doc_type, side,
              printer_preset, assigned_printer, card_width_mm, card_height_mm,
              orientation, print_quality, dpi, scale_percent,
              ephemeral_pdf_relpath, spooler_status, created_by_admin
            ) VALUES (?, ?, ?, ?, ?, 'EPSON_L8050_PVC', ?, 86.0, 54.0, 'LANDSCAPE', ?, 300, 100, ?, 'QUEUED', ?)`,
          )
          .run(
            jobCode,
            idempotencyKey,
            sessionGroupId,
            doc.category,
            side,
            assignedPrinter,
            settings.pvc_print_quality || 'HIGH',
            relpath,
            params.adminName,
          );

        const pvcJobId = Number(info.lastInsertRowid);
        const pvcJob = db.prepare('SELECT * FROM pvc_print_jobs WHERE id = ?').get(pvcJobId) as PvcPrintJobRow;
        const accountingEntry = recordPvcJobAccounting(pvcJob, {
          paymentMode,
          cashConfirmed: params.cashConfirmed,
          upiVerified: params.upiVerified,
          verificationLevel: 'SUBMITTED',
          actorAdmin: params.adminName,
          documentCode: doc.doc_code,
          notesOverride: `Doc Library [${doc.doc_code}] ${doc.document_name} (v${version.version_number}, PVC ${side})`,
        });
        accountingEntryCode = accountingEntry?.entry_code || null;

        // Track print link as QUEUED; total_prints increments ONLY upon confirmed physical completion
        db.prepare(
          `INSERT INTO important_document_print_links (
            document_id, version_id, job_source, job_ref_id, job_code, printer_name,
            paper_size, pages_selected, pages_per_copy, copies, actual_sheets_used,
            service_type, accounting_dedupe_key, print_status, counted_in_doc_stats, created_by_admin
          ) VALUES (?, ?, 'PVC_JOB', ?, ?, ?, 'CR80 86x54mm', ?, 1, 1, 1, 'PVC_CARD', ?, 'QUEUED', 0, ?)`,
        ).run(
          doc.id,
          version.id,
          pvcJobId,
          jobCode,
          assignedPrinter,
          String(selectedPage[0]),
          `PVC_JOB:${pvcJobId}`,
          params.adminName,
        );

        logAudit('ADMIN', params.adminName, 'LIBRARY_DOC_PRINT_QUEUED', null, {
          document_id: doc.id,
          doc_code: doc.doc_code,
          version_number: version.version_number,
          job_source: 'PVC_JOB',
          job_code: jobCode,
          printer_name: assignedPrinter,
          paper_size: 'CR80 86x54mm',
          copies: 1,
          service_type: 'PVC_CARD',
          payment_mode: paymentMode,
        });
      });
      tx();
    } catch (err) {
      deletePrivateFileIfExists(PVC_EPHEMERAL_DIR, relpath);
      throw err;
    }

    return {
      ok: true,
      job_source: 'PVC_JOB' as const,
      job_code: jobCode,
      assigned_printer: assignedPrinter,
      pages_per_copy: 1,
      copies: 1,
      actual_sheets_used: 1,
      accounting_entry_code: accountingEntryCode,
    };
  }

  // Route 2: Epson 4x6 Passport / Photo Sheet OR Brother A4 / Letter / Legal -> Direct Print Queue
  const isPhoto4x6 =
    params.paperSize === '4x6' ||
    params.serviceType === 'PASSPORT_PHOTO' ||
    params.serviceType === 'OTHER_PHOTO';
  const orientation: 'PORTRAIT' | 'LANDSCAPE' =
    params.orientation === 'LANDSCAPE' ? 'LANDSCAPE' : 'PORTRAIT';
  const printMode: 'SIMPLEX' | 'DUPLEX' =
    !isPhoto4x6 && params.printMode === 'DUPLEX' ? 'DUPLEX' : 'SIMPLEX';

  const built = await buildLibraryPrintPdf({
    fileBytes,
    mime: version.detected_mime,
    pagesSelected,
    paperSize: params.paperSize,
    orientation,
  });

  const jobType: DirectPrintJobRow['job_type'] = isPhoto4x6 ? 'PASSPORT_4X6_SHEET' : 'ADMIN_DIRECT_PDF';
  const printerRole: DirectPrintJobRow['printer_role'] = isPhoto4x6 ? 'EPSON_PHOTO_4X6' : 'A4_BROTHER';
  const assignedPrinter = (
    params.printerName ||
    (isPhoto4x6 ? settings.pvc_printer_name || 'EPSON L8050 Series' : settings.selected_printer_name || 'Brother DCP-B7640DWB')
  )
    .trim()
    .slice(0, 120);
  const colorMode: 'MONOCHROME' | 'COLOR' =
    params.colorMode === 'COLOR' || isPhoto4x6 ? 'COLOR' : 'MONOCHROME';
  const printQuality = isPhoto4x6
    ? settings.epson_passport_quality || 'BEST_PHOTO'
    : settings.brother_print_quality || 'STANDARD_BW';

  const jobCode = `LIB-${toIstDateString(new Date()).replace(/-/g, '').slice(2)}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const relpath = `${jobCode}.pdf`;
  writePrivateFile(DIRECT_JOBS_DIR, relpath, built.pdfBytes);

  const effectiveServiceType: AccountingServiceType =
    params.serviceType || (isPhoto4x6 ? 'PASSPORT_PHOTO' : 'CUSTOMER_DOC_PRINT');
  const actualSheetsUsed = computeActualSheets(built.pageCount, copies, printMode);
  let accountingEntryCode: string | null = null;

  try {
    const tx = db.transaction(() => {
      const info = db
        .prepare(
          `INSERT INTO direct_print_jobs (
            job_code, idempotency_key, job_type, printer_role, assigned_printer,
            paper_size, orientation, color_mode, print_quality, copies, scale_percent,
            print_mode, pdf_relpath, job_status, created_by_admin
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 100, ?, ?, 'QUEUED', ?)`,
        )
        .run(
          jobCode,
          idempotencyKey,
          jobType,
          printerRole,
          assignedPrinter,
          params.paperSize,
          orientation,
          colorMode,
          printQuality,
          copies,
          printMode,
          relpath,
          params.adminName,
        );

      const directJobId = Number(info.lastInsertRowid);
      const directJob = db.prepare('SELECT * FROM direct_print_jobs WHERE id = ?').get(directJobId) as DirectPrintJobRow;

      const accountingEntry = recordDirectJobAccounting(directJob, {
        pagesPerCopy: built.pageCount,
        duplexMode: printMode,
        photosPerSheet: params.photosPerSheet || 9,
        serviceTypeOverride: effectiveServiceType,
        documentCode: doc.doc_code,
        notesOverride: `Doc Library [${doc.doc_code}] ${doc.document_name} (v${version.version_number}, pages: ${pagesSpecLabel})`,
        paymentMode,
        cashConfirmed: params.cashConfirmed,
        upiVerified: params.upiVerified,
        verificationLevel: 'SUBMITTED',
        actorAdmin: params.adminName,
      });
      accountingEntryCode = accountingEntry?.entry_code || null;

      // Track print link as QUEUED; total_prints increments ONLY upon confirmed COMPLETED status
      db.prepare(
        `INSERT INTO important_document_print_links (
          document_id, version_id, job_source, job_ref_id, job_code, printer_name,
          paper_size, pages_selected, pages_per_copy, copies, actual_sheets_used,
          service_type, accounting_dedupe_key, print_status, counted_in_doc_stats, created_by_admin
        ) VALUES (?, ?, 'DIRECT_JOB', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', 0, ?)`,
      ).run(
        doc.id,
        version.id,
        directJobId,
        jobCode,
        assignedPrinter,
        params.paperSize,
        pagesSpecLabel,
        built.pageCount,
        copies,
        actualSheetsUsed,
        effectiveServiceType,
        `DIRECT_JOB:${directJobId}`,
        params.adminName,
      );

      logAudit('ADMIN', params.adminName, 'LIBRARY_DOC_PRINT_QUEUED', null, {
        document_id: doc.id,
        doc_code: doc.doc_code,
        version_number: version.version_number,
        job_source: 'DIRECT_JOB',
        job_code: jobCode,
        printer_name: assignedPrinter,
        paper_size: params.paperSize,
        pages_per_copy: built.pageCount,
        copies,
        actual_sheets_used: actualSheetsUsed,
        service_type: effectiveServiceType,
        payment_mode: paymentMode,
      });
    });
    tx();
  } catch (err) {
    deletePrivateFileIfExists(DIRECT_JOBS_DIR, relpath);
    throw err;
  }

  return {
    ok: true,
    job_source: 'DIRECT_JOB' as const,
    job_code: jobCode,
    assigned_printer: assignedPrinter,
    pages_per_copy: built.pageCount,
    copies,
    actual_sheets_used: actualSheetsUsed,
    accounting_entry_code: accountingEntryCode,
  };
}

export function permanentlyDeleteLibraryDocument(params: {
  documentId: number;
  confirmDocCode: string;
  confirmPhrase: string;
  adminName: string;
}) {
  const doc = db.prepare('SELECT * FROM important_documents WHERE id = ?').get(params.documentId) as
    | ImportantDocumentRow
    | undefined;
  if (!doc) throw new Error('LIBRARY_DOCUMENT_NOT_FOUND');

  if (
    params.confirmDocCode.trim().toUpperCase() !== doc.doc_code.toUpperCase() ||
    params.confirmPhrase.trim().toUpperCase() !== 'DELETE PERMANENTLY'
  ) {
    throw new Error('EXPLICIT_ADMIN_DELETE_CONFIRMATION_REQUIRED');
  }

  const versions = db
    .prepare('SELECT * FROM important_document_versions WHERE document_id = ?')
    .all(doc.id) as ImportantDocumentVersionRow[];

  db.prepare('DELETE FROM important_documents WHERE id = ?').run(doc.id);

  for (const v of versions) {
    deletePrivateFileIfExists(LIBRARY_DOCS_DIR, v.storage_relpath);
  }
  // Try cleaning empty doc folder safely
  try {
    const docDir = path.resolve(LIBRARY_DOCS_DIR, doc.doc_code);
    if (docDir.startsWith(path.resolve(LIBRARY_DOCS_DIR) + path.sep) && fs.existsSync(docDir)) {
      fs.rmSync(docDir, { recursive: true, force: true });
    }
  } catch {
    // ignore cleanup warning
  }

  logAudit('ADMIN', params.adminName, 'LIBRARY_DOC_DELETED_PERMANENTLY', null, {
    document_id: doc.id,
    doc_code: doc.doc_code,
    category: doc.category,
    versions_removed: versions.length,
  });

  return { ok: true, doc_code: doc.doc_code, versions_removed: versions.length };
}

// ============================================================================
// ZERO-DEPENDENCY ZIP BACKUP & SAFE RESTORE ENGINE (ZIP-SLIP PROTECTED)
// ============================================================================
const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipArchive(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const compressed = zlib.deflateRawSync(entry.data);
    const checksum = crc32(entry.data);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(checksum, 14);
    lh.writeUInt32LE(compressed.length, 18);
    lh.writeUInt32LE(entry.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localParts.push(lh, nameBuf, compressed);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(checksum, 16);
    ch.writeUInt32LE(compressed.length, 20);
    ch.writeUInt32LE(entry.data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function parseZipArchiveSafely(zipBuf: Buffer): Map<string, Buffer> {
  if (zipBuf.length < 22) throw new Error('INVALID_BACKUP_ZIP_TOO_SMALL');

  // Locate End of Central Directory (EOCD)
  let eocdPos = -1;
  const minPos = Math.max(0, zipBuf.length - 65557);
  for (let i = zipBuf.length - 22; i >= minPos; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) throw new Error('INVALID_BACKUP_ZIP_MISSING_EOCD');

  const totalEntries = zipBuf.readUInt16LE(eocdPos + 10);
  const centralDirOffset = zipBuf.readUInt32LE(eocdPos + 16);
  if (totalEntries > 5000) throw new Error('BACKUP_ZIP_TOO_MANY_FILES');

  const files = new Map<string, Buffer>();
  let pos = centralDirOffset;
  let totalUncompressedBytes = 0;
  const MAX_RESTORE_BYTES = 200 * 1024 * 1024; // 200 MB zip-bomb cap

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > zipBuf.length || zipBuf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('CORRUPT_BACKUP_ZIP_CENTRAL_HEADER');
    }
    const method = zipBuf.readUInt16LE(pos + 10);
    const expectedCrc = zipBuf.readUInt32LE(pos + 16);
    const compSize = zipBuf.readUInt32LE(pos + 20);
    const uncompSize = zipBuf.readUInt32LE(pos + 24);
    const nameLen = zipBuf.readUInt16LE(pos + 28);
    const extraLen = zipBuf.readUInt16LE(pos + 30);
    const commentLen = zipBuf.readUInt16LE(pos + 32);
    const localOffset = zipBuf.readUInt32LE(pos + 42);

    const entryName = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    // Strict ZIP-slip & path-traversal check
    if (
      !entryName ||
      entryName.startsWith('/') ||
      entryName.startsWith('\\') ||
      entryName.includes('..') ||
      entryName.includes('\0')
    ) {
      throw new Error('UNSAFE_PATH_IN_BACKUP_ZIP');
    }
    if (entryName.endsWith('/')) continue;

    totalUncompressedBytes += uncompSize;
    if (totalUncompressedBytes > MAX_RESTORE_BYTES) {
      throw new Error('BACKUP_ZIP_EXCEEDS_SAFE_SIZE_LIMIT');
    }

    if (localOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('CORRUPT_BACKUP_ZIP_LOCAL_HEADER');
    }
    const lhNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const lhExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lhNameLen + lhExtraLen;
    const compSlice = zipBuf.subarray(dataStart, dataStart + compSize);

    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(compSlice);
    } else if (method === 8) {
      data = zlib.inflateRawSync(compSlice, { maxOutputLength: 55 * 1024 * 1024 });
    } else {
      throw new Error(`UNSUPPORTED_ZIP_COMPRESSION_${method}`);
    }

    if (crc32(data) !== expectedCrc) {
      throw new Error(`BACKUP_ZIP_CRC_MISMATCH_${entryName}`);
    }
    files.set(entryName, data);
  }

  return files;
}

export function createLibraryBackupZip(adminName: string): { buffer: Buffer; filename: string; documentCount: number; versionCount: number } {
  const docs = db.prepare('SELECT * FROM important_documents ORDER BY id ASC').all() as ImportantDocumentRow[];
  const versions = db
    .prepare('SELECT * FROM important_document_versions ORDER BY document_id ASC, version_number ASC')
    .all() as ImportantDocumentVersionRow[];
  const settings = getImportantDocumentSettings();

  const zipEntries: Array<{ name: string; data: Buffer }> = [];
  const manifestVersions: Array<Omit<ImportantDocumentVersionRow, 'id' | 'document_id'> & { doc_code: string; archive_path: string }> = [];
  const docCodeById = new Map<number, string>();
  for (const d of docs) docCodeById.set(d.id, d.doc_code);

  for (const v of versions) {
    const docCode = docCodeById.get(v.document_id);
    if (!docCode) continue;
    try {
      const fileBytes = readPrivateFile(LIBRARY_DOCS_DIR, v.storage_relpath);
      const archivePath = `files/${v.storage_relpath.replace(/\\/g, '/')}`;
      zipEntries.push({ name: archivePath, data: fileBytes });
      manifestVersions.push({
        doc_code: docCode,
        version_number: v.version_number,
        original_filename: v.original_filename,
        detected_mime: v.detected_mime,
        file_size_bytes: v.file_size_bytes,
        page_count: v.page_count,
        sha256_checksum: v.sha256_checksum,
        storage_relpath: v.storage_relpath,
        change_note: v.change_note,
        uploaded_by_admin: v.uploaded_by_admin,
        created_at: v.created_at,
        archive_path: archivePath,
      });
    } catch {
      // Skip unreadable file if manually removed from disk
    }
  }

  const manifest = {
    schema: 'AVIRAJ_IMPORTANT_LIBRARY_BACKUP_V1',
    exported_at: new Date().toISOString(),
    exported_by: adminName,
    settings: {
      retention_policy_days: settings.retention_policy_days,
      auto_backup_reminder_days: settings.auto_backup_reminder_days,
      max_file_size_mb: settings.max_file_size_mb,
    },
    documents: docs.map((d) => ({
      doc_code: d.doc_code,
      document_name: d.document_name,
      category: d.category,
      description: d.description,
      customer_reference_name: d.customer_reference_name,
      reference_number_masked: d.reference_number_masked,
      reference_number_hash: d.reference_number_hash,
      reference_last4: d.reference_last4,
      current_version_number: d.current_version_number,
      uploaded_date: d.uploaded_date,
      created_by_admin: d.created_by_admin,
      updated_by_admin: d.updated_by_admin,
      created_at: d.created_at,
      updated_at: d.updated_at,
    })),
    versions: manifestVersions,
  };

  zipEntries.unshift({
    name: 'manifest.json',
    data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
  });

  const buffer = buildZipArchive(zipEntries);
  const stamp = toIstDateString(new Date()).replace(/-/g, '');
  const filename = `AVIRAJ_Document_Library_Backup_${stamp}.zip`;

  db.prepare(
    `UPDATE important_document_settings
     SET last_backup_at = datetime('now'),
         last_backup_filename = ?,
         last_backup_by = ?,
         updated_at = datetime('now')
     WHERE id = 1`,
  ).run(filename, adminName);

  logAudit('ADMIN', adminName, 'LIBRARY_BACKUP_EXPORTED', null, {
    filename,
    documents_count: docs.length,
    versions_count: manifestVersions.length,
    archive_bytes: buffer.byteLength,
  });

  return { buffer, filename, documentCount: docs.length, versionCount: manifestVersions.length };
}

export function restoreLibraryBackupZip(zipBuffer: Buffer, adminName: string) {
  const files = parseZipArchiveSafely(zipBuffer);
  const manifestBuf = files.get('manifest.json');
  if (!manifestBuf) throw new Error('BACKUP_ZIP_MISSING_MANIFEST');

  const manifest = JSON.parse(manifestBuf.toString('utf8')) as {
    schema?: string;
    documents?: Array<Record<string, unknown>>;
    versions?: Array<Record<string, unknown>>;
  };
  if (manifest.schema !== 'AVIRAJ_IMPORTANT_LIBRARY_BACKUP_V1' || !Array.isArray(manifest.documents)) {
    throw new Error('UNSUPPORTED_BACKUP_SCHEMA');
  }

  let documentsRestored = 0;
  let versionsRestored = 0;
  let skippedExisting = 0;

  const versionsByDocCode = new Map<string, Array<Record<string, unknown>>>();
  for (const v of manifest.versions || []) {
    const dc = String(v.doc_code || '');
    if (!dc) continue;
    const arr = versionsByDocCode.get(dc) || [];
    arr.push(v);
    versionsByDocCode.set(dc, arr);
  }

  for (const d of manifest.documents) {
    const docCode = String(d.doc_code || '').trim().replace(/[^A-Z0-9_-]/gi, '').slice(0, 48);
    if (!docCode) continue;

    const existingDoc = db.prepare('SELECT id, current_version_number FROM important_documents WHERE doc_code = ?').get(docCode) as
      | { id: number; current_version_number: number }
      | undefined;

    let docId: number;
    if (existingDoc) {
      docId = existingDoc.id;
      skippedExisting++;
    } else {
      const info = db
        .prepare(
          `INSERT INTO important_documents (
            doc_code, document_name, category, description, customer_reference_name,
            reference_number_masked, reference_number_hash, reference_last4,
            current_version_number, uploaded_date, created_by_admin, updated_by_admin, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, COALESCE(?, datetime('now')), COALESCE(?, datetime('now')))`,
        )
        .run(
          docCode,
          String(d.document_name || 'Restored Document').slice(0, 160),
          normalizeCategory(d.category),
          String(d.description || '').slice(0, 600),
          String(d.customer_reference_name || '').slice(0, 140),
          String(d.reference_number_masked || '').slice(0, 40),
          String(d.reference_number_hash || '').slice(0, 80),
          String(d.reference_last4 || '').slice(0, 8),
          isValidYmd(d.uploaded_date) ? d.uploaded_date : toIstDateString(new Date()),
          String(d.created_by_admin || adminName).slice(0, 80),
          String(d.updated_by_admin || adminName).slice(0, 80),
          typeof d.created_at === 'string' ? d.created_at : null,
          typeof d.updated_at === 'string' ? d.updated_at : null,
        );
      docId = Number(info.lastInsertRowid);
      documentsRestored++;
    }

    const docVersions = (versionsByDocCode.get(docCode) || []).sort(
      (a, b) => Number(a.version_number || 1) - Number(b.version_number || 1),
    );
    let highestVerNum = existingDoc?.current_version_number || 0;
    let highestVerId: number | null = null;

    for (const v of docVersions) {
      const vNum = Math.max(1, Math.floor(Number(v.version_number || 1)));
      const existsVer = db
        .prepare('SELECT id FROM important_document_versions WHERE document_id = ? AND version_number = ?')
        .get(docId, vNum) as { id: number } | undefined;
      if (existsVer) {
        if (vNum >= highestVerNum) {
          highestVerNum = vNum;
          highestVerId = existsVer.id;
        }
        continue;
      }

      const archivePath = String(v.archive_path || '');
      const bin = files.get(archivePath);
      if (!bin || bin.byteLength === 0) continue;

      const mime = detectMagicBytesMime(bin, 50 * 1024 * 1024);
      const ext = mime === 'application/pdf' ? 'pdf' : mime === 'image/png' ? 'png' : 'jpg';
      const checksum = crypto.createHash('sha256').update(bin).digest('hex');
      const relpath = `${docCode}/v${vNum}_restored_${crypto.randomBytes(3).toString('hex')}.${ext}`;
      writePrivateFile(LIBRARY_DOCS_DIR, relpath, bin);

      const vInfo = db
        .prepare(
          `INSERT INTO important_document_versions (
            document_id, version_number, original_filename, detected_mime,
            file_size_bytes, page_count, sha256_checksum, storage_relpath,
            change_note, uploaded_by_admin, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`,
        )
        .run(
          docId,
          vNum,
          String(v.original_filename || `restored_v${vNum}.${ext}`).slice(0, 180),
          mime,
          bin.byteLength,
          Math.max(1, Math.floor(Number(v.page_count || 1))),
          checksum,
          relpath,
          String(v.change_note || 'Restored from backup').slice(0, 240),
          String(v.uploaded_by_admin || adminName).slice(0, 80),
          typeof v.created_at === 'string' ? v.created_at : null,
        );
      const insertedVerId = Number(vInfo.lastInsertRowid);
      versionsRestored++;
      if (vNum >= highestVerNum) {
        highestVerNum = vNum;
        highestVerId = insertedVerId;
      }
    }

    if (highestVerId !== null) {
      db.prepare('UPDATE important_documents SET current_version_number = ?, current_version_id = ? WHERE id = ?').run(
        highestVerNum,
        highestVerId,
        docId,
      );
    }
  }

  logAudit('ADMIN', adminName, 'LIBRARY_BACKUP_RESTORED', null, {
    documents_restored: documentsRestored,
    versions_restored: versionsRestored,
    skipped_existing: skippedExisting,
  });

  return {
    ok: true,
    documents_restored: documentsRestored,
    versions_restored: versionsRestored,
    skipped_existing: skippedExisting,
  };
}
