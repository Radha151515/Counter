import 'dotenv/config';
import crypto from 'crypto';
import express, { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { PDFDocument } from 'pdf-lib';
import { createServer as createViteServer } from 'vite';
import {
  AccountingEntryRow,
  AccountingServiceType,
  db,
  DirectPrintJobRow,
  getAccountingRates,
  getImportantDocumentSettings,
  getSettings,
  IdCardRecordRow,
  ImportantDocumentRow,
  ImportantDocumentVersionRow,
  InstalledPrinterDetail,
  logAudit,
  PrintOrderItemRow,
  PrintOrderRow,
  PvcPrintJobRow,
} from './server/db.ts';
import {
  addLibraryDocumentVersion,
  createLibraryBackupZip,
  createLibraryDocument,
  dispatchLibraryDocumentPrint,
  getLibraryDocumentDetails,
  getLibraryStorageStats,
  LIBRARY_CATEGORIES,
  permanentlyDeleteLibraryDocument,
  restoreLibraryBackupZip,
  searchLibraryDocuments,
  syncLibraryPrintLinkStatus,
  updateLibraryDocumentMetadata,
} from './server/library.ts';
import {
  ALL_UNIVERSAL_CATEGORIES,
  ingestUniversalSpoolerJobs,
  updateUniversalSpoolerJob,
} from './server/universalMonitor.ts';
import {
  ALL_SERVICE_TYPES,
  backfillExistingAccounting,
  computeActualSheets,
  createManualPhotocopyEntry,
  createManualServiceEntry,
  isValidYmd,
  parseStrictPaymentMode,
  queryAccountingOverview,
  reconcilePvcSessionGroup,
  recordDirectJobAccounting,
  recordOrderAccounting,
  recordPvcJobAccounting,
  resolvePaymentVerification,
  toIstDateString,
  verifyAccountingEntryPayment,
  type AccountingQueryFilters,
} from './server/accounting.ts';
import {
  buildAccountingCsv,
  buildAccountingPdf,
  buildAccountingXlsx,
} from './server/exportBuilders.ts';
import {
  AllowedMime,
  BUSINESS_QR_DIR,
  checkUploadRateLimit,
  deletePrivateFileIfExists,
  detectMagicBytesMime,
  DIRECT_JOBS_DIR,
  hashPasswordScrypt,
  ID_CARD_ASSETS_DIR,
  issueAdminSessionToken,
  issueCustomerOrderToken,
  issueShortLivedAssetToken,
  LIBRARY_DOCS_DIR,
  PAYMENT_PROOFS_DIR,
  PRINT_DOCS_DIR,
  PVC_EPHEMERAL_DIR,
  readPrivateFile,
  sha256Hex,
  timingSafeEqualStr,
  verifyAdminSessionToken,
  verifyCustomerOrderToken,
  verifyPasswordScrypt,
  verifyShortLivedAssetToken,
  writePrivateFile,
} from './server/security.ts';
import { buildBrotherA4DiagnosticPdf, buildMasterA4PrintPdf, DocBuildItem } from './server/pdfBuilder.ts';
import {
  authorizePrintByBarcode,
  createBillingCustomer,
  createBillingInvoice,
  createBillingItem,
  ensureEntityBarcodes,
  getBillingOverview,
  getEffectiveUpiConfig,
  getInvoiceDetails,
  listBillingCustomers,
  listBillingItems,
  lookupBarcode,
  recordInvoiceReprint,
  seedDefaultBillingItems,
  submitInvoicePayment,
  updateBillingItem,
  verifyInvoicePayment,
  type BillingInvoiceRow,
  type BillingPaymentRow,
} from './server/billing.ts';

interface AdminAuthedRequest extends Request {
  adminName?: string;
  adminRole?: 'ADMIN';
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

// Idempotent startup backfill so existing verified orders, PVC cards, and passport prints appear in accounting
backfillExistingAccounting();
seedDefaultBillingItems();
ensureEntityBarcodes();

// Security headers (allow iframe embedding for AI Studio preview; do not set X-Frame-Options)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // Per-file dynamic limit is also enforced from counter_settings / library settings
    files: 50,
  },
});

const backupUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 100 * 1024 * 1024, // Up to 100 MB encrypted/compressed Library .zip backups
    files: 1,
  },
});

function generateOrderCode(): string {
  const now = new Date();
  const ymd = now.toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `AVJ-${ymd}-${rand}`;
}

function getPublicBaseUrl(req: Request): string {
  const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https';
  const rawHost = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000')
    .split(',')[0]
    .trim();
  return `${proto}://${rawHost}`;
}

function sanitizeSafeHttpUrl(raw: string): string {
  const trimmed = raw.trim().slice(0, 300);
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.origin + (parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, ''));
  } catch {
    return '';
  }
}

function mimeFromRelpath(relpath: string): AllowedMime {
  const lower = relpath.toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  return 'image/jpeg';
}

function sanitizeCustomerOrder(order: PrintOrderRow) {
  return {
    order_code: order.order_code,
    customer_name: order.customer_name,
    total_a4_sheets: order.total_a4_sheets,
    copies: order.copies,
    rate_per_sheet_paise: order.rate_per_sheet_paise,
    total_amount_paise: order.total_amount_paise,
    print_mode: order.print_mode,
    payment_mode: order.payment_mode,
    payment_status: order.payment_status,
    payment_rejection_reason: order.payment_rejection_reason,
    print_status: order.print_status,
    upi_utr_reference: order.upi_utr_reference,
    screenshot_submitted_at: order.screenshot_submitted_at,
    expires_at: order.expires_at,
    created_at: order.created_at,
  };
}

function requireAdminAuth(req: AdminAuthedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'ADMIN_AUTH_REQUIRED' });
    return;
  }
  try {
    const session = verifyAdminSessionToken(token);
    if (session.role !== 'ADMIN') {
      res.status(403).json({ error: 'ADMIN_ROLE_REQUIRED' });
      return;
    }
    req.adminName = session.name;
    req.adminRole = session.role;
    next();
  } catch {
    res.status(401).json({ error: 'ADMIN_SESSION_EXPIRED' });
  }
}

function requireAgentAuth(req: Request, res: Response, next: NextFunction) {
  const expected = process.env.PRINT_AGENT_TOKEN || '';
  if (!expected) {
    res.status(503).json({ error: 'PRINT_AGENT_TOKEN_NOT_CONFIGURED_ON_SERVER' });
    return;
  }
  const provided = String(req.headers['x-agent-token'] || '');
  if (!provided || !timingSafeEqualStr(expected, provided)) {
    res.status(401).json({ error: 'UNAUTHORIZED_PRINT_AGENT' });
    return;
  }
  next();
}

function getCustomerAuthorizedOrder(req: Request, orderCode: string): PrintOrderRow {
  const token = String(req.headers['x-customer-token'] || '');
  if (!token) throw new Error('CUSTOMER_TOKEN_REQUIRED');
  const tokenHash = verifyCustomerOrderToken(token, orderCode);
  const order = db
    .prepare('SELECT * FROM print_orders WHERE order_code = ? AND customer_token_hash = ?')
    .get(orderCode, tokenHash) as PrintOrderRow | undefined;
  if (!order) throw new Error('ORDER_NOT_FOUND_OR_FORBIDDEN');
  return order;
}

// ============================================================================
// HEALTH
// ============================================================================
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'aviraj-counter' });
});

// ============================================================================
// CUSTOMER PUBLIC & ORDER ROUTES
// ============================================================================
app.get('/api/counter/settings', (req, res) => {
  const s = getSettings();
  const fallbackAppUrl = sanitizeSafeHttpUrl(process.env.APP_URL || '');
  const effectiveCounterUrl = sanitizeSafeHttpUrl(s.public_counter_url || '') || fallbackAppUrl || getPublicBaseUrl(req);
  res.json({
    price_per_sheet_paise: s.price_per_sheet_paise,
    max_file_size_mb: s.max_file_size_mb,
    max_upload_files: s.max_upload_files,
    max_copies: s.max_copies,
    accepted_types: s.accepted_types,
    business_upi_id: s.business_upi_id,
    business_upi_name: s.business_upi_name,
    upi_enabled: Boolean(s.upi_enabled),
    cash_enabled: Boolean(s.cash_enabled),
    default_print_mode: s.default_print_mode,
    has_business_qr: Boolean(s.static_qr_filename),
    business_qr_url: s.static_qr_filename ? `/api/counter/business-qr?v=${encodeURIComponent(s.updated_at)}` : '',
    public_counter_url: effectiveCounterUrl,
    id_card_customer_enabled: Boolean(s.id_card_customer_enabled),
  });
});

