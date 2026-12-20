import crypto from 'crypto';
import {
  db,
  getAccountingRates,
  getSettings,
  logAudit,
  type AccountingEntryRow,
  type DirectPrintJobRow,
  type PrintOrderItemRow,
  type PrintOrderRow,
  type PvcPrintJobRow,
} from './db.ts';
import { generateAccountingEntryCode, toIstDateString } from './accounting.ts';
import {
  PAYMENT_PROOFS_DIR,
  detectMagicBytesMime,
  writePrivateFile,
  deletePrivateFileIfExists,
} from './security.ts';
import {
  OFFICIAL_FALLBACK_UPI_ID,
  OFFICIAL_FALLBACK_UPI_NAME,
  OFFICIAL_FALLBACK_UPI_QR_PATH,
} from '../src/lib/barcode.ts';

export type BarcodeEntityType =
  | 'CUSTOMER'
  | 'JOB_ORDER'
  | 'JOB_PVC'
  | 'JOB_DIRECT'
  | 'INVOICE'
  | 'SERVICE_ITEM';

export type BillingAccountingServiceType =
  | 'CUSTOMER_DOC_PRINT'
  | 'PHOTOCOPY_SINGLE'
  | 'PHOTOCOPY_DOUBLE'
  | 'PASSPORT_PHOTO'
  | 'PVC_CARD'
  | 'OTHER_PHOTO';

export interface BillingCustomerRow {
  id: number;
  customer_code: string;
  barcode_code: string;
  full_name: string;
  mobile: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  created_by_admin: string;
  created_at: string;
  updated_at: string;
}

export interface BillingItemRow {
  id: number;
  item_code: string;
  barcode_code: string;
  item_name: string;
  item_name_hi: string;
  category: string;
  accounting_service_type: BillingAccountingServiceType;
  printer_role: 'BROTHER_A4' | 'EPSON_L8050' | 'OTHER';
  unit_label: string;
  rate_paise: number;
  tax_rate_bps: number;
  default_qty: number;
  is_active: number;
  is_system_service: number;
  created_by_admin: string;
  created_at: string;
  updated_at: string;
}

export interface BillingInvoiceRow {
  id: number;
  invoice_number: string;
  barcode_code: string;
  customer_id: number | null;
  customer_name: string;
  customer_mobile: string | null;
  linked_order_id: number | null;
  linked_order_code: string | null;
  linked_pvc_job_id: number | null;
  linked_direct_job_id: number | null;
  subtotal_paise: number;
  discount_paise: number;
  discount_reason: string | null;
  discount_authorized_by: string | null;
  tax_paise: number;
  total_amount_paise: number;
  paid_verified_paise: number;
  pending_verify_paise: number;
  balance_due_paise: number;
  payment_state: 'UNPAID' | 'PENDING_VERIFICATION' | 'PARTIAL' | 'PAID';
  upi_id_snapshot: string;
  upi_payee_name_snapshot: string;
  notes: string | null;
  reprint_count: number;
  last_reprinted_at: string | null;
  invoice_date: string;
  created_by_admin: string;
  created_at: string;
  updated_at: string;
}

export interface BillingInvoiceItemRow {
  id: number;
  invoice_id: number;
  item_id: number | null;
  item_code: string;
  barcode_code: string;
  item_name: string;
  accounting_service_type: BillingAccountingServiceType;
  printer_role: 'BROTHER_A4' | 'EPSON_L8050' | 'OTHER';
  unit_label: string;
  quantity: number;
  unit_rate_paise: number;
  tax_rate_bps: number;
  line_subtotal_paise: number;
  line_tax_paise: number;
  line_total_paise: number;
  created_at: string;
}

export interface BillingPaymentRow {
  id: number;
  payment_code: string;
  invoice_id: number;
  payment_mode: 'CASH' | 'UPI_QR';
  amount_paise: number;
  utr_reference: string | null;
  utr_normalized: string | null;
  screenshot_relpath: string | null;
  screenshot_mime: string | null;
  verification_status: 'PENDING_VERIFICATION' | 'CASH_CONFIRMED' | 'UPI_VERIFIED' | 'REJECTED';
  rejection_reason: string | null;
  submitted_by: string;
  verified_by_admin: string | null;
  verified_at: string | null;
  accounting_entry_id: number | null;
  accounting_dedupe_key: string | null;
  notes: string | null;
  payment_date: string;
  created_at: string;
  updated_at: string;
}

export interface BarcodeScanAuditRow {
  id: number;
  barcode_code: string;
  entity_type: string | null;
  entity_ref: string | null;
  action: string;
  input_method: 'SCANNER' | 'MANUAL' | 'SYSTEM';
  actor_type: 'ADMIN' | 'CUSTOMER' | 'SYSTEM';
  actor_name: string;
  details_json: string;
  created_at: string;
}

export function normalizeBarcode(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[\r\n\t]+/g, '')
    .replace(/[^A-Z0-9\-_]/g, '')
    .slice(0, 64);
}

export function normalizeUtr(raw: unknown): string | null {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 48);
  if (!cleaned) return null;
  if (cleaned.length < 6) {
    throw new Error('UTR_TOO_SHORT_MIN_6_CHARS');
  }
  return cleaned;
}

