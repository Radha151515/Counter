import 'dotenv/config';
import crypto from 'crypto';
import express, { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { createServer as createViteServer } from 'vite';
import { db, getSettings, logAudit, PrintOrderItemRow, PrintOrderRow, PvcPrintJobRow } from './server/db.ts';
import {
  AllowedMime,
  BUSINESS_QR_DIR,
  checkUploadRateLimit,
  deletePrivateFileIfExists,
  detectMagicBytesMime,
  hashPasswordScrypt,
  issueAdminSessionToken,
  issueCustomerOrderToken,
  issueShortLivedAssetToken,
  PAYMENT_PROOFS_DIR,
  PRINT_DOCS_DIR,
  PVC_EPHEMERAL_DIR,
  readPrivateFile,
  timingSafeEqualStr,
  verifyAdminSessionToken,
  verifyCustomerOrderToken,
  verifyPasswordScrypt,
  verifyShortLivedAssetToken,
  writePrivateFile,
} from './server/security.ts';
import { buildMasterA4PrintPdf, DocBuildItem } from './server/pdfBuilder.ts';

interface AdminAuthedRequest extends Request {
  adminName?: string;
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

// Security headers (allow iframe embedding for AI Studio preview; do not set X-Frame-Options)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // Per-file dynamic limit is also enforced from counter_settings
    files: 50,
  },
});

function generateOrderCode(): string {
  const now = new Date();
  const ymd = now.toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `AVJ-${ymd}-${rand}`;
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
    req.adminName = session.name;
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
app.get('/api/counter/settings', (_req, res) => {
  const s = getSettings();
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
  const jobs = db.prepare('SELECT * FROM print_jobs').all() as Array<{ order_id: number; [k: string]: unknown }>;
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
        last_seen_at: string;
      }
    | undefined;
  const pvcPrintJobs = db
    .prepare('SELECT * FROM pvc_print_jobs ORDER BY id DESC LIMIT 40')
    .all() as PvcPrintJobRow[];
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

  const agentOnline = heartbeat ? Date.now() - new Date(heartbeat.last_seen_at).getTime() < 20000 : false;

  let installedPrinters: string[] = [];
  try {
    const parsed = JSON.parse(heartbeat?.installed_printers_json || '[]');
    if (Array.isArray(parsed)) installedPrinters = parsed.map((p) => String(p));
  } catch {
    installedPrinters = [];
  }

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
      printer_name: heartbeat?.printer_name || settings.selected_printer_name,
      printer_online: Boolean(heartbeat?.printer_online),
      printer_status_text: heartbeat?.printer_status_text || 'Not Connected',
      pvc_printer_name: heartbeat?.pvc_printer_name || settings.pvc_printer_name,
      pvc_printer_online: Boolean(heartbeat?.pvc_printer_online),
      pvc_printer_status_text: heartbeat?.pvc_printer_status_text || 'Not Connected',
      installed_printers: installedPrinters,
      last_seen_at: heartbeat?.last_seen_at || null,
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

    res.status(403).json({ error: 'UNSUPPORTED_ASSET_TOKEN' });
  } catch (err) {
    res.status(403).json({ error: err instanceof Error ? err.message : 'INVALID_ASSET_TOKEN' });
  }
});