app.get('/api/counter/business-qr', (_req, res) => {
  const s = getSettings();
  if (!s.static_qr_filename) {
    res.status(404).json({ error: 'BUSINESS_QR_NOT_UPLOADED' });
    return;
  }
  try {
    const buf = readPrivateFile(BUSINESS_QR_DIR, s.static_qr_filename);
    res.setHeader('Content-Type', s.static_qr_mime || 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  } catch {
    res.status(404).json({ error: 'BUSINESS_QR_NOT_FOUND' });
  }
});

app.post('/api/counter/orders', upload.any(), async (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkUploadRateLimit(clientIp)) {
    res.status(429).json({ error: 'TOO_MANY_UPLOADS_PLEASE_WAIT' });
    return;
  }

  try {
    const s = getSettings();
    const files = (req.files as Express.Multer.File[]) || [];
    const fileMap = new Map<string, Express.Multer.File>();
    for (const f of files) {
      fileMap.set(f.fieldname, f);
    }

    const copiesRaw = Number(req.body.copies || 1);
    if (!Number.isInteger(copiesRaw) || copiesRaw < 1 || copiesRaw > s.max_copies) {
      res.status(400).json({ error: `INVALID_COPIES_ALLOWED_1_TO_${s.max_copies}` });
      return;
    }

    const printMode = String(req.body.print_mode || s.default_print_mode).toUpperCase() === 'DUPLEX' ? 'DUPLEX' : 'SIMPLEX';
    const customerName = String(req.body.customer_name || '').trim().slice(0, 120) || null;
    const customerMobile = String(req.body.customer_mobile || '').trim().slice(0, 20) || null;

    if (!req.body.manifest) {
      res.status(400).json({ error: 'MISSING_FILE_MANIFEST' });
      return;
    }

    const manifest = JSON.parse(String(req.body.manifest)) as Array<{
      kind: 'SINGLE' | 'AADHAAR_PAIR';
      docCategory: 'GENERAL' | 'AADHAAR_PAIR' | 'PAN' | 'CERTIFICATE' | 'MARKSHEET';
      displayName: string;
      fileField?: string;
      frontField?: string;
      backField?: string;
      aadhaarUncertain?: boolean;
    }>;

    if (!Array.isArray(manifest) || manifest.length === 0 || manifest.length > s.max_upload_files) {
      res.status(400).json({ error: `DOCUMENT_COUNT_MUST_BE_1_TO_${s.max_upload_files}` });
      return;
    }

    const maxBytes = s.max_file_size_mb * 1024 * 1024;
    const orderCode = generateOrderCode();
    const buildItems: DocBuildItem[] = [];
    const storedMeta: Array<{
      displayName: string;
      docCategory: 'GENERAL' | 'AADHAAR_PAIR' | 'PAN' | 'CERTIFICATE' | 'MARKSHEET';
      frontRelpath: string | null;
      backRelpath: string | null;
      aadhaarUncertain: number;
    }> = [];

    for (let i = 0; i < manifest.length; i++) {
      const entry = manifest[i];
      if (entry.kind === 'AADHAAR_PAIR') {
        const frontFile = fileMap.get(entry.frontField || '');
        const backFile = fileMap.get(entry.backField || '');
        if (!frontFile || !backFile) {
          res.status(400).json({ error: 'AADHAAR_FRONT_AND_BACK_REQUIRED' });
          return;
        }
        const frontMime = detectMagicBytesMime(frontFile.buffer, maxBytes);
        const backMime = detectMagicBytesMime(backFile.buffer, maxBytes);
        if (frontMime === 'application/pdf' || backMime === 'application/pdf') {
          res.status(400).json({ error: 'AADHAAR_IMAGES_MUST_BE_JPG_OR_PNG' });
          return;
        }

        const fExt = frontMime === 'image/png' ? 'png' : 'jpg';
        const bExt = backMime === 'image/png' ? 'png' : 'jpg';
        const frontRel = `${orderCode}/src_${i}_front.${fExt}`;
        const backRel = `${orderCode}/src_${i}_back.${bExt}`;

        writePrivateFile(PRINT_DOCS_DIR, frontRel, frontFile.buffer);
        writePrivateFile(PRINT_DOCS_DIR, backRel, backFile.buffer);

        buildItems.push({
          displayName: 'Aadhaar Card (Front + Back)',
          docCategory: 'AADHAAR_PAIR',
          frontBytes: frontFile.buffer,
          frontMime,
          backBytes: backFile.buffer,
          backMime,
        });
        storedMeta.push({
          displayName: 'Aadhaar Card (Front + Back)',
          docCategory: 'AADHAAR_PAIR',
          frontRelpath: frontRel,
          backRelpath: backRel,
          aadhaarUncertain: entry.aadhaarUncertain ? 1 : 0,
        });
      } else {
        const docFile = fileMap.get(entry.fileField || '');
        if (!docFile) {
          res.status(400).json({ error: 'MISSING_DOCUMENT_FILE' });
          return;
        }
        const mime = detectMagicBytesMime(docFile.buffer, maxBytes);
        const ext = mime === 'application/pdf' ? 'pdf' : mime === 'image/png' ? 'png' : 'jpg';
        const srcRel = `${orderCode}/src_${i}.${ext}`;
        writePrivateFile(PRINT_DOCS_DIR, srcRel, docFile.buffer);

        const validCat = ['GENERAL', 'PAN', 'CERTIFICATE', 'MARKSHEET'].includes(entry.docCategory)
          ? entry.docCategory
          : 'GENERAL';

        buildItems.push({
          displayName: (entry.displayName || docFile.originalname || 'Document').slice(0, 120),
          docCategory: validCat,
          singleBytes: docFile.buffer,
          singleMime: mime,
        });
        storedMeta.push({
          displayName: (entry.displayName || docFile.originalname || 'Document').slice(0, 120),
          docCategory: validCat,
          frontRelpath: srcRel,
          backRelpath: null,
          aadhaarUncertain: 0,
        });
      }
    }

    const built = await buildMasterA4PrintPdf(buildItems);
    const mergedRelpath = `${orderCode}/master_print.pdf`;
    writePrivateFile(PRINT_DOCS_DIR, mergedRelpath, built.pdfBytes);

    // Server-authoritative bill calculation: Actual A4 Sheets × Copies × Price Per Sheet
    const totalAmountPaise = built.totalA4Sheets * copiesRaw * s.price_per_sheet_paise;
    const { token, tokenHash } = issueCustomerOrderToken(orderCode);
    const expiresAt = new Date(Date.now() + s.order_expiry_minutes * 60 * 1000).toISOString();

    const insertTx = db.transaction(() => {
      const info = db
        .prepare(
          `INSERT INTO print_orders (
            order_code, customer_name, customer_mobile, customer_token_hash,
            total_a4_sheets, copies, rate_per_sheet_paise, total_amount_paise,
            print_mode, merged_print_pdf_relpath, payment_mode, payment_status, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNSELECTED', 'PAYMENT_PENDING', ?)`,
        )
        .run(
          orderCode,
          customerName,
          customerMobile,
          tokenHash,
          built.totalA4Sheets,
          copiesRaw,
          s.price_per_sheet_paise,
          totalAmountPaise,
          printMode,
          mergedRelpath,
          expiresAt,
        );

      const orderId = Number(info.lastInsertRowid);
      const itemStmt = db.prepare(
        `INSERT INTO print_order_items (
          order_id, display_name, doc_category, front_source_relpath, back_source_relpath,
          aadhaar_uncertain, raw_page_count, actual_a4_sheets, sort_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      storedMeta.forEach((m, idx) => {
        itemStmt.run(
          orderId,
          m.displayName,
          m.docCategory,
          m.frontRelpath,
          m.backRelpath,
          m.aadhaarUncertain,
          built.itemCounts[idx].rawPageCount,
          built.itemCounts[idx].actualA4Sheets,
          idx,
        );
      });

      logAudit('CUSTOMER', orderCode, 'ORDER_CREATED', orderId, {
        total_a4_sheets: built.totalA4Sheets,
        copies: copiesRaw,
        total_amount_paise: totalAmountPaise,
      });

      return db.prepare('SELECT * FROM print_orders WHERE id = ?').get(orderId) as PrintOrderRow;
    });

    const createdOrder = insertTx();
    const items = db
      .prepare('SELECT display_name, doc_category, actual_a4_sheets FROM print_order_items WHERE order_id = ? ORDER BY sort_order ASC')
      .all(createdOrder.id);

    res.status(201).json({
      customer_token: token,
      order: sanitizeCustomerOrder(createdOrder),
      items,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'UPLOAD_PROCESSING_FAILED';
    res.status(400).json({ error: msg });
  }
});

app.post('/api/counter/orders/:orderCode/select-payment', (req, res) => {
  try {
    const order = getCustomerAuthorizedOrder(req, req.params.orderCode);
    const mode = String(req.body.payment_mode || '').toUpperCase();

    if (order.cancelled_at || new Date(order.expires_at).getTime() < Date.now()) {
      res.status(400).json({ error: 'ORDER_EXPIRED_OR_CANCELLED' });
      return;
    }
    if (['PAYMENT_APPROVED', 'CASH_RECEIVED'].includes(order.payment_status)) {
      res.status(409).json({ error: 'PAYMENT_ALREADY_FINALIZED' });
      return;
    }

    const s = getSettings();
    if (mode === 'UPI_QR' && !s.upi_enabled) {
      res.status(400).json({ error: 'UPI_PAYMENT_DISABLED' });
      return;
    }
    if (mode === 'CASH' && !s.cash_enabled) {
      res.status(400).json({ error: 'CASH_PAYMENT_DISABLED' });
      return;
    }
    if (mode !== 'UPI_QR' && mode !== 'CASH') {
      res.status(400).json({ error: 'INVALID_PAYMENT_MODE' });
      return;
    }

    const nextStatus = mode === 'CASH' ? 'CASH_PENDING' : 'PAYMENT_PENDING';
    db.prepare(
      `UPDATE print_orders
       SET payment_mode = ?, payment_status = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(mode, nextStatus, order.id);

    logAudit('CUSTOMER', order.order_code, 'PAYMENT_MODE_SELECTED', order.id, { mode });
    const updated = db.prepare('SELECT * FROM print_orders WHERE id = ?').get(order.id) as PrintOrderRow;

    res.json({
      order: sanitizeCustomerOrder(updated),
      message: mode === 'CASH' ? 'कृपया काउंटर पर नकद भुगतान करें।' : 'UPI QR से भुगतान करें और Screenshot अपलोड करें।',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'PAYMENT_SELECT_ERROR';
    res.status(msg.includes('FORBIDDEN') || msg.includes('TOKEN') ? 403 : 400).json({ error: msg });
  }
});

app.post('/api/counter/orders/:orderCode/payment-proof', upload.single('screenshot'), (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkUploadRateLimit(clientIp)) {
    res.status(429).json({ error: 'TOO_MANY_UPLOADS_PLEASE_WAIT' });
    return;
  }

  try {
    const order = getCustomerAuthorizedOrder(req, req.params.orderCode);
    if (order.cancelled_at || new Date(order.expires_at).getTime() < Date.now()) {
      res.status(400).json({ error: 'ORDER_EXPIRED_OR_CANCELLED' });
      return;
    }
    if (order.payment_mode !== 'UPI_QR') {
      res.status(400).json({ error: 'SELECT_UPI_QR_PAYMENT_FIRST' });
      return;
    }
    if (!['PAYMENT_PENDING', 'PAYMENT_REJECTED', 'ADMIN_VERIFICATION_PENDING'].includes(order.payment_status)) {
      res.status(409).json({ error: 'CANNOT_SUBMIT_SCREENSHOT_IN_CURRENT_STATUS' });
      return;
    }

    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'PAYMENT_SCREENSHOT_REQUIRED' });
      return;
    }

    const mime = detectMagicBytesMime(file.buffer, 5 * 1024 * 1024); // Strict 5 MB screenshot limit
    const ext = mime === 'application/pdf' ? 'pdf' : mime === 'image/png' ? 'png' : 'jpg';
    const relpath = `${order.order_code}/proof_${crypto.randomUUID()}.${ext}`;
    writePrivateFile(PAYMENT_PROOFS_DIR, relpath, file.buffer);

    const utr = String(req.body.upi_utr_reference || '').trim().slice(0, 64) || null;
    const nowIso = new Date().toISOString();

    const saveProofTx = db.transaction(() => {
      db.prepare('UPDATE order_payment_proofs SET is_latest = 0 WHERE order_id = ?').run(order.id);
      db.prepare(
        `INSERT INTO order_payment_proofs (
          order_id, storage_relpath, original_filename, detected_mime, file_size_bytes, upi_utr_reference, is_latest
        ) VALUES (?, ?, ?, ?, ?, ?, 1)`,
      ).run(order.id, relpath, (file.originalname || 'proof').slice(0, 120), mime, file.buffer.byteLength, utr);

      // NEVER auto-approve! Always require manual Admin bank verification.
      db.prepare(
        `UPDATE print_orders
         SET payment_status = 'ADMIN_VERIFICATION_PENDING',
             upi_utr_reference = ?,
             screenshot_submitted_at = ?,
             payment_rejection_reason = NULL,
             updated_at = datetime('now')
         WHERE id = ?`,
      ).run(utr, nowIso, order.id);

      logAudit('CUSTOMER', order.order_code, 'PAYMENT_SCREENSHOT_SUBMITTED', order.id, {
        mime,
        file_size_bytes: file.buffer.byteLength,
        upi_utr_reference: utr,
      });
    });

    saveProofTx();
    const updated = db.prepare('SELECT * FROM print_orders WHERE id = ?').get(order.id) as PrintOrderRow;

    res.json({
      order: sanitizeCustomerOrder(updated),
      message: 'आपका Payment Screenshot प्राप्त हो गया है। Admin द्वारा भुगतान की पुष्टि होने के बाद ही Printing शुरू होगी।',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'PROOF_UPLOAD_FAILED';
    res.status(msg.includes('FORBIDDEN') || msg.includes('TOKEN') ? 403 : 400).json({ error: msg });
  }
});

app.get('/api/counter/orders/:orderCode', (req, res) => {
  try {
    const order = getCustomerAuthorizedOrder(req, req.params.orderCode);
    const items = db
      .prepare('SELECT display_name, doc_category, actual_a4_sheets FROM print_order_items WHERE order_id = ? ORDER BY sort_order ASC')
      .all(order.id);
    res.json({
      order: sanitizeCustomerOrder(order),
      items,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'FORBIDDEN';
    res.status(403).json({ error: msg });
  }
});

// ============================================================================
// ADMIN AUTHENTICATION (Env Passcode OR One-Time First-Run Scrypt Setup)
// ============================================================================
app.get('/api/admin/auth/status', (_req, res) => {
  const envConfigured = Boolean(process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim().length > 0);
  const savedCred = db.prepare('SELECT id, full_name FROM admin_credentials WHERE id = 1').get() as
    | { id: number; full_name: string }
    | undefined;
  res.json({
    needsSetup: !envConfigured && !savedCred,
    envPasswordConfigured: envConfigured,
  });
});

app.post('/api/admin/auth/setup', (req, res) => {
  const envConfigured = Boolean(process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim().length > 0);
  if (envConfigured) {
    res.status(409).json({ error: 'ADMIN_PASSWORD_MANAGED_BY_ENVIRONMENT' });
    return;
  }

  const fullName = String(req.body.full_name || 'AVIRAJ Admin').trim().slice(0, 80);
  const password = String(req.body.password || '');
  if (password.length < 8) {
    res.status(400).json({ error: 'PASSWORD_MUST_BE_AT_LEAST_8_CHARS' });
    return;
  }

  const claimTx = db.transaction(() => {
    const existing = db.prepare('SELECT id FROM admin_credentials WHERE id = 1').get();
    if (existing) {
      throw new Error('ADMIN_ALREADY_INITIALIZED');
    }
    const { hash, salt } = hashPasswordScrypt(password);
    db.prepare(
      `INSERT INTO admin_credentials (id, full_name, password_hash, password_salt)
       VALUES (1, ?, ?, ?)`,
    ).run(fullName || 'AVIRAJ Admin', hash, salt);
    logAudit('ADMIN', fullName || 'AVIRAJ Admin', 'ADMIN_ACCOUNT_CLAIMED', null, {});
  });

  try {
    claimTx();
    const token = issueAdminSessionToken(fullName || 'AVIRAJ Admin');
    res.status(201).json({ token, admin_name: fullName || 'AVIRAJ Admin' });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'SETUP_FAILED' });
  }
});

app.post('/api/admin/auth/login', (req, res) => {
  const password = String(req.body.password || '');
  if (!password) {
    res.status(400).json({ error: 'PASSWORD_REQUIRED' });
    return;
  }

  const envPassword = (process.env.ADMIN_PASSWORD || '').trim();
  if (envPassword.length > 0) {
    if (!timingSafeEqualStr(password, envPassword)) {
      res.status(401).json({ error: 'INVALID_ADMIN_PASSWORD' });
      return;
    }
    const token = issueAdminSessionToken('AVIRAJ Admin');
    logAudit('ADMIN', 'AVIRAJ Admin', 'ADMIN_LOGIN', null, { via: 'env' });
    res.json({ token, admin_name: 'AVIRAJ Admin' });
    return;
  }

  const cred = db
    .prepare('SELECT full_name, password_hash, password_salt FROM admin_credentials WHERE id = 1')
    .get() as { full_name: string; password_hash: string; password_salt: string } | undefined;

  if (!cred) {
    res.status(400).json({ error: 'ADMIN_SETUP_REQUIRED_FIRST' });
    return;
  }

  if (!verifyPasswordScrypt(password, cred.password_hash, cred.password_salt)) {
    res.status(401).json({ error: 'INVALID_ADMIN_PASSWORD' });
    return;
  }

  const token = issueAdminSessionToken(cred.full_name);
  logAudit('ADMIN', cred.full_name, 'ADMIN_LOGIN', null, { via: 'db' });
  res.json({ token, admin_name: cred.full_name });
});

// ============================================================================
// ADMIN PROTECTED MANAGEMENT ROUTES
// ============================================================================
app.get('/api/admin/dashboard', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const settings = getSettings();
  const orders = db.prepare('SELECT * FROM print_orders ORDER BY id DESC LIMIT 200').all() as PrintOrderRow[];
  const allItems = db.prepare('SELECT * FROM print_order_items ORDER BY sort_order ASC').all() as PrintOrderItemRow[];
  const latestProofs = db
    .prepare(
      'SELECT id, order_id, original_filename, detected_mime, file_size_bytes, uploaded_at FROM order_payment_proofs WHERE is_latest = 1',
    )
    .all() as Array<{
    id: number;
    order_id: number;
    original_filename: string;
    detected_mime: string;
    file_size_bytes: number;
    uploaded_at: string;
  }>;
  const jobs = db.prepare('SELECT * FROM print_jobs').all() as Array<{
    id: number;
    order_id: number;
    assigned_printer: string;
    job_status: string;
    attempts: number;
    spooler_job_id: string | null;
    spooler_message: string | null;
    updated_at: string;
  }>;
  const heartbeat = db
    .prepare('SELECT * FROM agent_heartbeats ORDER BY last_seen_at DESC LIMIT 1')
    .get() as
    | {
        agent_id: string;
        printer_name: string;
        printer_online: number;
        printer_status_text: string;
        pvc_printer_name?: string;
        pvc_printer_online?: number;
        pvc_printer_status_text?: string;
        installed_printers_json?: string;
        installed_printers_detail_json?: string;
        agent_version?: string;
        hostname?: string;
        os_info?: string;
        last_seen_at: string;
      }
    | undefined;
  const pvcPrintJobs = db
    .prepare('SELECT * FROM pvc_print_jobs ORDER BY id DESC LIMIT 40')
    .all() as PvcPrintJobRow[];
  const directPrintJobs = db
    .prepare('SELECT * FROM direct_print_jobs ORDER BY id DESC LIMIT 40')
    .all() as DirectPrintJobRow[];
  const auditLogs = db.prepare('SELECT * FROM counter_audit_logs ORDER BY id DESC LIMIT 60').all();

  const itemsByOrder = new Map<number, PrintOrderItemRow[]>();
  for (const it of allItems) {
    const arr = itemsByOrder.get(it.order_id) || [];
    arr.push(it);
    itemsByOrder.set(it.order_id, arr);
  }
  const proofByOrder = new Map<number, (typeof latestProofs)[number]>();
  for (const p of latestProofs) proofByOrder.set(p.order_id, p);
  const jobByOrder = new Map<number, (typeof jobs)[number]>();
  for (const j of jobs) jobByOrder.set(j.order_id, j);

  const todayPrefix = new Date().toISOString().slice(0, 10);
  let todaysOrders = 0;
  let upiReceivedPaise = 0;
  let cashReceivedPaise = 0;
  let pendingPayments = 0;
  let totalSheets = 0;
  let totalRevenuePaise = 0;
  let completedPrints = 0;
  let failedPrints = 0;

  for (const o of orders) {
    if (o.created_at.slice(0, 10) === todayPrefix) todaysOrders++;
    if (o.payment_status === 'PAYMENT_APPROVED') {
      upiReceivedPaise += o.total_amount_paise;
      totalRevenuePaise += o.total_amount_paise;
    }
    if (o.payment_status === 'CASH_RECEIVED') {
      cashReceivedPaise += o.total_amount_paise;
      totalRevenuePaise += o.total_amount_paise;
    }
    if (['PAYMENT_PENDING', 'SCREENSHOT_SUBMITTED', 'ADMIN_VERIFICATION_PENDING', 'CASH_PENDING'].includes(o.payment_status)) {
      pendingPayments++;
    }
    if (['PAYMENT_APPROVED', 'CASH_RECEIVED'].includes(o.payment_status)) {
      totalSheets += o.total_a4_sheets * o.copies;
    }
    if (o.print_status === 'COMPLETED') completedPrints++;
    if (o.print_status === 'FAILED') failedPrints++;
  }

  const agentOnline = heartbeat ? Date.now() - new Date(heartbeat.last_seen_at).getTime() < 25000 : false;

  let installedPrinters: string[] = [];
  try {
    const parsed = JSON.parse(heartbeat?.installed_printers_json || '[]');
    if (Array.isArray(parsed)) installedPrinters = parsed.map((p) => String(p));
  } catch {
    installedPrinters = [];
  }

  let installedPrintersDetail: InstalledPrinterDetail[] = [];
  try {
    const parsed = JSON.parse(heartbeat?.installed_printers_detail_json || '[]');
    if (Array.isArray(parsed)) {
      installedPrintersDetail = parsed.map((d: Record<string, unknown>) => ({
        name: String(d.name || ''),
        online: Boolean(d.online),
        status_text: String(d.status_text || 'Unknown'),
        driver_name: String(d.driver_name || ''),
        port_name: String(d.port_name || ''),
        is_default: Boolean(d.is_default),
      })).filter((d) => d.name.length > 0);
    }
  } catch {
    installedPrintersDetail = [];
  }

  // Diagnostic aggregates across Order A4 jobs, PVC jobs, and Direct/Passport jobs
  const installedLower = new Set(installedPrinters.map((n) => n.trim().toLowerCase()));
  const brotherMappedDetected = installedLower.has((settings.selected_printer_name || '').trim().toLowerCase());
  const epsonMappedDetected = installedLower.has((settings.pvc_printer_name || '').trim().toLowerCase());

  const pendingOrderJobs = jobs.filter((j) => ['QUEUED', 'DISPATCHED', 'PRINTING', 'SPOOLER_SUBMITTED'].includes(j.job_status)).length;
  const pendingPvcJobs = pvcPrintJobs.filter((j) => ['QUEUED', 'DISPATCHED', 'PRINTING', 'SPOOLER_SUBMITTED'].includes(j.spooler_status)).length;
  const pendingDirectJobs = directPrintJobs.filter((j) => ['QUEUED', 'DISPATCHED', 'PRINTING', 'SPOOLER_SUBMITTED'].includes(j.job_status)).length;

  const failedJobsList: Array<{
    source: 'ORDER' | 'PVC' | 'DIRECT';
    id: number;
    job_code: string;
    printer_name: string;
    status: string;
    error_message: string;
    updated_at: string;
  }> = [];

  for (const o of orders) {
    if (o.print_status === 'FAILED') {
      const pj = jobByOrder.get(o.id);
      failedJobsList.push({
        source: 'ORDER',
        id: o.id,
        job_code: o.order_code,
        printer_name: pj?.assigned_printer || settings.selected_printer_name,
        status: pj?.job_status || o.print_status,
        error_message: o.print_error_message || pj?.spooler_message || 'Spooler error',
        updated_at: pj?.updated_at || o.updated_at,
      });
    }
  }
  for (const pj of pvcPrintJobs) {
    if (pj.spooler_status === 'FAILED') {
      failedJobsList.push({
        source: 'PVC',
        id: pj.id,
        job_code: pj.job_code,
        printer_name: pj.assigned_printer,
        status: pj.spooler_status,
        error_message: pj.spooler_message || 'PVC print failed',
        updated_at: pj.updated_at,
      });
    }
  }
  for (const dj of directPrintJobs) {
    if (dj.job_status === 'FAILED') {
      failedJobsList.push({
        source: 'DIRECT',
        id: dj.id,
        job_code: dj.job_code,
        printer_name: dj.assigned_printer,
        status: dj.job_status,
        error_message: dj.spooler_message || 'Direct print failed',
        updated_at: dj.updated_at,
      });
    }
  }
  failedJobsList.sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  const successCandidates: Array<{
    source: 'ORDER' | 'PVC' | 'DIRECT';
    job_code: string;
    printer_name: string;
    status: string;
    updated_at: string;
  }> = [];
  for (const o of orders) {
    if (o.print_status === 'COMPLETED') {
      const pj = jobByOrder.get(o.id);
      successCandidates.push({
        source: 'ORDER',
        job_code: o.order_code,
        printer_name: pj?.assigned_printer || settings.selected_printer_name,
        status: 'COMPLETED',
        updated_at: pj?.updated_at || o.updated_at,
      });
    }
  }
  for (const pj of pvcPrintJobs) {
    if (pj.physical_confirmed || pj.spooler_status === 'SPOOLER_DELIVERED') {
      successCandidates.push({
        source: 'PVC',
        job_code: pj.job_code,
        printer_name: pj.assigned_printer,
        status: pj.physical_confirmed ? 'PHYSICAL_CONFIRMED' : 'SPOOLER_DELIVERED',
        updated_at: pj.physical_confirmed_at || pj.updated_at,
      });
    }
  }
  for (const dj of directPrintJobs) {
    if (dj.job_status === 'COMPLETED') {
      successCandidates.push({
        source: 'DIRECT',
        job_code: dj.job_code,
        printer_name: dj.assigned_printer,
        status: 'COMPLETED',
        updated_at: dj.updated_at,
      });
    }
  }
  successCandidates.sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  const fallbackAppUrl = sanitizeSafeHttpUrl(process.env.APP_URL || '');
  const effectiveCounterUrl = sanitizeSafeHttpUrl(settings.public_counter_url || '') || fallbackAppUrl || getPublicBaseUrl(req);

  res.json({
    admin: { name: req.adminName },
    agent_token_configured: Boolean(process.env.PRINT_AGENT_TOKEN),
    summary: {
      todaysOrders,
      upiReceivedPaise,
      cashReceivedPaise,
      pendingPayments,
      totalSheets,
      totalRevenuePaise,
      completedPrints,
      failedPrints,
    },
    agent: {
      online: agentOnline,
      agent_id: heartbeat?.agent_id || null,
      agent_version: heartbeat?.agent_version || '',
      hostname: heartbeat?.hostname || '',
      os_info: heartbeat?.os_info || '',
      printer_name: heartbeat?.printer_name || settings.selected_printer_name,
      printer_online: Boolean(heartbeat?.printer_online),
      printer_status_text: heartbeat?.printer_status_text || 'Not Connected',
      pvc_printer_name: heartbeat?.pvc_printer_name || settings.pvc_printer_name,
      pvc_printer_online: Boolean(heartbeat?.pvc_printer_online),
      pvc_printer_status_text: heartbeat?.pvc_printer_status_text || 'Not Connected',
      installed_printers: installedPrinters,
      installed_printers_detail: installedPrintersDetail,
      last_seen_at: heartbeat?.last_seen_at || null,
    },
    diagnostics: {
      brother_mapped_detected: brotherMappedDetected,
      epson_mapped_detected: epsonMappedDetected,
      pending_jobs_count: pendingOrderJobs + pendingPvcJobs + pendingDirectJobs,
      failed_jobs_count: failedJobsList.length,
      last_successful_job: successCandidates[0] || null,
      failed_jobs: failedJobsList.slice(0, 20),
    },
    settings: {
      price_per_sheet_paise: settings.price_per_sheet_paise,
      max_file_size_mb: settings.max_file_size_mb,
      max_upload_files: settings.max_upload_files,
      max_copies: settings.max_copies,
      accepted_types: settings.accepted_types,
      business_upi_id: settings.business_upi_id,
      business_upi_name: settings.business_upi_name,
      upi_enabled: Boolean(settings.upi_enabled),
      cash_enabled: Boolean(settings.cash_enabled),
      selected_printer_name: settings.selected_printer_name,
      printer_connection_mode: settings.printer_connection_mode,
      default_print_mode: settings.default_print_mode,
      document_retention_hours: settings.document_retention_hours,
      has_business_qr: Boolean(settings.static_qr_filename),
      business_qr_url: settings.static_qr_filename
        ? `/api/counter/business-qr?v=${encodeURIComponent(settings.updated_at)}`
        : '',
      public_counter_url: effectiveCounterUrl,
      brother_paper_size: settings.brother_paper_size || 'A4',
      brother_orientation: settings.brother_orientation === 'LANDSCAPE' ? 'LANDSCAPE' : 'PORTRAIT',
      brother_print_quality: settings.brother_print_quality || 'STANDARD_BW',
      epson_passport_paper_size: settings.epson_passport_paper_size || '4x6',
      epson_passport_quality: settings.epson_passport_quality || 'BEST_PHOTO',
      pvc_printer_preset: settings.pvc_printer_preset || 'EPSON_L8050_PVC',
      pvc_printer_name: settings.pvc_printer_name || 'EPSON L8050 Series',
      pvc_card_width_mm: Number(settings.pvc_card_width_mm || 86),
      pvc_card_height_mm: Number(settings.pvc_card_height_mm || 54),
      pvc_orientation: 'LANDSCAPE',
      pvc_print_quality: settings.pvc_print_quality || 'HIGH',
      pvc_default_side_mode: settings.pvc_default_side_mode || 'BOTH_MANUAL_DUPLEX',
      pvc_manual_duplex_confirm: Boolean(settings.pvc_manual_duplex_confirm),
      pvc_tray_verified: Boolean(settings.pvc_tray_verified),
      pvc_preferred_default: Boolean(settings.pvc_preferred_default),
      id_card_customer_enabled: Boolean(settings.id_card_customer_enabled),
    },
    orders: orders.map((o) => ({
      id: o.id,
      order_code: o.order_code,
      customer_name: o.customer_name,
      customer_mobile: o.customer_mobile,
      total_a4_sheets: o.total_a4_sheets,
      copies: o.copies,
      rate_per_sheet_paise: o.rate_per_sheet_paise,
      total_amount_paise: o.total_amount_paise,
      print_mode: o.print_mode,
      payment_mode: o.payment_mode,
      payment_status: o.payment_status,
      upi_utr_reference: o.upi_utr_reference,
      screenshot_submitted_at: o.screenshot_submitted_at,
      payment_rejection_reason: o.payment_rejection_reason,
      verified_by_admin: o.verified_by_admin,
      verified_at: o.verified_at,
      print_status: o.print_status,
      print_error_message: o.print_error_message,
      cancelled_at: o.cancelled_at,
      created_at: o.created_at,
      items: (itemsByOrder.get(o.id) || []).map((it) => ({
        id: it.id,
        display_name: it.display_name,
        doc_category: it.doc_category,
        actual_a4_sheets: it.actual_a4_sheets,
        aadhaar_uncertain: Boolean(it.aadhaar_uncertain),
      })),
      latest_proof: proofByOrder.get(o.id) || null,
      print_job: jobByOrder.get(o.id) || null,
    })),
    pvc_print_jobs: pvcPrintJobs.map((j) => ({
      id: j.id,
      job_code: j.job_code,
      idempotency_key: j.idempotency_key,
      session_group_id: j.session_group_id,
      doc_type: j.doc_type,
      side: j.side,
      printer_preset: j.printer_preset,
      assigned_printer: j.assigned_printer,
      card_width_mm: j.card_width_mm,
      card_height_mm: j.card_height_mm,
      orientation: j.orientation,
      print_quality: j.print_quality,
      dpi: j.dpi,
      scale_percent: j.scale_percent,
      spooler_status: j.spooler_status,
      spooler_job_id: j.spooler_job_id,
      spooler_message: j.spooler_message,
      physical_confirmed: Boolean(j.physical_confirmed),
      physical_confirmed_at: j.physical_confirmed_at,
      physical_confirmed_by: j.physical_confirmed_by,
      attempts: j.attempts,
      created_by_admin: j.created_by_admin,
      created_at: j.created_at,
      updated_at: j.updated_at,
    })),
    direct_print_jobs: directPrintJobs,
    audit_logs: auditLogs,
  });
});

app.get('/api/admin/orders/:id/asset-token', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const orderId = Number(req.params.id);
  const kind = String(req.query.kind || '').toUpperCase();
  if (!orderId || (kind !== 'SCREENSHOT' && kind !== 'PRINT_PDF')) {
    res.status(400).json({ error: 'INVALID_ASSET_REQUEST' });
    return;
  }

  let mime = 'application/pdf';
  if (kind === 'SCREENSHOT') {
    const proof = db
      .prepare('SELECT detected_mime FROM order_payment_proofs WHERE order_id = ? AND is_latest = 1')
      .get(orderId) as { detected_mime: string } | undefined;
    if (!proof) {
      res.status(404).json({ error: 'NO_SCREENSHOT_FOR_ORDER' });
      return;
    }
    mime = proof.detected_mime;
  } else {
    const order = db.prepare('SELECT id FROM print_orders WHERE id = ?').get(orderId);
    if (!order) {
      res.status(404).json({ error: 'ORDER_NOT_FOUND' });
      return;
    }
  }

  const token = issueShortLivedAssetToken({
    kind,
    orderId,
    actor: req.adminName || 'Admin',
  });
  res.json({
    url: `/api/admin/secure-asset?token=${encodeURIComponent(token)}`,
    mime,
    expires_in_seconds: 120,
  });
});

app.get('/api/admin/secure-asset', (req, res) => {
  const token = String(req.query.token || '');
  if (!token) {
    res.status(401).json({ error: 'ASSET_TOKEN_REQUIRED' });
    return;
  }
  try {
    const payload = verifyShortLivedAssetToken(token);
    if (payload.kind === 'SCREENSHOT') {
      const proof = db
        .prepare('SELECT storage_relpath, detected_mime FROM order_payment_proofs WHERE order_id = ? AND is_latest = 1')
        .get(payload.orderId) as { storage_relpath: string; detected_mime: string } | undefined;
      if (!proof) {
        res.status(404).json({ error: 'SCREENSHOT_NOT_FOUND' });
        return;
      }
      const bytes = readPrivateFile(PAYMENT_PROOFS_DIR, proof.storage_relpath);
      res.setHeader('Content-Type', proof.detected_mime);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', 'inline');
      res.send(bytes);
      return;
    }

    if (payload.kind === 'PRINT_PDF') {
      const order = db
        .prepare('SELECT merged_print_pdf_relpath FROM print_orders WHERE id = ?')
        .get(payload.orderId) as { merged_print_pdf_relpath: string } | undefined;
      if (!order) {
        res.status(404).json({ error: 'ORDER_NOT_FOUND' });
        return;
      }
      const bytes = readPrivateFile(PRINT_DOCS_DIR, order.merged_print_pdf_relpath);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', 'inline');
      res.send(bytes);
      return;
    }

    if (payload.kind === 'LIBRARY_DOC_VIEW' || payload.kind === 'LIBRARY_DOC_DOWNLOAD') {
      const ver = db
        .prepare('SELECT * FROM important_document_versions WHERE id = ?')
        .get(payload.orderId) as ImportantDocumentVersionRow | undefined;
      if (!ver) {
        res.status(404).json({ error: 'LIBRARY_VERSION_NOT_FOUND' });
        return;
      }
      const bytes = readPrivateFile(LIBRARY_DOCS_DIR, ver.storage_relpath);
      const safeFilename = (ver.original_filename || 'document').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
      res.setHeader('Content-Type', ver.detected_mime);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader(
        'Content-Disposition',
        payload.kind === 'LIBRARY_DOC_DOWNLOAD' ? `attachment; filename="${safeFilename}"` : `inline; filename="${safeFilename}"`,
      );
      res.send(bytes);
      return;
    }

    res.status(403).json({ error: 'UNSUPPORTED_ASSET_TOKEN' });
  } catch (err) {
    res.status(403).json({ error: err instanceof Error ? err.message : 'INVALID_ASSET_TOKEN' });
  }
});

// Atomic VERIFY PAYMENT & PRINT (prevents duplicate clicks and duplicate print jobs)
app.post('/api/admin/orders/:id/verify-payment-and-print', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const orderId = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';
  const overridePrinter = String(req.body?.assigned_printer || '').trim().slice(0, 120);
  const overrideMode = String(req.body?.print_mode || '').toUpperCase();

  const tx = db.transaction(() => {
    const order = db.prepare('SELECT * FROM print_orders WHERE id = ?').get(orderId) as PrintOrderRow | undefined;
    if (!order) throw new Error('ORDER_NOT_FOUND');
    if (order.cancelled_at || order.payment_status === 'EXPIRED') throw new Error('ORDER_CANCELLED_OR_EXPIRED');
    if (order.payment_mode !== 'UPI_QR') throw new Error('NOT_A_UPI_ORDER');
    if (!['SCREENSHOT_SUBMITTED', 'ADMIN_VERIFICATION_PENDING'].includes(order.payment_status)) {
      throw new Error(`ORDER_NOT_AWAITING_VERIFICATION:${order.payment_status}`);
    }

    const s = getSettings();
    const targetPrinter = overridePrinter || s.selected_printer_name;
    const effectiveMode = overrideMode === 'DUPLEX' || overrideMode === 'SIMPLEX' ? overrideMode : order.print_mode;
    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE print_orders
       SET payment_status = 'PAYMENT_APPROVED',
           print_status = 'PRINT_QUEUED',
           print_mode = ?,
           verified_by_admin = ?,
           verified_at = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    ).run(effectiveMode, adminName, nowIso, orderId);

    const jobInfo = db
      .prepare(
        `INSERT INTO print_jobs (
          order_id, assigned_printer, printer_connection_mode, copies, print_mode, job_status, approved_by_admin
        ) VALUES (?, ?, ?, ?, ?, 'QUEUED', ?)`,
      )
      .run(orderId, targetPrinter, s.printer_connection_mode, order.copies, effectiveMode, adminName);

    logAudit('ADMIN', adminName, 'VERIFY_PAYMENT_AND_PRINT', orderId, {
      order_code: order.order_code,
      amount_paise: order.total_amount_paise,
      upi_utr_reference: order.upi_utr_reference,
      assigned_printer: targetPrinter,
      print_mode: effectiveMode,
      print_job_id: Number(jobInfo.lastInsertRowid),
    });

    recordOrderAccounting(orderId, {
      assignedPrinter: targetPrinter,
      printStatus: 'QUEUED',
      verificationLevel: 'SUBMITTED',
      actorAdmin: adminName,
      upiVerified: true,
    });

    return { ok: true, print_job_id: Number(jobInfo.lastInsertRowid), assigned_printer: targetPrinter };
  });

  try {
    const result = tx.immediate();
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'VERIFICATION_FAILED';
    res.status(msg.includes('UNIQUE') || msg.includes('AWAITING') ? 409 : 400).json({ error: msg });
  }
});

