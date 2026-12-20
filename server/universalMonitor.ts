import crypto from 'crypto';
import {
  db,
  getAccountingRates,
  logAudit,
  type AccountingPrinterRole,
  type AccountingServiceType,
  type UniversalPrintCategory,
  type UniversalSpoolerJobRow,
} from './db.ts';
import {
  classifyPrinterRole,
  computeActualSheets,
  parseStrictPaymentMode,
  resolvePaymentVerification,
  toIstDateString,
} from './accounting.ts';

export const UNIVERSAL_CATEGORY_META: Record<
  UniversalPrintCategory,
  { en: string; hi: string; serviceType: AccountingServiceType }
> = {
  A4_DOCUMENT: {
    en: 'A4 Document',
    hi: 'A4 दस्तावेज़',
    serviceType: 'CUSTOMER_DOC_PRINT',
  },
  PAN_AADHAAR_DOCUMENT: {
    en: 'PAN / Aadhaar Document',
    hi: 'पैन / आधार दस्तावेज़',
    serviceType: 'CUSTOMER_DOC_PRINT',
  },
  PVC_CARD: {
    en: 'PVC Card',
    hi: 'PVC कार्ड',
    serviceType: 'PVC_CARD',
  },
  PASSPORT_PHOTO: {
    en: 'Passport Photo',
    hi: 'पासपोर्ट फोटो',
    serviceType: 'PASSPORT_PHOTO',
  },
  PHOTO_4X6_SHEET: {
    en: '4×6 Photo Sheet',
    hi: '4×6 फोटो शीट',
    serviceType: 'OTHER_PHOTO',
  },
  OTHER_PHOTO: {
    en: 'Other Photo',
    hi: 'अन्य फोटो',
    serviceType: 'OTHER_PHOTO',
  },
  UNKNOWN_PRINT: {
    en: 'Unknown Print',
    hi: 'अज्ञात प्रिंट',
    serviceType: 'CUSTOMER_DOC_PRINT',
  },
};

export const ALL_UNIVERSAL_CATEGORIES: UniversalPrintCategory[] = [
  'A4_DOCUMENT',
  'PAN_AADHAAR_DOCUMENT',
  'PVC_CARD',
  'PASSPORT_PHOTO',
  'PHOTO_4X6_SHEET',
  'OTHER_PHOTO',
  'UNKNOWN_PRINT',
];

/**
 * Masks sensitive 12-digit Aadhaar numbers and 10-char PAN numbers in Windows Spooler document titles
 * so raw government IDs are NEVER stored in the database or audit logs.
 */