// Atomic VERIFY PAYMENT & PRINT (prevents duplicate clicks and duplicate print jobs)
app.post('/api/admin/orders/:id/verify-payment-and-print', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const orderId = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';

  const tx = db.transaction(() => {
    const order = db.prepare('SELECT * FROM print_orders WHERE id = ?').get(orderId) as PrintOrderRow | undefined;
    if (!order) throw new Error('ORDER_NOT_FOUND');
    if (order.cancelled_at || order.payment_status === 'EXPIRED') throw new Error('ORDER_CANCELLED_OR_EXPIRED');
    if (order.payment_mode !== 'UPI_QR') throw new Error('NOT_A_UPI_ORDER');
    if (!['SCREENSHOT_SUBMITTED', 'ADMIN_VERIFICATION_PENDING'].includes(order.payment_status)) {
      throw new Error(`ORDER_NOT_AWAITING_VERIFICATION:${order.payment_status}`);
    }

    const s = getSettings();
    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE print_orders
       SET payment_status = 'PAYMENT_APPROVED',
           print_status = 'PRINT_QUEUED',
           verified_by_admin = ?,
           verified_at = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    ).run(adminName, nowIso, orderId);

    const jobInfo = db
      .prepare(
        `INSERT INTO print_jobs (
          order_id, assigned_printer, printer_connection_mode, copies, print_mode, job_status, approved_by_admin
        ) VALUES (?, ?, ?, ?, ?, 'QUEUED', ?)`,
      )
      .run(orderId, s.selected_printer_name, s.printer_connection_mode, order.copies, order.print_mode, adminName);

    logAudit('ADMIN', adminName, 'VERIFY_PAYMENT_AND_PRINT', orderId, {
      order_code: order.order_code,
      amount_paise: order.total_amount_paise,
      upi_utr_reference: order.upi_utr_reference,
      print_job_id: Number(jobInfo.lastInsertRowid),
    });

    return { ok: true, print_job_id: Number(jobInfo.lastInsertRowid) };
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

  const tx = db.transaction(() => {
    const order = db.prepare('SELECT * FROM print_orders WHERE id = ?').get(orderId) as PrintOrderRow | undefined;
    if (!order) throw new Error('ORDER_NOT_FOUND');
    if (order.cancelled_at || order.payment_status === 'EXPIRED') throw new Error('ORDER_CANCELLED_OR_EXPIRED');
    if (order.payment_mode !== 'CASH' || order.payment_status !== 'CASH_PENDING') {
      throw new Error(`ORDER_NOT_CASH_PENDING:${order.payment_status}`);
    }

    const s = getSettings();
    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE print_orders
       SET payment_status = 'CASH_RECEIVED',
           print_status = 'PRINT_QUEUED',
           verified_by_admin = ?,
           verified_at = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    ).run(adminName, nowIso, orderId);

    const jobInfo = db
      .prepare(
        `INSERT INTO print_jobs (
          order_id, assigned_printer, printer_connection_mode, copies, print_mode, job_status, approved_by_admin
        ) VALUES (?, ?, ?, ?, ?, 'QUEUED', ?)`,
      )
      .run(orderId, s.selected_printer_name, s.printer_connection_mode, order.copies, order.print_mode, adminName);

    logAudit('ADMIN', adminName, 'RECEIVED_CASH_AND_PRINT', orderId, {
      order_code: order.order_code,
      amount_paise: order.total_amount_paise,
      print_job_id: Number(jobInfo.lastInsertRowid),
    });

    return { ok: true, print_job_id: Number(jobInfo.lastInsertRowid) };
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

// Retry Failed Print (strictly for verified payments or received cash)
app.post('/api/admin/orders/:id/retry-print', requireAdminAuth, (req: AdminAuthedRequest, res) => {
  const orderId = Number(req.params.id);
  const adminName = req.adminName || 'AVIRAJ Admin';

  const tx = db.transaction(() => {
    const order = db.prepare('SELECT * FROM print_orders WHERE id = ?').get(orderId) as PrintOrderRow | undefined;
    if (!order) throw new Error('ORDER_NOT_FOUND');
    if (!['PAYMENT_APPROVED', 'CASH_RECEIVED'].includes(order.payment_status)) {
      throw new Error('CANNOT_RETRY_UNVERIFIED_ORDER');
    }
    if (order.print_status !== 'FAILED') {
      throw new Error('ONLY_FAILED_PRINTS_CAN_BE_RETRIED');
    }

    db.prepare(`UPDATE print_jobs SET job_status = 'QUEUED', updated_at = datetime('now') WHERE order_id = ?`).run(orderId);
    db.prepare(
      `UPDATE print_orders
       SET print_status = 'PRINT_QUEUED', print_error_message = NULL, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(orderId);

    logAudit('ADMIN', adminName, 'RETRY_FAILED_PRINT', orderId, { order_code: order.order_code });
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
       SET cancelled_at = datetime('now'), payment_status = 'EXPIRED', updated_at = datetime('now')
       WHERE id = ?`,
    ).run(orderId);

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
  const selectedPrinter = String(b.selected_printer_name || 'Brother DCP-B7640DWB').trim().slice(0, 120);
  const connMode = b.printer_connection_mode === 'USB' ? 'USB' : 'WIFI';
  const printMode = b.default_print_mode === 'DUPLEX' ? 'DUPLEX' : 'SIMPLEX';
  const retentionHours = Math.max(1, Math.min(720, Number(b.document_retention_hours ?? 24)));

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
    adminName,
  );

  logAudit('ADMIN', adminName, 'UPDATE_SETTINGS', null, {
    price_per_sheet_paise: pricePaise,
    business_upi_id: businessUpiId,
    selected_printer_name: selectedPrinter,
    printer_connection_mode: connMode,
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
    });

    const created = db.prepare('SELECT * FROM pvc_print_jobs WHERE id = ?').get(jobId) as PvcPrintJobRow;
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
  logAudit('ADMIN', adminName, 'PVC_PRINT_CANCELLED', null, { pvc_job_id: jobId, job_code: row.job_code });
  res.json({ ok: true });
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
  const installedPrinters = Array.isArray(b.installed_printers)
    ? JSON.stringify(b.installed_printers.slice(0, 40).map((p: unknown) => String(p).slice(0, 120)))
    : '[]';

  db.prepare(
    `INSERT INTO agent_heartbeats (
       agent_id, printer_name, printer_online, printer_status_text,
       pvc_printer_name, pvc_printer_online, pvc_printer_status_text,
       installed_printers_json, last_seen_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET
       printer_name = excluded.printer_name,
       printer_online = excluded.printer_online,
       printer_status_text = excluded.printer_status_text,
       pvc_printer_name = excluded.pvc_printer_name,
       pvc_printer_online = excluded.pvc_printer_online,
       pvc_printer_status_text = excluded.pvc_printer_status_text,
       installed_printers_json = excluded.installed_printers_json,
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
    new Date().toISOString(),
  );

  res.json({ ok: true });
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

    logAudit('AGENT', agentId, 'JOB_CLAIMED', row.order_id, { job_id: row.job_id });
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

  const proto = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.get('host');
  const pdfDownloadUrl = `${proto}://${host}/api/agent/download?token=${encodeURIComponent(downloadToken)}`;

  res.json({
    job: {
      ...job,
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

  if (!jobId || !orderId || !['PRINTING', 'SPOOLER_SUBMITTED', 'COMPLETED', 'FAILED'].includes(status)) {
    res.status(400).json({ error: 'INVALID_AGENT_STATUS_PAYLOAD' });
    return;
  }

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE print_jobs
       SET job_status = ?, spooler_job_id = ?, spooler_message = ?, updated_at = datetime('now')
       WHERE id = ? AND order_id = ?`,
    ).run(status, spoolerJobId, message, jobId, orderId);

    db.prepare(
      `UPDATE print_orders
       SET print_status = ?, print_error_message = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(status, status === 'FAILED' ? message : null, orderId);

    logAudit('AGENT', agentId, `PRINT_${status}`, orderId, {
      job_id: jobId,
      spooler_job_id: spoolerJobId,
      message,
    });
  });

  tx.immediate();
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

  const proto = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.get('host');
  const pvcPdfDownloadUrl = `${proto}://${host}/api/agent/pvc-download?token=${encodeURIComponent(downloadToken)}`;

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

  res.json({ ok: true });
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