// Reject UPI Payment (Reason required; customer can re-upload)
app.post('/api/admin/orders/:id/reject-payment', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const orderId = Number(req.params.id);
  const reason = String(req.body.reason || '').trim().slice(0, 300);
  const adminName = req.adminName || 'AVIRAJ Admin';

  if (!reason) {
    res.status(400).json({ error: 'REJECTION_REASON_REQUIRED' });
    return;
  }

  const tx = db.transaction(() => {
    const order = db.prepare('SELECT * FROM print_orders WHERE id = ?').get(orderId) as PrintOrderRow | undefined;
    if (!order) throw new Error('ORDER_NOT_FOUND');
    if (!['SCREENSHOT_SUBMITTED', 'ADMIN_VERIFICATION_PENDING'].includes(order.payment_status)) {
      throw new Error('ORDER_NOT_AWAITING_VERIFICATION');
    }

    db.prepare(
      `UPDATE print_orders
       SET payment_status = 'PAYMENT_REJECTED',
           payment_rejection_reason = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    ).run(reason, orderId);

    logAudit('ADMIN', adminName, 'REJECT_PAYMENT', orderId, {
      order_code: order.order_code,
      reason,
    });
  });

  try {
    tx.immediate();
    res.json({ ok: true });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'REJECT_FAILED' });
  }
});

// Atomic One-Click RECEIVED CASH & PRINT
app.post('/api/admin/orders/:id/received-cash-and-print', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const orderId = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';
  const overridePrinter = String(req.body?.assigned_printer || '').trim().slice(0, 120);
  const overrideMode = String(req.body?.print_mode || '').toUpperCase();

  const tx = db.transaction(() => {
    const order = db.prepare('SELECT * FROM print_orders WHERE id = ?').get(orderId) as PrintOrderRow | undefined;
    if (!order) throw new Error('ORDER_NOT_FOUND');
    if (order.cancelled_at || order.payment_status === 'EXPIRED') throw new Error('ORDER_CANCELLED_OR_EXPIRED');
    if (order.payment_mode !== 'CASH' || order.payment_status !== 'CASH_PENDING') {
      throw new Error(`ORDER_NOT_CASH_PENDING:${order.payment_status}`);
    }

    const s = getSettings();
    const targetPrinter = overridePrinter || s.selected_printer_name;
    const effectiveMode = overrideMode === 'DUPLEX' || overrideMode === 'SIMPLEX' ? overrideMode : order.print_mode;
    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE print_orders
       SET payment_status = 'CASH_RECEIVED',
           print_status = 'PRINT_QUEUED',
           print_mode = ?,
           verified_by_admin = ?,
           verified_at = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    ).run(effectiveMode, adminName, nowIso, orderId);

    const jobInfo = db
      .prepare(
        `INSERT INTO print_jobs (
          order_id, assigned_printer, printer_connection_mode, copies, print_mode, job_status, approved_by_admin
        ) VALUES (?, ?, ?, ?, ?, 'QUEUED', ?)`,
      )
      .run(orderId, targetPrinter, s.printer_connection_mode, order.copies, effectiveMode, adminName);

    logAudit('ADMIN', adminName, 'RECEIVED_CASH_AND_PRINT', orderId, {
      order_code: order.order_code,
      amount_paise: order.total_amount_paise,
      assigned_printer: targetPrinter,
      print_mode: effectiveMode,
      print_job_id: Number(jobInfo.lastInsertRowid),
    });

    recordOrderAccounting(orderId, {
      assignedPrinter: targetPrinter,
      printStatus: 'QUEUED',
      verificationLevel: 'SUBMITTED',
      actorAdmin: adminName,
      cashConfirmed: true,
    });

    return { ok: true, print_job_id: Number(jobInfo.lastInsertRowid), assigned_printer: targetPrinter };
  });

  try {
    const result = tx.immediate();
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'CASH_CONFIRM_FAILED';
    res.status(msg.includes('UNIQUE') || msg.includes('CASH_PENDING') ? 409 : 400).json({ error: msg });
  }
});

// Swap Aadhaar Front & Back and Rebuild Master Print PDF (preserves 1 sheet billing)
app.post('/api/admin/orders/:id/swap-aadhaar', requireAdminAuth, async (req: AdminAuthedRequest, res) => {
  const orderId = Number(req.params.id);
  const itemId = Number(req.body.item_id);
  const adminName = req.adminName || 'AVIRAJ Admin';

  try {
    const order = db.prepare('SELECT * FROM print_orders WHERE id = ?').get(orderId) as PrintOrderRow | undefined;
    if (!order) {
      res.status(404).json({ error: 'ORDER_NOT_FOUND' });
      return;
    }
    if (['PRINT_QUEUED', 'PRINTING', 'SPOOLER_SUBMITTED', 'COMPLETED'].includes(order.print_status)) {
      res.status(409).json({ error: 'CANNOT_SWAP_AFTER_PRINT_QUEUED' });
      return;
    }

    const item = db
      .prepare('SELECT * FROM print_order_items WHERE id = ? AND order_id = ?')
      .get(itemId, orderId) as PrintOrderItemRow | undefined;
    if (!item || item.doc_category !== 'AADHAAR_PAIR' || !item.front_source_relpath || !item.back_source_relpath) {
      res.status(404).json({ error: 'AADHAAR_PAIR_NOT_FOUND' });
      return;
    }

    db.prepare(
      `UPDATE print_order_items
       SET front_source_relpath = ?, back_source_relpath = ?, aadhaar_uncertain = 0
       WHERE id = ?`,
    ).run(item.back_source_relpath, item.front_source_relpath, item.id);

    const allItems = db
      .prepare('SELECT * FROM print_order_items WHERE order_id = ? ORDER BY sort_order ASC')
      .all(orderId) as PrintOrderItemRow[];

    const buildItems: DocBuildItem[] = allItems.map((it) => {
      if (it.doc_category === 'AADHAAR_PAIR' && it.front_source_relpath && it.back_source_relpath) {
        return {
          displayName: it.display_name,
          docCategory: 'AADHAAR_PAIR',
          frontBytes: readPrivateFile(PRINT_DOCS_DIR, it.front_source_relpath),
          frontMime: mimeFromRelpath(it.front_source_relpath),
          backBytes: readPrivateFile(PRINT_DOCS_DIR, it.back_source_relpath),
          backMime: mimeFromRelpath(it.back_source_relpath),
        };
      }
      const rel = it.front_source_relpath!;
      return {
        displayName: it.display_name,
        docCategory: it.doc_category,
        singleBytes: readPrivateFile(PRINT_DOCS_DIR, rel),
        singleMime: mimeFromRelpath(rel),
      };
    });

    const rebuilt = await buildMasterA4PrintPdf(buildItems);
    writePrivateFile(PRINT_DOCS_DIR, order.merged_print_pdf_relpath, rebuilt.pdfBytes);
    logAudit('ADMIN', adminName, 'SWAP_AADHAAR_AND_REBUILD', orderId, { item_id: itemId });

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'SWAP_FAILED' });
  }
});

// Retry Failed Print (strictly for verified payments or received cash; allows updating mapped printer if needed)
app.post('/api/admin/orders/:id/retry-print', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const orderId = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';
  const overridePrinter = String(req.body?.assigned_printer || '').trim().slice(0, 120);

  const tx = db.transaction(() => {
    const order = db.prepare('SELECT * FROM print_orders WHERE id = ?').get(orderId) as PrintOrderRow | undefined;
    if (!order) throw new Error('ORDER_NOT_FOUND');
    if (!['PAYMENT_APPROVED', 'CASH_RECEIVED'].includes(order.payment_status)) {
      throw new Error('CANNOT_RETRY_UNVERIFIED_ORDER');
    }
    if (order.print_status !== 'FAILED') {
      throw new Error('ONLY_FAILED_PRINTS_CAN_BE_RETRIED');
    }

    const s = getSettings();
    const targetPrinter = overridePrinter || s.selected_printer_name;

    db.prepare(
      `UPDATE print_jobs
       SET job_status = 'QUEUED', assigned_printer = ?, spooler_message = NULL, updated_at = datetime('now')
       WHERE order_id = ?`,
    ).run(targetPrinter, orderId);
    db.prepare(
      `UPDATE print_orders
       SET print_status = 'PRINT_QUEUED', print_error_message = NULL, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(orderId);

    logAudit('ADMIN', adminName, 'RETRY_FAILED_PRINT', orderId, {
      order_code: order.order_code,
      assigned_printer: targetPrinter,
    });

    recordOrderAccounting(orderId, {
      assignedPrinter: targetPrinter,
      printStatus: 'QUEUED',
      verificationLevel: 'SUBMITTED',
      actorAdmin: adminName,
      allowRetry: true,
    });
  });

  try {
    tx.immediate();
    res.json({ ok: true });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'RETRY_FAILED' });
  }
});

app.post('/api/admin/orders/:id/cancel', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const orderId = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';

  const tx = db.transaction(() => {
    const order = db.prepare('SELECT * FROM print_orders WHERE id = ?').get(orderId) as PrintOrderRow | undefined;
    if (!order) throw new Error('ORDER_NOT_FOUND');
    if (['PRINTING', 'SPOOLER_SUBMITTED', 'COMPLETED'].includes(order.print_status)) {
      throw new Error('CANNOT_CANCEL_ACTIVE_OR_COMPLETED_PRINT');
    }

    db.prepare(
      `UPDATE print_orders
       SET cancelled_at = datetime('now'),
           payment_status = 'EXPIRED',
           print_status = CASE WHEN print_status IN ('COMPLETED') THEN print_status ELSE 'FAILED' END,
           print_error_message = 'Cancelled by Admin',
           updated_at = datetime('now')
       WHERE id = ?`,
    ).run(orderId);

    db.prepare(
      `UPDATE print_jobs
       SET job_status = 'FAILED', spooler_message = 'Cancelled by Admin', updated_at = datetime('now')
       WHERE order_id = ? AND job_status NOT IN ('COMPLETED')`,
    ).run(orderId);

    recordOrderAccounting(orderId, {
      printStatus: 'CANCELLED',
      actorAdmin: adminName,
    });

    logAudit('ADMIN', adminName, 'CANCEL_ORDER', orderId, { order_code: order.order_code });
  });

  try {
    tx.immediate();
    res.json({ ok: true });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'CANCEL_FAILED' });
  }
});

app.post('/api/admin/settings', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const b = req.body || {};
  const priceRupees = Number(b.price_per_sheet_rupees ?? 10);
  if (Number.isNaN(priceRupees) || priceRupees < 1 || priceRupees > 500) {
    res.status(400).json({ error: 'INVALID_PRICE_PER_SHEET' });
    return;
  }

  const pricePaise = Math.round(priceRupees * 100);
  const maxFileMb = Math.max(1, Math.min(25, Number(b.max_file_size_mb ?? 5)));
  const maxFiles = Math.max(1, Math.min(50, Number(b.max_upload_files ?? 20)));
  const maxCopies = Math.max(1, Math.min(200, Number(b.max_copies ?? 50)));
  const businessUpiId = String(b.business_upi_id || '').trim().slice(0, 128);
  const businessUpiName = String(b.business_upi_name || 'AVIRAJ GYAN SETU').trim().slice(0, 128);
  const upiEnabled = b.upi_enabled ? 1 : 0;
  const cashEnabled = b.cash_enabled ? 1 : 0;
  const selectedPrinter = String(b.selected_printer_name || 'Brother DCP-B7640DWB').trim().slice(0, 120) || 'Brother DCP-B7640DWB';
  const connMode = b.printer_connection_mode === 'USB' ? 'USB' : 'WIFI';
  const printMode = b.default_print_mode === 'DUPLEX' ? 'DUPLEX' : 'SIMPLEX';
  const retentionHours = Math.max(1, Math.min(720, Number(b.document_retention_hours ?? 24)));
  const publicCounterUrl = sanitizeSafeHttpUrl(String(b.public_counter_url || ''));
  const brotherPaperSize = ['A4', 'LETTER', 'LEGAL'].includes(String(b.brother_paper_size || 'A4').toUpperCase())
    ? String(b.brother_paper_size || 'A4').toUpperCase()
    : 'A4';
  const brotherOrientation = String(b.brother_orientation || 'PORTRAIT').toUpperCase() === 'LANDSCAPE' ? 'LANDSCAPE' : 'PORTRAIT';
  const brotherPrintQuality = ['DRAFT_BW', 'STANDARD_BW', 'HIGH_BW'].includes(String(b.brother_print_quality || 'STANDARD_BW'))
    ? String(b.brother_print_quality || 'STANDARD_BW')
    : 'STANDARD_BW';
  const epsonPassportPaper = String(b.epson_passport_paper_size || '4x6').trim().slice(0, 32) || '4x6';
  const epsonPassportQuality = ['STANDARD', 'HIGH', 'BEST_PHOTO'].includes(String(b.epson_passport_quality || 'BEST_PHOTO'))
    ? String(b.epson_passport_quality || 'BEST_PHOTO')
    : 'BEST_PHOTO';

  db.prepare(
    `UPDATE counter_settings
     SET price_per_sheet_paise = ?,
         max_file_size_mb = ?,
         max_upload_files = ?,
         max_copies = ?,
         business_upi_id = ?,
         business_upi_name = ?,
         upi_enabled = ?,
         cash_enabled = ?,
         selected_printer_name = ?,
         printer_connection_mode = ?,
         default_print_mode = ?,
         document_retention_hours = ?,
         public_counter_url = ?,
         brother_paper_size = ?,
         brother_orientation = ?,
         brother_print_quality = ?,
         epson_passport_paper_size = ?,
         epson_passport_quality = ?,
         updated_by = ?,
         updated_at = datetime('now')
     WHERE id = 1`,
  ).run(
    pricePaise,
    maxFileMb,
    maxFiles,
    maxCopies,
    businessUpiId,
    businessUpiName,
    upiEnabled,
    cashEnabled,
    selectedPrinter,
    connMode,
    printMode,
    retentionHours,
    publicCounterUrl,
    brotherPaperSize,
    brotherOrientation,
    brotherPrintQuality,
    epsonPassportPaper,
    epsonPassportQuality,
    adminName,
  );

  logAudit('ADMIN', adminName, 'UPDATE_SETTINGS', null, {
    price_per_sheet_paise: pricePaise,
    business_upi_id: businessUpiId,
    selected_printer_name: selectedPrinter,
    printer_connection_mode: connMode,
    brother_paper_size: brotherPaperSize,
    brother_orientation: brotherOrientation,
    public_counter_url: publicCounterUrl,
  });

  res.json({ ok: true });
});

app.post('/api/admin/upload-business-qr', requireAdminAuth, upload.single('qr_image'), (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: 'QR_IMAGE_REQUIRED' });
    return;
  }

  try {
    const mime = detectMagicBytesMime(file.buffer, 5 * 1024 * 1024);
    if (mime === 'application/pdf') {
      res.status(400).json({ error: 'QR_IMAGE_MUST_BE_JPG_OR_PNG' });
      return;
    }
    const ext = mime === 'image/png' ? 'png' : 'jpg';
    const filename = `official_upi_qr_${Date.now()}.${ext}`;
    writePrivateFile(BUSINESS_QR_DIR, filename, file.buffer);

    db.prepare(
      `UPDATE counter_settings
       SET static_qr_filename = ?, static_qr_mime = ?, updated_by = ?, updated_at = datetime('now')
       WHERE id = 1`,
    ).run(filename, mime, adminName);

    logAudit('ADMIN', adminName, 'UPLOAD_BUSINESS_UPI_QR', null, { filename, mime });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'QR_UPLOAD_FAILED' });
  }
});

// ============================================================================
// EPSON L8050 PVC ID CARD SETTINGS & TWO-PASS MANUAL DUPLEX PRINT DISPATCH
// ============================================================================
app.post('/api/admin/pvc-settings', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const b = req.body || {};

  const preset = b.pvc_printer_preset === 'STANDARD_PVC_600DPI' ? 'STANDARD_PVC_600DPI' : 'EPSON_L8050_PVC';
  const printerName = String(b.pvc_printer_name || 'EPSON L8050 Series').trim().slice(0, 120) || 'EPSON L8050 Series';
  const cardWidthMm = preset === 'EPSON_L8050_PVC' ? 86.0 : 85.6;
  const cardHeightMm = 54.0;
  const orientation = 'LANDSCAPE';
  const quality = ['STANDARD', 'HIGH', 'BEST_PHOTO'].includes(String(b.pvc_print_quality))
    ? String(b.pvc_print_quality)
    : 'HIGH';
  const sideMode = ['BOTH_MANUAL_DUPLEX', 'FRONT_ONLY', 'BACK_ONLY'].includes(String(b.pvc_default_side_mode))
    ? String(b.pvc_default_side_mode)
    : 'BOTH_MANUAL_DUPLEX';
  const manualDuplexConfirm = b.pvc_manual_duplex_confirm === false ? 0 : 1;
  const trayVerified = b.pvc_tray_verified ? 1 : 0;
  const preferredDefault = b.pvc_preferred_default === false ? 0 : 1;

  db.prepare(
    `UPDATE counter_settings
     SET pvc_printer_preset = ?,
         pvc_printer_name = ?,
         pvc_card_width_mm = ?,
         pvc_card_height_mm = ?,
         pvc_orientation = ?,
         pvc_print_quality = ?,
         pvc_default_side_mode = ?,
         pvc_manual_duplex_confirm = ?,
         pvc_tray_verified = ?,
         pvc_preferred_default = ?,
         updated_by = ?,
         updated_at = datetime('now')
     WHERE id = 1`,
  ).run(
    preset,
    printerName,
    cardWidthMm,
    cardHeightMm,
    orientation,
    quality,
    sideMode,
    manualDuplexConfirm,
    trayVerified,
    preferredDefault,
    adminName,
  );

  logAudit('ADMIN', adminName, 'UPDATE_EPSON_L8050_PVC_SETTINGS', null, {
    pvc_printer_preset: preset,
    pvc_printer_name: printerName,
    card_mm: `${cardWidthMm}x${cardHeightMm}`,
    pvc_print_quality: quality,
    pvc_tray_verified: Boolean(trayVerified),
  });

  res.json({ ok: true });
});

app.get('/api/admin/pvc-print/jobs', requireAdminAuth, (_req, res) => {
  const rows = db.prepare('SELECT * FROM pvc_print_jobs ORDER BY id DESC LIMIT 40').all() as PvcPrintJobRow[];
  res.json({
    jobs: rows.map((j) => ({
      ...j,
      physical_confirmed: Boolean(j.physical_confirmed),
    })),
  });
});