export function generateUniqueBarcode(prefix: 'AVC' | 'AVJ' | 'AVP' | 'AVD' | 'AVB' | 'AVI'): string {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
    const candidate = `${prefix}-${rand}`;
    const exists = db.prepare('SELECT id FROM barcode_registry WHERE barcode_code = ?').get(candidate);
    if (!exists) return candidate;
  }
  return `${prefix}-${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

export function generateInvoiceNumber(): string {
  const ymd = toIstDateString(new Date()).replace(/-/g, '');
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
    const candidate = `INV-${ymd}-${rand}`;
    const exists = db.prepare('SELECT id FROM billing_invoices WHERE invoice_number = ?').get(candidate);
    if (!exists) return candidate;
  }
  return `INV-${ymd}-${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

export function logBarcodeAudit(params: {
  barcodeCode: string;
  entityType?: BarcodeEntityType | null;
  entityRef?: string | null;
  action:
    | 'SCAN_LOOKUP'
    | 'SCAN_NOT_FOUND'
    | 'AUTHORIZE_PRINT'
    | 'RECEIPT_REPRINT'
    | 'INVOICE_CREATED'
    | 'PAYMENT_SUBMITTED'
    | 'PAYMENT_VERIFIED'
    | 'PAYMENT_REJECTED'
    | 'DISCOUNT_APPLIED'
    | 'BARCODE_ASSIGNED';
  inputMethod?: 'SCANNER' | 'MANUAL' | 'SYSTEM';
  actorType?: 'ADMIN' | 'CUSTOMER' | 'SYSTEM';
  actorName?: string;
  details?: Record<string, unknown>;
}): void {
  db.prepare(
    `INSERT INTO barcode_scan_audit_logs (
      barcode_code, entity_type, entity_ref, action, input_method, actor_type, actor_name, details_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    normalizeBarcode(params.barcodeCode) || 'EMPTY',
    params.entityType || null,
    params.entityRef || null,
    params.action,
    params.inputMethod || 'MANUAL',
    params.actorType || 'ADMIN',
    (params.actorName || 'SYSTEM').slice(0, 80),
    JSON.stringify(params.details || {}),
  );
}

/**
 * Registers a globally unique barcode in barcode_registry. Throws DUPLICATE_BARCODE if already assigned.
 */
export function registerBarcode(
  rawCode: string,
  entityType: BarcodeEntityType,
  entityId: number,
  entityRef: string,
  createdBy = 'SYSTEM',
): string {
  const code = normalizeBarcode(rawCode);
  if (!code || code.length < 3) {
    throw new Error('INVALID_BARCODE_MIN_3_CHARS');
  }
  const existingCode = db
    .prepare('SELECT id, entity_type, entity_id FROM barcode_registry WHERE barcode_code = ?')
    .get(code) as { id: number; entity_type: string; entity_id: number } | undefined;

  if (existingCode) {
    if (existingCode.entity_type === entityType && existingCode.entity_id === entityId) {
      return code;
    }
    const err = new Error(`DUPLICATE_BARCODE: ${code} is already assigned`);
    (err as Error & { statusCode?: number }).statusCode = 409;
    throw err;
  }

  const existingEntity = db
    .prepare('SELECT barcode_code FROM barcode_registry WHERE entity_type = ? AND entity_id = ?')
    .get(entityType, entityId) as { barcode_code: string } | undefined;
  if (existingEntity) {
    return existingEntity.barcode_code;
  }

  db.prepare(
    `INSERT INTO barcode_registry (barcode_code, entity_type, entity_id, entity_ref, created_by)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(code, entityType, entityId, entityRef, createdBy);

  return code;
}

/**
 * Resolves the effective official UPI config WITHOUT modifying counter_settings or .env.
 * Falls back to the user's attached official Paytm UPI details only if counter_settings is blank.
 */
export function getEffectiveUpiConfig() {
  const settings = getSettings();
  const configuredId = (settings.business_upi_id || '').trim();
  const configuredName = (settings.business_upi_name || '').trim();
  const hasUploadedQr = Boolean(settings.static_qr_filename);
  return {
    upi_id: configuredId || OFFICIAL_FALLBACK_UPI_ID,
    payee_name:
      configuredId && configuredName
        ? configuredName
        : configuredName && configuredName !== 'AVIRAJ GYAN SETU'
          ? configuredName
          : OFFICIAL_FALLBACK_UPI_NAME,
    static_qr_url: hasUploadedQr
      ? `/api/counter/business-qr?v=${encodeURIComponent(settings.updated_at)}`
      : OFFICIAL_FALLBACK_UPI_QR_PATH,
    using_fallback_official_qr: !hasUploadedQr || !configuredId,
    bank_api_connected: false, // Honest: no paid bank/payment-gateway API is connected
  };
}

/**
 * Idempotently seeds existing AVIRAJ services into billing_items from accounting_rates.
 */
export function seedDefaultBillingItems(): void {
  const rates = getAccountingRates();
  const defaults: Array<{
    item_code: string;
    barcode_code: string;
    item_name: string;
    item_name_hi: string;
    category: string;
    accounting_service_type: BillingAccountingServiceType;
    printer_role: 'BROTHER_A4' | 'EPSON_L8050' | 'OTHER';
    unit_label: string;
    rate_paise: number;
  }> = [
    {
      item_code: 'SVC-A4-BW',
      barcode_code: 'AVI-A4BW',
      item_name: 'A4 B&W Print',
      item_name_hi: 'A4 ब्लैक एंड व्हाइट प्रिंट',
      category: 'PRINT_SERVICE',
      accounting_service_type: 'CUSTOMER_DOC_PRINT',
      printer_role: 'BROTHER_A4',
      unit_label: 'Page',
      rate_paise: rates.a4_bw_paise,
    },
    {
      item_code: 'SVC-A4-CLR',
      barcode_code: 'AVI-A4CL',
      item_name: 'A4 Colour Print',
      item_name_hi: 'A4 कलर प्रिंट',
      category: 'PRINT_SERVICE',
      accounting_service_type: 'CUSTOMER_DOC_PRINT',
      printer_role: 'BROTHER_A4',
      unit_label: 'Page',
      rate_paise: rates.a4_color_paise,
    },
    {
      item_code: 'SVC-CPY-1S',
      barcode_code: 'AVI-CPY1',
      item_name: 'Photocopy (Single Side)',
      item_name_hi: 'फोटोकॉपी (सिंगल साइड)',
      category: 'PHOTOCOPY',
      accounting_service_type: 'PHOTOCOPY_SINGLE',
      printer_role: 'BROTHER_A4',
      unit_label: 'Page',
      rate_paise: rates.photocopy_single_paise,
    },
    {
      item_code: 'SVC-CPY-2S',
      barcode_code: 'AVI-CPY2',
      item_name: 'Photocopy (Double Side)',
      item_name_hi: 'फोटोकॉपी (डबल साइड)',
      category: 'PHOTOCOPY',
      accounting_service_type: 'PHOTOCOPY_DOUBLE',
      printer_role: 'BROTHER_A4',
      unit_label: 'Page',
      rate_paise: rates.photocopy_double_paise,
    },
    {
      item_code: 'SVC-PASS-4X6',
      barcode_code: 'AVI-PASS',
      item_name: 'Passport Photo (4×6 Sheet)',
      item_name_hi: 'पासपोर्ट फोटो (4×6 शीट)',
      category: 'PHOTO_SERVICE',
      accounting_service_type: 'PASSPORT_PHOTO',
      printer_role: 'EPSON_L8050',
      unit_label: 'Sheet',
      rate_paise: rates.passport_sheet_paise,
    },
    {
      item_code: 'SVC-PVC-CARD',
      barcode_code: 'AVI-PVCC',
      item_name: 'PVC ID Card Print',
      item_name_hi: 'PVC आईडी कार्ड प्रिंट',
      category: 'PVC_SERVICE',
      accounting_service_type: 'PVC_CARD',
      printer_role: 'EPSON_L8050',
      unit_label: 'Card',
      rate_paise: rates.pvc_card_paise,
    },
    {
      item_code: 'SVC-PHOTO-OTH',
      barcode_code: 'AVI-POTH',
      item_name: 'Other Photo Print',
      item_name_hi: 'अन्य फोटो प्रिंट',
      category: 'PHOTO_SERVICE',
      accounting_service_type: 'OTHER_PHOTO',
      printer_role: 'EPSON_L8050',
      unit_label: 'Photo',
      rate_paise: rates.other_photo_paise,
    },
  ];

  const tx = db.transaction(() => {
    for (const d of defaults) {
      const existing = db.prepare('SELECT id, barcode_code, item_code FROM billing_items WHERE item_code = ?').get(d.item_code) as
        | { id: number; barcode_code: string; item_code: string }
        | undefined;
      if (!existing) {
        const info = db
          .prepare(
            `INSERT INTO billing_items (
              item_code, barcode_code, item_name, item_name_hi, category,
              accounting_service_type, printer_role, unit_label, rate_paise,
              tax_rate_bps, default_qty, is_active, is_system_service, created_by_admin
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 1, 1, 'SYSTEM')`,
          )
          .run(
            d.item_code,
            d.barcode_code,
            d.item_name,
            d.item_name_hi,
            d.category,
            d.accounting_service_type,
            d.printer_role,
            d.unit_label,
            d.rate_paise,
          );
        registerBarcode(d.barcode_code, 'SERVICE_ITEM', Number(info.lastInsertRowid), d.item_code, 'SYSTEM');
      } else {
        registerBarcode(existing.barcode_code, 'SERVICE_ITEM', existing.id, existing.item_code, 'SYSTEM');
      }
    }
  });
  tx();
}

/**
 * Idempotently assigns barcodes in barcode_registry to existing print orders, PVC jobs & direct print jobs
 * WITHOUT altering any existing table or record.
 */
export function ensureEntityBarcodes(): void {
  const tx = db.transaction(() => {
    const orders = db.prepare('SELECT id, order_code FROM print_orders').all() as Array<{ id: number; order_code: string }>;
    for (const o of orders) {
      registerBarcode(normalizeBarcode(o.order_code), 'JOB_ORDER', o.id, o.order_code, 'SYSTEM');
    }
    const pvcJobs = db.prepare('SELECT id, job_code FROM pvc_print_jobs').all() as Array<{ id: number; job_code: string }>;
    for (const j of pvcJobs) {
      registerBarcode(normalizeBarcode(j.job_code), 'JOB_PVC', j.id, j.job_code, 'SYSTEM');
    }
    const directJobs = db.prepare('SELECT id, job_code FROM direct_print_jobs').all() as Array<{ id: number; job_code: string }>;
    for (const d of directJobs) {
      registerBarcode(normalizeBarcode(d.job_code), 'JOB_DIRECT', d.id, d.job_code, 'SYSTEM');
    }
  });
  tx();
}

export function listBillingItems(includeInactive = true): BillingItemRow[] {
  if (includeInactive) {
    return db
      .prepare('SELECT * FROM billing_items ORDER BY is_system_service DESC, is_active DESC, id ASC')
      .all() as BillingItemRow[];
  }
  return db
    .prepare('SELECT * FROM billing_items WHERE is_active = 1 ORDER BY is_system_service DESC, id ASC')
    .all() as BillingItemRow[];
}

export function createBillingItem(input: {
  itemName: string;
  itemNameHi?: string;
  itemCode?: string;
  barcodeCode?: string;
  category?: string;
  accountingServiceType?: BillingAccountingServiceType;
  printerRole?: 'BROTHER_A4' | 'EPSON_L8050' | 'OTHER';
  unitLabel?: string;
  ratePaise: number;
  taxRateBps?: number;
  defaultQty?: number;
  isActive?: boolean;
  adminName: string;
}): BillingItemRow {
  const itemName = String(input.itemName || '').trim().slice(0, 120);
  if (!itemName) throw new Error('ITEM_NAME_REQUIRED');
  const ratePaise = Math.round(Number(input.ratePaise));
  if (!Number.isFinite(ratePaise) || ratePaise < 0) throw new Error('INVALID_ITEM_RATE');
  const taxRateBps = Math.max(0, Math.min(2800, Math.round(Number(input.taxRateBps || 0))));
  const defaultQty = Math.max(1, Math.min(1000, Math.round(Number(input.defaultQty || 1))));
  const allowedSvc: BillingAccountingServiceType[] = [
    'CUSTOMER_DOC_PRINT',
    'PHOTOCOPY_SINGLE',
    'PHOTOCOPY_DOUBLE',
    'PASSPORT_PHOTO',
    'PVC_CARD',
    'OTHER_PHOTO',
  ];
  const serviceType: BillingAccountingServiceType = allowedSvc.includes(input.accountingServiceType as BillingAccountingServiceType)
    ? (input.accountingServiceType as BillingAccountingServiceType)
    : 'CUSTOMER_DOC_PRINT';
  const printerRole: 'BROTHER_A4' | 'EPSON_L8050' | 'OTHER' =
    input.printerRole === 'EPSON_L8050' || input.printerRole === 'OTHER' ? input.printerRole : 'BROTHER_A4';

  const itemCode = input.itemCode ? normalizeBarcode(input.itemCode) : `ITM-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const barcodeCode = input.barcodeCode ? normalizeBarcode(input.barcodeCode) : generateUniqueBarcode('AVI');
  if (!itemCode) throw new Error('INVALID_ITEM_CODE');

  const tx = db.transaction(() => {
    const dupCode = db.prepare('SELECT id FROM billing_items WHERE item_code = ?').get(itemCode);
    if (dupCode) {
      const err = new Error(`DUPLICATE_ITEM_CODE: ${itemCode}`);
      (err as Error & { statusCode?: number }).statusCode = 409;
      throw err;
    }
    const dupBarcode = db.prepare('SELECT id FROM barcode_registry WHERE barcode_code = ?').get(barcodeCode);
    if (dupBarcode) {
      const err = new Error(`DUPLICATE_BARCODE: ${barcodeCode} is already assigned`);
      (err as Error & { statusCode?: number }).statusCode = 409;
      throw err;
    }

    const info = db
      .prepare(
        `INSERT INTO billing_items (
          item_code, barcode_code, item_name, item_name_hi, category,
          accounting_service_type, printer_role, unit_label, rate_paise,
          tax_rate_bps, default_qty, is_active, is_system_service, created_by_admin
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        itemCode,
        barcodeCode,
        itemName,
        String(input.itemNameHi || '').trim().slice(0, 120),
        String(input.category || 'GENERAL_SERVICE').trim().slice(0, 40),
        serviceType,
        printerRole,
        String(input.unitLabel || 'Unit').trim().slice(0, 24) || 'Unit',
        ratePaise,
        taxRateBps,
        defaultQty,
        input.isActive === false ? 0 : 1,
        input.adminName,
      );
    const id = Number(info.lastInsertRowid);
    registerBarcode(barcodeCode, 'SERVICE_ITEM', id, itemCode, input.adminName);
    logBarcodeAudit({
      barcodeCode,
      entityType: 'SERVICE_ITEM',
      entityRef: itemCode,
      action: 'BARCODE_ASSIGNED',
      inputMethod: 'SYSTEM',
      actorType: 'ADMIN',
      actorName: input.adminName,
      details: { item_name: itemName, rate_paise: ratePaise },
    });
    return db.prepare('SELECT * FROM billing_items WHERE id = ?').get(id) as BillingItemRow;
  });

  return tx();
}