export function sanitizeSpoolerDocumentTitle(rawTitle: unknown): string {
  const s = String(rawTitle || '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 220);
  if (!s) return '';

  // Mask 12-digit Aadhaar patterns even when adjacent to underscores (e.g. e-Aadhaar_123456789012.pdf)
  const maskedAadhaar = s.replace(
    /(?<!\d)(\d{4})[\s-]?(\d{4})[\s-]?(\d{4})(?!\d)/g,
    (_m, _a, _b, last4) => `XXXX-XXXX-${last4}`,
  );
  // Mask 10-char PAN patterns even when adjacent to underscores (e.g. PAN_ABCDE1234F_Print.pdf)
  const maskedPan = maskedAadhaar.replace(
    /(?<![A-Za-z0-9])[A-Z]{5}\d(\d{3}[A-Z])(?![A-Za-z0-9])/gi,
    (_m, tail) => `XXXXXX${tail.toUpperCase()}`,
  );
  return maskedPan;
}

/**
 * Normalizes the source Windows application from agent-provided app hint + sanitized spooler document title.
 * Never fabricates an application name when metadata is absent.
 */
export function detectSourceApplication(rawAppHint: unknown, sanitizedTitle: string): string {
  const hint = String(rawAppHint || '').trim();
  const combined = `${hint} ${sanitizedTitle}`.toLowerCase();

  if (!combined.trim() || /^(print document|document|local downlevel document|untitled)$/i.test(combined.trim())) {
    return 'Unknown Application';
  }

  // Specific Government portals when explicitly present in browser tab title / URL metadata
  if (combined.includes('emitra') || combined.includes('e-mitra') || combined.includes('rajasthan.gov.in')) {
    return 'e-Mitra Portal';
  }
  if (combined.includes('digitalseva') || combined.includes('csccloud') || /\bcsc\b/.test(combined)) {
    return 'CSC Digital Seva';
  }
  if (combined.includes('uidai') || combined.includes('myaadhaar') || combined.includes('eaadhaar') || combined.includes('e-aadhaar')) {
    if (combined.includes('chrome')) return 'Google Chrome (Aadhaar Portal)';
    if (combined.includes('edge')) return 'Microsoft Edge (Aadhaar Portal)';
    return 'UIDAI Aadhaar Portal';
  }
  if (combined.includes('nsdl') || combined.includes('utiitsl') || combined.includes('protean') || combined.includes('epancard') || combined.includes('e-pan')) {
    if (combined.includes('chrome')) return 'Google Chrome (PAN Portal)';
    if (combined.includes('edge')) return 'Microsoft Edge (PAN Portal)';
    return 'PAN Portal (NSDL/UTIITSL)';
  }

  // Standard Windows applications
  if (combined.includes('google chrome') || combined.includes('chrome.exe') || /\bchrome\b/.test(combined)) {
    return 'Google Chrome';
  }
  if (combined.includes('microsoft edge') || combined.includes('msedge') || /\bedge\b/.test(combined)) {
    return 'Microsoft Edge';
  }
  if (combined.includes('firefox') || combined.includes('mozilla')) {
    return 'Mozilla Firefox';
  }
  if (combined.includes('microsoft word') || combined.includes('winword') || /\.docx?\b/.test(combined)) {
    return 'Microsoft Word';
  }
  if (combined.includes('microsoft excel') || combined.includes('excel.exe') || /\.xlsx?\b/.test(combined)) {
    return 'Microsoft Excel';
  }
  if (combined.includes('powerpoint') || /\.pptx?\b/.test(combined)) {
    return 'Microsoft PowerPoint';
  }
  if (combined.includes('photoshop') || /\.psd\b/.test(combined)) {
    return 'Adobe Photoshop';
  }
  if (combined.includes('epson photo') || combined.includes('epson print cd') || combined.includes('epson easy photo')) {
    return 'Epson Photo+';
  }
  if (combined.includes('adobe acrobat') || combined.includes('acrobat') || combined.includes('foxit') || combined.includes('pdf-xchange')) {
    return 'PDF Reader';
  }
  if (combined.includes('sumatrapdf') || combined.includes('sumatra')) {
    return 'SumatraPDF';
  }
  if (combined.includes('windows photos') || combined.includes('full page photo print') || combined.includes('photo printing wizard')) {
    return 'Windows Photos';
  }
  if (combined.includes('coreldraw') || /\.cdr\b/.test(combined)) {
    return 'CorelDRAW';
  }
  if (combined.includes('notepad')) {
    return 'Notepad';
  }
  if (/\.pdf\b/.test(combined)) {
    return 'PDF Reader';
  }

  if (hint && hint.toLowerCase() !== 'unknown' && hint.toLowerCase() !== 'unknown application') {
    return hint.slice(0, 80);
  }
  return 'Unknown Application';
}

export function normalizePaperSize(rawPaper: unknown): string {
  const s = String(rawPaper || '').trim();
  if (!s) return 'UNKNOWN';
  const low = s.toLowerCase();

  if (
    low.includes('54 x 86') ||
    low.includes('54x86') ||
    low.includes('86 x 54') ||
    low.includes('86x54') ||
    low.includes('cr80') ||
    low.includes('pvc') ||
    low.includes('id card')
  ) {
    return 'CR80 86x54mm';
  }
  if (
    low.includes('4 x 6') ||
    low.includes('4x6') ||
    low.includes('100 x 150') ||
    low.includes('100x150') ||
    low.includes('10x15') ||
    low === '4r' ||
    low === 'kg'
  ) {
    return '4x6';
  }
  if (low === 'a4' || low.includes('a4 (210') || low.includes('210 x 297') || low.includes('210x297')) {
    return 'A4';
  }
  if (low.includes('letter') || low.includes('8.5 x 11')) {
    return 'LETTER';
  }
  if (low.includes('legal') || low.includes('8.5 x 14')) {
    return 'LEGAL';
  }
  if (low === 'a3' || low.includes('297 x 420')) return 'A3';
  if (low === 'a5' || low.includes('148 x 210')) return 'A5';
  if (low.includes('5 x 7') || low.includes('5x7') || low === '2l') return '5x7';
  if (low === 'unknown') return 'UNKNOWN';

  return s.slice(0, 40);
}

/**
 * Deterministic, conservative print classifier.
 * Uses printer role, paper size, DEVMODE properties, and explicit application/document metadata.
 * STRICT RULE: Never guesses document identity (e.g. PAN/Aadhaar or Passport Photo) when metadata is unavailable.
 */
export function classifyUniversalPrintJob(input: {
  printerRole: AccountingPrinterRole;
  paperSize: string;
  colorMode: 'BW' | 'COLOR' | 'UNKNOWN';
  sourceApp: string;
  documentTitle: string;
}): {
  category: UniversalPrintCategory;
  serviceType: AccountingServiceType;
  reason: string;
} {
  const paper = input.paperSize.toUpperCase();
  const titleLow = input.documentTitle.toLowerCase();
  const appLow = input.sourceApp.toLowerCase();
  const hasMeaningfulTitle =
    titleLow.length > 0 &&
    !/^(print document|document|local downlevel document|untitled|test page)$/i.test(titleLow.trim());

  // 1. Exact PVC Card media (54x86mm / CR80)
  if (paper === 'CR80 86X54MM' || paper.includes('CR80') || paper.includes('PVC') || paper.includes('86X54')) {
    return {
      category: 'PVC_CARD',
      serviceType: 'PVC_CARD',
      reason: `Matched PVC ID Card paper size (${input.paperSize})`,
    };
  }

  // 2. 4x6 Photo Sheet vs Passport Photo (only Passport Photo if metadata explicitly states passport/ID photo)
  if (paper === '4X6' || paper === '4R') {
    if (
      hasMeaningfulTitle &&
      (titleLow.includes('passport') ||
        titleLow.includes('pp photo') ||
        titleLow.includes('pp_photo') ||
        titleLow.includes('9-copy') ||
        titleLow.includes('9 copy') ||
        titleLow.includes('visa photo') ||
        titleLow.includes('id photo'))
    ) {
      return {
        category: 'PASSPORT_PHOTO',
        serviceType: 'PASSPORT_PHOTO',
        reason: `4×6 photo paper with explicit passport photo metadata`,
      };
    }
    return {
      category: 'PHOTO_4X6_SHEET',
      serviceType: 'OTHER_PHOTO',
      reason: `Matched 4×6 photo paper size on ${input.printerRole === 'EPSON_L8050' ? 'Epson L8050' : 'mapped printer'}`,
    };
  }

  // 3. Explicit PAN / Aadhaar document metadata (NEVER guessed if title/app metadata is absent)
  if (
    (hasMeaningfulTitle || appLow.includes('aadhaar') || appLow.includes('pan portal')) &&
    (titleLow.includes('aadhaar') ||
      titleLow.includes('aadhar') ||
      titleLow.includes('eaadhaar') ||
      titleLow.includes('e-aadhaar') ||
      titleLow.includes('uidai') ||
      titleLow.includes('jan aadhaar') ||
      titleLow.includes('janaadhaar') ||
      titleLow.includes('pan card') ||
      titleLow.includes('pancard') ||
      titleLow.includes('e-pan') ||
      titleLow.includes('epan') ||
      titleLow.includes('nsdl') ||
      titleLow.includes('utiitsl') ||
      appLow.includes('aadhaar') ||
      appLow.includes('pan portal'))
  ) {
    return {
      category: 'PAN_AADHAAR_DOCUMENT',
      serviceType: 'CUSTOMER_DOC_PRINT',
      reason: `Explicit PAN/Aadhaar metadata detected in application or job title`,
    };
  }

  // 4. Other Photo prints on Epson L8050 or photo editing/viewing apps with image extensions or photo paper
  const isPhotoApp =
    appLow.includes('photoshop') ||
    appLow.includes('windows photos') ||
    appLow.includes('epson photo');
  const hasImageExt = /\.(jpe?g|png|bmp|tiff?|webp|psd)\b/i.test(titleLow);
  if (
    paper === '5X7' ||
    (input.printerRole === 'EPSON_L8050' && (isPhotoApp || hasImageExt || input.colorMode === 'COLOR'))
  ) {
    if (paper !== 'UNKNOWN' || isPhotoApp || hasImageExt) {
      return {
        category: 'OTHER_PHOTO',
        serviceType: 'OTHER_PHOTO',
        reason: `Photo workflow detected (${isPhotoApp ? input.sourceApp : input.paperSize}) on Epson L8050`,
      };
    }
  }

  // 5. Standard A4 / Letter / Legal document prints (when paper size is known OR Brother A4 with known app/doc)
  if (paper === 'A4' || paper === 'LETTER' || paper === 'LEGAL') {
    return {
      category: 'A4_DOCUMENT',
      serviceType: 'CUSTOMER_DOC_PRINT',
      reason: `Standard ${input.paperSize} document print${input.sourceApp !== 'Unknown Application' ? ` from ${input.sourceApp}` : ''}`,
    };
  }

  // 6. When metadata & paper size are unavailable, DO NOT GUESS — classify honestly as UNKNOWN_PRINT
  return {
    category: 'UNKNOWN_PRINT',
    serviceType: 'CUSTOMER_DOC_PRINT',
    reason: 'Insufficient paper size or document metadata in Windows Spooler — classified honestly as Unknown Print',
  };
}

function estimateAmountPaise(params: {
  category: UniversalPrintCategory;
  colorMode: 'BW' | 'COLOR' | 'UNKNOWN';
  actualSheetsUsed: number;
  copies: number;
}): number {
  const rates = getAccountingRates();
  const sheets = Math.max(1, params.actualSheetsUsed);
  switch (params.category) {
    case 'PVC_CARD':
      return Math.max(1, params.copies) * rates.pvc_card_paise;
    case 'PASSPORT_PHOTO':
      return sheets * rates.passport_sheet_paise;
    case 'PHOTO_4X6_SHEET':
    case 'OTHER_PHOTO':
      return sheets * rates.other_photo_paise;
    case 'A4_DOCUMENT':
    case 'PAN_AADHAAR_DOCUMENT':
    case 'UNKNOWN_PRINT':
    default:
      return sheets * (params.colorMode === 'COLOR' ? rates.a4_color_paise : rates.a4_bw_paise);
  }
}

const STATUS_SEVERITY_ORDER: Record<UniversalSpoolerJobRow['job_status'], number> = {
  SPOOLER_SUBMITTED: 1,
  SPOOLER_DELIVERED: 2,
  FAILED: 3,
  CANCELLED: 3,
};

function normalizeUniversalStatus(raw: unknown): UniversalSpoolerJobRow['job_status'] {
  const u = String(raw || 'SPOOLER_SUBMITTED').toUpperCase();
  if (u === 'SPOOLER_DELIVERED' || u === 'DELIVERED' || u === 'PRINTED_SPOOLER') return 'SPOOLER_DELIVERED';
  if (u === 'FAILED' || u === 'ERROR') return 'FAILED';
  if (u === 'CANCELLED' || u === 'CANCELED' || u === 'DELETED') return 'CANCELLED';
  return 'SPOOLER_SUBMITTED';
}

export interface IncomingSpoolerJobPayload {
  dedupe_key?: string;
  host_name?: string;
  windows_job_id: number;
  printer_name: string;
  origin_channel?: 'EXTERNAL_APP' | 'AVIRAJ_AGENT';
  linked_aviraj_job_code?: string | null;
  source_app?: string;
  document_title?: string;
  windows_user?: string;
  submitted_at?: string;
  pages_per_copy?: number;
  copies?: number;
  paper_size?: string;
  color_mode?: string;
  duplex_mode?: string;
  job_status?: string;
  capture_source?: string;
  status_message?: string;
}

/**
 * Duplicate-proof ingestion of Universal Windows Print Spooler jobs from the Local Print Agent.
 * - Sanitizes document titles to strip raw Aadhaar/PAN numbers before persistence.
 * - Merges multiple observations (EnumJobs Level 2 poll + Event ID 307/308) on the same dedupe_key.
 * - Never claims physical printing (verification_level stays 'SUBMITTED' or 'SPOOLED').
 */
export function ingestUniversalSpoolerJobs(
  agentId: string,
  jobs: IncomingSpoolerJobPayload[],
): { inserted: number; updated: number; records: UniversalSpoolerJobRow[] } {
  let inserted = 0;
  let updated = 0;
  const records: UniversalSpoolerJobRow[] = [];

  for (const raw of jobs.slice(0, 100)) {
    const winJobId = Number(raw?.windows_job_id);
    const printerName = String(raw?.printer_name || '').trim().slice(0, 120);
    if (!Number.isInteger(winJobId) || winJobId <= 0 || !printerName) {
      continue;
    }

    const hostName = String(raw?.host_name || '').trim().slice(0, 80);
    const submittedAt =
      typeof raw?.submitted_at === 'string' && raw.submitted_at.trim()
        ? raw.submitted_at.trim().slice(0, 40)
        : new Date().toISOString();
    const entryDate = toIstDateString(submittedAt);

    // Deterministic duplicate-proof key combining PC host + printer + Windows Job ID + submission date
    const fallbackDedupe = `SPOOL:${(hostName || agentId).toLowerCase()}:${printerName.toLowerCase()}:${winJobId}:${entryDate}`;
    const dedupeKey = String(raw?.dedupe_key || fallbackDedupe)
      .trim()
      .slice(0, 180);

    const printerRole = classifyPrinterRole(printerName);
    const originChannel: 'EXTERNAL_APP' | 'AVIRAJ_AGENT' =
      String(raw?.origin_channel || '').toUpperCase() === 'AVIRAJ_AGENT' ? 'AVIRAJ_AGENT' : 'EXTERNAL_APP';
    const linkedAvirajJobCode = raw?.linked_aviraj_job_code
      ? String(raw.linked_aviraj_job_code).trim().slice(0, 64)
      : null;

    const sanitizedTitle = sanitizeSpoolerDocumentTitle(raw?.document_title);
    const sourceApp = detectSourceApplication(raw?.source_app, sanitizedTitle);
    const windowsUser = String(raw?.windows_user || '').trim().slice(0, 80);
    const pagesPerCopy = Math.max(1, Math.min(5000, Math.floor(Number(raw?.pages_per_copy || 1))));
    const copies = Math.max(1, Math.min(1000, Math.floor(Number(raw?.copies || 1))));
    const duplexMode: 'SIMPLEX' | 'DUPLEX' =
      String(raw?.duplex_mode || '').toUpperCase() === 'DUPLEX' ? 'DUPLEX' : 'SIMPLEX';
    const rawColor = String(raw?.color_mode || 'UNKNOWN').toUpperCase();
    const colorMode: 'BW' | 'COLOR' | 'UNKNOWN' =
      rawColor === 'COLOR' ? 'COLOR' : rawColor === 'BW' || rawColor === 'MONOCHROME' ? 'BW' : 'UNKNOWN';
    const paperSize = normalizePaperSize(raw?.paper_size);
    const jobStatus = normalizeUniversalStatus(raw?.job_status);
    const captureSourceRaw = String(raw?.capture_source || 'SPOOLER_POLL').toUpperCase();
    const captureSource: 'SPOOLER_POLL' | 'WINDOWS_EVENT_LOG' | 'BOTH' =
      captureSourceRaw === 'WINDOWS_EVENT_LOG'
        ? 'WINDOWS_EVENT_LOG'
        : captureSourceRaw === 'BOTH'
          ? 'BOTH'
          : 'SPOOLER_POLL';
    const statusMessage = String(raw?.status_message || '').trim().slice(0, 300);

    const existing = db
      .prepare('SELECT * FROM universal_spooler_jobs WHERE dedupe_key = ?')
      .get(dedupeKey) as UniversalSpoolerJobRow | undefined;

    if (existing) {
      // Merge: keep richer DEVMODE paper_size/color/title/app if incoming is UNKNOWN/blank, never regress terminal status
      const mergedPaper = paperSize !== 'UNKNOWN' ? paperSize : existing.paper_size;
      const mergedColor = colorMode !== 'UNKNOWN' ? colorMode : existing.color_mode;
      const mergedTitle = sanitizedTitle || existing.document_title_sanitized;
      const mergedApp =
        sourceApp !== 'Unknown Application' ? sourceApp : existing.source_app;
      const mergedPages = Math.max(existing.pages_per_copy, pagesPerCopy);
      const mergedCopies = Math.max(existing.copies, copies);
      const mergedDuplex = duplexMode === 'DUPLEX' || existing.duplex_mode === 'DUPLEX' ? 'DUPLEX' : 'SIMPLEX';
      const mergedTotalPages = mergedPages * mergedCopies;
      const mergedSheets = computeActualSheets(mergedPages, mergedCopies, mergedDuplex);

      const mergedStatus =
        STATUS_SEVERITY_ORDER[jobStatus] >= STATUS_SEVERITY_ORDER[existing.job_status]
          ? jobStatus
          : existing.job_status;
      const mergedVerification: UniversalSpoolerJobRow['verification_level'] =
        existing.verification_level === 'CONFIRMED_MANUAL'
          ? 'CONFIRMED_MANUAL'
          : mergedStatus === 'SPOOLER_DELIVERED'
            ? 'SPOOLED'
            : existing.verification_level;
      const mergedCaptureSource: UniversalSpoolerJobRow['capture_source'] =
        existing.capture_source !== captureSource ? 'BOTH' : existing.capture_source;
      const mergedOrigin: 'EXTERNAL_APP' | 'AVIRAJ_AGENT' =
        existing.origin_channel === 'AVIRAJ_AGENT' || originChannel === 'AVIRAJ_AGENT'
          ? 'AVIRAJ_AGENT'
          : 'EXTERNAL_APP';

      const classified = classifyUniversalPrintJob({
        printerRole,
        paperSize: mergedPaper,
        colorMode: mergedColor,
        sourceApp: mergedApp,
        documentTitle: mergedTitle,
      });

      const estimatedPaise = estimateAmountPaise({
        category: classified.category,
        colorMode: mergedColor,
        actualSheetsUsed: mergedSheets,
        copies: mergedCopies,
      });

      db.prepare(
        `UPDATE universal_spooler_jobs
         SET origin_channel = ?,
             linked_aviraj_job_code = COALESCE(?, linked_aviraj_job_code),
             source_app = ?,
             document_title_sanitized = ?,
             pages_per_copy = ?,
             copies = ?,
             total_pages = ?,
             actual_sheets_used = ?,
             paper_size = ?,
             color_mode = ?,
             duplex_mode = ?,
             job_status = ?,
             verification_level = ?,
             classification_category = ?,
             classification_reason = ?,
             accounting_service_type = ?,
             estimated_amount_paise = ?,
             capture_source = ?,
             status_message = CASE WHEN ? != '' THEN ? ELSE status_message END,
             updated_at = datetime('now')
         WHERE id = ?`,
      ).run(
        mergedOrigin,
        linkedAvirajJobCode,
        mergedApp,
        mergedTitle,
        mergedPages,
        mergedCopies,
        mergedTotalPages,
        mergedSheets,
        mergedPaper,
        mergedColor,
        mergedDuplex,
        mergedStatus,
        mergedVerification,
        classified.category,
        classified.reason,
        classified.serviceType,
        estimatedPaise,
        mergedCaptureSource,
        statusMessage,
        statusMessage,
        existing.id,
      );

      const updatedRow = db
        .prepare('SELECT * FROM universal_spooler_jobs WHERE id = ?')
        .get(existing.id) as UniversalSpoolerJobRow;
      updated++;
      records.push(updatedRow);
      continue;
    }

    const totalPages = pagesPerCopy * copies;
    const actualSheetsUsed = computeActualSheets(pagesPerCopy, copies, duplexMode);
    const classified = classifyUniversalPrintJob({
      printerRole,
      paperSize,
      colorMode,
      sourceApp,
      documentTitle: sanitizedTitle,
    });
    const estimatedPaise = estimateAmountPaise({
      category: classified.category,
      colorMode,
      actualSheetsUsed,
      copies,
    });
    const verificationLevel: UniversalSpoolerJobRow['verification_level'] =
      jobStatus === 'SPOOLER_DELIVERED' ? 'SPOOLED' : 'SUBMITTED';
    const monitorCode = `UPM-${entryDate.replace(/-/g, '').slice(2)}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    db.prepare(
      `INSERT INTO universal_spooler_jobs (
        monitor_code, dedupe_key, agent_id, host_name, windows_job_id,
        printer_name, printer_role, origin_channel, linked_aviraj_job_code,
        source_app, document_title_sanitized, windows_user, submitted_at, entry_date,
        pages_per_copy, copies, total_pages, actual_sheets_used,
        paper_size, color_mode, duplex_mode, job_status, verification_level,
        classification_category, classification_reason, accounting_service_type,
        estimated_amount_paise, recorded_amount_paise, payment_mode,
        capture_source, status_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'UNPAID', ?, ?)`,
    ).run(
      monitorCode,
      dedupeKey,
      agentId,
      hostName,
      winJobId,
      printerName,
      printerRole,
      originChannel,
      linkedAvirajJobCode,
      sourceApp,
      sanitizedTitle,
      windowsUser,
      submittedAt,
      entryDate,
      pagesPerCopy,
      copies,
      totalPages,
      actualSheetsUsed,
      paperSize,
      colorMode,
      duplexMode,
      jobStatus,
      verificationLevel,
      classified.category,
      classified.reason,
      classified.serviceType,
      estimatedPaise,
      captureSource,
      statusMessage ||
        (jobStatus === 'SPOOLER_DELIVERED'
          ? 'Spooler delivered to printer port (not physical paper confirmation)'
          : 'Observed in Windows Print Spooler'),
    );

    const createdRow = db
      .prepare('SELECT * FROM universal_spooler_jobs WHERE dedupe_key = ?')
      .get(dedupeKey) as UniversalSpoolerJobRow;
    inserted++;
    records.push(createdRow);
  }

  return { inserted, updated, records };
}

/**
 * Admin update for an externally monitored print job (e.g., recording Cash/UPI collection or correcting category).
 */
export function updateUniversalSpoolerJob(params: {
  id: number;
  adminName: string;
  paymentMode?: 'CASH' | 'UPI_QR' | 'UNPAID' | 'INTERNAL_TEST';
  cashConfirmed?: boolean;
  upiVerified?: boolean;
  recordedAmountRupees?: number;
  classificationCategory?: UniversalPrintCategory;
  notes?: string;
}): UniversalSpoolerJobRow {
  const existing = db
    .prepare('SELECT * FROM universal_spooler_jobs WHERE id = ?')
    .get(params.id) as UniversalSpoolerJobRow | undefined;
  if (!existing) throw new Error('MONITORED_JOB_NOT_FOUND');

  const nextPayment =
    params.paymentMode !== undefined
      ? parseStrictPaymentMode(params.paymentMode, { allowInternalTest: true })
      : existing.payment_mode;
  const payVer =
    params.paymentMode !== undefined || params.cashConfirmed !== undefined || params.upiVerified !== undefined
      ? resolvePaymentVerification({
          paymentMode: nextPayment,
          cashConfirmed: params.cashConfirmed,
          upiVerified: params.upiVerified,
          actorAdmin: params.adminName,
        })
      : {
          status: existing.payment_verification_status || 'UNPAID',
          verifiedAt: existing.payment_verified_at || null,
          verifiedBy: existing.payment_verified_by || null,
          needsAdminReview: existing.needs_admin_review || 0,
          reviewReason: existing.review_reason || null,
        };

  const nextCategory =
    params.classificationCategory && ALL_UNIVERSAL_CATEGORIES.includes(params.classificationCategory)
      ? params.classificationCategory
      : existing.classification_category;
  const nextServiceType = UNIVERSAL_CATEGORY_META[nextCategory].serviceType;

  let nextRecordedPaise = existing.recorded_amount_paise;
  if (typeof params.recordedAmountRupees === 'number' && !Number.isNaN(params.recordedAmountRupees)) {
    nextRecordedPaise = Math.max(0, Math.round(params.recordedAmountRupees * 100));
  } else if ((nextPayment === 'CASH' || nextPayment === 'UPI_QR') && existing.recorded_amount_paise === 0) {
    nextRecordedPaise = existing.estimated_amount_paise;
  } else if (nextPayment === 'UNPAID' || nextPayment === 'INTERNAL_TEST') {
    nextRecordedPaise = 0;
  }

  const nextNotes =
    typeof params.notes === 'string' ? params.notes.trim().slice(0, 300) : existing.notes;

  db.prepare(
    `UPDATE universal_spooler_jobs
     SET payment_mode = ?,
         payment_verification_status = ?,
         payment_verified_at = ?,
         payment_verified_by = ?,
         needs_admin_review = ?,
         review_reason = ?,
         recorded_amount_paise = ?,
         classification_category = ?,
         accounting_service_type = ?,
         notes = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  ).run(
    nextPayment,
    payVer.status,
    payVer.verifiedAt,
    payVer.verifiedBy,
    payVer.needsAdminReview,
    payVer.reviewReason,
    nextRecordedPaise,
    nextCategory,
    nextServiceType,
    nextNotes,
    existing.id,
  );

  const updated = db
    .prepare('SELECT * FROM universal_spooler_jobs WHERE id = ?')
    .get(existing.id) as UniversalSpoolerJobRow;

  logAudit('ADMIN', params.adminName, 'UNIVERSAL_MONITOR_JOB_UPDATED', null, {
    monitor_code: existing.monitor_code,
    payment_mode: updated.payment_mode,
    payment_verification_status: updated.payment_verification_status,
    recorded_amount_paise: updated.recorded_amount_paise,
    classification_category: updated.classification_category,
  });

  return updated;
}