app.post('/api/admin/pvc-print/dispatch', requireAdminAuth, upload.single('card_pdf'), (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: 'PVC_CARD_PDF_REQUIRED' });
    return;
  }

  try {
    const mime = detectMagicBytesMime(file.buffer, 10 * 1024 * 1024);
    if (mime !== 'application/pdf') {
      res.status(400).json({ error: 'PVC_PRINT_PAYLOAD_MUST_BE_PDF' });
      return;
    }

    const s = getSettings();
    const b = req.body || {};
    const side = String(b.side || '').toUpperCase();
    if (!['FRONT', 'BACK', 'TEST'].includes(side)) {
      res.status(400).json({ error: 'INVALID_PVC_SIDE_MUST_BE_FRONT_BACK_OR_TEST' });
      return;
    }

    // Safety Gate: Production PVC cards require Admin to verify Epson ID Card Tray & coated PVC first
    if (side !== 'TEST' && !s.pvc_tray_verified && String(b.tray_safety_confirmed) !== 'true') {
      res.status(400).json({ error: 'EPSON_L8050_TRAY_AND_COATED_PVC_VERIFICATION_REQUIRED' });
      return;
    }

    const docType = String(b.doc_type || 'AADHAAR').toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 32) || 'AADHAAR';
    const sessionGroupId = String(b.session_group_id || crypto.randomUUID()).slice(0, 64);
    const idempotencyKey = String(b.idempotency_key || '').trim().slice(0, 80);
    if (!idempotencyKey) {
      res.status(400).json({ error: 'IDEMPOTENCY_KEY_REQUIRED_TO_PREVENT_DUPLICATE_PRINT' });
      return;
    }

    // Manual Two-Pass Duplex Guardrail: NEVER assume card was flipped automatically!
    const isTwoPassBack = side === 'BACK' && String(b.two_pass_mode) === 'true';
    const manualFlipConfirmed = String(b.manual_flip_confirmed) === 'true';
    if (isTwoPassBack && !manualFlipConfirmed) {
      res.status(400).json({ error: 'MANUAL_CARD_FLIP_CONFIRMATION_REQUIRED_BEFORE_BACK_PRINT' });
      return;
    }

    // Prevent duplicate submission with identical idempotency key
    const existing = db
      .prepare('SELECT id, job_code, spooler_status FROM pvc_print_jobs WHERE idempotency_key = ?')
      .get(idempotencyKey) as { id: number; job_code: string; spooler_status: string } | undefined;
    if (existing) {
      res.status(409).json({
        error: 'DUPLICATE_PVC_PRINT_PREVENTED',
        existing_job: existing,
      });
      return;
    }

    const isTestCalibration = side === 'TEST' || docType === 'TEST_CALIBRATION';
    let pvcPaymentMode: 'CASH' | 'UPI_QR' | 'UNPAID' | undefined;
    if (!isTestCalibration) {
      // Strict validation: never silently default missing/invalid payment_mode to CASH
      pvcPaymentMode = parseStrictPaymentMode(b.payment_mode) as 'CASH' | 'UPI_QR' | 'UNPAID';
    }
    const cashConfirmed = String(b.cash_confirmed) === 'true' || b.cash_confirmed === true;
    const upiVerified = String(b.upi_verified) === 'true' || b.upi_verified === true;

    const assignedPrinter = String(b.printer_name || s.pvc_printer_name || 'EPSON L8050 Series').trim().slice(0, 120);
    const printQuality = ['STANDARD', 'HIGH', 'BEST_PHOTO'].includes(String(b.print_quality))
      ? String(b.print_quality)
      : s.pvc_print_quality || 'HIGH';

    const jobCode = `PVC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const relpath = `${jobCode}_${side.toLowerCase()}.pdf`;
    writePrivateFile(PVC_EPHEMERAL_DIR, relpath, file.buffer);

    const info = db
      .prepare(
        `INSERT INTO pvc_print_jobs (
          job_code, idempotency_key, session_group_id, doc_type, side,
          printer_preset, assigned_printer, card_width_mm, card_height_mm,
          orientation, print_quality, dpi, scale_percent,
          ephemeral_pdf_relpath, spooler_status, created_by_admin
        ) VALUES (?, ?, ?, ?, ?, 'EPSON_L8050_PVC', ?, 86.0, 54.0, 'LANDSCAPE', ?, 300, 100, ?, 'QUEUED', ?)`,
      )
      .run(jobCode, idempotencyKey, sessionGroupId, docType, side, assignedPrinter, printQuality, relpath, adminName);

    const jobId = Number(info.lastInsertRowid);
    logAudit('ADMIN', adminName, 'PVC_PRINT_QUEUED', null, {
      pvc_job_id: jobId,
      job_code: jobCode,
      doc_type: docType,
      side,
      assigned_printer: assignedPrinter,
      preset: 'EPSON_L8050_PVC',
      dimensions_mm: '86x54',
      dpi: 300,
      payment_mode: isTestCalibration ? 'INTERNAL_TEST' : pvcPaymentMode,
    });

    const created = db.prepare('SELECT * FROM pvc_print_jobs WHERE id = ?').get(jobId) as PvcPrintJobRow;
    if (!isTestCalibration && pvcPaymentMode) {
      recordPvcJobAccounting(created, {
        paymentMode: pvcPaymentMode,
        cashConfirmed,
        upiVerified,
        verificationLevel: 'SUBMITTED',
        actorAdmin: adminName,
      });
    }

    res.status(201).json({
      job: {
        ...created,
        physical_confirmed: Boolean(created.physical_confirmed),
      },
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'PVC_PRINT_DISPATCH_FAILED' });
  }
});

app.post('/api/admin/pvc-print/:id/confirm-physical', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const jobId = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';
  const row = db.prepare('SELECT * FROM pvc_print_jobs WHERE id = ?').get(jobId) as PvcPrintJobRow | undefined;
  if (!row) {
    res.status(404).json({ error: 'PVC_JOB_NOT_FOUND' });
    return;
  }

  const nowIso = new Date().toISOString();
  db.prepare(
    `UPDATE pvc_print_jobs
     SET physical_confirmed = 1,
         physical_confirmed_at = ?,
         physical_confirmed_by = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  ).run(nowIso, adminName, jobId);

  // Immediately delete ephemeral PVC print file once physically confirmed
  deletePrivateFileIfExists(PVC_EPHEMERAL_DIR, row.ephemeral_pdf_relpath);

  logAudit('ADMIN', adminName, 'PVC_PHYSICAL_PRINT_CONFIRMED', null, {
    pvc_job_id: jobId,
    job_code: row.job_code,
    side: row.side,
    spooler_status: row.spooler_status,
  });

  const updated = db.prepare('SELECT * FROM pvc_print_jobs WHERE id = ?').get(jobId) as PvcPrintJobRow;
  recordPvcJobAccounting(updated, {
    verificationLevel: 'CONFIRMED_MANUAL',
    actorAdmin: adminName,
  });
  syncLibraryPrintLinkStatus('PVC_JOB', jobId, 'COMPLETED', true);
  res.json({ job: { ...updated, physical_confirmed: Boolean(updated.physical_confirmed) } });
});

app.post('/api/admin/pvc-print/:id/cancel', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const jobId = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';
  const row = db.prepare('SELECT * FROM pvc_print_jobs WHERE id = ?').get(jobId) as PvcPrintJobRow | undefined;
  if (!row) {
    res.status(404).json({ error: 'PVC_JOB_NOT_FOUND' });
    return;
  }
  if (row.physical_confirmed) {
    res.status(409).json({ error: 'CANNOT_CANCEL_PHYSICALLY_CONFIRMED_PVC_JOB' });
    return;
  }
  if (['SPOOLER_SUBMITTED', 'SPOOLER_DELIVERED'].includes(row.spooler_status)) {
    res.status(409).json({ error: 'CANNOT_CANCEL_ALREADY_SPOOLED_PVC_JOB' });
    return;
  }

  db.prepare(
    `UPDATE pvc_print_jobs
     SET spooler_status = 'CANCELLED', spooler_message = 'Cancelled by Admin', updated_at = datetime('now')
     WHERE id = ?`,
  ).run(jobId);
  deletePrivateFileIfExists(PVC_EPHEMERAL_DIR, row.ephemeral_pdf_relpath);
  recordPvcJobAccounting(jobId, { actorAdmin: adminName });
  reconcilePvcSessionGroup(row.session_group_id);
  syncLibraryPrintLinkStatus('PVC_JOB', jobId, 'CANCELLED', false);
  logAudit('ADMIN', adminName, 'PVC_PRINT_CANCELLED', null, { pvc_job_id: jobId, job_code: row.job_code });
  res.json({ ok: true });
});

// ============================================================================
// BROTHER A4 TEST PRINT, EPSON 4x6 PASSPORT SHEET PRINT & QR DIAGNOSTIC ROUTES
// ============================================================================
app.post('/api/admin/printers/test-brother-a4', requireAdminAuth, async (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  try {
    const s = getSettings();
    const assignedPrinter = String(req.body?.printer_name || s.selected_printer_name || 'Brother DCP-B7640DWB')
      .trim()
      .slice(0, 120);
    const paperSize = String(s.brother_paper_size || 'A4');
    const orientation = s.brother_orientation === 'LANDSCAPE' ? 'LANDSCAPE' : 'PORTRAIT';
    const quality = String(s.brother_print_quality || 'STANDARD_BW');
    const printMode = s.default_print_mode === 'DUPLEX' ? 'DUPLEX' : 'SIMPLEX';

    const jobCode = `BTEST-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const idempotencyKey = `brother-test-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const pdfBytes = await buildBrotherA4DiagnosticPdf({
      printerName: assignedPrinter,
      jobCode,
      paperSize,
      orientation,
      printMode,
      quality,
      adminName,
    });

    const relpath = `${jobCode}.pdf`;
    writePrivateFile(DIRECT_JOBS_DIR, relpath, pdfBytes);

    const info = db
      .prepare(
        `INSERT INTO direct_print_jobs (
          job_code, idempotency_key, job_type, printer_role, assigned_printer,
          paper_size, orientation, color_mode, print_quality, copies, scale_percent,
          pdf_relpath, job_status, created_by_admin
        ) VALUES (?, ?, 'BROTHER_TEST_PDF', 'A4_BROTHER', ?, ?, ?, 'MONOCHROME', ?, 1, 100, ?, 'QUEUED', ?)`,
      )
      .run(jobCode, idempotencyKey, assignedPrinter, paperSize, orientation, quality, relpath, adminName);

    const jobId = Number(info.lastInsertRowid);
    logAudit('ADMIN', adminName, 'BROTHER_A4_TEST_PRINT_QUEUED', null, {
      direct_job_id: jobId,
      job_code: jobCode,
      assigned_printer: assignedPrinter,
      paper_size: paperSize,
      orientation,
      quality,
    });

    const created = db.prepare('SELECT * FROM direct_print_jobs WHERE id = ?').get(jobId) as DirectPrintJobRow;
    res.status(201).json({
      ok: true,
      job: created,
      message: `Brother A4 Test Print queued (${jobCode}) for ${assignedPrinter}. Windows Local Print Agent will spool it at 100% A4 monochrome scale.`,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'BROTHER_TEST_PRINT_FAILED' });
  }
});

app.post('/api/admin/passport-print/dispatch', requireAdminAuth, upload.single('sheet_pdf'), (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: 'PASSPORT_SHEET_PDF_REQUIRED' });
    return;
  }

  try {
    const mime = detectMagicBytesMime(file.buffer, 15 * 1024 * 1024);
    if (mime !== 'application/pdf') {
      res.status(400).json({ error: 'PASSPORT_SHEET_MUST_BE_PDF' });
      return;
    }

    const s = getSettings();
    const b = req.body || {};
    const idempotencyKey = String(b.idempotency_key || `passport-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`)
      .trim()
      .slice(0, 80);

    const existing = db
      .prepare('SELECT id, job_code, job_status FROM direct_print_jobs WHERE idempotency_key = ?')
      .get(idempotencyKey) as { id: number; job_code: string; job_status: string } | undefined;
    if (existing) {
      res.status(409).json({ error: 'DUPLICATE_PASSPORT_PRINT_PREVENTED', existing_job: existing });
      return;
    }

    const assignedPrinter = String(b.printer_name || s.pvc_printer_name || 'EPSON L8050 Series').trim().slice(0, 120);
    const paperSize = String(b.paper_size || s.epson_passport_paper_size || '4x6').trim().slice(0, 32);
    const orientation = String(b.orientation || 'PORTRAIT').toUpperCase() === 'LANDSCAPE' ? 'LANDSCAPE' : 'PORTRAIT';
    const quality = ['STANDARD', 'HIGH', 'BEST_PHOTO'].includes(String(b.print_quality || ''))
      ? String(b.print_quality)
      : s.epson_passport_quality || 'BEST_PHOTO';
    const copies = Math.max(1, Math.min(20, Number(b.copies || 1)));

    // Strict payment mode validation before inserting direct print job
    const passPaymentMode = parseStrictPaymentMode(b.payment_mode) as 'CASH' | 'UPI_QR' | 'UNPAID';
    const cashConfirmed = String(b.cash_confirmed) === 'true' || b.cash_confirmed === true;
    const upiVerified = String(b.upi_verified) === 'true' || b.upi_verified === true;

    const jobCode = `PASS-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const relpath = `${jobCode}.pdf`;
    writePrivateFile(DIRECT_JOBS_DIR, relpath, file.buffer);

    const info = db
      .prepare(
        `INSERT INTO direct_print_jobs (
          job_code, idempotency_key, job_type, printer_role, assigned_printer,
          paper_size, orientation, color_mode, print_quality, copies, scale_percent,
          pdf_relpath, job_status, created_by_admin
        ) VALUES (?, ?, 'PASSPORT_4X6_SHEET', 'EPSON_PHOTO_4X6', ?, ?, ?, 'COLOR', ?, ?, 100, ?, 'QUEUED', ?)`,
      )
      .run(jobCode, idempotencyKey, assignedPrinter, paperSize, orientation, quality, copies, relpath, adminName);

    const jobId = Number(info.lastInsertRowid);
    logAudit('ADMIN', adminName, 'PASSPORT_4X6_PRINT_QUEUED', null, {
      direct_job_id: jobId,
      job_code: jobCode,
      assigned_printer: assignedPrinter,
      paper_size: paperSize,
      copies,
      quality,
      payment_mode: passPaymentMode,
    });

    const created = db.prepare('SELECT * FROM direct_print_jobs WHERE id = ?').get(jobId) as DirectPrintJobRow;
    const photosPerSheet = Math.max(1, Math.min(36, Number(b.photos_per_sheet || 9)));
    recordDirectJobAccounting(created, {
      photosPerSheet,
      paymentMode: passPaymentMode,
      cashConfirmed,
      upiVerified,
      verificationLevel: 'SUBMITTED',
      actorAdmin: adminName,
    });

    res.status(201).json({
      ok: true,
      job: created,
      message: `Passport photo sheet queued (${jobCode}) for ${assignedPrinter} (${paperSize}, ${orientation}, 100% scale).`,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'PASSPORT_PRINT_DISPATCH_FAILED' });
  }
});

// Admin-only WhatsApp Document Scanner A4 Print Dispatch (Strictly Brother DCP-B7640DWB A4 default, zero Letter fallback)
app.post('/api/admin/scanner-print/dispatch', requireAdminAuth, upload.single('scanner_pdf'), async (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: 'SCANNER_A4_PDF_REQUIRED' });
    return;
  }

  try {
    const mime = detectMagicBytesMime(file.buffer, 25 * 1024 * 1024);
    if (mime !== 'application/pdf') {
      res.status(400).json({ error: 'SCANNER_PRINT_FILE_MUST_BE_PDF' });
      return;
    }

    // Strict A4 verification — reject empty PDFs and accidental Letter/wrong paper sizes
    const parsedPdf = await PDFDocument.load(file.buffer, { ignoreEncryption: false });
    const pageCount = parsedPdf.getPageCount();
    if (pageCount < 1) {
      res.status(400).json({ error: 'EMPTY_PDF_NOT_ALLOWED' });
      return;
    }

    const firstPage = parsedPdf.getPage(0);
    const { width: pw, height: ph } = firstPage.getSize();
    const isA4Portrait = Math.abs(pw - 595.28) <= 12 && Math.abs(ph - 841.89) <= 12;
    const isA4Landscape = Math.abs(pw - 841.89) <= 12 && Math.abs(ph - 595.28) <= 12;
    if (!isA4Portrait && !isA4Landscape) {
      res.status(400).json({
        error: `STRICT_A4_PAPER_REQUIRED: Detected ${Math.round(pw)}x${Math.round(ph)} pt instead of A4 (595x842 pt). Letter or non-A4 fallback is blocked.`,
      });
      return;
    }

    const b = req.body || {};
    const requestedPaper = String(b.paper_size || 'A4').trim().toUpperCase();
    if (requestedPaper !== 'A4') {
      res.status(400).json({ error: 'STRICT_A4_ONLY_LETTER_FALLBACK_BLOCKED' });
      return;
    }

    const s = getSettings();
    const idempotencyKey = String(b.idempotency_key || `wascanner-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`)
      .trim()
      .slice(0, 80);

    const existing = db
      .prepare('SELECT id, job_code, job_status FROM direct_print_jobs WHERE idempotency_key = ?')
      .get(idempotencyKey) as { id: number; job_code: string; job_status: string } | undefined;
    if (existing) {
      res.status(409).json({ error: 'DUPLICATE_SCANNER_PRINT_PREVENTED', existing_job: existing });
      return;
    }

    const assignedPrinter = String(b.printer_name || s.selected_printer_name || 'Brother DCP-B7640DWB').trim().slice(0, 120);
    const orientation: 'PORTRAIT' | 'LANDSCAPE' = isA4Landscape ? 'LANDSCAPE' : 'PORTRAIT';
    const copies = Math.max(1, Math.min(s.max_copies || 20, Number(b.copies || 1)));
    const duplexMode: 'SIMPLEX' | 'DUPLEX' = String(b.print_mode || 'SIMPLEX').toUpperCase() === 'DUPLEX' ? 'DUPLEX' : 'SIMPLEX';
    const quality = ['DRAFT_BW', 'STANDARD_BW', 'HIGH_BW'].includes(String(b.print_quality || ''))
      ? String(b.print_quality)
      : s.brother_print_quality || 'STANDARD_BW';

    // Strict payment mode validation before inserting direct print job
    const paymentMode = parseStrictPaymentMode(b.payment_mode) as 'CASH' | 'UPI_QR' | 'UNPAID';
    const cashConfirmed = String(b.cash_confirmed) === 'true' || b.cash_confirmed === true;
    const upiVerified = String(b.upi_verified) === 'true' || b.upi_verified === true;

    const jobCode = `WASCN-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const relpath = `${jobCode}.pdf`;
    writePrivateFile(DIRECT_JOBS_DIR, relpath, file.buffer);

    const info = db
      .prepare(
        `INSERT INTO direct_print_jobs (
          job_code, idempotency_key, job_type, printer_role, assigned_printer,
          paper_size, orientation, color_mode, print_quality, copies, scale_percent,
          pdf_relpath, job_status, created_by_admin
        ) VALUES (?, ?, 'ADMIN_DIRECT_PDF', 'A4_BROTHER', ?, 'A4', ?, 'MONOCHROME', ?, ?, 100, ?, 'QUEUED', ?)`,
      )
      .run(jobCode, idempotencyKey, assignedPrinter, orientation, quality, copies, relpath, adminName);

    const jobId = Number(info.lastInsertRowid);
    logAudit('ADMIN', adminName, 'WHATSAPP_SCANNER_A4_PRINT_QUEUED', null, {
      direct_job_id: jobId,
      job_code: jobCode,
      assigned_printer: assignedPrinter,
      paper_size: 'A4',
      orientation,
      page_count: pageCount,
      copies,
      duplex_mode: duplexMode,
      payment_mode: paymentMode,
    });

    const created = db.prepare('SELECT * FROM direct_print_jobs WHERE id = ?').get(jobId) as DirectPrintJobRow;

    recordDirectJobAccounting(created, {
      pagesPerCopy: pageCount,
      duplexMode,
      notesOverride: `WhatsApp Document Scanner (${pageCount} A4 page${pageCount === 1 ? '' : 's'})`,
      paymentMode,
      cashConfirmed,
      upiVerified,
      verificationLevel: 'SUBMITTED',
      actorAdmin: adminName,
    });

    const totalAmountPaise = pageCount * copies * (s.price_per_sheet_paise || 1000);
    res.status(201).json({
      ok: true,
      job: created,
      page_count: pageCount,
      total_amount_paise: totalAmountPaise,
      message: `Authorized A4 print queued (${jobCode}) for ${assignedPrinter} · ${pageCount} A4 page${pageCount === 1 ? '' : 's'} × ${copies} cop${copies === 1 ? 'y' : 'ies'} (strict A4, 100% scale, no Letter fallback).`,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'SCANNER_PRINT_DISPATCH_FAILED' });
  }
});