export function updateBillingItem(
  itemId: number,
  input: {
    itemName?: string;
    itemNameHi?: string;
    category?: string;
    unitLabel?: string;
    ratePaise?: number;
    taxRateBps?: number;
    defaultQty?: number;
    isActive?: boolean;
    accountingServiceType?: BillingAccountingServiceType;
    printerRole?: 'BROTHER_A4' | 'EPSON_L8050' | 'OTHER';
    adminName: string;
  },
): BillingItemRow {
  const existing = db.prepare('SELECT * FROM billing_items WHERE id = ?').get(itemId) as BillingItemRow | undefined;
  if (!existing) throw new Error('BILLING_ITEM_NOT_FOUND');

  const nextName = input.itemName !== undefined ? String(input.itemName).trim().slice(0, 120) : existing.item_name;
  if (!nextName) throw new Error('ITEM_NAME_REQUIRED');
  const nextRate = input.ratePaise !== undefined ? Math.max(0, Math.round(Number(input.ratePaise))) : existing.rate_paise;
  const nextTax = input.taxRateBps !== undefined ? Math.max(0, Math.min(2800, Math.round(Number(input.taxRateBps)))) : existing.tax_rate_bps;
  const nextDefaultQty = input.defaultQty !== undefined ? Math.max(1, Math.min(1000, Math.round(Number(input.defaultQty)))) : existing.default_qty;
  const nextActive = input.isActive !== undefined ? (input.isActive ? 1 : 0) : existing.is_active;

  db.prepare(
    `UPDATE billing_items
     SET item_name = ?,
         item_name_hi = ?,
         category = ?,
         unit_label = ?,
         rate_paise = ?,
         tax_rate_bps = ?,
         default_qty = ?,
         is_active = ?,
         accounting_service_type = ?,
         printer_role = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  ).run(
    nextName,
    input.itemNameHi !== undefined ? String(input.itemNameHi).trim().slice(0, 120) : existing.item_name_hi,
    input.category !== undefined ? String(input.category).trim().slice(0, 40) : existing.category,
    input.unitLabel !== undefined ? String(input.unitLabel).trim().slice(0, 24) : existing.unit_label,
    nextRate,
    nextTax,
    nextDefaultQty,
    nextActive,
    input.accountingServiceType || existing.accounting_service_type,
    input.printerRole || existing.printer_role,
    itemId,
  );
  logAudit('ADMIN', input.adminName, 'BILLING_ITEM_UPDATED', null, {
    item_code: existing.item_code,
    rate_paise: nextRate,
    is_active: nextActive,
  });
  return db.prepare('SELECT * FROM billing_items WHERE id = ?').get(itemId) as BillingItemRow;
}

export function listBillingCustomers(search = ''): BillingCustomerRow[] {
  const q = search.trim();
  if (!q) {
    return db.prepare('SELECT * FROM billing_customers ORDER BY id DESC LIMIT 200').all() as BillingCustomerRow[];
  }
  const like = `%${q}%`;
  return db
    .prepare(
      `SELECT * FROM billing_customers
       WHERE full_name LIKE ? OR mobile LIKE ? OR customer_code LIKE ? OR barcode_code LIKE ?
       ORDER BY id DESC LIMIT 100`,
    )
    .all(like, like, like, like) as BillingCustomerRow[];
}

export function createBillingCustomer(input: {
  fullName: string;
  mobile?: string;
  email?: string;
  address?: string;
  notes?: string;
  barcodeCode?: string;
  adminName: string;
}): BillingCustomerRow {
  const fullName = String(input.fullName || '').trim().slice(0, 120);
  if (!fullName) throw new Error('CUSTOMER_NAME_REQUIRED');
  const mobile = input.mobile ? String(input.mobile).replace(/[^\d+\- ]/g, '').trim().slice(0, 20) : null;
  const customerCode = `CUS-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const barcodeCode = input.barcodeCode ? normalizeBarcode(input.barcodeCode) : generateUniqueBarcode('AVC');

  const tx = db.transaction(() => {
    const dupBarcode = db.prepare('SELECT id FROM barcode_registry WHERE barcode_code = ?').get(barcodeCode);
    if (dupBarcode) {
      const err = new Error(`DUPLICATE_BARCODE: ${barcodeCode} is already assigned`);
      (err as Error & { statusCode?: number }).statusCode = 409;
      throw err;
    }
    const info = db
      .prepare(
        `INSERT INTO billing_customers (
          customer_code, barcode_code, full_name, mobile, email, address, notes, created_by_admin
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        customerCode,
        barcodeCode,
        fullName,
        mobile || null,
        input.email ? String(input.email).trim().slice(0, 120) : null,
        input.address ? String(input.address).trim().slice(0, 240) : null,
        input.notes ? String(input.notes).trim().slice(0, 300) : null,
        input.adminName,
      );
    const id = Number(info.lastInsertRowid);
    registerBarcode(barcodeCode, 'CUSTOMER', id, customerCode, input.adminName);
    logBarcodeAudit({
      barcodeCode,
      entityType: 'CUSTOMER',
      entityRef: customerCode,
      action: 'BARCODE_ASSIGNED',
      inputMethod: 'SYSTEM',
      actorType: 'ADMIN',
      actorName: input.adminName,
      details: { full_name: fullName, mobile },
    });
    return db.prepare('SELECT * FROM billing_customers WHERE id = ?').get(id) as BillingCustomerRow;
  });
  return tx();
}

export function getInvoiceDetails(invoiceId: number) {
  const invoice = db.prepare('SELECT * FROM billing_invoices WHERE id = ?').get(invoiceId) as
    | BillingInvoiceRow
    | undefined;
  if (!invoice) throw new Error('INVOICE_NOT_FOUND');
  const items = db
    .prepare('SELECT * FROM billing_invoice_items WHERE invoice_id = ? ORDER BY id ASC')
    .all(invoiceId) as BillingInvoiceItemRow[];
  const payments = db
    .prepare('SELECT * FROM billing_payments WHERE invoice_id = ? ORDER BY id DESC')
    .all(invoiceId) as BillingPaymentRow[];
  return {
    invoice,
    items,
    payments: payments.map((p) => ({
      ...p,
      has_screenshot: Boolean(p.screenshot_relpath),
      screenshot_url: p.screenshot_relpath ? `/api/admin/billing/payments/${p.id}/screenshot` : null,
    })),
    upi_config: getEffectiveUpiConfig(),
  };
}

export function recomputeInvoiceBalances(invoiceId: number): BillingInvoiceRow {
  const invoice = db.prepare('SELECT * FROM billing_invoices WHERE id = ?').get(invoiceId) as
    | BillingInvoiceRow
    | undefined;
  if (!invoice) throw new Error('INVOICE_NOT_FOUND');

  const agg = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN verification_status IN ('CASH_CONFIRMED', 'UPI_VERIFIED') THEN amount_paise ELSE 0 END), 0) AS paid_verified,
         COALESCE(SUM(CASE WHEN verification_status = 'PENDING_VERIFICATION' THEN amount_paise ELSE 0 END), 0) AS pending_verify
       FROM billing_payments
       WHERE invoice_id = ?`,
    )
    .get(invoiceId) as { paid_verified: number; pending_verify: number };

  const paidVerified = Number(agg.paid_verified || 0);
  const pendingVerify = Number(agg.pending_verify || 0);
  const balanceDue = Math.max(0, invoice.total_amount_paise - paidVerified);

  let paymentState: BillingInvoiceRow['payment_state'] = 'UNPAID';
  if (paidVerified >= invoice.total_amount_paise && invoice.total_amount_paise > 0) {
    paymentState = 'PAID';
  } else if (paidVerified > 0 && balanceDue > 0) {
    paymentState = 'PARTIAL';
  } else if (pendingVerify > 0) {
    paymentState = 'PENDING_VERIFICATION';
  } else if (invoice.total_amount_paise === 0) {
    paymentState = 'PAID';
  } else {
    paymentState = 'UNPAID';
  }

  db.prepare(
    `UPDATE billing_invoices
     SET paid_verified_paise = ?,
         pending_verify_paise = ?,
         balance_due_paise = ?,
         payment_state = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  ).run(paidVerified, pendingVerify, balanceDue, paymentState, invoiceId);

  return db.prepare('SELECT * FROM billing_invoices WHERE id = ?').get(invoiceId) as BillingInvoiceRow;
}

export function createBillingInvoice(input: {
  customerId?: number | null;
  customerName?: string;
  customerMobile?: string;
  linkedOrderId?: number | null;
  linkedPvcJobId?: number | null;
  linkedDirectJobId?: number | null;
  items: Array<{
    itemId?: number;
    barcodeCode?: string;
    quantity: number;
    unitRatePaise?: number;
  }>;
  discountPaise?: number;
  discountReason?: string;
  notes?: string;
  adminName: string;
}) {
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Error('INVOICE_ITEMS_REQUIRED');
  }

  const discountPaise = Math.max(0, Math.round(Number(input.discountPaise || 0)));
  const discountReason = String(input.discountReason || '').trim().slice(0, 200);
  if (discountPaise > 0 && !discountReason) {
    throw new Error('DISCOUNT_REASON_REQUIRED_FOR_ADMIN_AUTHORIZATION');
  }

  const upi = getEffectiveUpiConfig();

  const tx = db.transaction(() => {
    let resolvedCustomerId: number | null = null;
    let resolvedCustomerName = String(input.customerName || '').trim().slice(0, 120) || 'Walk-in Customer';
    let resolvedCustomerMobile: string | null = input.customerMobile ? String(input.customerMobile).trim().slice(0, 20) : null;

    if (input.customerId) {
      const cust = db.prepare('SELECT * FROM billing_customers WHERE id = ?').get(input.customerId) as
        | BillingCustomerRow
        | undefined;
      if (cust) {
        resolvedCustomerId = cust.id;
        resolvedCustomerName = cust.full_name;
        resolvedCustomerMobile = cust.mobile;
      }
    }

    let linkedOrderCode: string | null = null;
    if (input.linkedOrderId) {
      const order = db.prepare('SELECT order_code FROM print_orders WHERE id = ?').get(input.linkedOrderId) as
        | { order_code: string }
        | undefined;
      if (order) linkedOrderCode = order.order_code;
    }

    const preparedLines: Array<{
      item: BillingItemRow;
      quantity: number;
      unitRatePaise: number;
      lineSubtotalPaise: number;
      lineTaxPaise: number;
      lineTotalPaise: number;
    }> = [];

    let subtotalPaise = 0;

    for (const rawLine of input.items) {
      const qty = Math.floor(Number(rawLine.quantity || 0));
      if (!Number.isFinite(qty) || qty < 1 || qty > 10000) {
        throw new Error('INVALID_LINE_ITEM_QUANTITY');
      }
      let item: BillingItemRow | undefined;
      if (rawLine.itemId) {
        item = db.prepare('SELECT * FROM billing_items WHERE id = ?').get(rawLine.itemId) as BillingItemRow | undefined;
      } else if (rawLine.barcodeCode) {
        const bc = normalizeBarcode(rawLine.barcodeCode);
        item = db.prepare('SELECT * FROM billing_items WHERE barcode_code = ?').get(bc) as BillingItemRow | undefined;
      }
      if (!item) throw new Error('BILLING_ITEM_NOT_FOUND');
      if (!item.is_active) throw new Error(`ITEM_INACTIVE: ${item.item_name}`);

      const unitRatePaise =
        rawLine.unitRatePaise !== undefined && Number.isFinite(Number(rawLine.unitRatePaise)) && Number(rawLine.unitRatePaise) >= 0
          ? Math.round(Number(rawLine.unitRatePaise))
          : item.rate_paise;

      const lineSubtotalPaise = unitRatePaise * qty;
      subtotalPaise += lineSubtotalPaise;
      preparedLines.push({
        item,
        quantity: qty,
        unitRatePaise,
        lineSubtotalPaise,
        lineTaxPaise: 0,
        lineTotalPaise: lineSubtotalPaise,
      });
    }

    if (discountPaise > subtotalPaise) {
      throw new Error('DISCOUNT_CANNOT_EXCEED_SUBTOTAL');
    }

    // Distribute discount proportionally across lines before computing GST/tax server-side
    let remainingDiscount = discountPaise;
    let totalTaxPaise = 0;
    for (let i = 0; i < preparedLines.length; i += 1) {
      const line = preparedLines[i];
      let lineDiscount = 0;
      if (discountPaise > 0 && subtotalPaise > 0) {
        lineDiscount =
          i === preparedLines.length - 1
            ? remainingDiscount
            : Math.min(line.lineSubtotalPaise, Math.round((discountPaise * line.lineSubtotalPaise) / subtotalPaise));
        remainingDiscount -= lineDiscount;
      }
      const taxablePaise = Math.max(0, line.lineSubtotalPaise - lineDiscount);
      const lineTaxPaise = line.item.tax_rate_bps > 0 ? Math.round((taxablePaise * line.item.tax_rate_bps) / 10000) : 0;
      line.lineTaxPaise = lineTaxPaise;
      line.lineTotalPaise = taxablePaise + lineTaxPaise;
      totalTaxPaise += lineTaxPaise;
    }

    const totalAmountPaise = Math.max(0, subtotalPaise - discountPaise + totalTaxPaise);
    const invoiceNumber = generateInvoiceNumber();
    const barcodeCode = generateUniqueBarcode('AVB');
    const invoiceDate = toIstDateString(new Date());

    const info = db
      .prepare(
        `INSERT INTO billing_invoices (
          invoice_number, barcode_code, customer_id, customer_name, customer_mobile,
          linked_order_id, linked_order_code, linked_pvc_job_id, linked_direct_job_id,
          subtotal_paise, discount_paise, discount_reason, discount_authorized_by,
          tax_paise, total_amount_paise, paid_verified_paise, pending_verify_paise,
          balance_due_paise, payment_state, upi_id_snapshot, upi_payee_name_snapshot,
          notes, invoice_date, created_by_admin
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        invoiceNumber,
        barcodeCode,
        resolvedCustomerId,
        resolvedCustomerName,
        resolvedCustomerMobile,
        input.linkedOrderId || null,
        linkedOrderCode,
        input.linkedPvcJobId || null,
        input.linkedDirectJobId || null,
        subtotalPaise,
        discountPaise,
        discountPaise > 0 ? discountReason : null,
        discountPaise > 0 ? input.adminName : null,
        totalTaxPaise,
        totalAmountPaise,
        totalAmountPaise,
        totalAmountPaise === 0 ? 'PAID' : 'UNPAID',
        upi.upi_id,
        upi.payee_name,
        input.notes ? String(input.notes).trim().slice(0, 300) : null,
        invoiceDate,
        input.adminName,
      );

    const invoiceId = Number(info.lastInsertRowid);
    const insertLine = db.prepare(
      `INSERT INTO billing_invoice_items (
        invoice_id, item_id, item_code, barcode_code, item_name,
        accounting_service_type, printer_role, unit_label, quantity,
        unit_rate_paise, tax_rate_bps, line_subtotal_paise, line_tax_paise, line_total_paise
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const l of preparedLines) {
      insertLine.run(
        invoiceId,
        l.item.id,
        l.item.item_code,
        l.item.barcode_code,
        l.item.item_name,
        l.item.accounting_service_type,
        l.item.printer_role,
        l.item.unit_label,
        l.quantity,
        l.unitRatePaise,
        l.item.tax_rate_bps,
        l.lineSubtotalPaise,
        l.lineTaxPaise,
        l.lineTotalPaise,
      );
    }

    registerBarcode(barcodeCode, 'INVOICE', invoiceId, invoiceNumber, input.adminName);
    logBarcodeAudit({
      barcodeCode,
      entityType: 'INVOICE',
      entityRef: invoiceNumber,
      action: 'INVOICE_CREATED',
      inputMethod: 'SYSTEM',
      actorType: 'ADMIN',
      actorName: input.adminName,
      details: {
        subtotal_paise: subtotalPaise,
        discount_paise: discountPaise,
        tax_paise: totalTaxPaise,
        total_amount_paise: totalAmountPaise,
      },
    });
    if (discountPaise > 0) {
      logBarcodeAudit({
        barcodeCode,
        entityType: 'INVOICE',
        entityRef: invoiceNumber,
        action: 'DISCOUNT_APPLIED',
        inputMethod: 'MANUAL',
        actorType: 'ADMIN',
        actorName: input.adminName,
        details: { discount_paise: discountPaise, reason: discountReason },
      });
    }

    return getInvoiceDetails(invoiceId);
  });

  return tx();
}

function assertUtrIsUnique(utrNormalized: string): void {
  const existingBillPay = db
    .prepare('SELECT id, payment_code, invoice_id FROM billing_payments WHERE utr_normalized = ?')
    .get(utrNormalized) as { id: number; payment_code: string; invoice_id: number } | undefined;
  if (existingBillPay) {
    const err = new Error(`DUPLICATE_UTR_REFERENCE: UTR ${utrNormalized} is already used by ${existingBillPay.payment_code}`);
    (err as Error & { statusCode?: number }).statusCode = 409;
    throw err;
  }

  // Also prevent reusing a UTR already recorded in print_orders
  const existingOrder = db
    .prepare("SELECT order_code FROM print_orders WHERE UPPER(REPLACE(COALESCE(upi_utr_reference, ''), ' ', '')) = ? LIMIT 1")
    .get(utrNormalized) as { order_code: string } | undefined;
  if (existingOrder) {
    const err = new Error(`DUPLICATE_UTR_REFERENCE: UTR ${utrNormalized} is already used by order ${existingOrder.order_code}`);
    (err as Error & { statusCode?: number }).statusCode = 409;
    throw err;
  }
}

/**
 * Records a verified billing payment in accounting_entries ONCE (idempotent by accounting_dedupe_key).
 * Skips creating a duplicate entry when the invoice is linked to an already-accounted print/PVC/direct job.
 */
function recordVerifiedPaymentInAccounting(invoice: BillingInvoiceRow, payment: BillingPaymentRow, adminName: string): number | null {
  if (invoice.linked_order_id || invoice.linked_pvc_job_id || invoice.linked_direct_job_id) {
    return null; // Already tracked via the linked job's own accounting_entries row — never double count!
  }
  const dedupeKey = `BILL_PAY:${payment.id}`;
  const existing = db.prepare('SELECT id FROM accounting_entries WHERE dedupe_key = ?').get(dedupeKey) as
    | { id: number }
    | undefined;
  if (existing) return existing.id;

  const firstItem = db
    .prepare('SELECT * FROM billing_invoice_items WHERE invoice_id = ? ORDER BY id ASC LIMIT 1')
    .get(invoice.id) as BillingInvoiceItemRow | undefined;

  const settings = getSettings();
  const serviceType: BillingAccountingServiceType = firstItem?.accounting_service_type || 'CUSTOMER_DOC_PRINT';
  const printerRole = firstItem?.printer_role || 'OTHER';
  const printerName =
    printerRole === 'EPSON_L8050'
      ? settings.pvc_printer_name || 'EPSON L8050 Series'
      : printerRole === 'BROTHER_A4'
        ? settings.selected_printer_name || 'Brother DCP-B7640DWB'
        : 'Counter Billing';

  const entryCode = generateAccountingEntryCode('BIL');
  const payVerStatus = payment.payment_mode === 'CASH' ? 'CASH_CONFIRMED' : 'UPI_VERIFIED';

  const info = db
    .prepare(
      `INSERT INTO accounting_entries (
        entry_code, dedupe_key, source_type, source_ref_id, service_type,
        printer_role, printer_name, color_mode, duplex_mode, paper_size,
        copies, pages_per_copy, total_printed_pages, actual_sheets_used,
        passport_photos_count, pvc_cards_count, photo_4x6_sheets_count,
        rate_paise, amount_paise, payment_mode,
        payment_verification_status, payment_verified_at, payment_verified_by,
        physical_confirmed, needs_admin_review, review_reason,
        print_status, verification_level, hardware_reconciled, notes, created_by_admin, entry_date
      ) VALUES (?, ?, 'MANUAL_ENTRY', ?, ?, ?, ?, 'BW', 'SIMPLEX', 'BILL', 1, 1, 0, 0, 0, 0, 0, ?, ?, ?, ?, datetime('now'), ?, 1, 0, NULL, 'COMPLETED', 'CONFIRMED_MANUAL', 0, ?, ?, ?)`,
    )
    .run(
      entryCode,
      dedupeKey,
      invoice.invoice_number,
      serviceType,
      printerRole,
      printerName,
      payment.amount_paise,
      payment.amount_paise,
      payment.payment_mode,
      payVerStatus,
      adminName,
      `Bill ${invoice.invoice_number} (${payment.payment_code})${payment.utr_reference ? ` UTR:${payment.utr_reference}` : ''}`,
      adminName,
      payment.payment_date,
    );

  return Number(info.lastInsertRowid);
}

/**
 * Adds a payment record (full or partial) to an invoice.
 * - Customer submissions and screenshots ALWAYS stay PENDING_VERIFICATION (NEVER mark PAID).
 * - Admin may explicitly confirm Cash received (cashConfirmed) or bank-credited UPI (upiVerified).
 */
export function submitInvoicePayment(input: {
  invoiceId: number;
  paymentMode: 'CASH' | 'UPI_QR';
  amountPaise: number;
  utrReference?: string;
  screenshotBytes?: Buffer;
  submittedBy: string;
  actorType: 'ADMIN' | 'CUSTOMER';
  cashConfirmed?: boolean;
  upiVerified?: boolean;
  notes?: string;
}) {
  if (input.paymentMode !== 'CASH' && input.paymentMode !== 'UPI_QR') {
    throw new Error('INVALID_PAYMENT_MODE_MUST_BE_CASH_OR_UPI_QR');
  }
  const amountPaise = Math.round(Number(input.amountPaise));
  if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
    throw new Error('INVALID_PAYMENT_AMOUNT');
  }

  const invoice = db.prepare('SELECT * FROM billing_invoices WHERE id = ?').get(input.invoiceId) as
    | BillingInvoiceRow
    | undefined;
  if (!invoice) throw new Error('INVOICE_NOT_FOUND');

  if (invoice.balance_due_paise <= 0) {
    throw new Error('INVOICE_ALREADY_FULLY_PAID');
  }
  if (amountPaise > invoice.balance_due_paise) {
    throw new Error('PAYMENT_AMOUNT_EXCEEDS_BALANCE_DUE');
  }

  const utrNormalized = input.utrReference ? normalizeUtr(input.utrReference) : null;
  if (utrNormalized) {
    assertUtrIsUnique(utrNormalized);
  }

  // Handle optional screenshot upload safely (never trusts extension or client MIME)
  let savedRelpath: string | null = null;
  let savedMime: string | null = null;
  if (input.screenshotBytes && input.screenshotBytes.byteLength > 0) {
    const detected = detectMagicBytesMime(input.screenshotBytes, 8 * 1024 * 1024);
    if (detected === 'application/pdf') {
      throw new Error('SCREENSHOT_MUST_BE_JPG_OR_PNG');
    }
    const ext = detected === 'image/png' ? 'png' : 'jpg';
    savedRelpath = `bill_pay_${invoice.id}_${crypto.randomBytes(6).toString('hex')}.${ext}`;
    savedMime = detected;
    writePrivateFile(PAYMENT_PROOFS_DIR, savedRelpath, input.screenshotBytes);
  }

  // STRICT: Customer or screenshot upload alone NEVER verifies payment!
  const allowDirectVerify = input.actorType === 'ADMIN';
  let verificationStatus: BillingPaymentRow['verification_status'] = 'PENDING_VERIFICATION';
  let verifiedBy: string | null = null;
  let verifiedAt: string | null = null;

  if (allowDirectVerify && input.paymentMode === 'CASH' && input.cashConfirmed === true) {
    verificationStatus = 'CASH_CONFIRMED';
    verifiedBy = input.submittedBy;
    verifiedAt = new Date().toISOString();
  } else if (allowDirectVerify && input.paymentMode === 'UPI_QR' && input.upiVerified === true) {
    verificationStatus = 'UPI_VERIFIED';
    verifiedBy = input.submittedBy;
    verifiedAt = new Date().toISOString();
  }

  const paymentCode = `PAY-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const paymentDate = toIstDateString(new Date());

  try {
    const tx = db.transaction(() => {
      const info = db
        .prepare(
          `INSERT INTO billing_payments (
            payment_code, invoice_id, payment_mode, amount_paise, utr_reference, utr_normalized,
            screenshot_relpath, screenshot_mime, verification_status,
            submitted_by, verified_by_admin, verified_at, notes, payment_date
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          paymentCode,
          invoice.id,
          input.paymentMode,
          amountPaise,
          input.utrReference ? String(input.utrReference).trim().slice(0, 64) : null,
          utrNormalized,
          savedRelpath,
          savedMime,
          verificationStatus,
          input.submittedBy,
          verifiedBy,
          verifiedAt,
          input.notes ? String(input.notes).trim().slice(0, 300) : null,
          paymentDate,
        );

      const paymentId = Number(info.lastInsertRowid);
      let paymentRow = db.prepare('SELECT * FROM billing_payments WHERE id = ?').get(paymentId) as BillingPaymentRow;

      if (verificationStatus === 'CASH_CONFIRMED' || verificationStatus === 'UPI_VERIFIED') {
        const acctId = recordVerifiedPaymentInAccounting(invoice, paymentRow, input.submittedBy);
        const dedupeKey = acctId !== null ? `BILL_PAY:${paymentRow.id}` : null;
        db.prepare('UPDATE billing_payments SET accounting_entry_id = ?, accounting_dedupe_key = ? WHERE id = ?').run(
          acctId,
          dedupeKey,
          paymentRow.id,
        );
        paymentRow = db.prepare('SELECT * FROM billing_payments WHERE id = ?').get(paymentId) as BillingPaymentRow;
      }

      const updatedInvoice = recomputeInvoiceBalances(invoice.id);
      logBarcodeAudit({
        barcodeCode: invoice.barcode_code,
        entityType: 'INVOICE',
        entityRef: invoice.invoice_number,
        action: verificationStatus === 'PENDING_VERIFICATION' ? 'PAYMENT_SUBMITTED' : 'PAYMENT_VERIFIED',
        inputMethod: 'MANUAL',
        actorType: input.actorType,
        actorName: input.submittedBy,
        details: {
          payment_code: paymentCode,
          payment_mode: input.paymentMode,
          amount_paise: amountPaise,
          utr_normalized: utrNormalized,
          verification_status: verificationStatus,
          has_screenshot: Boolean(savedRelpath),
        },
      });
      return { payment: paymentRow, invoice: updatedInvoice };
    });
    return tx();
  } catch (err) {
    if (savedRelpath) {
      deletePrivateFileIfExists(PAYMENT_PROOFS_DIR, savedRelpath);
    }
    throw err;
  }
}

/**
 * Authorized Admin verifies actual Cash received or Bank/UPI credit (or rejects a payment).
 * Screenshot alone never triggers this; requires explicit decision.
 */
export function verifyInvoicePayment(input: {
  paymentId: number;
  decision: 'VERIFY' | 'REJECT';
  bankCreditConfirmed?: boolean;
  cashReceivedConfirmed?: boolean;
  utrReference?: string;
  rejectionReason?: string;
  adminName: string;
}) {
  const tx = db.transaction(() => {
    const payment = db.prepare('SELECT * FROM billing_payments WHERE id = ?').get(input.paymentId) as
      | BillingPaymentRow
      | undefined;
    if (!payment) throw new Error('PAYMENT_NOT_FOUND');
    if (payment.verification_status === 'CASH_CONFIRMED' || payment.verification_status === 'UPI_VERIFIED') {
      throw new Error('PAYMENT_ALREADY_VERIFIED');
    }
    if (payment.verification_status === 'REJECTED') {
      throw new Error('PAYMENT_ALREADY_REJECTED');
    }

    const invoice = db.prepare('SELECT * FROM billing_invoices WHERE id = ?').get(payment.invoice_id) as
      | BillingInvoiceRow
      | undefined;
    if (!invoice) throw new Error('INVOICE_NOT_FOUND');

    if (input.decision === 'REJECT') {
      const reason = String(input.rejectionReason || '').trim().slice(0, 240);
      if (!reason) throw new Error('REJECTION_REASON_REQUIRED');
      db.prepare(
        `UPDATE billing_payments
         SET verification_status = 'REJECTED',
             rejection_reason = ?,
             verified_by_admin = ?,
             verified_at = datetime('now'),
             updated_at = datetime('now')
         WHERE id = ?`,
      ).run(reason, input.adminName, payment.id);
      const updatedInvoice = recomputeInvoiceBalances(invoice.id);
      logBarcodeAudit({
        barcodeCode: invoice.barcode_code,
        entityType: 'INVOICE',
        entityRef: invoice.invoice_number,
        action: 'PAYMENT_REJECTED',
        inputMethod: 'MANUAL',
        actorType: 'ADMIN',
        actorName: input.adminName,
        details: { payment_code: payment.payment_code, reason },
      });
      return {
        payment: db.prepare('SELECT * FROM billing_payments WHERE id = ?').get(payment.id) as BillingPaymentRow,
        invoice: updatedInvoice,
      };
    }

    // Explicit verification guardrails
    if (payment.payment_mode === 'UPI_QR' && input.bankCreditConfirmed !== true) {
      throw new Error('EXPLICIT_BANK_UPI_CREDIT_CONFIRMATION_REQUIRED');
    }
    if (payment.payment_mode === 'CASH' && input.cashReceivedConfirmed !== true) {
      throw new Error('EXPLICIT_CASH_RECEIVED_CONFIRMATION_REQUIRED');
    }

    let nextUtrRef = payment.utr_reference;
    let nextUtrNorm = payment.utr_normalized;
    if (input.utrReference && input.utrReference.trim()) {
      const normalized = normalizeUtr(input.utrReference);
      if (normalized && normalized !== payment.utr_normalized) {
        assertUtrIsUnique(normalized);
        nextUtrRef = input.utrReference.trim().slice(0, 64);
        nextUtrNorm = normalized;
      }
    }

    const nextStatus: BillingPaymentRow['verification_status'] =
      payment.payment_mode === 'CASH' ? 'CASH_CONFIRMED' : 'UPI_VERIFIED';

    db.prepare(
      `UPDATE billing_payments
       SET verification_status = ?,
           utr_reference = ?,
           utr_normalized = ?,
           verified_by_admin = ?,
           verified_at = datetime('now'),
           updated_at = datetime('now')
       WHERE id = ?`,
    ).run(nextStatus, nextUtrRef, nextUtrNorm, input.adminName, payment.id);

    const updatedPayment = db.prepare('SELECT * FROM billing_payments WHERE id = ?').get(payment.id) as BillingPaymentRow;
    const acctId = recordVerifiedPaymentInAccounting(invoice, updatedPayment, input.adminName);
    const dedupeKey = acctId !== null ? `BILL_PAY:${updatedPayment.id}` : null;
    db.prepare('UPDATE billing_payments SET accounting_entry_id = ?, accounting_dedupe_key = ? WHERE id = ?').run(
      acctId,
      dedupeKey,
      updatedPayment.id,
    );

    const updatedInvoice = recomputeInvoiceBalances(invoice.id);
    logBarcodeAudit({
      barcodeCode: invoice.barcode_code,
      entityType: 'INVOICE',
      entityRef: invoice.invoice_number,
      action: 'PAYMENT_VERIFIED',
      inputMethod: 'MANUAL',
      actorType: 'ADMIN',
      actorName: input.adminName,
      details: {
        payment_code: updatedPayment.payment_code,
        payment_mode: updatedPayment.payment_mode,
        amount_paise: updatedPayment.amount_paise,
        utr_normalized: nextUtrNorm,
        accounting_entry_id: acctId,
      },
    });
    return {
      payment: db.prepare('SELECT * FROM billing_payments WHERE id = ?').get(payment.id) as BillingPaymentRow,
      invoice: updatedInvoice,
    };
  });

  return tx();
}

/**
 * Logs receipt reprint WITHOUT creating any new payment or accounting entry.
 */
export function recordInvoiceReprint(invoiceId: number, adminName: string) {
  const tx = db.transaction(() => {
    const invoice = db.prepare('SELECT * FROM billing_invoices WHERE id = ?').get(invoiceId) as
      | BillingInvoiceRow
      | undefined;
    if (!invoice) throw new Error('INVOICE_NOT_FOUND');

    db.prepare(
      `UPDATE billing_invoices
       SET reprint_count = reprint_count + 1,
           last_reprinted_at = datetime('now'),
           updated_at = datetime('now')
       WHERE id = ?`,
    ).run(invoiceId);

    const updated = db.prepare('SELECT * FROM billing_invoices WHERE id = ?').get(invoiceId) as BillingInvoiceRow;
    logBarcodeAudit({
      barcodeCode: invoice.barcode_code,
      entityType: 'INVOICE',
      entityRef: invoice.invoice_number,
      action: 'RECEIPT_REPRINT',
      inputMethod: 'MANUAL',
      actorType: 'ADMIN',
      actorName: adminName,
      details: { reprint_count: updated.reprint_count, note: 'Reprint only — zero payment/accounting entry created' },
    });
    return updated;
  });
  return tx();
}

/**
 * Looks up ANY registered barcode (customer, order, PVC job, direct job, invoice, or catalogue item).
 * Logs every scan attempt in barcode_scan_audit_logs.
 * NEVER triggers payment verification or printing automatically!
 */
export function lookupBarcode(
  rawCode: string,
  inputMethod: 'SCANNER' | 'MANUAL' = 'MANUAL',
  actorName = 'AVIRAJ Admin',
) {
  const code = normalizeBarcode(rawCode);
  if (!code) {
    throw new Error('BARCODE_REQUIRED');
  }

  let reg = db
    .prepare('SELECT * FROM barcode_registry WHERE barcode_code = ?')
    .get(code) as
    | { id: number; barcode_code: string; entity_type: BarcodeEntityType; entity_id: number; entity_ref: string }
    | undefined;

  // Fallback check on invoice_number / order_code / job_code / item_code in case user typed human reference
  if (!reg) {
    const byRef = db
      .prepare('SELECT * FROM barcode_registry WHERE UPPER(entity_ref) = ? LIMIT 1')
      .get(code) as
      | { id: number; barcode_code: string; entity_type: BarcodeEntityType; entity_id: number; entity_ref: string }
      | undefined;
    reg = byRef;
  }

  if (!reg) {
    logBarcodeAudit({
      barcodeCode: code,
      action: 'SCAN_NOT_FOUND',
      inputMethod,
      actorType: 'ADMIN',
      actorName,
      details: { raw_code: rawCode.slice(0, 80) },
    });
    return { found: false as const, barcode_code: code };
  }

  logBarcodeAudit({
    barcodeCode: reg.barcode_code,
    entityType: reg.entity_type,
    entityRef: reg.entity_ref,
    action: 'SCAN_LOOKUP',
    inputMethod,
    actorType: 'ADMIN',
    actorName,
    details: { entity_id: reg.entity_id },
  });

  if (reg.entity_type === 'SERVICE_ITEM') {
    const item = db.prepare('SELECT * FROM billing_items WHERE id = ?').get(reg.entity_id) as BillingItemRow | undefined;
    return { found: true as const, entity_type: 'SERVICE_ITEM' as const, barcode_code: reg.barcode_code, item };
  }

  if (reg.entity_type === 'CUSTOMER') {
    const customer = db.prepare('SELECT * FROM billing_customers WHERE id = ?').get(reg.entity_id) as BillingCustomerRow | undefined;
    const invoices = customer
      ? (db.prepare('SELECT * FROM billing_invoices WHERE customer_id = ? ORDER BY id DESC LIMIT 20').all(customer.id) as BillingInvoiceRow[])
      : [];
    return {
      found: true as const,
      entity_type: 'CUSTOMER' as const,
      barcode_code: reg.barcode_code,
      customer,
      invoices,
    };
  }

  if (reg.entity_type === 'INVOICE') {
    const detail = getInvoiceDetails(reg.entity_id);
    return {
      found: true as const,
      entity_type: 'INVOICE' as const,
      barcode_code: reg.barcode_code,
      ...detail,
    };
  }

  if (reg.entity_type === 'JOB_ORDER') {
    const order = db.prepare('SELECT * FROM print_orders WHERE id = ?').get(reg.entity_id) as PrintOrderRow | undefined;
    const items = order
      ? (db.prepare('SELECT * FROM print_order_items WHERE order_id = ? ORDER BY sort_order ASC').all(order.id) as PrintOrderItemRow[])
      : [];
    const linkedInvoices = order
      ? (db.prepare('SELECT * FROM billing_invoices WHERE linked_order_id = ? ORDER BY id DESC').all(order.id) as BillingInvoiceRow[])
      : [];
    const acct = order
      ? (db.prepare('SELECT * FROM accounting_entries WHERE dedupe_key = ?').get(`ORDER:${order.id}`) as AccountingEntryRow | undefined)
      : undefined;
    return {
      found: true as const,
      entity_type: 'JOB_ORDER' as const,
      barcode_code: reg.barcode_code,
      order: order
        ? {
            id: order.id,
            order_code: order.order_code,
            customer_name: order.customer_name,
            customer_mobile: order.customer_mobile,
            total_a4_sheets: order.total_a4_sheets,
            copies: order.copies,
            total_amount_paise: order.total_amount_paise,
            print_mode: order.print_mode,
            payment_mode: order.payment_mode,
            payment_status: order.payment_status,
            print_status: order.print_status,
            upi_utr_reference: order.upi_utr_reference,
            created_at: order.created_at,
            preview_url: `/api/admin/orders/${order.id}/print-pdf`,
          }
        : null,
      documents: items.map((it) => ({
        id: it.id,
        display_name: it.display_name,
        doc_category: it.doc_category,
        actual_a4_sheets: it.actual_a4_sheets,
      })),
      linked_invoices: linkedInvoices,
      accounting_status: acct?.payment_verification_status || null,
      can_authorize_print: Boolean(
        order && ['PAYMENT_APPROVED', 'CASH_RECEIVED'].includes(order.payment_status) && order.print_status !== 'COMPLETED',
      ),
    };
  }

  if (reg.entity_type === 'JOB_PVC') {
    const job = db.prepare('SELECT * FROM pvc_print_jobs WHERE id = ?').get(reg.entity_id) as PvcPrintJobRow | undefined;
    const acct = job
      ? (db.prepare('SELECT * FROM accounting_entries WHERE dedupe_key = ?').get(`PVC_JOB:${job.id}`) as AccountingEntryRow | undefined)
      : undefined;
    return {
      found: true as const,
      entity_type: 'JOB_PVC' as const,
      barcode_code: reg.barcode_code,
      pvc_job: job
        ? {
            ...job,
            preview_url: `/api/admin/pvc-print/${job.id}/preview`,
          }
        : null,
      accounting_status: acct?.payment_verification_status || null,
      can_authorize_print: Boolean(job && job.spooler_status !== 'CANCELLED'),
    };
  }

  const djob = db.prepare('SELECT * FROM direct_print_jobs WHERE id = ?').get(reg.entity_id) as DirectPrintJobRow | undefined;
  return {
    found: true as const,
    entity_type: 'JOB_DIRECT' as const,
    barcode_code: reg.barcode_code,
    direct_job: djob || null,
    can_authorize_print: Boolean(djob && djob.job_status !== 'CANCELLED'),
  };
}

/**
 * Logs explicit Admin authorization after barcode scan to send/open a job in the existing print workflow.
 * Does NOT bypass payment verification or trigger automatic printing on scan.
 */
export function authorizePrintByBarcode(params: {
  barcodeCode: string;
  adminName: string;
  note?: string;
}) {
  const code = normalizeBarcode(params.barcodeCode);
  const reg = db
    .prepare('SELECT * FROM barcode_registry WHERE barcode_code = ? OR UPPER(entity_ref) = ? LIMIT 1')
    .get(code, code) as
    | { barcode_code: string; entity_type: BarcodeEntityType; entity_id: number; entity_ref: string }
    | undefined;
  if (!reg) throw new Error('BARCODE_NOT_FOUND');

  if (reg.entity_type === 'JOB_ORDER') {
    const order = db.prepare('SELECT payment_status, print_status FROM print_orders WHERE id = ?').get(reg.entity_id) as
      | { payment_status: string; print_status: string }
      | undefined;
    if (!order) throw new Error('ORDER_NOT_FOUND');
    if (!['PAYMENT_APPROVED', 'CASH_RECEIVED'].includes(order.payment_status)) {
      throw new Error('PAYMENT_VERIFICATION_REQUIRED_BEFORE_PRINTING');
    }
  }

  logBarcodeAudit({
    barcodeCode: reg.barcode_code,
    entityType: reg.entity_type,
    entityRef: reg.entity_ref,
    action: 'AUTHORIZE_PRINT',
    inputMethod: 'MANUAL',
    actorType: 'ADMIN',
    actorName: params.adminName,
    details: { note: params.note || 'Explicit admin authorization after barcode review' },
  });

  return {
    ok: true,
    barcode_code: reg.barcode_code,
    entity_type: reg.entity_type,
    entity_id: reg.entity_id,
    entity_ref: reg.entity_ref,
    target_tab: reg.entity_type === 'JOB_PVC' ? 'PVC_STUDIO' : reg.entity_type === 'JOB_ORDER' ? 'ORDERS' : 'PRINTERS',
  };
}

export function getBillingOverview() {
  const invoices = db.prepare('SELECT * FROM billing_invoices ORDER BY id DESC LIMIT 200').all() as BillingInvoiceRow[];
  const items = listBillingItems(true);
  const customers = listBillingCustomers('');
  const pendingPayments = db
    .prepare(
      `SELECT p.*, i.invoice_number, i.customer_name, i.barcode_code AS invoice_barcode, i.total_amount_paise AS invoice_total_paise
       FROM billing_payments p
       JOIN billing_invoices i ON i.id = p.invoice_id
       WHERE p.verification_status = 'PENDING_VERIFICATION'
       ORDER BY p.id DESC`,
    )
    .all() as Array<BillingPaymentRow & { invoice_number: string; customer_name: string; invoice_barcode: string; invoice_total_paise: number }>;

  const scanLogs = db
    .prepare('SELECT * FROM barcode_scan_audit_logs ORDER BY id DESC LIMIT 120')
    .all() as BarcodeScanAuditRow[];

  const kpi = db
    .prepare(
      `SELECT
         COUNT(*) AS total_invoices,
         COALESCE(SUM(total_amount_paise), 0) AS total_billed_paise,
         COALESCE(SUM(paid_verified_paise), 0) AS total_verified_collected_paise,
         COALESCE(SUM(pending_verify_paise), 0) AS total_pending_verify_paise,
         COALESCE(SUM(balance_due_paise), 0) AS total_balance_due_paise,
         SUM(CASE WHEN payment_state = 'UNPAID' THEN 1 ELSE 0 END) AS unpaid_count,
         SUM(CASE WHEN payment_state = 'PARTIAL' THEN 1 ELSE 0 END) AS partial_count,
         SUM(CASE WHEN payment_state = 'PAID' THEN 1 ELSE 0 END) AS paid_count
       FROM billing_invoices`,
    )
    .get() as Record<string, number>;

  return {
    kpis: {
      total_invoices: Number(kpi.total_invoices || 0),
      total_billed_paise: Number(kpi.total_billed_paise || 0),
      total_verified_collected_paise: Number(kpi.total_verified_collected_paise || 0),
      total_pending_verify_paise: Number(kpi.total_pending_verify_paise || 0),
      total_balance_due_paise: Number(kpi.total_balance_due_paise || 0),
      unpaid_count: Number(kpi.unpaid_count || 0),
      partial_count: Number(kpi.partial_count || 0),
      paid_count: Number(kpi.paid_count || 0),
      pending_verification_count: pendingPayments.length,
    },
    invoices,
    items,
    customers,
    pending_payments: pendingPayments.map((p) => ({
      ...p,
      has_screenshot: Boolean(p.screenshot_relpath),
      screenshot_url: p.screenshot_relpath ? `/api/admin/billing/payments/${p.id}/screenshot` : null,
    })),
    scan_logs: scanLogs,
    upi_config: getEffectiveUpiConfig(),
  };
}