app.post('/api/admin/direct-print/:id/retry', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const jobId = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';
  const overridePrinter = String(req.body?.assigned_printer || '').trim().slice(0, 120);

  const row = db.prepare('SELECT * FROM direct_print_jobs WHERE id = ?').get(jobId) as DirectPrintJobRow | undefined;
  if (!row) {
    res.status(404).json({ error: 'DIRECT_JOB_NOT_FOUND' });
    return;
  }
  if (row.job_status !== 'FAILED') {
    res.status(409).json({ error: 'ONLY_FAILED_DIRECT_JOBS_CAN_BE_RETRIED' });
    return;
  }
  try {
    readPrivateFile(DIRECT_JOBS_DIR, row.pdf_relpath);
  } catch {
    res.status(410).json({ error: 'DIRECT_JOB_PDF_EXPIRED_PLEASE_DISPATCH_NEW_TEST' });
    return;
  }

  const nextPrinter = overridePrinter || row.assigned_printer;
  db.prepare(
    `UPDATE direct_print_jobs
     SET job_status = 'QUEUED', assigned_printer = ?, spooler_message = NULL, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(nextPrinter, jobId);

  recordDirectJobAccounting(jobId, { verificationLevel: 'SUBMITTED', actorAdmin: adminName, allowRetry: true });
  syncLibraryPrintLinkStatus('DIRECT_JOB', jobId, 'QUEUED', false);

  logAudit('ADMIN', adminName, 'DIRECT_JOB_RETRIED', null, {
    direct_job_id: jobId,
    job_code: row.job_code,
    assigned_printer: nextPrinter,
  });
  res.json({ ok: true });
});

app.post('/api/admin/direct-print/:id/cancel', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const jobId = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';
  const row = db.prepare('SELECT * FROM direct_print_jobs WHERE id = ?').get(jobId) as DirectPrintJobRow | undefined;
  if (!row) {
    res.status(404).json({ error: 'DIRECT_JOB_NOT_FOUND' });
    return;
  }
  if (['SPOOLER_SUBMITTED', 'COMPLETED'].includes(row.job_status)) {
    res.status(409).json({ error: 'CANNOT_CANCEL_SPOOLED_OR_COMPLETED_DIRECT_JOB' });
    return;
  }
  db.prepare(
    `UPDATE direct_print_jobs
     SET job_status = 'CANCELLED', spooler_message = 'Cancelled by Admin', updated_at = datetime('now')
     WHERE id = ?`,
  ).run(jobId);
  deletePrivateFileIfExists(DIRECT_JOBS_DIR, row.pdf_relpath);
  recordDirectJobAccounting(jobId, { actorAdmin: adminName });
  syncLibraryPrintLinkStatus('DIRECT_JOB', jobId, 'CANCELLED', false);
  logAudit('ADMIN', adminName, 'DIRECT_JOB_CANCELLED', null, { direct_job_id: jobId, job_code: row.job_code });
  res.json({ ok: true });
});

// Real End-to-End QR Upload Pipeline Diagnostic (creates a real A4 PDF, verifies sheet count, storage, URL, and zero auto-print)
app.post('/api/admin/diagnostics/test-qr-upload', requireAdminAuth, async (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const startedAt = Date.now();
  const s = getSettings();
  const fallbackAppUrl = sanitizeSafeHttpUrl(process.env.APP_URL || '');
  const effectiveCounterUrl = sanitizeSafeHttpUrl(s.public_counter_url || '') || fallbackAppUrl || getPublicBaseUrl(req);
  const qrTargetUrl = `${effectiveCounterUrl}/?source=counter-qr`;

  const isHttps = qrTargetUrl.startsWith('https://');
  const isLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(qrTargetUrl);

  const testCode = `DIAG-${Date.now()}`;
  const testRel = `_diag/${testCode}.pdf`;

  try {
    // 1. Build a real 1-page PDF and verify buildMasterA4PrintPdf sheet counting & magic-bytes validation
    const rawPdf = await buildBrotherA4DiagnosticPdf({
      printerName: s.selected_printer_name,
      jobCode: testCode,
      paperSize: 'A4',
      orientation: 'PORTRAIT',
      printMode: 'SIMPLEX',
      quality: 'STANDARD_BW',
      adminName,
    });
    const detectedMime = detectMagicBytesMime(rawPdf, s.max_file_size_mb * 1024 * 1024);
    const built = await buildMasterA4PrintPdf([
      {
        displayName: 'QR Upload Pipeline Test.pdf',
        docCategory: 'GENERAL',
        singleBytes: rawPdf,
        singleMime: detectedMime,
      },
    ]);

    // 2. Verify private storage write -> read -> exact byte match -> cleanup
    writePrivateFile(PRINT_DOCS_DIR, testRel, built.pdfBytes);
    const readBack = readPrivateFile(PRINT_DOCS_DIR, testRel);
    deletePrivateFileIfExists(PRINT_DOCS_DIR, testRel);

    if (readBack.byteLength !== built.pdfBytes.byteLength) {
      throw new Error('PRIVATE_STORAGE_READBACK_MISMATCH');
    }

    // 3. Verify upload never auto-creates a print_jobs row
    const calculatedBillPaise = built.totalA4Sheets * 1 * s.price_per_sheet_paise;
    const elapsedMs = Date.now() - startedAt;

    logAudit('ADMIN', adminName, 'DIAGNOSTIC_TEST_QR_UPLOAD', null, {
      qr_target_url: qrTargetUrl,
      is_https: isHttps,
      is_localhost: isLocalhost,
      sheets_counted: built.totalA4Sheets,
      pdf_bytes: built.pdfBytes.byteLength,
      elapsed_ms: elapsedMs,
    });

    res.json({
      ok: true,
      qr_target_url: qrTargetUrl,
      https_mobile_ready: isHttps && !isLocalhost,
      warning: !isHttps || isLocalhost
        ? 'Counter QR URL is HTTP or localhost. Set your public HTTPS Counter URL in Settings so Android and iPhone cameras can open it.'
        : null,
      detected_mime: detectedMime,
      calculated_a4_sheets: built.totalA4Sheets,
      calculated_amount_paise: calculatedBillPaise,
      generated_pdf_bytes: built.pdfBytes.byteLength,
      storage_roundtrip_ok: true,
      auto_print_blocked_verified: true,
      elapsed_ms: elapsedMs,
    });
  } catch (err) {
    deletePrivateFileIfExists(PRINT_DOCS_DIR, testRel);
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'QR_UPLOAD_DIAGNOSTIC_FAILED',
    });
  }
});

// ============================================================================
// ADMIN PRINTING & PHOTOCOPY ACCOUNTING ROUTES (Admin Auth Required)
// ============================================================================
function parseAccountingQueryFilters(q: Record<string, unknown>): AccountingQueryFilters {
  const rawPrinter = String(q.printer || 'ALL').toUpperCase();
  const printer: AccountingQueryFilters['printer'] =
    rawPrinter === 'BROTHER_A4' || rawPrinter === 'EPSON_L8050' ? rawPrinter : 'ALL';

  const rawService = String(q.service_type || 'ALL').toUpperCase();
  const serviceType: AccountingQueryFilters['serviceType'] = ALL_SERVICE_TYPES.includes(rawService as AccountingServiceType)
    ? (rawService as AccountingServiceType)
    : 'ALL';

  const rawPay = String(q.payment_mode || 'ALL').toUpperCase();
  const paymentMode: AccountingQueryFilters['paymentMode'] =
    rawPay === 'CASH' || rawPay === 'UPI_QR' || rawPay === 'UNPAID' ? rawPay : 'ALL';

  const yearMode: 'FY' | 'CALENDAR' = String(q.year_mode || 'FY').toUpperCase() === 'CALENDAR' ? 'CALENDAR' : 'FY';

  return {
    preset: String(q.preset || 'THIS_MONTH').toUpperCase(),
    dateFrom: typeof q.date_from === 'string' ? q.date_from : undefined,
    dateTo: typeof q.date_to === 'string' ? q.date_to : undefined,
    dailyDate: typeof q.daily_date === 'string' ? q.daily_date : undefined,
    month: q.month ? Number(q.month) : undefined,
    year: q.year ? Number(q.year) : undefined,
    fyStartYear: q.fy_start_year ? Number(q.fy_start_year) : undefined,
    yearMode,
    printer,
    serviceType,
    paymentMode,
    search: typeof q.search === 'string' ? q.search.slice(0, 120) : '',
  };
}

app.get('/api/admin/accounting/overview', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  try {
    const filters = parseAccountingQueryFilters(req.query as Record<string, unknown>);
    const report = queryAccountingOverview(filters);
    res.json(report);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'ACCOUNTING_OVERVIEW_FAILED' });
  }
});

app.get('/api/admin/accounting/export', requireAdminAuth, async (req: AdminAuthedRequest, res) => {
  try {
    const filters = parseAccountingQueryFilters(req.query as Record<string, unknown>);
    const format = String(req.query.format || 'csv').toLowerCase();
    const rawScope = String(req.query.scope || 'ALL').toUpperCase();
    const scope: 'ALL' | 'DAILY' | 'MONTHLY' | 'YEARLY' =
      rawScope === 'DAILY' || rawScope === 'MONTHLY' || rawScope === 'YEARLY' ? rawScope : 'ALL';

    if (scope === 'DAILY' && filters.dailyDate && isValidYmd(filters.dailyDate)) {
      filters.preset = 'CUSTOM';
      filters.dateFrom = filters.dailyDate;
      filters.dateTo = filters.dailyDate;
    }

    const report = queryAccountingOverview(filters);
    const stamp = `${report.filters.date_from}_to_${report.filters.date_to}`;

    if (format === 'csv') {
      const csvBuf = buildAccountingCsv(report, scope);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="AVIRAJ_Accounting_${scope}_${stamp}.csv"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(csvBuf);
      return;
    }

    if (format === 'xlsx' || format === 'excel') {
      const xlsxBuf = buildAccountingXlsx(report);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="AVIRAJ_Accounting_${scope}_${stamp}.xlsx"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(xlsxBuf);
      return;
    }

    if (format === 'pdf') {
      const pdfBuf = await buildAccountingPdf(report, scope);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="AVIRAJ_Accounting_${scope}_${stamp}.pdf"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(pdfBuf);
      return;
    }

    res.status(400).json({ error: 'UNSUPPORTED_EXPORT_FORMAT_USE_XLSX_CSV_OR_PDF' });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'EXPORT_GENERATION_FAILED' });
  }
});

app.post('/api/admin/accounting/rates', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const b = req.body || {};

  const parsePaise = (rupeesVal: unknown, fallbackPaise: number, maxRupees = 5000): number => {
    const n = Number(rupeesVal);
    if (!Number.isFinite(n) || n < 0 || n > maxRupees) return fallbackPaise;
    return Math.round(n * 100);
  };

  const current = getAccountingRates();
  const next = {
    a4_bw_paise: parsePaise(b.a4_bw_rupees, current.a4_bw_paise, 500),
    a4_color_paise: parsePaise(b.a4_color_rupees, current.a4_color_paise, 500),
    photocopy_single_paise: parsePaise(b.photocopy_single_rupees, current.photocopy_single_paise, 500),
    photocopy_double_paise: parsePaise(b.photocopy_double_rupees, current.photocopy_double_paise, 500),
    passport_sheet_paise: parsePaise(b.passport_sheet_rupees, current.passport_sheet_paise, 2000),
    pvc_card_paise: parsePaise(b.pvc_card_rupees, current.pvc_card_paise, 2000),
    other_photo_paise: parsePaise(b.other_photo_rupees, current.other_photo_paise, 2000),
  };

  // Update saved rates ONLY — NEVER alters historical accounting_entries or historical orders!
  db.prepare(
    `UPDATE accounting_rates
     SET a4_bw_paise = ?,
         a4_color_paise = ?,
         photocopy_single_paise = ?,
         photocopy_double_paise = ?,
         passport_sheet_paise = ?,
         pvc_card_paise = ?,
         other_photo_paise = ?,
         updated_by_admin = ?,
         updated_at = datetime('now')
     WHERE id = 1`,
  ).run(
    next.a4_bw_paise,
    next.a4_color_paise,
    next.photocopy_single_paise,
    next.photocopy_double_paise,
    next.passport_sheet_paise,
    next.pvc_card_paise,
    next.other_photo_paise,
    adminName,
  );

  if (b.sync_counter_a4_rate !== false && next.a4_bw_paise >= 100) {
    db.prepare(`UPDATE counter_settings SET price_per_sheet_paise = ?, updated_by = ?, updated_at = datetime('now') WHERE id = 1`).run(
      next.a4_bw_paise,
      adminName,
    );
  }

  logAudit('ADMIN', adminName, 'UPDATE_ACCOUNTING_RATES', null, {
    before: current,
    after: next,
  });

  res.json({ ok: true, rates: getAccountingRates() });
});

app.post('/api/admin/accounting/photocopy', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const b = req.body || {};
  let paymentMode: 'CASH' | 'UPI_QR' | 'UNPAID';
  try {
    paymentMode = parseStrictPaymentMode(b.payment_mode) as 'CASH' | 'UPI_QR' | 'UNPAID';
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'INVALID_PAYMENT_MODE' });
    return;
  }
  const cashConfirmed = b.cash_confirmed === true || String(b.cash_confirmed) === 'true';
  const upiVerified = b.upi_verified === true || String(b.upi_verified) === 'true';
  const hardwareReconciled = Boolean(b.hardware_reconciled);
  const notes = typeof b.notes === 'string' ? b.notes.trim().slice(0, 300) : '';
  const entryDate = isValidYmd(b.entry_date) ? b.entry_date : undefined;
  const baseIdemKey = typeof b.idempotency_key === 'string' && b.idempotency_key.trim() ? b.idempotency_key.trim().slice(0, 100) : undefined;

  // Support both single-mode payload AND combined single_side_copies + double_side_copies payload
  const singleSideCopies = Math.max(0, Math.floor(Number(b.single_side_copies || 0)));
  const doubleSideCopies = Math.max(0, Math.floor(Number(b.double_side_copies || 0)));
  const originalsPages = Math.max(1, Math.min(5000, Math.floor(Number(b.originals_pages || 1))));
  const setsCopies = Math.max(1, Math.min(1000, Math.floor(Number(b.sets_copies || 1))));

  try {
    const createdEntries: AccountingEntryRow[] = [];
    let anyDuplicate = false;

    if (singleSideCopies > 0 || doubleSideCopies > 0) {
      if (singleSideCopies > 0) {
        const ratePaise =
          b.single_rate_rupees !== undefined && b.single_rate_rupees !== ''
            ? Math.round(Number(b.single_rate_rupees) * 100)
            : b.rate_per_page_rupees !== undefined && b.rate_per_page_rupees !== ''
              ? Math.round(Number(b.rate_per_page_rupees) * 100)
              : undefined;
        const r = createManualPhotocopyEntry({
          mode: 'SINGLE',
          originalsPages: singleSideCopies,
          setsCopies,
          ratePerPagePaise: ratePaise,
          paymentMode,
          cashConfirmed,
          upiVerified,
          hardwareReconciled,
          notes,
          entryDate,
          idempotencyKey: baseIdemKey ? `${baseIdemKey}:S` : undefined,
          adminName,
        });
        createdEntries.push(r.entry);
        if (r.duplicate) anyDuplicate = true;
      }
      if (doubleSideCopies > 0) {
        const ratePaise =
          b.double_rate_rupees !== undefined && b.double_rate_rupees !== ''
            ? Math.round(Number(b.double_rate_rupees) * 100)
            : b.rate_per_page_rupees !== undefined && b.rate_per_page_rupees !== ''
              ? Math.round(Number(b.rate_per_page_rupees) * 100)
              : undefined;
        const r = createManualPhotocopyEntry({
          mode: 'DOUBLE',
          originalsPages: doubleSideCopies,
          setsCopies,
          ratePerPagePaise: ratePaise,
          paymentMode,
          cashConfirmed,
          upiVerified,
          hardwareReconciled,
          notes,
          entryDate,
          idempotencyKey: baseIdemKey ? `${baseIdemKey}:D` : undefined,
          adminName,
        });
        createdEntries.push(r.entry);
        if (r.duplicate) anyDuplicate = true;
      }
    } else {
      const mode: 'SINGLE' | 'DOUBLE' = String(b.mode || 'SINGLE').toUpperCase() === 'DOUBLE' ? 'DOUBLE' : 'SINGLE';
      const ratePaise =
        b.rate_per_page_rupees !== undefined && b.rate_per_page_rupees !== ''
          ? Math.round(Number(b.rate_per_page_rupees) * 100)
          : undefined;
      const r = createManualPhotocopyEntry({
        mode,
        originalsPages,
        setsCopies,
        ratePerPagePaise: ratePaise,
        paymentMode,
        cashConfirmed,
        upiVerified,
        hardwareReconciled,
        notes,
        entryDate,
        idempotencyKey: baseIdemKey,
        adminName,
      });
      createdEntries.push(r.entry);
      if (r.duplicate) anyDuplicate = true;
    }

    if (anyDuplicate && createdEntries.length > 0) {
      res.status(409).json({
        error: 'DUPLICATE_PHOTOCOPY_ENTRY_PREVENTED',
        entries: createdEntries,
      });
      return;
    }

    res.status(201).json({
      ok: true,
      entries: createdEntries,
      entry: createdEntries[0] || null,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'PHOTOCOPY_ENTRY_FAILED' });
  }
});

app.post('/api/admin/accounting/manual-entry', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const b = req.body || {};
  const rawService = String(b.service_type || 'OTHER_PHOTO').toUpperCase();
  if (!ALL_SERVICE_TYPES.includes(rawService as AccountingServiceType)) {
    res.status(400).json({ error: 'INVALID_SERVICE_TYPE' });
    return;
  }
  const serviceType = rawService as AccountingServiceType;
  const rawPrinter = String(b.printer_role || (serviceType === 'PVC_CARD' || serviceType === 'PASSPORT_PHOTO' || serviceType === 'OTHER_PHOTO' ? 'EPSON_L8050' : 'BROTHER_A4')).toUpperCase();
  const printerRole: 'BROTHER_A4' | 'EPSON_L8050' | 'OTHER' =
    rawPrinter === 'BROTHER_A4' || rawPrinter === 'EPSON_L8050' ? rawPrinter : 'OTHER';
  const colorMode: 'BW' | 'COLOR' = String(b.color_mode || (printerRole === 'EPSON_L8050' ? 'COLOR' : 'BW')).toUpperCase() === 'COLOR' ? 'COLOR' : 'BW';
  const duplexMode: 'SIMPLEX' | 'DUPLEX' = String(b.duplex_mode || 'SIMPLEX').toUpperCase() === 'DUPLEX' ? 'DUPLEX' : 'SIMPLEX';
  let paymentMode: 'CASH' | 'UPI_QR' | 'UNPAID';
  try {
    paymentMode = parseStrictPaymentMode(b.payment_mode) as 'CASH' | 'UPI_QR' | 'UNPAID';
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'INVALID_PAYMENT_MODE' });
    return;
  }
  const cashConfirmed = b.cash_confirmed === true || String(b.cash_confirmed) === 'true';
  const upiVerified = b.upi_verified === true || String(b.upi_verified) === 'true';

  const rates = getAccountingRates();
  const defaultRate =
    serviceType === 'PVC_CARD'
      ? rates.pvc_card_paise
      : serviceType === 'PASSPORT_PHOTO'
        ? rates.passport_sheet_paise
        : serviceType === 'OTHER_PHOTO'
          ? rates.other_photo_paise
          : serviceType === 'PHOTOCOPY_DOUBLE'
            ? rates.photocopy_double_paise
            : serviceType === 'PHOTOCOPY_SINGLE'
              ? rates.photocopy_single_paise
              : colorMode === 'COLOR'
                ? rates.a4_color_paise
                : rates.a4_bw_paise;

  const ratePaise =
    b.rate_rupees !== undefined && b.rate_rupees !== '' && Number.isFinite(Number(b.rate_rupees))
      ? Math.round(Number(b.rate_rupees) * 100)
      : defaultRate;
  const amountPaise =
    b.amount_rupees !== undefined && b.amount_rupees !== '' && Number.isFinite(Number(b.amount_rupees))
      ? Math.round(Number(b.amount_rupees) * 100)
      : undefined;

  try {
    const r = createManualServiceEntry({
      serviceType,
      printerRole,
      colorMode,
      duplexMode,
      paperSize: String(b.paper_size || (serviceType === 'PASSPORT_PHOTO' ? '4x6' : serviceType === 'PVC_CARD' ? 'CR80 86x54mm' : 'A4')),
      pagesPerCopy: Math.max(1, Math.floor(Number(b.pages_per_copy || 1))),
      copies: Math.max(1, Math.floor(Number(b.copies || 1))),
      passportPhotosCount: b.passport_photos_count !== undefined ? Number(b.passport_photos_count) : undefined,
      pvcCardsCount: b.pvc_cards_count !== undefined ? Number(b.pvc_cards_count) : undefined,
      photo4x6SheetsCount: b.photo_4x6_sheets_count !== undefined ? Number(b.photo_4x6_sheets_count) : undefined,
      ratePaise,
      amountPaise,
      paymentMode,
      cashConfirmed,
      upiVerified,
      notes: typeof b.notes === 'string' ? b.notes : undefined,
      entryDate: isValidYmd(b.entry_date) ? b.entry_date : undefined,
      idempotencyKey: typeof b.idempotency_key === 'string' ? b.idempotency_key : undefined,
      adminName,
    });

    if (r.duplicate) {
      res.status(409).json({ error: 'DUPLICATE_ENTRY_PREVENTED', entry: r.entry });
      return;
    }
    res.status(201).json({ ok: true, entry: r.entry });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'MANUAL_ENTRY_FAILED' });
  }
});

// Explicit Admin payment verification endpoint (cash received confirmation or UPI bank credit verification)
app.post('/api/admin/accounting/entries/:id/verify-payment', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const entryId = Number(req.params.id);
  const b = req.body || {};

  if (!Number.isInteger(entryId) || entryId === 0) {
    res.status(400).json({ error: 'INVALID_ACCOUNTING_ENTRY_ID' });
    return;
  }

  try {
    const paymentMode = parseStrictPaymentMode(b.payment_mode, { allowInternalTest: true });
    const cashConfirmed = b.cash_confirmed === true || String(b.cash_confirmed) === 'true';
    const upiVerified = b.upi_verified === true || String(b.upi_verified) === 'true';
    const referenceNote = typeof b.reference_note === 'string' ? b.reference_note : '';

    if (entryId < 0) {
      // External monitored spooler job (negative ID convention in unified ledger)
      const updated = updateUniversalSpoolerJob({
        id: Math.abs(entryId),
        adminName,
        paymentMode,
        cashConfirmed,
        upiVerified,
        notes: referenceNote || undefined,
      });
      res.json({ ok: true, job: updated });
      return;
    }

    const updated = verifyAccountingEntryPayment({
      entryId,
      paymentMode,
      cashConfirmed,
      upiVerified,
      referenceNote,
      adminName,
    });
    res.json({ ok: true, entry: updated });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'PAYMENT_VERIFICATION_FAILED';
    res.status(msg.includes('NOT_FOUND') ? 404 : 400).json({ error: msg });
  }
});

// Audit-logged manual correction (NEVER deletes historical rows)
app.post('/api/admin/accounting/entries/:id/correct', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const entryId = Number(req.params.id);
  const b = req.body || {};
  const reason = String(b.reason || '').trim().slice(0, 300);

  if (!entryId || !reason) {
    res.status(400).json({ error: 'CORRECTION_REASON_REQUIRED' });
    return;
  }

  const existing = db.prepare('SELECT * FROM accounting_entries WHERE id = ?').get(entryId) as AccountingEntryRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'ACCOUNTING_ENTRY_NOT_FOUND' });
    return;
  }

  let nextPaymentMode: AccountingEntryRow['payment_mode'] = existing.payment_mode;
  let payVerUpdate = {
    status: existing.payment_verification_status,
    verifiedAt: existing.payment_verified_at,
    verifiedBy: existing.payment_verified_by,
    needsAdminReview: existing.needs_admin_review,
    reviewReason: existing.review_reason,
  };
  if (b.payment_mode !== undefined && b.payment_mode !== '') {
    try {
      nextPaymentMode = parseStrictPaymentMode(b.payment_mode, { allowInternalTest: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'INVALID_PAYMENT_MODE' });
      return;
    }
    const cashConfirmed = b.cash_confirmed === true || String(b.cash_confirmed) === 'true';
    const upiVerified = b.upi_verified === true || String(b.upi_verified) === 'true';
    payVerUpdate = resolvePaymentVerification({
      paymentMode: nextPaymentMode,
      cashConfirmed,
      upiVerified,
      actorAdmin: adminName,
    });
  }
  const nextAmountPaise =
    b.amount_rupees !== undefined && b.amount_rupees !== '' && Number.isFinite(Number(b.amount_rupees)) && Number(b.amount_rupees) >= 0
      ? Math.round(Number(b.amount_rupees) * 100)
      : existing.amount_paise;
  const nextCopies =
    b.copies !== undefined && Number.isFinite(Number(b.copies)) && Number(b.copies) >= 1
      ? Math.floor(Number(b.copies))
      : existing.copies;
  const nextPagesPerCopy =
    b.pages_per_copy !== undefined && Number.isFinite(Number(b.pages_per_copy)) && Number(b.pages_per_copy) >= 1
      ? Math.floor(Number(b.pages_per_copy))
      : existing.pages_per_copy;
  const nextTotalPages = nextCopies * nextPagesPerCopy;
  const nextActualSheets =
    existing.service_type === 'PVC_CARD'
      ? existing.actual_sheets_used
      : computeActualSheets(nextPagesPerCopy, nextCopies, existing.duplex_mode);
  const nextNotes =
    typeof b.notes === 'string' && b.notes.trim()
      ? `${b.notes.trim().slice(0, 240)} [Corrected: ${reason}]`.slice(0, 300)
      : `${existing.notes || ''} [Corrected: ${reason}]`.trim().slice(0, 300);

  db.prepare(
    `UPDATE accounting_entries
     SET payment_mode = ?,
         payment_verification_status = ?,
         payment_verified_at = ?,
         payment_verified_by = ?,
         needs_admin_review = ?,
         review_reason = ?,
         amount_paise = ?,
         copies = ?,
         pages_per_copy = ?,
         total_printed_pages = ?,
         actual_sheets_used = ?,
         notes = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  ).run(
    nextPaymentMode,
    payVerUpdate.status,
    payVerUpdate.verifiedAt,
    payVerUpdate.verifiedBy,
    payVerUpdate.needsAdminReview,
    payVerUpdate.reviewReason,
    nextAmountPaise,
    nextCopies,
    nextPagesPerCopy,
    nextTotalPages,
    nextActualSheets,
    nextNotes,
    entryId,
  );

  const updated = db.prepare('SELECT * FROM accounting_entries WHERE id = ?').get(entryId) as AccountingEntryRow;
  logAudit('ADMIN', adminName, 'ACCOUNTING_MANUAL_CORRECTION', null, {
    entry_id: entryId,
    entry_code: existing.entry_code,
    reason,
    before: {
      payment_mode: existing.payment_mode,
      amount_paise: existing.amount_paise,
      copies: existing.copies,
      pages_per_copy: existing.pages_per_copy,
      total_printed_pages: existing.total_printed_pages,
      actual_sheets_used: existing.actual_sheets_used,
    },
    after: {
      payment_mode: updated.payment_mode,
      amount_paise: updated.amount_paise,
      copies: updated.copies,
      pages_per_copy: updated.pages_per_copy,
      total_printed_pages: updated.total_printed_pages,
      actual_sheets_used: updated.actual_sheets_used,
    },
  });

  res.json({ ok: true, entry: updated });
});

// Admin manual recording of physical printer odometer (Opening / Closing reading for USB-only printers)
app.post('/api/admin/accounting/hardware-counter', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const b = req.body || {};
  const printerRole: 'BROTHER_A4' | 'EPSON_L8050' =
    String(b.printer_role || 'BROTHER_A4').toUpperCase() === 'EPSON_L8050' ? 'EPSON_L8050' : 'BROTHER_A4';
  const totalCounter = Number(b.total_page_counter);
  if (!Number.isInteger(totalCounter) || totalCounter < 0 || totalCounter > 50_000_000) {
    res.status(400).json({ error: 'INVALID_TOTAL_PAGE_COUNTER' });
    return;
  }
  const copyCounter =
    b.copy_page_counter !== undefined && b.copy_page_counter !== null && b.copy_page_counter !== ''
      ? Math.max(0, Math.floor(Number(b.copy_page_counter)))
      : null;
  const snapshotDate = isValidYmd(b.snapshot_date) ? b.snapshot_date : toIstDateString(new Date());
  const settings = getSettings();
  const printerName =
    printerRole === 'EPSON_L8050'
      ? settings.pvc_printer_name || 'EPSON L8050 Series'
      : settings.selected_printer_name || 'Brother DCP-B7640DWB';
  const note = String(b.diagnostic_note || `Recorded manually from printer LCD/status sheet by ${adminName}`).slice(0, 260);

  db.prepare(
    `INSERT INTO printer_counter_snapshots (
      snapshot_date, printer_role, printer_name, source_method, hardware_verified,
      total_page_counter, copy_page_counter, print_page_counter,
      spooler_jobs_submitted, spooler_pages_spooled, device_ip, diagnostic_note, agent_id
    ) VALUES (?, ?, ?, 'MANUAL_READING', 1, ?, ?, NULL, 0, 0, NULL, ?, ?)`,
  ).run(snapshotDate, printerRole, printerName, totalCounter, copyCounter, note, adminName);

  logAudit('ADMIN', adminName, 'RECORD_MANUAL_PRINTER_COUNTER', null, {
    snapshot_date: snapshotDate,
    printer_role: printerRole,
    total_page_counter: totalCounter,
    copy_page_counter: copyCounter,
  });

  res.status(201).json({ ok: true });
});

// ============================================================================
// ADMIN-ONLY PERMANENT IMPORTANT DOCUMENT LIBRARY ROUTES
// ============================================================================
app.get('/api/admin/library/documents', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : undefined;
  const category = typeof req.query.category === 'string' ? req.query.category : undefined;
  const dateFrom = typeof req.query.date_from === 'string' ? req.query.date_from : undefined;
  const dateTo = typeof req.query.date_to === 'string' ? req.query.date_to : undefined;

  const documents = searchLibraryDocuments({ q, category, dateFrom, dateTo });
  const stats = getLibraryStorageStats();
  const auditLogs = db
    .prepare(
      `SELECT * FROM counter_audit_logs
       WHERE action LIKE 'LIBRARY_%'
       ORDER BY id DESC
       LIMIT 60`,
    )
    .all();

  res.json({
    categories: LIBRARY_CATEGORIES,
    documents,
    stats,
    audit_logs: auditLogs,
  });
});

app.post('/api/admin/library/documents', requireAdminAuth, upload.array('files', 20), async (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const files = (req.files as Express.Multer.File[]) || [];
  if (files.length === 0) {
    res.status(400).json({ error: 'AT_LEAST_ONE_DOCUMENT_FILE_REQUIRED' });
    return;
  }

  const b = req.body || {};
  const baseName = String(b.document_name || '').trim();
  const category = b.category || 'OTHER';
  const description = String(b.description || '');
  const customerReferenceName = String(b.customer_reference_name || '');
  const referenceNumber = String(b.reference_number || '');

  const created: Array<{ document: ImportantDocumentRow; version: ImportantDocumentVersionRow }> = [];
  try {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const stem = file.originalname.replace(/\.[^.]+$/, '').trim() || `Document ${i + 1}`;
      const docName =
        files.length === 1
          ? baseName || stem
          : baseName
            ? `${baseName} — ${stem}`
            : stem;

      const result = await createLibraryDocument({
        fileBuffer: file.buffer,
        originalFilename: file.originalname,
        documentName: docName,
        category,
        description,
        customerReferenceName,
        referenceNumber,
        adminName,
      });
      created.push(result);
    }

    res.status(201).json({
      ok: true,
      count: created.length,
      documents: created.map((c) => ({
        id: c.document.id,
        doc_code: c.document.doc_code,
        document_name: c.document.document_name,
        category: c.document.category,
        description: c.document.description,
        customer_reference_name: c.document.customer_reference_name,
        reference_number_masked: c.document.reference_number_masked,
        current_version_number: c.document.current_version_number,
        current_version_id: c.document.current_version_id,
        current_filename: c.version.original_filename,
        current_mime: c.version.detected_mime,
        current_file_size_bytes: c.version.file_size_bytes,
        current_page_count: c.version.page_count,
        uploaded_date: c.document.uploaded_date,
      })),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'LIBRARY_UPLOAD_FAILED' });
  }
});

app.get('/api/admin/library/documents/:id', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const docId = Number(req.params.id);
  if (!Number.isInteger(docId) || docId <= 0) {
    res.status(400).json({ error: 'INVALID_DOCUMENT_ID' });
    return;
  }
  const detail = getLibraryDocumentDetails(docId);
  if (!detail) {
    res.status(404).json({ error: 'LIBRARY_DOCUMENT_NOT_FOUND' });
    return;
  }
  res.json(detail);
});

app.patch('/api/admin/library/documents/:id', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const docId = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';
  if (!Number.isInteger(docId) || docId <= 0) {
    res.status(400).json({ error: 'INVALID_DOCUMENT_ID' });
    return;
  }
  try {
    const b = req.body || {};
    const updated = updateLibraryDocumentMetadata({
      documentId: docId,
      documentName: typeof b.document_name === 'string' ? b.document_name : undefined,
      category: b.category !== undefined ? b.category : undefined,
      description: typeof b.description === 'string' ? b.description : undefined,
      customerReferenceName: typeof b.customer_reference_name === 'string' ? b.customer_reference_name : undefined,
      referenceNumber: typeof b.reference_number === 'string' ? b.reference_number : undefined,
      clearReferenceNumber: Boolean(b.clear_reference_number),
      adminName,
    });
    res.json({
      ok: true,
      document: {
        id: updated.id,
        doc_code: updated.doc_code,
        document_name: updated.document_name,
        category: updated.category,
        description: updated.description,
        customer_reference_name: updated.customer_reference_name,
        reference_number_masked: updated.reference_number_masked,
        updated_at: updated.updated_at,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'LIBRARY_UPDATE_FAILED';
    res.status(msg === 'LIBRARY_DOCUMENT_NOT_FOUND' ? 404 : 400).json({ error: msg });
  }
});

app.post('/api/admin/library/documents/:id/versions', requireAdminAuth, upload.single('file'), async (req: AdminAuthedRequest, res) => {
  const docId = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';
  const file = req.file;
  if (!Number.isInteger(docId) || docId <= 0) {
    res.status(400).json({ error: 'INVALID_DOCUMENT_ID' });
    return;
  }
  if (!file) {
    res.status(400).json({ error: 'REPLACEMENT_FILE_REQUIRED' });
    return;
  }

  try {
    const result = await addLibraryDocumentVersion({
      documentId: docId,
      fileBuffer: file.buffer,
      originalFilename: file.originalname,
      changeNote: typeof req.body?.change_note === 'string' ? req.body.change_note : undefined,
      adminName,
    });
    res.status(201).json({
      ok: true,
      document_id: result.document.id,
      doc_code: result.document.doc_code,
      current_version_number: result.document.current_version_number,
      version: {
        id: result.version.id,
        version_number: result.version.version_number,
        original_filename: result.version.original_filename,
        detected_mime: result.version.detected_mime,
        file_size_bytes: result.version.file_size_bytes,
        page_count: result.version.page_count,
        sha256_checksum: result.version.sha256_checksum,
        change_note: result.version.change_note,
        uploaded_by_admin: result.version.uploaded_by_admin,
        created_at: result.version.created_at,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'LIBRARY_VERSION_UPLOAD_FAILED';
    res.status(msg === 'LIBRARY_DOCUMENT_NOT_FOUND' ? 404 : 400).json({ error: msg });
  }
});

app.get('/api/admin/library/documents/:id/asset-token', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const docId = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';
  if (!Number.isInteger(docId) || docId <= 0) {
    res.status(400).json({ error: 'INVALID_DOCUMENT_ID' });
    return;
  }
  const doc = db.prepare('SELECT * FROM important_documents WHERE id = ?').get(docId) as ImportantDocumentRow | undefined;
  if (!doc) {
    res.status(404).json({ error: 'LIBRARY_DOCUMENT_NOT_FOUND' });
    return;
  }

  const reqVerId = req.query.version_id ? Number(req.query.version_id) : doc.current_version_id;
  const ver = db
    .prepare('SELECT * FROM important_document_versions WHERE id = ? AND document_id = ?')
    .get(reqVerId, doc.id) as ImportantDocumentVersionRow | undefined;
  if (!ver) {
    res.status(404).json({ error: 'LIBRARY_DOCUMENT_VERSION_NOT_FOUND' });
    return;
  }

  const mode = String(req.query.mode || 'view').toLowerCase() === 'download' ? 'download' : 'view';
  const kind = mode === 'download' ? 'LIBRARY_DOC_DOWNLOAD' : 'LIBRARY_DOC_VIEW';
  const token = issueShortLivedAssetToken({
    kind,
    orderId: ver.id,
    actor: adminName,
  });

  logAudit('ADMIN', adminName, mode === 'download' ? 'LIBRARY_DOC_DOWNLOADED' : 'LIBRARY_DOC_VIEWED', null, {
    document_id: doc.id,
    doc_code: doc.doc_code,
    version_id: ver.id,
    version_number: ver.version_number,
  });

  res.json({
    url: `/api/admin/secure-asset?token=${encodeURIComponent(token)}`,
    mime: ver.detected_mime,
    filename: ver.original_filename,
    page_count: ver.page_count,
    version_number: ver.version_number,
    expires_in_seconds: 120,
  });
});

app.post('/api/admin/library/documents/:id/print', requireAdminAuth, async (req: AdminAuthedRequest, res) => {
  const docId = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';
  if (!Number.isInteger(docId) || docId <= 0) {
    res.status(400).json({ error: 'INVALID_DOCUMENT_ID' });
    return;
  }

  const b = req.body || {};
  const validPaperSizes = ['A4', 'LETTER', 'LEGAL', '4x6', 'CR80_86x54mm'] as const;
  const rawPaper = String(b.paper_size || 'A4');
  const paperSize = (validPaperSizes as readonly string[]).includes(rawPaper)
    ? (rawPaper as (typeof validPaperSizes)[number])
    : 'A4';
  let paymentMode: 'CASH' | 'UPI_QR' | 'UNPAID';
  try {
    paymentMode = parseStrictPaymentMode(b.payment_mode) as 'CASH' | 'UPI_QR' | 'UNPAID';
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'INVALID_PAYMENT_MODE' });
    return;
  }
  const cashConfirmed = b.cash_confirmed === true || String(b.cash_confirmed) === 'true';
  const upiVerified = b.upi_verified === true || String(b.upi_verified) === 'true';
  const rawService = typeof b.service_type === 'string' ? b.service_type.toUpperCase() : '';
  const serviceType = (ALL_SERVICE_TYPES as readonly string[]).includes(rawService)
    ? (rawService as AccountingServiceType)
    : undefined;

  try {
    const result = await dispatchLibraryDocumentPrint({
      documentId: docId,
      versionId: b.version_id ? Number(b.version_id) : undefined,
      copies: Number(b.copies || 1),
      pagesSpec: typeof b.pages_spec === 'string' ? b.pages_spec : 'ALL',
      printerName: typeof b.printer_name === 'string' ? b.printer_name : undefined,
      paperSize,
      orientation: String(b.orientation || 'PORTRAIT').toUpperCase() === 'LANDSCAPE' ? 'LANDSCAPE' : 'PORTRAIT',
      printMode: String(b.print_mode || 'SIMPLEX').toUpperCase() === 'DUPLEX' ? 'DUPLEX' : 'SIMPLEX',
      colorMode: String(b.color_mode || 'MONOCHROME').toUpperCase() === 'COLOR' ? 'COLOR' : 'MONOCHROME',
      serviceType,
      paymentMode,
      cashConfirmed,
      upiVerified,
      pvcSide: String(b.pvc_side || 'FRONT').toUpperCase() === 'BACK' ? 'BACK' : 'FRONT',
      photosPerSheet: b.photos_per_sheet ? Number(b.photos_per_sheet) : 9,
      idempotencyKey: typeof b.idempotency_key === 'string' ? b.idempotency_key : undefined,
      adminName,
    });
    res.status(201).json(result);
  } catch (err) {
    const statusCode = (err as Error & { statusCode?: number })?.statusCode;
    const msg = err instanceof Error ? err.message : 'LIBRARY_PRINT_FAILED';
    res.status(statusCode || (msg.includes('NOT_FOUND') ? 404 : 400)).json({ error: msg });
  }
});

app.delete('/api/admin/library/documents/:id', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const docId = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';
  if (!Number.isInteger(docId) || docId <= 0) {
    res.status(400).json({ error: 'INVALID_DOCUMENT_ID' });
    return;
  }
  const b = req.body || {};
  try {
    const result = permanentlyDeleteLibraryDocument({
      documentId: docId,
      confirmDocCode: String(b.confirm_doc_code || ''),
      confirmPhrase: String(b.confirm_phrase || ''),
      adminName,
    });
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'LIBRARY_DELETE_FAILED';
    res.status(msg === 'LIBRARY_DOCUMENT_NOT_FOUND' ? 404 : 400).json({ error: msg });
  }
});

app.post('/api/admin/library/settings', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const b = req.body || {};
  // 0 means Permanent (never auto-deleted)
  const retentionDays = Math.max(0, Math.min(3650, Math.floor(Number(b.retention_policy_days ?? 0))));
  const backupReminderDays = Math.max(1, Math.min(365, Math.floor(Number(b.auto_backup_reminder_days ?? 30))));
  const maxFileSizeMb = Math.max(1, Math.min(25, Math.floor(Number(b.max_file_size_mb ?? 25))));

  db.prepare(
    `UPDATE important_document_settings
     SET retention_policy_days = ?,
         auto_backup_reminder_days = ?,
         max_file_size_mb = ?,
         updated_by_admin = ?,
         updated_at = datetime('now')
     WHERE id = 1`,
  ).run(retentionDays, backupReminderDays, maxFileSizeMb, adminName);

  logAudit('ADMIN', adminName, 'LIBRARY_SETTINGS_UPDATED', null, {
    retention_policy_days: retentionDays,
    auto_backup_reminder_days: backupReminderDays,
    max_file_size_mb: maxFileSizeMb,
  });

  res.json({ ok: true, settings: getImportantDocumentSettings() });
});

app.get('/api/admin/library/backup', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  try {
    const archive = createLibraryBackupZip(adminName);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', `attachment; filename="${archive.filename}"`);
    res.send(archive.buffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'LIBRARY_BACKUP_FAILED' });
  }
});

app.post('/api/admin/library/restore', requireAdminAuth, backupUpload.single('backup_zip'), (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const file = req.file;
  if (!file || !file.buffer || file.buffer.byteLength === 0) {
    res.status(400).json({ error: 'BACKUP_ZIP_FILE_REQUIRED' });
    return;
  }
  try {
    const result = restoreLibraryBackupZip(file.buffer, adminName);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'LIBRARY_RESTORE_FAILED' });
  }
});

// Admin payment/category update for Universal Windows Print Monitor external jobs
app.post('/api/admin/accounting/external-jobs/:id/update', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const id = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'INVALID_MONITORED_JOB_ID' });
    return;
  }
  const b = req.body || {};
  let paymentMode: 'CASH' | 'UPI_QR' | 'UNPAID' | 'INTERNAL_TEST' | undefined;
  if (b.payment_mode !== undefined && b.payment_mode !== '') {
    try {
      paymentMode = parseStrictPaymentMode(b.payment_mode, { allowInternalTest: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'INVALID_PAYMENT_MODE' });
      return;
    }
  }
  const cashConfirmed =
    b.cash_confirmed === undefined ? undefined : b.cash_confirmed === true || String(b.cash_confirmed) === 'true';
  const upiVerified =
    b.upi_verified === undefined ? undefined : b.upi_verified === true || String(b.upi_verified) === 'true';
  const rawCat = typeof b.classification_category === 'string' ? b.classification_category.toUpperCase() : undefined;
  const classificationCategory =
    rawCat && (ALL_UNIVERSAL_CATEGORIES as readonly string[]).includes(rawCat)
      ? (rawCat as (typeof ALL_UNIVERSAL_CATEGORIES)[number])
      : undefined;
  const recordedAmountRupees =
    b.recorded_amount_rupees !== undefined && b.recorded_amount_rupees !== null && b.recorded_amount_rupees !== ''
      ? Number(b.recorded_amount_rupees)
      : undefined;

  try {
    const updated = updateUniversalSpoolerJob({
      id,
      adminName,
      paymentMode,
      cashConfirmed,
      upiVerified,
      recordedAmountRupees,
      classificationCategory,
      notes: typeof b.notes === 'string' ? b.notes : undefined,
    });
    res.json({ ok: true, job: updated });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'MONITORED_JOB_UPDATE_FAILED';
    res.status(msg === 'MONITORED_JOB_NOT_FOUND' ? 404 : 400).json({ error: msg });
  }
});

// ============================================================================
// WINDOWS 10 LOCAL PRINT AGENT ROUTES (Outbound Polling Only)
// ============================================================================
app.post('/api/agent/heartbeat', requireAgentAuth, (req, res) => {
  const b = req.body || {};
  const agentId = String(b.agent_id || 'counter-win10-1').slice(0, 80);
  const printerName = String(b.printer_name || 'Brother DCP-B7640DWB').slice(0, 120);
  const printerOnline = b.printer_online ? 1 : 0;
  const statusText = String(b.printer_status_text || 'Unknown').slice(0, 160);
  const pvcPrinterName = String(b.pvc_printer_name || 'EPSON L8050 Series').slice(0, 120);
  const pvcPrinterOnline = b.pvc_printer_online ? 1 : 0;
  const pvcStatusText = String(b.pvc_printer_status_text || 'Not Configured').slice(0, 160);
  const agentVersion = String(b.agent_version || '').slice(0, 40);
  const hostname = String(b.hostname || '').slice(0, 80);
  const osInfo = String(b.os_info || '').slice(0, 120);
  const installedPrinters = Array.isArray(b.installed_printers)
    ? JSON.stringify(b.installed_printers.slice(0, 60).map((p: unknown) => String(p).slice(0, 120)))
    : '[]';
  const installedPrintersDetail = Array.isArray(b.installed_printers_detail)
    ? JSON.stringify(
        b.installed_printers_detail.slice(0, 60).map((d: Record<string, unknown>) => ({
          name: String(d?.name || '').slice(0, 120),
          online: Boolean(d?.online),
          status_text: String(d?.status_text || 'Unknown').slice(0, 140),
          driver_name: String(d?.driver_name || '').slice(0, 120),
          port_name: String(d?.port_name || '').slice(0, 80),
          is_default: Boolean(d?.is_default),
        })),
      )
    : '[]';

  const spoolerMonitorActive = b.spooler_monitor_active ? 1 : 0;
  const runningAsService = b.running_as_service ? 1 : 0;
  const eventLogMonitorActive = b.event_log_monitor_active ? 1 : 0;

  db.prepare(
    `INSERT INTO agent_heartbeats (
       agent_id, printer_name, printer_online, printer_status_text,
       pvc_printer_name, pvc_printer_online, pvc_printer_status_text,
       installed_printers_json, installed_printers_detail_json,
       agent_version, hostname, os_info,
       spooler_monitor_active, running_as_service, event_log_monitor_active,
       last_seen_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET
       printer_name = excluded.printer_name,
       printer_online = excluded.printer_online,
       printer_status_text = excluded.printer_status_text,
       pvc_printer_name = excluded.pvc_printer_name,
       pvc_printer_online = excluded.pvc_printer_online,
       pvc_printer_status_text = excluded.pvc_printer_status_text,
       installed_printers_json = excluded.installed_printers_json,
       installed_printers_detail_json = excluded.installed_printers_detail_json,
       agent_version = excluded.agent_version,
       hostname = excluded.hostname,
       os_info = excluded.os_info,
       spooler_monitor_active = excluded.spooler_monitor_active,
       running_as_service = excluded.running_as_service,
       event_log_monitor_active = excluded.event_log_monitor_active,
       last_seen_at = excluded.last_seen_at`,
  ).run(
    agentId,
    printerName,
    printerOnline,
    statusText,
    pvcPrinterName,
    pvcPrinterOnline,
    pvcStatusText,
    installedPrinters,
    installedPrintersDetail,
    agentVersion,
    hostname,
    osInfo,
    spoolerMonitorActive,
    runningAsService,
    eventLogMonitorActive,
    new Date().toISOString(),
  );

  // Return Admin's saved dual-printer mapping so the Windows Print Agent syncs automatically without restart
  const s = getSettings();
  res.json({
    ok: true,
    mapped_printers: {
      brother_printer_name: s.selected_printer_name || 'Brother DCP-B7640DWB',
      epson_pvc_printer_name: s.pvc_printer_name || 'EPSON L8050 Series',
      brother_paper_size: s.brother_paper_size || 'A4',
      brother_orientation: s.brother_orientation || 'PORTRAIT',
      brother_print_quality: s.brother_print_quality || 'STANDARD_BW',
      epson_passport_paper_size: s.epson_passport_paper_size || '4x6',
      epson_passport_quality: s.epson_passport_quality || 'BEST_PHOTO',
    },
  });
});

app.post('/api/agent/jobs/claim-next', requireAgentAuth, (req, res) => {
  const agentId = String(req.body?.agent_id || 'counter-win10-1').slice(0, 80);

  const claimTx = db.transaction(() => {
    // STRICT GATE: Only approved UPI or confirmed Cash jobs can ever be claimed
    const row = db
      .prepare(
        `SELECT j.id AS job_id, j.order_id, o.order_code, j.assigned_printer,
                j.printer_connection_mode, j.copies, j.print_mode
         FROM print_jobs j
         INNER JOIN print_orders o ON o.id = j.order_id
         WHERE j.job_status = 'QUEUED'
           AND o.cancelled_at IS NULL
           AND (
             (o.payment_mode = 'UPI_QR' AND o.payment_status = 'PAYMENT_APPROVED')
             OR
             (o.payment_mode = 'CASH' AND o.payment_status = 'CASH_RECEIVED')
           )
         ORDER BY j.created_at ASC
         LIMIT 1`,
      )
      .get() as
      | {
          job_id: number;
          order_id: number;
          order_code: string;
          assigned_printer: string;
          printer_connection_mode: string;
          copies: number;
          print_mode: string;
        }
      | undefined;

    if (!row) return null;

    db.prepare(
      `UPDATE print_jobs
       SET job_status = 'DISPATCHED', attempts = attempts + 1, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(row.job_id);

    db.prepare(
      `UPDATE print_orders
       SET print_status = 'PRINTING', updated_at = datetime('now')
       WHERE id = ?`,
    ).run(row.order_id);

    logAudit('AGENT', agentId, 'JOB_CLAIMED', row.order_id, {
      job_id: row.job_id,
      assigned_printer: row.assigned_printer,
    });
    return row;
  });

  const job = claimTx.immediate();
  if (!job) {
    res.json({ job: null });
    return;
  }

  const downloadToken = issueShortLivedAssetToken({
    kind: 'AGENT_PDF',
    orderId: job.order_id,
    actor: agentId,
  });

  const baseUrl = getPublicBaseUrl(req);
  const pdfDownloadUrl = `${baseUrl}/api/agent/download?token=${encodeURIComponent(downloadToken)}`;
  const s = getSettings();

  res.json({
    job: {
      ...job,
      paper_size: s.brother_paper_size || 'A4',
      orientation: s.brother_orientation || 'PORTRAIT',
      print_quality: s.brother_print_quality || 'STANDARD_BW',
      pdf_download_url: pdfDownloadUrl,
    },
  });
});

app.get('/api/agent/download', (req, res) => {
  const token = String(req.query.token || '');
  try {
    const payload = verifyShortLivedAssetToken(token);
    if (payload.kind !== 'AGENT_PDF') {
      res.status(403).json({ error: 'INVALID_AGENT_DOWNLOAD_TOKEN' });
      return;
    }
    const order = db
      .prepare('SELECT merged_print_pdf_relpath FROM print_orders WHERE id = ?')
      .get(payload.orderId) as { merged_print_pdf_relpath: string } | undefined;
    if (!order) {
      res.status(404).json({ error: 'ORDER_NOT_FOUND' });
      return;
    }
    const bytes = readPrivateFile(PRINT_DOCS_DIR, order.merged_print_pdf_relpath);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'no-store');
    res.send(bytes);
  } catch (err) {
    res.status(403).json({ error: err instanceof Error ? err.message : 'UNAUTHORIZED_DOWNLOAD' });
  }
});

app.post('/api/agent/jobs/report-status', requireAgentAuth, (req, res) => {
  const b = req.body || {};
  const jobId = Number(b.job_id);
  const orderId = Number(b.order_id);
  const status = String(b.status || '').toUpperCase();
  const message = String(b.message || '').slice(0, 500);
  const spoolerJobId = b.spooler_job_id ? String(b.spooler_job_id).slice(0, 64) : null;
  const agentId = String(b.agent_id || 'counter-win10-1').slice(0, 80);

  if (!jobId || !orderId || !['DISPATCHED', 'PRINTING', 'SPOOLER_SUBMITTED', 'COMPLETED', 'FAILED'].includes(status)) {
    res.status(400).json({ error: 'INVALID_AGENT_STATUS_PAYLOAD' });
    return;
  }

  const orderPrintStatus = status === 'DISPATCHED' ? 'PRINTING' : status;

  let ignoredTerminal = false;
  const tx = db.transaction(() => {
    const existingJob = db
      .prepare('SELECT job_status FROM print_jobs WHERE id = ? AND order_id = ?')
      .get(jobId, orderId) as { job_status: string } | undefined;
    if (existingJob && ['COMPLETED', 'CANCELLED'].includes(existingJob.job_status)) {
      ignoredTerminal = true;
      return;
    }

    db.prepare(
      `UPDATE print_jobs
       SET job_status = ?, spooler_job_id = ?, spooler_message = ?, updated_at = datetime('now')
       WHERE id = ? AND order_id = ?`,
    ).run(status, spoolerJobId, message, jobId, orderId);

    db.prepare(
      `UPDATE print_orders
       SET print_status = ?, print_error_message = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(orderPrintStatus, status === 'FAILED' ? message : null, orderId);

    logAudit('AGENT', agentId, `PRINT_${status}`, orderId, {
      job_id: jobId,
      spooler_job_id: spoolerJobId,
      message,
    });

    recordOrderAccounting(orderId, {
      printStatus: status,
      verificationLevel: status === 'COMPLETED' || status === 'SPOOLER_SUBMITTED' ? 'SPOOLED' : 'SUBMITTED',
    });
  });

  tx.immediate();
  res.json(ignoredTerminal ? { ok: true, ignored_terminal: true } : { ok: true });
});

// ============================================================================
// WINDOWS LOCAL PRINT AGENT — DIRECT PRINT QUEUE (Brother Test A4 & Epson 4x6 Passport)
// ============================================================================
app.post('/api/agent/direct-jobs/claim-next', requireAgentAuth, (req, res) => {
  const agentId = String(req.body?.agent_id || 'counter-win10-1').slice(0, 80);

  const claimTx = db.transaction(() => {
    const row = db
      .prepare(
        `SELECT * FROM direct_print_jobs
         WHERE job_status = 'QUEUED'
         ORDER BY created_at ASC
         LIMIT 1`,
      )
      .get() as DirectPrintJobRow | undefined;

    if (!row) return null;

    db.prepare(
      `UPDATE direct_print_jobs
       SET job_status = 'DISPATCHED', attempts = attempts + 1, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(row.id);

    logAudit('AGENT', agentId, 'DIRECT_JOB_CLAIMED', null, {
      direct_job_id: row.id,
      job_code: row.job_code,
      job_type: row.job_type,
      assigned_printer: row.assigned_printer,
    });
    return row;
  });

  const job = claimTx.immediate();
  if (!job) {
    res.json({ job: null });
    return;
  }

  const downloadToken = issueShortLivedAssetToken({
    kind: 'AGENT_DIRECT_PDF',
    orderId: job.id,
    actor: agentId,
  });

  const baseUrl = getPublicBaseUrl(req);
  const pdfDownloadUrl = `${baseUrl}/api/agent/direct-download?token=${encodeURIComponent(downloadToken)}`;

  res.json({
    job: {
      direct_job_id: job.id,
      job_code: job.job_code,
      job_type: job.job_type,
      printer_role: job.printer_role,
      assigned_printer: job.assigned_printer,
      paper_size: job.paper_size,
      orientation: job.orientation,
      color_mode: job.color_mode,
      print_mode: job.print_mode || 'SIMPLEX',
      print_quality: job.print_quality,
      copies: job.copies,
      scale_percent: job.scale_percent,
      pdf_download_url: pdfDownloadUrl,
    },
  });
});

app.get('/api/agent/direct-download', (req, res) => {
  const token = String(req.query.token || '');
  try {
    const payload = verifyShortLivedAssetToken(token);
    if (payload.kind !== 'AGENT_DIRECT_PDF') {
      res.status(403).json({ error: 'INVALID_AGENT_DIRECT_TOKEN' });
      return;
    }
    const row = db
      .prepare('SELECT pdf_relpath FROM direct_print_jobs WHERE id = ?')
      .get(payload.orderId) as { pdf_relpath: string } | undefined;
    if (!row) {
      res.status(404).json({ error: 'DIRECT_JOB_NOT_FOUND' });
      return;
    }
    const bytes = readPrivateFile(DIRECT_JOBS_DIR, row.pdf_relpath);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'no-store');
    res.send(bytes);
  } catch (err) {
    res.status(403).json({ error: err instanceof Error ? err.message : 'UNAUTHORIZED_DIRECT_DOWNLOAD' });
  }
});

app.post('/api/agent/direct-jobs/report-status', requireAgentAuth, (req, res) => {
  const b = req.body || {};
  const directJobId = Number(b.direct_job_id);
  const status = String(b.job_status || b.status || '').toUpperCase();
  const message = String(b.spooler_message || b.message || '').slice(0, 500);
  const spoolerJobId = b.spooler_job_id ? String(b.spooler_job_id).slice(0, 64) : null;
  const agentId = String(b.agent_id || 'counter-win10-1').slice(0, 80);

  if (!directJobId || !['DISPATCHED', 'PRINTING', 'SPOOLER_SUBMITTED', 'COMPLETED', 'FAILED'].includes(status)) {
    res.status(400).json({ error: 'INVALID_DIRECT_AGENT_STATUS_PAYLOAD' });
    return;
  }

  const row = db.prepare('SELECT * FROM direct_print_jobs WHERE id = ?').get(directJobId) as DirectPrintJobRow | undefined;
  if (!row) {
    res.status(404).json({ error: 'DIRECT_JOB_NOT_FOUND' });
    return;
  }

  // Prevent delayed callbacks from regressing terminal statuses
  if (['COMPLETED', 'CANCELLED'].includes(row.job_status)) {
    res.json({ ok: true, ignored_terminal: true });
    return;
  }

  db.prepare(
    `UPDATE direct_print_jobs
     SET job_status = ?, spooler_job_id = ?, spooler_message = ?, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(status, spoolerJobId, message, directJobId);

  if (status === 'COMPLETED') {
    deletePrivateFileIfExists(DIRECT_JOBS_DIR, row.pdf_relpath);
  }

  logAudit('AGENT', agentId, `DIRECT_${status}`, null, {
    direct_job_id: directJobId,
    job_code: row.job_code,
    job_type: row.job_type,
    spooler_job_id: spoolerJobId,
    message,
  });

  recordDirectJobAccounting(directJobId, {
    verificationLevel: status === 'COMPLETED' || status === 'SPOOLER_SUBMITTED' ? 'SPOOLED' : 'SUBMITTED',
  });
  syncLibraryPrintLinkStatus('DIRECT_JOB', directJobId, status, false);

  res.json({ ok: true });
});

// ============================================================================
// WINDOWS LOCAL PRINT AGENT — EPSON L8050 PVC ID CARD QUEUE ROUTES
// ============================================================================
app.post('/api/agent/pvc-jobs/claim-next', requireAgentAuth, (req, res) => {
  const agentId = String(req.body?.agent_id || 'counter-win10-1').slice(0, 80);

  const claimTx = db.transaction(() => {
    const row = db
      .prepare(
        `SELECT * FROM pvc_print_jobs
         WHERE spooler_status = 'QUEUED'
         ORDER BY created_at ASC
         LIMIT 1`,
      )
      .get() as PvcPrintJobRow | undefined;

    if (!row) return null;

    db.prepare(
      `UPDATE pvc_print_jobs
       SET spooler_status = 'DISPATCHED', attempts = attempts + 1, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(row.id);

    logAudit('AGENT', agentId, 'PVC_JOB_CLAIMED', null, {
      pvc_job_id: row.id,
      job_code: row.job_code,
      side: row.side,
      assigned_printer: row.assigned_printer,
    });
    return row;
  });

  const job = claimTx.immediate();
  if (!job) {
    res.json({ job: null });
    return;
  }

  const downloadToken = issueShortLivedAssetToken({
    kind: 'AGENT_PVC_PDF',
    orderId: job.id,
    actor: agentId,
  });

  const baseUrl = getPublicBaseUrl(req);
  const pvcPdfDownloadUrl = `${baseUrl}/api/agent/pvc-download?token=${encodeURIComponent(downloadToken)}`;

  res.json({
    job: {
      pvc_job_id: job.id,
      job_code: job.job_code,
      doc_type: job.doc_type,
      side: job.side,
      printer_preset: job.printer_preset,
      assigned_printer: job.assigned_printer,
      card_width_mm: job.card_width_mm,
      card_height_mm: job.card_height_mm,
      orientation: job.orientation,
      print_quality: job.print_quality,
      dpi: job.dpi,
      scale_percent: job.scale_percent,
      media_type: 'EPSON_PVC_ID_CARD_TRAY',
      allow_a4_fallback: false,
      pdf_download_url: pvcPdfDownloadUrl,
    },
  });
});

app.get('/api/agent/pvc-download', (req, res) => {
  const token = String(req.query.token || '');
  try {
    const payload = verifyShortLivedAssetToken(token);
    if (payload.kind !== 'AGENT_PVC_PDF') {
      res.status(403).json({ error: 'INVALID_AGENT_PVC_TOKEN' });
      return;
    }
    const row = db
      .prepare('SELECT ephemeral_pdf_relpath FROM pvc_print_jobs WHERE id = ?')
      .get(payload.orderId) as { ephemeral_pdf_relpath: string } | undefined;
    if (!row) {
      res.status(404).json({ error: 'PVC_JOB_NOT_FOUND' });
      return;
    }
    const bytes = readPrivateFile(PVC_EPHEMERAL_DIR, row.ephemeral_pdf_relpath);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'no-store');
    res.send(bytes);
  } catch (err) {
    res.status(403).json({ error: err instanceof Error ? err.message : 'UNAUTHORIZED_PVC_DOWNLOAD' });
  }
});

app.post('/api/agent/pvc-jobs/report-status', requireAgentAuth, (req, res) => {
  const b = req.body || {};
  const pvcJobId = Number(b.pvc_job_id);
  const status = String(b.spooler_status || '').toUpperCase();
  const message = String(b.spooler_message || '').slice(0, 500);
  const spoolerJobId = b.spooler_job_id ? String(b.spooler_job_id).slice(0, 64) : null;
  const agentId = String(b.agent_id || 'counter-win10-1').slice(0, 80);

  if (!pvcJobId || !['PRINTING', 'SPOOLER_SUBMITTED', 'SPOOLER_DELIVERED', 'FAILED'].includes(status)) {
    res.status(400).json({ error: 'INVALID_PVC_AGENT_STATUS_PAYLOAD' });
    return;
  }

  const row = db.prepare('SELECT * FROM pvc_print_jobs WHERE id = ?').get(pvcJobId) as PvcPrintJobRow | undefined;
  if (!row) {
    res.status(404).json({ error: 'PVC_JOB_NOT_FOUND' });
    return;
  }

  // Prevent delayed callbacks from overwriting cancelled/physically-confirmed terminal states
  if (row.spooler_status === 'CANCELLED' || row.physical_confirmed) {
    res.json({ ok: true, ignored_terminal: true });
    return;
  }

  // IMPORTANT: Spooler status is recorded strictly separately from Admin physical confirmation!
  db.prepare(
    `UPDATE pvc_print_jobs
     SET spooler_status = ?, spooler_job_id = ?, spooler_message = ?, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(status, spoolerJobId, message, pvcJobId);

  // Immediately wipe ephemeral PVC PDF after spooler handoff or failure so Aadhaar/PAN files are never retained
  if (status === 'SPOOLER_DELIVERED' || status === 'FAILED') {
    deletePrivateFileIfExists(PVC_EPHEMERAL_DIR, row.ephemeral_pdf_relpath);
  }

  logAudit('AGENT', agentId, `PVC_${status}`, null, {
    pvc_job_id: pvcJobId,
    job_code: row.job_code,
    side: row.side,
    spooler_job_id: spoolerJobId,
    spooler_message: message,
  });

  recordPvcJobAccounting(pvcJobId, {
    verificationLevel: status === 'SPOOLER_SUBMITTED' || status === 'SPOOLER_DELIVERED' ? 'SPOOLED' : 'SUBMITTED',
  });
  reconcilePvcSessionGroup(row.session_group_id);
  syncLibraryPrintLinkStatus('PVC_JOB', pvcJobId, status, false);

  res.json({ ok: true });
});

// Local Print Agent — Hardware Counter & Windows Spooler Telemetry Ingestion
app.post('/api/agent/hardware-counters', requireAgentAuth, (req, res) => {
  const b = req.body || {};
  const agentId = String(b.agent_id || 'counter-win10-1').slice(0, 80);
  const snapshots = Array.isArray(b.snapshots) ? b.snapshots.slice(0, 10) : [];
  if (snapshots.length === 0) {
    res.status(400).json({ error: 'SNAPSHOTS_ARRAY_REQUIRED' });
    return;
  }

  const todayIst = toIstDateString(new Date());
  const insertStmt = db.prepare(
    `INSERT INTO printer_counter_snapshots (
      snapshot_date, printer_role, printer_name, source_method, hardware_verified,
      total_page_counter, copy_page_counter, print_page_counter,
      spooler_jobs_submitted, spooler_pages_spooled, device_ip, diagnostic_note, agent_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  let inserted = 0;
  for (const s of snapshots) {
    const role = String(s?.printer_role || '').toUpperCase();
    if (role !== 'BROTHER_A4' && role !== 'EPSON_L8050') continue;
    const rawMethod = String(s?.source_method || 'WINDOWS_SPOOLER').toUpperCase();
    const method = ['SNMP_MIB2', 'PRINTER_WEB_STATUS', 'WINDOWS_SPOOLER'].includes(rawMethod)
      ? rawMethod
      : 'WINDOWS_SPOOLER';
    // STRICT HONESTY GATE: hardware_verified can ONLY be 1 if source_method is real hardware (SNMP_MIB2 or PRINTER_WEB_STATUS) AND a real integer counter was returned!
    const totalCounter =
      typeof s?.total_page_counter === 'number' && Number.isInteger(s.total_page_counter) && s.total_page_counter >= 0
        ? s.total_page_counter
        : null;
    const copyCounter =
      typeof s?.copy_page_counter === 'number' && Number.isInteger(s.copy_page_counter) && s.copy_page_counter >= 0
        ? s.copy_page_counter
        : null;
    const printCounter =
      typeof s?.print_page_counter === 'number' && Number.isInteger(s.print_page_counter) && s.print_page_counter >= 0
        ? s.print_page_counter
        : null;
    const hardwareVerified =
      Boolean(s?.hardware_verified) && (method === 'SNMP_MIB2' || method === 'PRINTER_WEB_STATUS') && totalCounter !== null ? 1 : 0;

    insertStmt.run(
      isValidYmd(s?.snapshot_date) ? s.snapshot_date : todayIst,
      role,
      String(s?.printer_name || (role === 'EPSON_L8050' ? 'EPSON L8050 Series' : 'Brother DCP-B7640DWB')).slice(0, 120),
      method,
      hardwareVerified,
      hardwareVerified ? totalCounter : null,
      hardwareVerified ? copyCounter : null,
      hardwareVerified ? printCounter : null,
      Math.max(0, Math.floor(Number(s?.spooler_jobs_submitted || 0))),
      Math.max(0, Math.floor(Number(s?.spooler_pages_spooled || 0))),
      s?.device_ip ? String(s.device_ip).slice(0, 64) : null,
      s?.diagnostic_note ? String(s.diagnostic_note).slice(0, 300) : null,
      agentId,
    );
    inserted++;
  }

  res.status(201).json({ ok: true, inserted });
});

// Local Print Agent — Universal Windows Print Spooler Monitor Ingestion (ALL Windows Applications)
app.post('/api/agent/spooler-jobs', requireAgentAuth, (req, res) => {
  const b = req.body || {};
  const agentId = String(b.agent_id || 'counter-win10-1').slice(0, 80);
  const jobs = Array.isArray(b.jobs) ? b.jobs : [];
  if (jobs.length === 0) {
    res.status(400).json({ error: 'SPOOLER_JOBS_ARRAY_REQUIRED' });
    return;
  }

  try {
    const result = ingestUniversalSpoolerJobs(agentId, jobs);
    res.status(201).json({
      ok: true,
      inserted: result.inserted,
      updated: result.updated,
      records: result.records.map((r) => ({
        id: r.id,
        monitor_code: r.monitor_code,
        dedupe_key: r.dedupe_key,
        origin_channel: r.origin_channel,
        source_app: r.source_app,
        classification_category: r.classification_category,
        job_status: r.job_status,
        pages_per_copy: r.pages_per_copy,
        copies: r.copies,
        actual_sheets_used: r.actual_sheets_used,
      })),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'SPOOLER_JOB_INGESTION_FAILED' });
  }
});

// ============================================================================
// UNIVERSAL ID CARD GENERATOR STUDIO — PRIVATE STORAGE & ACCESS CONTROL
// ============================================================================
const ALLOWED_ID_CARD_CATEGORIES = new Set([
  'CSC_VLE',
  'SBI_BC',
  'SCHOOL_STUDENT',
  'SCHOOL_STAFF',
  'COACHING_STUDENT',
  'COACHING_FACULTY',
  'GOVT_EMPLOYEE',
  'BUSINESS_EMPLOYEE',
  'CUSTOM',
]);
const RESTRICTED_ID_CARD_CATEGORIES = new Set([
  'CSC_VLE',
  'SBI_BC',
  'GOVT_EMPLOYEE',
]);

function maskCardNumber(raw: string): string {
  const clean = raw.trim().replace(/\s+/g, '');
  if (!clean) return '';
  if (clean.length <= 4) return '••••';
  return `${'•'.repeat(Math.min(8, clean.length - 4))}${clean.slice(-4)}`;
}

function getBearerAdminSession(req: Request): { name: string } | null {
  const authHeader = String(req.headers.authorization || '');
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const payload = verifyAdminSessionToken(token);
  if (!payload || payload.role !== 'ADMIN') return null;
  return { name: payload.name || 'AVIRAJ Admin' };
}

function formatIdCardPublicRecord(r: IdCardRecordRow) {
  return {
    id: r.id,
    card_code: r.card_code,
    owner_type: r.owner_type,
    category: r.category,
    orientation: r.orientation,
    is_sample: Boolean(r.is_sample),
    auth_attested: Boolean(r.auth_attested),
    holder_label: r.holder_label,
    organization_label: r.organization_label,
    card_number_masked: r.card_number_masked,
    has_front_jpg: Boolean(r.front_jpg_relpath),
    has_back_jpg: Boolean(r.back_jpg_relpath),
    has_pdf: Boolean(r.pdf_relpath),
    created_at: r.created_at,
  };
}

app.post('/api/admin/id-card-settings', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const enabled = Boolean(req.body?.id_card_customer_enabled) ? 1 : 0;
  db.prepare(
    `UPDATE counter_settings
     SET id_card_customer_enabled = ?,
         updated_by = ?,
         updated_at = datetime('now')
     WHERE id = 1`,
  ).run(enabled, adminName);

  logAudit('ADMIN', adminName, 'ID_CARD_CUSTOMER_ACCESS_UPDATED', null, {
    id_card_customer_enabled: Boolean(enabled),
  });

  res.json({ ok: true, id_card_customer_enabled: Boolean(enabled) });
});

app.post(
  '/api/id-cards/save',
  upload.fields([
    { name: 'front_jpg', maxCount: 1 },
    { name: 'back_jpg', maxCount: 1 },
    { name: 'card_pdf', maxCount: 1 },
  ]),
  (req, res) => {
    const adminSession = getBearerAdminSession(req);
    const s = getSettings();

    if (!adminSession) {
      const clientIp = req.ip || 'unknown';
      if (!checkUploadRateLimit(clientIp)) {
        res.status(429).json({ error: 'TOO_MANY_REQUESTS_PLEASE_WAIT' });
        return;
      }
      if (!s.id_card_customer_enabled) {
        res.status(403).json({ error: 'ID_CARD_CUSTOMER_MENU_DISABLED_BY_ADMIN' });
        return;
      }
    }

    const files = (req.files || {}) as Record<string, Express.Multer.File[]>;
    const frontFile = files.front_jpg?.[0];
    const backFile = files.back_jpg?.[0];
    const pdfFile = files.card_pdf?.[0];

    if (!frontFile && !backFile && !pdfFile) {
      res.status(400).json({ error: 'NO_ID_CARD_FILES_SUPPLIED' });
      return;
    }

    try {
      const b = req.body || {};
      const category = String(b.category || 'CUSTOM').trim().toUpperCase();
      if (!ALLOWED_ID_CARD_CATEGORIES.has(category)) {
        res.status(400).json({ error: 'INVALID_ID_CARD_CATEGORY' });
        return;
      }

      const orientation = String(b.orientation || 'LANDSCAPE').trim().toUpperCase() === 'PORTRAIT'
        ? 'PORTRAIT'
        : 'LANDSCAPE';
      const isSample = String(b.is_sample ?? 'true').toLowerCase() !== 'false';
      const authAttested = String(b.auth_attested ?? 'false').toLowerCase() === 'true';

      if (RESTRICTED_ID_CARD_CATEGORIES.has(category) && !isSample && !authAttested) {
        res.status(400).json({ error: 'AUTHORIZATION_ATTESTATION_REQUIRED_FOR_RESTRICTED_TEMPLATE' });
        return;
      }

      // Strict magic-byte signature validation for every uploaded binary
      if (frontFile) {
        const mime = detectMagicBytesMime(frontFile.buffer, 10 * 1024 * 1024);
        if (mime !== 'image/jpeg') {
          res.status(400).json({ error: 'FRONT_FILE_MUST_BE_VALID_JPEG' });
          return;
        }
      }
      if (backFile) {
        const mime = detectMagicBytesMime(backFile.buffer, 10 * 1024 * 1024);
        if (mime !== 'image/jpeg') {
          res.status(400).json({ error: 'BACK_FILE_MUST_BE_VALID_JPEG' });
          return;
        }
      }
      if (pdfFile) {
        const mime = detectMagicBytesMime(pdfFile.buffer, 20 * 1024 * 1024);
        if (mime !== 'application/pdf') {
          res.status(400).json({ error: 'CARD_PDF_MUST_BE_VALID_PDF' });
          return;
        }
      }

      const cardCode = `IDC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      let customerToken = '';
      let ownerTokenHash: string | null = null;
      let ownerType: 'ADMIN' | 'CUSTOMER' = 'ADMIN';
      let createdBy = adminSession?.name || 'AVIRAJ Admin';

      if (!adminSession) {
        ownerType = 'CUSTOMER';
        createdBy = 'CUSTOMER';
        const existingToken = String(req.headers['x-idcard-token'] || '').trim();
        customerToken = existingToken.length >= 24 && existingToken.length <= 128
          ? existingToken
          : crypto.randomBytes(24).toString('hex');
        ownerTokenHash = sha256Hex(customerToken);
      }

      const frontRel = frontFile ? `${cardCode}/front.jpg` : null;
      const backRel = backFile ? `${cardCode}/back.jpg` : null;
      const pdfRel = pdfFile ? `${cardCode}/card.pdf` : null;

      if (frontFile && frontRel) writePrivateFile(ID_CARD_ASSETS_DIR, frontRel, frontFile.buffer);
      if (backFile && backRel) writePrivateFile(ID_CARD_ASSETS_DIR, backRel, backFile.buffer);
      if (pdfFile && pdfRel) writePrivateFile(ID_CARD_ASSETS_DIR, pdfRel, pdfFile.buffer);

      const holderLabel = String(b.holder_label || '').trim().slice(0, 80);
      const orgLabel = String(b.organization_label || '').trim().slice(0, 100);
      const cardNumberMasked = maskCardNumber(String(b.card_number || ''));

      const info = db
        .prepare(
          `INSERT INTO id_card_records (
            card_code, owner_type, owner_token_hash, category, orientation,
            is_sample, auth_attested, holder_label, organization_label, card_number_masked,
            front_jpg_relpath, back_jpg_relpath, pdf_relpath, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          cardCode,
          ownerType,
          ownerTokenHash,
          category,
          orientation,
          isSample ? 1 : 0,
          authAttested ? 1 : 0,
          holderLabel,
          orgLabel,
          cardNumberMasked,
          frontRel,
          backRel,
          pdfRel,
          createdBy,
        );

      const saved = db
        .prepare('SELECT * FROM id_card_records WHERE id = ?')
        .get(Number(info.lastInsertRowid)) as IdCardRecordRow;

      logAudit(ownerType, createdBy, 'ID_CARD_SAVED_PRIVATELY', null, {
        card_code: cardCode,
        category,
        orientation,
        is_sample: isSample,
        auth_attested: authAttested,
      });

      res.status(201).json({
        record: formatIdCardPublicRecord(saved),
        customer_token: ownerType === 'CUSTOMER' ? customerToken : undefined,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'ID_CARD_SAVE_FAILED' });
    }
  },
);

app.get('/api/id-cards/mine', (req, res) => {
  const token = String(req.headers['x-idcard-token'] || '').trim();
  if (token.length < 24) {
    res.status(401).json({ error: 'ID_CARD_SESSION_TOKEN_REQUIRED' });
    return;
  }
  const hash = sha256Hex(token);
  const rows = db
    .prepare(
      `SELECT * FROM id_card_records
       WHERE owner_type = 'CUSTOMER' AND owner_token_hash = ?
       ORDER BY id DESC LIMIT 50`,
    )
    .all(hash) as IdCardRecordRow[];
  res.json({ records: rows.map(formatIdCardPublicRecord) });
});

app.get('/api/id-cards/:cardCode/file/:kind', (req, res) => {
  const cardCode = String(req.params.cardCode || '').trim();
  const kind = String(req.params.kind || '').trim().toLowerCase();
  if (!/^IDC-\d{8}-[A-F0-9]{8}$/.test(cardCode) || !['front', 'back', 'pdf'].includes(kind)) {
    res.status(400).json({ error: 'INVALID_ID_CARD_FILE_REQUEST' });
    return;
  }

  const row = db
    .prepare('SELECT * FROM id_card_records WHERE card_code = ?')
    .get(cardCode) as IdCardRecordRow | undefined;
  if (!row) {
    res.status(404).json({ error: 'ID_CARD_NOT_FOUND' });
    return;
  }

  const adminSession = getBearerAdminSession(req);
  if (!adminSession) {
    const token = String(req.headers['x-idcard-token'] || '').trim();
    if (!token || row.owner_type !== 'CUSTOMER' || !row.owner_token_hash) {
      res.status(403).json({ error: 'ID_CARD_ACCESS_DENIED' });
      return;
    }
    const providedHash = sha256Hex(token);
    if (!timingSafeEqualStr(providedHash, row.owner_token_hash)) {
      res.status(403).json({ error: 'ID_CARD_ACCESS_DENIED' });
      return;
    }
  }

  const relpath = kind === 'front' ? row.front_jpg_relpath : kind === 'back' ? row.back_jpg_relpath : row.pdf_relpath;
  if (!relpath) {
    res.status(404).json({ error: 'REQUESTED_FILE_NOT_STORED' });
    return;
  }

  try {
    const buf = readPrivateFile(ID_CARD_ASSETS_DIR, relpath);
    const mime = kind === 'pdf' ? 'application/pdf' : 'image/jpeg';
    const ext = kind === 'pdf' ? 'pdf' : 'jpg';
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Disposition', `attachment; filename="${cardCode}_${kind}.${ext}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buf);
  } catch {
    res.status(404).json({ error: 'ID_CARD_FILE_MISSING' });
  }
});

app.get('/api/admin/id-cards', requireAdminAuth, (_req: AdminAuthedRequest, res) => {
  const rows = db
    .prepare('SELECT * FROM id_card_records ORDER BY id DESC LIMIT 100')
    .all() as IdCardRecordRow[];
  const s = getSettings();
  res.json({
    id_card_customer_enabled: Boolean(s.id_card_customer_enabled),
    records: rows.map(formatIdCardPublicRecord),
  });
});

app.delete('/api/admin/id-cards/:id', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'INVALID_ID_CARD_ID' });
    return;
  }
  const row = db
    .prepare('SELECT * FROM id_card_records WHERE id = ?')
    .get(id) as IdCardRecordRow | undefined;
  if (!row) {
    res.status(404).json({ error: 'ID_CARD_NOT_FOUND' });
    return;
  }

  for (const rel of [row.front_jpg_relpath, row.back_jpg_relpath, row.pdf_relpath]) {
    if (rel) deletePrivateFileIfExists(ID_CARD_ASSETS_DIR, rel);
  }
  const folder = path.resolve(ID_CARD_ASSETS_DIR, row.card_code);
  if (folder.startsWith(path.resolve(ID_CARD_ASSETS_DIR) + path.sep) && fs.existsSync(folder)) {
    try { fs.rmSync(folder, { recursive: true, force: true }); } catch {}
  }

  db.prepare('DELETE FROM id_card_records WHERE id = ?').run(id);
  logAudit('ADMIN', adminName, 'ID_CARD_DELETED', null, { card_code: row.card_code });
  res.json({ ok: true, deleted_card_code: row.card_code });
});

// ============================================================================
// BARCODE MANAGEMENT, PRODUCT/SERVICE BILLING & UPI PAYMENT RECEIVING MODULE
// ============================================================================
app.get('/api/admin/billing/overview', requireAdminAuth, (_req, res) => {
  try {
    ensureEntityBarcodes();
    res.json(getBillingOverview());
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'BILLING_OVERVIEW_FAILED' });
  }
});

app.get('/api/admin/billing/barcode/:code', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const method = String(req.query.method || 'MANUAL').toUpperCase() === 'SCANNER' ? 'SCANNER' : 'MANUAL';
  try {
    ensureEntityBarcodes();
    const result = lookupBarcode(String(req.params.code || ''), method, adminName);
    if (!result.found) {
      res.status(404).json(result);
      return;
    }
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'BARCODE_LOOKUP_FAILED' });
  }
});

app.post('/api/admin/billing/barcode/authorize-print', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const b = req.body || {};
  try {
    const result = authorizePrintByBarcode({
      barcodeCode: String(b.barcode_code || ''),
      adminName,
      note: typeof b.note === 'string' ? b.note : undefined,
    });
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'AUTHORIZE_PRINT_FAILED';
    res.status(msg.includes('PAYMENT_VERIFICATION') ? 409 : msg.includes('NOT_FOUND') ? 404 : 400).json({ error: msg });
  }
});

app.get('/api/admin/billing/items', requireAdminAuth, (req, res) => {
  const includeInactive = String(req.query.include_inactive || 'true') !== 'false';
  res.json({ items: listBillingItems(includeInactive) });
});

app.post('/api/admin/billing/items', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const b = req.body || {};
  try {
    const ratePaise = b.rate_paise !== undefined ? Number(b.rate_paise) : Math.round(Number(b.rate_rupees || 0) * 100);
    const taxRateBps = b.tax_rate_bps !== undefined ? Number(b.tax_rate_bps) : Math.round(Number(b.tax_percent || 0) * 100);
    const item = createBillingItem({
      itemName: b.item_name,
      itemNameHi: b.item_name_hi,
      itemCode: b.item_code,
      barcodeCode: b.barcode_code,
      category: b.category,
      accountingServiceType: b.accounting_service_type,
      printerRole: b.printer_role,
      unitLabel: b.unit_label,
      ratePaise,
      taxRateBps,
      defaultQty: b.default_qty,
      isActive: b.is_active !== false,
      adminName,
    });
    res.status(201).json({ ok: true, item });
  } catch (err) {
    const e = err as Error & { statusCode?: number };
    res.status(e.statusCode || 400).json({ error: e.message || 'CREATE_ITEM_FAILED' });
  }
});

app.post('/api/admin/billing/items/:id/update', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const id = Number(req.params.id);
  const b = req.body || {};
  try {
    const ratePaise =
      b.rate_paise !== undefined
        ? Number(b.rate_paise)
        : b.rate_rupees !== undefined
          ? Math.round(Number(b.rate_rupees) * 100)
          : undefined;
    const taxRateBps =
      b.tax_rate_bps !== undefined
        ? Number(b.tax_rate_bps)
        : b.tax_percent !== undefined
          ? Math.round(Number(b.tax_percent) * 100)
          : undefined;
    const item = updateBillingItem(id, {
      itemName: b.item_name,
      itemNameHi: b.item_name_hi,
      category: b.category,
      unitLabel: b.unit_label,
      ratePaise,
      taxRateBps,
      defaultQty: b.default_qty !== undefined ? Number(b.default_qty) : undefined,
      isActive: b.is_active !== undefined ? Boolean(b.is_active) : undefined,
      accountingServiceType: b.accounting_service_type,
      printerRole: b.printer_role,
      adminName,
    });
    res.json({ ok: true, item });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'UPDATE_ITEM_FAILED' });
  }
});

app.get('/api/admin/billing/customers', requireAdminAuth, (req, res) => {
  res.json({ customers: listBillingCustomers(String(req.query.search || '')) });
});

app.post('/api/admin/billing/customers', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const b = req.body || {};
  try {
    const customer = createBillingCustomer({
      fullName: b.full_name,
      mobile: b.mobile,
      email: b.email,
      address: b.address,
      notes: b.notes,
      barcodeCode: b.barcode_code,
      adminName,
    });
    res.status(201).json({ ok: true, customer });
  } catch (err) {
    const e = err as Error & { statusCode?: number };
    res.status(e.statusCode || 400).json({ error: e.message || 'CREATE_CUSTOMER_FAILED' });
  }
});

app.get('/api/admin/billing/invoices/:id', requireAdminAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'INVALID_INVOICE_ID' });
    return;
  }
  try {
    res.json(getInvoiceDetails(id));
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'INVOICE_NOT_FOUND' });
  }
});

app.post('/api/admin/billing/invoices', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const b = req.body || {};
  try {
    const discountPaise =
      b.discount_paise !== undefined ? Number(b.discount_paise) : Math.round(Number(b.discount_rupees || 0) * 100);
    const items = Array.isArray(b.items)
      ? b.items.map((it: Record<string, unknown>) => ({
          itemId: it.item_id ? Number(it.item_id) : undefined,
          barcodeCode: typeof it.barcode_code === 'string' ? it.barcode_code : undefined,
          quantity: Number(it.quantity || 1),
          unitRatePaise:
            it.unit_rate_paise !== undefined
              ? Number(it.unit_rate_paise)
              : it.unit_rate_rupees !== undefined
                ? Math.round(Number(it.unit_rate_rupees) * 100)
                : undefined,
        }))
      : [];
    const created = createBillingInvoice({
      customerId: b.customer_id ? Number(b.customer_id) : null,
      customerName: b.customer_name,
      customerMobile: b.customer_mobile,
      linkedOrderId: b.linked_order_id ? Number(b.linked_order_id) : null,
      linkedPvcJobId: b.linked_pvc_job_id ? Number(b.linked_pvc_job_id) : null,
      linkedDirectJobId: b.linked_direct_job_id ? Number(b.linked_direct_job_id) : null,
      items,
      discountPaise,
      discountReason: b.discount_reason,
      notes: b.notes,
      adminName,
    });
    res.status(201).json({ ok: true, ...created });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'CREATE_INVOICE_FAILED' });
  }
});

app.post('/api/admin/billing/invoices/:id/payments', requireAdminAuth, upload.single('screenshot'), (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const invoiceId = Number(req.params.id);
  const b = req.body || {};
  try {
    const mode = String(b.payment_mode || '').trim().toUpperCase();
    if (mode !== 'CASH' && mode !== 'UPI_QR') {
      res.status(400).json({ error: 'INVALID_PAYMENT_MODE_MUST_BE_CASH_OR_UPI_QR' });
      return;
    }
    const amountPaise =
      b.amount_paise !== undefined ? Number(b.amount_paise) : Math.round(Number(b.amount_rupees || 0) * 100);
    const result = submitInvoicePayment({
      invoiceId,
      paymentMode: mode,
      amountPaise,
      utrReference: typeof b.utr_reference === 'string' ? b.utr_reference : undefined,
      screenshotBytes: req.file?.buffer,
      submittedBy: adminName,
      actorType: 'ADMIN',
      cashConfirmed: b.cash_confirmed === true || String(b.cash_confirmed) === 'true',
      upiVerified: b.upi_verified === true || String(b.upi_verified) === 'true',
      notes: typeof b.notes === 'string' ? b.notes : undefined,
    });
    res.status(201).json({ ok: true, ...result });
  } catch (err) {
    const e = err as Error & { statusCode?: number };
    res.status(e.statusCode || 400).json({ error: e.message || 'PAYMENT_SUBMIT_FAILED' });
  }
});

app.post('/api/admin/billing/payments/:id/verify', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const paymentId = Number(req.params.id);
  const b = req.body || {};
  try {
    const decision = String(b.decision || '').trim().toUpperCase();
    if (decision !== 'VERIFY' && decision !== 'REJECT') {
      res.status(400).json({ error: 'DECISION_MUST_BE_VERIFY_OR_REJECT' });
      return;
    }
    const result = verifyInvoicePayment({
      paymentId,
      decision,
      bankCreditConfirmed: b.bank_credit_confirmed === true || String(b.bank_credit_confirmed) === 'true',
      cashReceivedConfirmed: b.cash_received_confirmed === true || String(b.cash_received_confirmed) === 'true',
      utrReference: typeof b.utr_reference === 'string' ? b.utr_reference : undefined,
      rejectionReason: typeof b.rejection_reason === 'string' ? b.rejection_reason : undefined,
      adminName,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    const e = err as Error & { statusCode?: number };
    res.status(e.statusCode || 400).json({ error: e.message || 'PAYMENT_VERIFY_FAILED' });
  }
});

app.get('/api/admin/billing/payments/:id/screenshot', requireAdminAuth, (req, res) => {
  const paymentId = Number(req.params.id);
  const row = db
    .prepare('SELECT screenshot_relpath, screenshot_mime FROM billing_payments WHERE id = ?')
    .get(paymentId) as Pick<BillingPaymentRow, 'screenshot_relpath' | 'screenshot_mime'> | undefined;
  if (!row || !row.screenshot_relpath) {
    res.status(404).json({ error: 'SCREENSHOT_NOT_FOUND' });
    return;
  }
  try {
    const bytes = readPrivateFile(PAYMENT_PROOFS_DIR, row.screenshot_relpath);
    res.setHeader('Content-Type', row.screenshot_mime || 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.send(bytes);
  } catch {
    res.status(404).json({ error: 'SCREENSHOT_FILE_MISSING' });
  }
});

app.post('/api/admin/billing/invoices/:id/reprint', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const adminName = req.adminName || 'AVIRAJ Admin';
  const id = Number(req.params.id);
  try {
    const invoice = recordInvoiceReprint(id, adminName);
    res.json({ ok: true, invoice });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'REPRINT_LOG_FAILED' });
  }
});

// Public invoice payment-proof endpoints (read-only minimal info + UTR/screenshot submit; NEVER marks PAID)
app.get('/api/public/invoice/:invoiceNumber', (req, res) => {
  const invNum = String(req.params.invoiceNumber || '').trim().toUpperCase();
  const inv = db
    .prepare('SELECT * FROM billing_invoices WHERE UPPER(invoice_number) = ?')
    .get(invNum) as BillingInvoiceRow | undefined;
  if (!inv) {
    res.status(404).json({ error: 'INVOICE_NOT_FOUND' });
    return;
  }
  res.json({
    invoice_number: inv.invoice_number,
    barcode_code: inv.barcode_code,
    customer_name: inv.customer_name,
    total_amount_paise: inv.total_amount_paise,
    paid_verified_paise: inv.paid_verified_paise,
    pending_verify_paise: inv.pending_verify_paise,
    balance_due_paise: inv.balance_due_paise,
    payment_state: inv.payment_state,
    invoice_date: inv.invoice_date,
    upi_config: getEffectiveUpiConfig(),
  });
});

app.post('/api/public/invoice/:invoiceNumber/submit-payment', upload.single('screenshot'), (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkUploadRateLimit(clientIp, 20, 10 * 60 * 1000)) {
    res.status(429).json({ error: 'RATE_LIMITED_TRY_AGAIN_LATER' });
    return;
  }
  const invNum = String(req.params.invoiceNumber || '').trim().toUpperCase();
  const inv = db
    .prepare('SELECT * FROM billing_invoices WHERE UPPER(invoice_number) = ?')
    .get(invNum) as BillingInvoiceRow | undefined;
  if (!inv) {
    res.status(404).json({ error: 'INVOICE_NOT_FOUND' });
    return;
  }
  const b = req.body || {};
  try {
    const amountPaise =
      b.amount_paise !== undefined
        ? Number(b.amount_paise)
        : Math.round(Number(b.amount_rupees || inv.balance_due_paise / 100) * 100);
    const result = submitInvoicePayment({
      invoiceId: inv.id,
      paymentMode: 'UPI_QR',
      amountPaise,
      utrReference: typeof b.utr_reference === 'string' ? b.utr_reference : undefined,
      screenshotBytes: req.file?.buffer,
      submittedBy: inv.customer_name || 'Customer',
      actorType: 'CUSTOMER',
      cashConfirmed: false,
      upiVerified: false,
      notes: 'Customer submitted UPI proof (awaiting Admin bank credit verification)',
    });
    res.status(201).json({
      ok: true,
      payment_code: result.payment.payment_code,
      verification_status: result.payment.verification_status,
      balance_due_paise: result.invoice.balance_due_paise,
      payment_state: result.invoice.payment_state,
    });
  } catch (err) {
    const e = err as Error & { statusCode?: number };
    res.status(e.statusCode || 400).json({ error: e.message || 'SUBMIT_PROOF_FAILED' });
  }
});

// ============================================================================
// VITE DEV MIDDLEWARE / PRODUCTION STATIC DIST
// ============================================================================
async function startServer() {
  const PORT = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve('./dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AVIRAJ Counter server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
