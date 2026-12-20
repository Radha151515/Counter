import crypto from 'crypto';
import {
  db,
  getSettings,
  getAccountingRates,
  logAudit,
  type AccountingEntryRow,
  type AccountingPrinterRole,
  type AccountingRatesRow,
  type AccountingServiceType,
  type AccountingVerificationLevel,
  type DirectPrintJobRow,
  type PaymentVerificationStatus,
  type PrintOrderRow,
  type PrinterCounterSnapshotRow,
  type PvcPrintJobRow,
  type UniversalPrintCategory,
  type UniversalSpoolerJobRow,
} from './db.ts';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export const ALL_SERVICE_TYPES: AccountingServiceType[] = [
  'CUSTOMER_DOC_PRINT',
  'PHOTOCOPY_SINGLE',
  'PHOTOCOPY_DOUBLE',
  'PASSPORT_PHOTO',
  'PVC_CARD',
  'OTHER_PHOTO',
];

export const SERVICE_LABELS: Record<AccountingServiceType, { en: string; hi: string }> = {
  CUSTOMER_DOC_PRINT: { en: 'Customer Document Printing', hi: 'ग्राहक डॉक्यूमेंट प्रिंटिंग' },
  PHOTOCOPY_SINGLE: { en: 'Photocopy – Single Side', hi: 'फोटोकॉपी (सिंगल साइड)' },
  PHOTOCOPY_DOUBLE: { en: 'Photocopy – Double Side', hi: 'फोटोकॉपी (डबल साइड)' },
  PASSPORT_PHOTO: { en: 'Passport Photo Printing', hi: 'पासपोर्ट फोटो प्रिंटिंग' },
  PVC_CARD: { en: 'PVC Card Printing', hi: 'PVC कार्ड प्रिंटिंग' },
  OTHER_PHOTO: { en: 'Other Photo Printing', hi: 'अन्य फोटो प्रिंटिंग' },
};

const VERIFICATION_RANK: Record<AccountingVerificationLevel, number> = {
  SUBMITTED: 1,
  SPOOLED: 2,
  PRINTER_REPORTED: 3,
  CONFIRMED_MANUAL: 4,
};

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function toIstDateString(input?: string | Date | null): string {
  let d: Date;
  if (!input) {
    d = new Date();
  } else if (input instanceof Date) {
    d = input;
  } else {
    const trimmed = input.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
    const normalized = trimmed.includes('T')
      ? trimmed
      : trimmed.replace(' ', 'T') + (/[zZ]|[+-]\d{2}:\d{2}$/.test(trimmed) ? '' : 'Z');
    const parsed = new Date(normalized);
    d = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  }
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const day = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getCurrentIstDateParts(): { year: number; month: number; day: number; dateStr: string; fyStartYear: number } {
  const dateStr = toIstDateString(new Date());
  const [y, m, d] = dateStr.split('-').map(Number);
  const fyStartYear = m >= 4 ? y : y - 1;
  return { year: y, month: m, day: d, dateStr, fyStartYear };
}

function addDaysToYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function lastDayOfMonth(year: number, month1Based: number): string {
  const dt = new Date(Date.UTC(year, month1Based, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function isValidYmd(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

export function generateAccountingEntryCode(prefix: string): string {
  const ist = toIstDateString(new Date()).replace(/-/g, '').slice(2);
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `AV-${prefix}-${ist}-${rand}`;
}

export function classifyPrinterRole(printerName?: string | null): AccountingPrinterRole {
  const lower = (printerName || '').toLowerCase();
  if (lower.includes('brother') || lower.includes('b7640') || lower.includes('dcp')) {
    return 'BROTHER_A4';
  }
  if (lower.includes('epson') || lower.includes('l8050')) {
    return 'EPSON_L8050';
  }
  const settings = getSettings();
  if (printerName && settings.selected_printer_name && printerName.toLowerCase() === settings.selected_printer_name.toLowerCase()) {
    return 'BROTHER_A4';
  }
  if (printerName && settings.pvc_printer_name && printerName.toLowerCase() === settings.pvc_printer_name.toLowerCase()) {
    return 'EPSON_L8050';
  }
  return 'OTHER';
}

export function computeActualSheets(pagesPerCopy: number, copies: number, duplexMode: 'SIMPLEX' | 'DUPLEX'): number {
  const safePages = Math.max(1, Math.floor(pagesPerCopy));
  const safeCopies = Math.max(1, Math.floor(copies));
  if (duplexMode === 'DUPLEX') {
    return Math.ceil(safePages / 2) * safeCopies;
  }
  return safePages * safeCopies;
}

function normalizePrintStatus(raw?: string | null): AccountingEntryRow['print_status'] {
  const upper = (raw || 'QUEUED').toUpperCase();
  if (
    upper === 'QUEUED' ||
    upper === 'DISPATCHED' ||
    upper === 'PRINTING' ||
    upper === 'SPOOLER_SUBMITTED' ||
    upper === 'SPOOLER_DELIVERED' ||
    upper === 'COMPLETED' ||
    upper === 'FAILED' ||
    upper === 'CANCELLED'
  ) {
    return upper;
  }
  return 'QUEUED';
}

function higherVerificationLevel(
  current: AccountingVerificationLevel,
  incoming: AccountingVerificationLevel,
): AccountingVerificationLevel {
  return VERIFICATION_RANK[incoming] >= VERIFICATION_RANK[current] ? incoming : current;
}

export type StrictPaymentMode = 'CASH' | 'UPI_QR' | 'UNPAID';

/**
 * Strict server-side payment_mode validator.
 * NEVER silently converts missing or invalid values to 'CASH'.
 */
export function parseStrictPaymentMode(
  raw: unknown,
  opts?: { allowInternalTest?: boolean },
): 'CASH' | 'UPI_QR' | 'UNPAID' | 'INTERNAL_TEST' {
  if (typeof raw !== 'string') {
    throw new Error('payment_mode is required (must be CASH, UPI_QR, or UNPAID)');
  }
  const upper = raw.trim().toUpperCase();
  if (upper === 'CASH' || upper === 'UPI_QR' || upper === 'UNPAID') {
    return upper;
  }
  if (opts?.allowInternalTest && upper === 'INTERNAL_TEST') {
    return 'INTERNAL_TEST';
  }
  throw new Error(
    opts?.allowInternalTest
      ? 'Invalid payment_mode. Must be CASH, UPI_QR, UNPAID, or INTERNAL_TEST'
      : 'Invalid payment_mode. Must be CASH, UPI_QR, or UNPAID',
  );
}

/**
 * Computes honest payment verification status from explicit Admin confirmations.
 * - CASH is collected ONLY when cashConfirmed === true.
 * - UPI_QR is collected ONLY when upiVerified === true (screenshots alone never verify).
 * - UNPAID remains outstanding.
 */
export function resolvePaymentVerification(params: {
  paymentMode: 'CASH' | 'UPI_QR' | 'UNPAID' | 'INTERNAL_TEST';
  cashConfirmed?: boolean;
  upiVerified?: boolean;
  actorAdmin?: string;
  isBackfill?: boolean;
}): {
  status: PaymentVerificationStatus;
  verifiedAt: string | null;
  verifiedBy: string | null;
  needsAdminReview: number;
  reviewReason: string | null;
} {
  const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);
  if (params.paymentMode === 'INTERNAL_TEST') {
    return {
      status: 'INTERNAL_TEST',
      verifiedAt: null,
      verifiedBy: null,
      needsAdminReview: 0,
      reviewReason: null,
    };
  }
  if (params.paymentMode === 'UNPAID') {
    return {
      status: 'UNPAID',
      verifiedAt: null,
      verifiedBy: null,
      needsAdminReview: 0,
      reviewReason: null,
    };
  }
  if (params.paymentMode === 'CASH') {
    if (params.cashConfirmed === true) {
      return {
        status: 'CASH_CONFIRMED',
        verifiedAt: nowIso,
        verifiedBy: params.actorAdmin || 'Admin',
        needsAdminReview: 0,
        reviewReason: null,
      };
    }
    if (params.isBackfill) {
      return {
        status: 'LEGACY_REVIEW',
        verifiedAt: null,
        verifiedBy: null,
        needsAdminReview: 1,
        reviewReason: 'Legacy CASH entry lacks explicit Admin cash confirmation timestamp',
      };
    }
    return {
      status: 'PENDING_VERIFICATION',
      verifiedAt: null,
      verifiedBy: null,
      needsAdminReview: 0,
      reviewReason: 'Awaiting explicit Admin confirmation that cash was received',
    };
  }
  // UPI_QR
  if (params.upiVerified === true) {
    return {
      status: 'UPI_VERIFIED',
      verifiedAt: nowIso,
      verifiedBy: params.actorAdmin || 'Admin',
      needsAdminReview: 0,
      reviewReason: null,
    };
  }
  if (params.isBackfill) {
    return {
      status: 'LEGACY_REVIEW',
      verifiedAt: null,
      verifiedBy: null,
      needsAdminReview: 1,
      reviewReason: 'Legacy UPI entry lacks explicit bank/UPI credit verification timestamp',
    };
  }
  return {
    status: 'PENDING_VERIFICATION',
    verifiedAt: null,
    verifiedBy: null,
    needsAdminReview: 0,
    reviewReason: 'Awaiting actual UPI/bank credit verification (screenshot alone is not verified)',
  };
}

const PRINT_STATUS_RANK: Record<AccountingEntryRow['print_status'], number> = {
  QUEUED: 1,
  DISPATCHED: 2,
  PRINTING: 3,
  SPOOLER_SUBMITTED: 4,
  SPOOLER_DELIVERED: 5,
  COMPLETED: 6,
  FAILED: 7,
  CANCELLED: 8,
};

/**
 * Prevents delayed/out-of-order spooler callbacks from regressing terminal statuses.
 * Only allows explicit retry transition when allowRetry === true.
 */
function nextPrintStatusSafe(
  current: AccountingEntryRow['print_status'],
  incoming: AccountingEntryRow['print_status'],
  allowRetry = false,
): AccountingEntryRow['print_status'] {
  if (current === incoming) return current;
  if (current === 'COMPLETED') {
    // Never regress a confirmed completed print back to pending/spooler/failed/cancelled
    return 'COMPLETED';
  }
  if (current === 'FAILED' || current === 'CANCELLED') {
    if (allowRetry && incoming === 'QUEUED') return 'QUEUED';
    return current;
  }
  if (incoming === 'FAILED' || incoming === 'CANCELLED') {
    return incoming;
  }
  return PRINT_STATUS_RANK[incoming] >= PRINT_STATUS_RANK[current] ? incoming : current;
}

export function isPendingPrintStatus(status: string): boolean {
  return (
    status === 'QUEUED' ||
    status === 'DISPATCHED' ||
    status === 'PRINTING' ||
    status === 'SPOOLER_SUBMITTED' ||
    status === 'SPOOLER_DELIVERED'
  );
}

/**
 * Guarantees at most ONE non-failed, non-cancelled job inside a PVC session_group_id
 * carries the physical card count (1) and PVC fee. Handles out-of-order creation,
 * retries, and FRONT-fail → BACK-succeed promotion deterministically.
 */
export function reconcilePvcSessionGroup(sessionGroupId: string): void {
  if (!sessionGroupId || !sessionGroupId.trim()) return;
  const rows = db
    .prepare(
      `SELECT ae.*, pj.side AS pvc_side, pj.id AS pvc_job_id, pj.physical_confirmed AS pvc_physical_confirmed
       FROM accounting_entries ae
       INNER JOIN pvc_print_jobs pj ON ae.dedupe_key = ('PVC_JOB:' || pj.id)
       WHERE pj.session_group_id = ?
         AND pj.side != 'TEST'
       ORDER BY
         CASE WHEN pj.physical_confirmed = 1 THEN 0 ELSE 1 END ASC,
         CASE WHEN pj.side = 'FRONT' THEN 0 ELSE 1 END ASC,
         pj.id ASC`,
    )
    .all(sessionGroupId) as Array<AccountingEntryRow & { pvc_side: string; pvc_job_id: number; pvc_physical_confirmed: number }>;

  if (rows.length === 0) return;

  const activeRows = rows.filter((r) => r.print_status !== 'FAILED' && r.print_status !== 'CANCELLED');
  const winner = activeRows.length > 0 ? activeRows[0] : null;
  const rates = getAccountingRates();

  // Preserve any existing recorded fee/payment from the group if the fee holder failed/cancelled and ownership moves
  const priorCarrier = rows.find((r) => r.amount_paise > 0 || r.pvc_cards_count > 0);
  const groupRate = priorCarrier && priorCarrier.rate_paise > 0 ? priorCarrier.rate_paise : rates.pvc_card_paise;
  const groupAmount = priorCarrier && priorCarrier.amount_paise > 0 ? priorCarrier.amount_paise : rates.pvc_card_paise;

  const updateStmt = db.prepare(
    `UPDATE accounting_entries
     SET pvc_cards_count = ?,
         actual_sheets_used = ?,
         rate_paise = ?,
         amount_paise = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  );

  for (const r of rows) {
    if (winner && r.id === winner.id) {
      if (r.pvc_cards_count !== 1 || r.actual_sheets_used !== 1 || r.rate_paise !== groupRate || r.amount_paise !== groupAmount) {
        updateStmt.run(1, 1, groupRate, groupAmount, r.id);
      }
      // If ownership moved from a failed/cancelled sibling with verified payment, preserve payment metadata without losing review honesty
      if (
        priorCarrier &&
        priorCarrier.id !== r.id &&
        (r.payment_mode === 'UNPAID' || r.payment_verification_status === 'UNPAID') &&
        priorCarrier.payment_mode !== 'UNPAID'
      ) {
        db.prepare(
          `UPDATE accounting_entries
           SET payment_mode = ?,
               payment_verification_status = ?,
               payment_verified_at = ?,
               payment_verified_by = ?,
               needs_admin_review = ?,
               review_reason = ?,
               updated_at = datetime('now')
           WHERE id = ?`,
        ).run(
          priorCarrier.payment_mode,
          priorCarrier.payment_verification_status,
          priorCarrier.payment_verified_at,
          priorCarrier.payment_verified_by,
          priorCarrier.needs_admin_review,
          priorCarrier.review_reason,
          r.id,
        );
      }
    } else if (!winner && priorCarrier && r.id === priorCarrier.id) {
      // All passes failed/cancelled: keep audit trail of the 1 failed attempt row cleanly at 0 revenue/card counted (isCountedSuccess excludes FAILED/CANCELLED anyway)
      if (r.pvc_cards_count !== 0 || r.actual_sheets_used !== 0) {
        updateStmt.run(0, 0, r.rate_paise, 0, r.id);
      }
    } else {
      if (r.pvc_cards_count !== 0 || r.actual_sheets_used !== 0 || r.rate_paise !== 0 || r.amount_paise !== 0) {
        updateStmt.run(0, 0, 0, 0, r.id);
      }
    }
  }
}

/**
 * Duplicate-proof sync of a Customer A4 Order into accounting_entries.
 * Never alters historical rate_paise or amount_paise once recorded.
 */
export function recordOrderAccounting(
  orderOrId: number | PrintOrderRow,
  opts?: {
    assignedPrinter?: string;
    printStatus?: string;
    verificationLevel?: AccountingVerificationLevel;
    actorAdmin?: string;
    cashConfirmed?: boolean;
    upiVerified?: boolean;
    isBackfill?: boolean;
    allowRetry?: boolean;
  },
): AccountingEntryRow | null {
  const order =
    typeof orderOrId === 'number'
      ? (db.prepare('SELECT * FROM print_orders WHERE id = ?').get(orderOrId) as PrintOrderRow | undefined)
      : orderOrId;
  if (!order) return null;

  // Record orders only once payment is verified/cash-received, print has been queued/executed, or order was cancelled after entry
  const eligiblePayment = order.payment_status === 'PAYMENT_APPROVED' || order.payment_status === 'CASH_RECEIVED';
  const eligiblePrint =
    order.print_status === 'QUEUED' ||
    order.print_status === 'PRINTING' ||
    order.print_status === 'COMPLETED' ||
    order.print_status === 'FAILED' ||
    order.print_status === 'CANCELLED';
  const existingPre = db.prepare('SELECT * FROM accounting_entries WHERE dedupe_key = ?').get(`ORDER:${order.id}`) as
    | AccountingEntryRow
    | undefined;
  if (!eligiblePayment && !eligiblePrint && !existingPre) {
    return null;
  }

  const dedupeKey = `ORDER:${order.id}`;
  const settings = getSettings();
  const latestJob = db
    .prepare('SELECT assigned_printer, job_status FROM print_jobs WHERE order_id = ? ORDER BY id DESC LIMIT 1')
    .get(order.id) as { assigned_printer: string; job_status: string } | undefined;

  const printerName = opts?.assignedPrinter || latestJob?.assigned_printer || settings.selected_printer_name || 'Brother DCP-B7640DWB';
  const printerRole = classifyPrinterRole(printerName);
  const rawIncomingStatus = order.cancelled_at
    ? 'CANCELLED'
    : opts?.printStatus || latestJob?.job_status || order.print_status;
  const incomingPrintStatus = normalizePrintStatus(rawIncomingStatus);

  let incomingVerification: AccountingVerificationLevel = opts?.verificationLevel || 'SUBMITTED';
  if (!opts?.verificationLevel) {
    if (incomingPrintStatus === 'COMPLETED' || incomingPrintStatus === 'SPOOLER_SUBMITTED' || incomingPrintStatus === 'SPOOLER_DELIVERED') {
      incomingVerification = 'SPOOLED';
    } else {
      incomingVerification = 'SUBMITTED';
    }
  }

  // Derive payment mode & verification honestly from order state + explicit flags
  const paymentMode: AccountingEntryRow['payment_mode'] =
    order.payment_mode === 'UPI_QR' ? 'UPI_QR' : order.payment_mode === 'CASH' ? 'CASH' : 'UNPAID';
  const cashConfirmed =
    opts?.cashConfirmed === true || (paymentMode === 'CASH' && order.payment_status === 'CASH_RECEIVED' && Boolean(order.verified_at));
  const upiVerified =
    opts?.upiVerified === true || (paymentMode === 'UPI_QR' && order.payment_status === 'PAYMENT_APPROVED' && Boolean(order.verified_at));

  const payVer = resolvePaymentVerification({
    paymentMode,
    cashConfirmed,
    upiVerified,
    actorAdmin: opts?.actorAdmin || order.verified_by_admin || 'Admin',
    isBackfill: opts?.isBackfill && !cashConfirmed && !upiVerified,
  });

  if (existingPre) {
    const nextStatus = nextPrintStatusSafe(existingPre.print_status, incomingPrintStatus, opts?.allowRetry);
    const nextLevel = higherVerificationLevel(existingPre.verification_level, incomingVerification);
    // Only upgrade payment verification when explicitly verified (never downgrade a verified payment on callback/backfill)
    const shouldUpgradePayment =
      existingPre.payment_verification_status !== 'CASH_CONFIRMED' &&
      existingPre.payment_verification_status !== 'UPI_VERIFIED' &&
      (payVer.status === 'CASH_CONFIRMED' || payVer.status === 'UPI_VERIFIED');
    const shouldFlagLegacy =
      opts?.isBackfill &&
      existingPre.payment_verification_status === 'LEGACY_REVIEW' &&
      (payVer.status === 'CASH_CONFIRMED' || payVer.status === 'UPI_VERIFIED');

    if (shouldUpgradePayment || shouldFlagLegacy) {
      db.prepare(
        `UPDATE accounting_entries
         SET print_status = ?,
             verification_level = ?,
             printer_name = ?,
             printer_role = ?,
             payment_mode = ?,
             payment_verification_status = ?,
             payment_verified_at = ?,
             payment_verified_by = ?,
             needs_admin_review = 0,
             review_reason = NULL,
             updated_at = datetime('now')
         WHERE id = ?`,
      ).run(
        nextStatus,
        nextLevel,
        printerName,
        printerRole,
        paymentMode,
        payVer.status,
        order.verified_at || payVer.verifiedAt,
        order.verified_by_admin || payVer.verifiedBy,
        existingPre.id,
      );
    } else {
      db.prepare(
        `UPDATE accounting_entries
         SET print_status = ?,
             verification_level = ?,
             printer_name = ?,
             printer_role = ?,
             updated_at = datetime('now')
         WHERE id = ?`,
      ).run(nextStatus, nextLevel, printerName, printerRole, existingPre.id);
    }
    return db.prepare('SELECT * FROM accounting_entries WHERE id = ?').get(existingPre.id) as AccountingEntryRow;
  }

  const pagesPerCopy = Math.max(1, Number(order.total_a4_sheets || 1));
  const copies = Math.max(1, Number(order.copies || 1));
  const totalPrintedPages = pagesPerCopy * copies;
  const duplexMode: 'SIMPLEX' | 'DUPLEX' = order.print_mode === 'DUPLEX' ? 'DUPLEX' : 'SIMPLEX';
  const actualSheetsUsed = computeActualSheets(pagesPerCopy, copies, duplexMode);
  const entryDate = toIstDateString(order.verified_at || order.created_at);
  const entryCode = generateAccountingEntryCode('ORD');

  db.prepare(
    `INSERT INTO accounting_entries (
      entry_code, dedupe_key, source_type, source_ref_id, service_type,
      printer_role, printer_name, color_mode, duplex_mode, paper_size,
      copies, pages_per_copy, total_printed_pages, actual_sheets_used,
      passport_photos_count, pvc_cards_count, photo_4x6_sheets_count,
      rate_paise, amount_paise, payment_mode,
      payment_verification_status, payment_verified_at, payment_verified_by,
      physical_confirmed, needs_admin_review, review_reason,
      print_status, verification_level, hardware_reconciled, notes, created_by_admin, entry_date, created_at
    ) VALUES (?, ?, 'ORDER_A4', ?, 'CUSTOMER_DOC_PRINT', ?, ?, 'BW', ?, 'A4', ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  ).run(
    entryCode,
    dedupeKey,
    order.order_code,
    printerRole,
    printerName,
    duplexMode,
    copies,
    pagesPerCopy,
    totalPrintedPages,
    actualSheetsUsed,
    Math.max(0, Number(order.rate_per_sheet_paise || 0)),
    Math.max(0, Number(order.total_amount_paise || 0)),
    paymentMode,
    payVer.status,
    order.verified_at && (payVer.status === 'CASH_CONFIRMED' || payVer.status === 'UPI_VERIFIED') ? order.verified_at : payVer.verifiedAt,
    payVer.verifiedBy,
    payVer.needsAdminReview,
    payVer.reviewReason,
    incomingPrintStatus,
    incomingVerification,
    order.customer_name ? `Customer: ${order.customer_name}` : 'Customer QR Print Order',
    opts?.actorAdmin || order.verified_by_admin || 'SYSTEM',
    entryDate,
    order.created_at || new Date().toISOString().replace('T', ' ').slice(0, 19),
  );

  return db.prepare('SELECT * FROM accounting_entries WHERE dedupe_key = ?').get(dedupeKey) as AccountingEntryRow;
}

/**
 * Duplicate-proof sync of an Epson PVC Card Print Job.
 * - Excludes TEST calibration prints from customer billing.
 * - Deduplicates manual 2-pass (FRONT + BACK sharing session_group_id) so 1 physical PVC card is counted & billed once.
 */
export function recordPvcJobAccounting(
  pvcJobOrId: number | PvcPrintJobRow,
  opts?: {
    paymentMode?: 'CASH' | 'UPI_QR' | 'UNPAID';
    cashConfirmed?: boolean;
    upiVerified?: boolean;
    verificationLevel?: AccountingVerificationLevel;
    actorAdmin?: string;
    documentCode?: string;
    notesOverride?: string;
    isBackfill?: boolean;
    allowRetry?: boolean;
  },
): AccountingEntryRow | null {
  const pvcJob =
    typeof pvcJobOrId === 'number'
      ? (db.prepare('SELECT * FROM pvc_print_jobs WHERE id = ?').get(pvcJobOrId) as PvcPrintJobRow | undefined)
      : pvcJobOrId;
  if (!pvcJob) return null;

  if (pvcJob.side === 'TEST' || pvcJob.doc_type === 'TEST_CALIBRATION') {
    return null;
  }

  const dedupeKey = `PVC_JOB:${pvcJob.id}`;
  const isPhysicallyConfirmed = Boolean(pvcJob.physical_confirmed);
  // Confirmed physical PVC output promotes print_status to COMPLETED; spooler delivery alone NEVER does.
  const incomingPrintStatus: AccountingEntryRow['print_status'] = isPhysicallyConfirmed
    ? 'COMPLETED'
    : normalizePrintStatus(pvcJob.spooler_status);

  let incomingVerification: AccountingVerificationLevel = opts?.verificationLevel || 'SUBMITTED';
  if (!opts?.verificationLevel) {
    if (isPhysicallyConfirmed) {
      incomingVerification = 'CONFIRMED_MANUAL';
    } else if (
      incomingPrintStatus === 'SPOOLER_SUBMITTED' ||
      incomingPrintStatus === 'SPOOLER_DELIVERED' ||
      incomingPrintStatus === 'COMPLETED'
    ) {
      incomingVerification = 'SPOOLED';
    } else {
      incomingVerification = 'SUBMITTED';
    }
  }

  const existing = db.prepare('SELECT * FROM accounting_entries WHERE dedupe_key = ?').get(dedupeKey) as
    | AccountingEntryRow
    | undefined;

  if (existing) {
    const nextStatus = isPhysicallyConfirmed
      ? 'COMPLETED'
      : nextPrintStatusSafe(existing.print_status, incomingPrintStatus, opts?.allowRetry);
    const nextLevel = higherVerificationLevel(existing.verification_level, incomingVerification);
    const nextPhysical = existing.physical_confirmed || isPhysicallyConfirmed ? 1 : 0;
    const nextPhysicalAt = existing.physical_confirmed_at || pvcJob.physical_confirmed_at || null;
    const nextPhysicalBy = existing.physical_confirmed_by || pvcJob.physical_confirmed_by || null;

    db.prepare(
      `UPDATE accounting_entries
       SET print_status = ?,
           verification_level = ?,
           physical_confirmed = ?,
           physical_confirmed_at = ?,
           physical_confirmed_by = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    ).run(nextStatus, nextLevel, nextPhysical, nextPhysicalAt, nextPhysicalBy, existing.id);

    reconcilePvcSessionGroup(pvcJob.session_group_id);
    return db.prepare('SELECT * FROM accounting_entries WHERE id = ?').get(existing.id) as AccountingEntryRow;
  }

  // Require explicit payment mode for live requests; backfill without known payment stays UNPAID + LEGACY_REVIEW
  let paymentMode: AccountingEntryRow['payment_mode'];
  if (opts?.paymentMode) {
    paymentMode = parseStrictPaymentMode(opts.paymentMode) as 'CASH' | 'UPI_QR' | 'UNPAID';
  } else if (opts?.isBackfill) {
    paymentMode = 'UNPAID';
  } else {
    throw new Error('payment_mode is required for PVC job accounting (CASH, UPI_QR, or UNPAID)');
  }

  const payVer = opts?.isBackfill
    ? {
        status: 'LEGACY_REVIEW' as PaymentVerificationStatus,
        verifiedAt: null,
        verifiedBy: null,
        needsAdminReview: 1,
        reviewReason: 'Legacy PVC job backfilled without recorded payment mode',
      }
    : resolvePaymentVerification({
        paymentMode,
        cashConfirmed: opts?.cashConfirmed,
        upiVerified: opts?.upiVerified,
        actorAdmin: opts?.actorAdmin || pvcJob.created_by_admin || 'Admin',
      });

  // Check if another non-failed pass for the exact same PVC card session already counted the physical card
  const siblingCounted = db
    .prepare(
      `SELECT ae.id FROM accounting_entries ae
       INNER JOIN pvc_print_jobs pj ON ae.dedupe_key = ('PVC_JOB:' || pj.id)
       WHERE pj.session_group_id = ?
         AND pj.id != ?
         AND ae.pvc_cards_count > 0
         AND ae.print_status NOT IN ('FAILED', 'CANCELLED')
       LIMIT 1`,
    )
    .get(pvcJob.session_group_id, pvcJob.id) as { id: number } | undefined;

  const isSecondPassOfSameCard = Boolean(siblingCounted);
  const rates = getAccountingRates();
  const pvcCardsCount = isSecondPassOfSameCard ? 0 : 1;
  const actualSheetsUsed = isSecondPassOfSameCard ? 0 : 1;
  const ratePaise = isSecondPassOfSameCard ? 0 : rates.pvc_card_paise;
  const amountPaise = isSecondPassOfSameCard ? 0 : rates.pvc_card_paise;
  const printerRole = classifyPrinterRole(pvcJob.assigned_printer) === 'OTHER' ? 'EPSON_L8050' : classifyPrinterRole(pvcJob.assigned_printer);
  const entryDate = toIstDateString(pvcJob.created_at);
  const entryCode = generateAccountingEntryCode('PVC');

  const notes = opts?.notesOverride
    ? opts.notesOverride.slice(0, 300)
    : isSecondPassOfSameCard
      ? `${pvcJob.doc_type} (${pvcJob.side} pass — physical PVC card & fee grouped with session ${pvcJob.session_group_id.slice(0, 8)})`
      : `${pvcJob.doc_type} (${pvcJob.side} side — 86×54mm CR80 PVC)`;

  const sourceRefId = opts?.documentCode ? `${pvcJob.job_code} | ${opts.documentCode}` : pvcJob.job_code;

  db.prepare(
    `INSERT INTO accounting_entries (
      entry_code, dedupe_key, source_type, source_ref_id, service_type,
      printer_role, printer_name, color_mode, duplex_mode, paper_size,
      copies, pages_per_copy, total_printed_pages, actual_sheets_used,
      passport_photos_count, pvc_cards_count, photo_4x6_sheets_count,
      rate_paise, amount_paise, payment_mode,
      payment_verification_status, payment_verified_at, payment_verified_by,
      physical_confirmed, physical_confirmed_at, physical_confirmed_by,
      needs_admin_review, review_reason,
      print_status, verification_level, hardware_reconciled, notes, created_by_admin, entry_date, created_at
    ) VALUES (?, ?, 'PVC_STUDIO', ?, 'PVC_CARD', ?, ?, 'COLOR', 'SIMPLEX', 'CR80 86x54mm', 1, 1, 1, ?, 0, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  ).run(
    entryCode,
    dedupeKey,
    sourceRefId,
    printerRole,
    pvcJob.assigned_printer,
    actualSheetsUsed,
    pvcCardsCount,
    ratePaise,
    amountPaise,
    paymentMode,
    payVer.status,
    payVer.verifiedAt,
    payVer.verifiedBy,
    isPhysicallyConfirmed ? 1 : 0,
    pvcJob.physical_confirmed_at || null,
    pvcJob.physical_confirmed_by || null,
    payVer.needsAdminReview,
    payVer.reviewReason,
    incomingPrintStatus,
    incomingVerification,
    notes,
    opts?.actorAdmin || pvcJob.created_by_admin || 'Admin',
    entryDate,
    pvcJob.created_at || new Date().toISOString().replace('T', ' ').slice(0, 19),
  );

  reconcilePvcSessionGroup(pvcJob.session_group_id);
  return db.prepare('SELECT * FROM accounting_entries WHERE dedupe_key = ?').get(dedupeKey) as AccountingEntryRow;
}

/**
 * Duplicate-proof sync of an Epson 4x6 Passport Sheet or Admin Direct Print Job.
 * Excludes BROTHER_TEST_PDF from customer revenue/print totals.
 */
export function recordDirectJobAccounting(
  directJobOrId: number | DirectPrintJobRow,
  opts?: {
    photosPerSheet?: number;
    pagesPerCopy?: number;
    duplexMode?: 'SIMPLEX' | 'DUPLEX';
    serviceTypeOverride?: AccountingServiceType;
    documentCode?: string;
    notesOverride?: string;
    paymentMode?: 'CASH' | 'UPI_QR' | 'UNPAID';
    cashConfirmed?: boolean;
    upiVerified?: boolean;
    verificationLevel?: AccountingVerificationLevel;
    actorAdmin?: string;
    isBackfill?: boolean;
    allowRetry?: boolean;
  },
): AccountingEntryRow | null {
  const directJob =
    typeof directJobOrId === 'number'
      ? (db.prepare('SELECT * FROM direct_print_jobs WHERE id = ?').get(directJobOrId) as DirectPrintJobRow | undefined)
      : directJobOrId;
  if (!directJob) return null;

  if (directJob.job_type === 'BROTHER_TEST_PDF') {
    return null;
  }

  const dedupeKey = `DIRECT_JOB:${directJob.id}`;
  const incomingPrintStatus = normalizePrintStatus(directJob.job_status);
  let incomingVerification: AccountingVerificationLevel = opts?.verificationLevel || 'SUBMITTED';
  if (!opts?.verificationLevel) {
    if (
      incomingPrintStatus === 'COMPLETED' ||
      incomingPrintStatus === 'SPOOLER_SUBMITTED' ||
      incomingPrintStatus === 'SPOOLER_DELIVERED'
    ) {
      incomingVerification = 'SPOOLED';
    } else {
      incomingVerification = 'SUBMITTED';
    }
  }

  const existing = db.prepare('SELECT * FROM accounting_entries WHERE dedupe_key = ?').get(dedupeKey) as
    | AccountingEntryRow
    | undefined;

  if (existing) {
    const nextStatus = nextPrintStatusSafe(existing.print_status, incomingPrintStatus, opts?.allowRetry);
    const nextLevel = higherVerificationLevel(existing.verification_level, incomingVerification);
    db.prepare(
      `UPDATE accounting_entries
       SET print_status = ?,
           verification_level = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    ).run(nextStatus, nextLevel, existing.id);
    return db.prepare('SELECT * FROM accounting_entries WHERE id = ?').get(existing.id) as AccountingEntryRow;
  }

  let paymentMode: AccountingEntryRow['payment_mode'];
  if (opts?.paymentMode) {
    paymentMode = parseStrictPaymentMode(opts.paymentMode) as 'CASH' | 'UPI_QR' | 'UNPAID';
  } else if (opts?.isBackfill) {
    paymentMode = 'UNPAID';
  } else {
    throw new Error('payment_mode is required for direct print job accounting (CASH, UPI_QR, or UNPAID)');
  }

  const payVer = opts?.isBackfill
    ? {
        status: 'LEGACY_REVIEW' as PaymentVerificationStatus,
        verifiedAt: null,
        verifiedBy: null,
        needsAdminReview: 1,
        reviewReason: 'Legacy direct print job backfilled without recorded payment mode',
      }
    : resolvePaymentVerification({
        paymentMode,
        cashConfirmed: opts?.cashConfirmed,
        upiVerified: opts?.upiVerified,
        actorAdmin: opts?.actorAdmin || directJob.created_by_admin || 'Admin',
      });

  const rates = getAccountingRates();
  const copies = Math.max(1, Number(directJob.copies || 1));
  const isPassport = directJob.job_type === 'PASSPORT_4X6_SHEET' && opts?.serviceTypeOverride !== 'OTHER_PHOTO';
  const serviceType: AccountingServiceType =
    opts?.serviceTypeOverride || (isPassport ? 'PASSPORT_PHOTO' : 'CUSTOMER_DOC_PRINT');
  const printerRole: AccountingPrinterRole = isPassport || serviceType === 'OTHER_PHOTO'
    ? classifyPrinterRole(directJob.assigned_printer) === 'OTHER'
      ? 'EPSON_L8050'
      : classifyPrinterRole(directJob.assigned_printer)
    : classifyPrinterRole(directJob.assigned_printer);
  const duplexMode: 'SIMPLEX' | 'DUPLEX' =
    opts?.duplexMode === 'DUPLEX' || directJob.print_mode === 'DUPLEX' ? 'DUPLEX' : 'SIMPLEX';
  const pagesPerCopy = isPassport ? 1 : Math.max(1, Number(opts?.pagesPerCopy || 1));
  const totalPrintedPages = pagesPerCopy * copies;
  const actualSheetsUsed = computeActualSheets(pagesPerCopy, copies, duplexMode);
  const photosPerSheet = serviceType === 'PASSPORT_PHOTO' ? Math.max(1, Math.min(36, Number(opts?.photosPerSheet || 9))) : 0;
  const passportPhotosCount = serviceType === 'PASSPORT_PHOTO' ? copies * photosPerSheet : 0;
  const photo4x6SheetsCount =
    serviceType === 'PASSPORT_PHOTO' || (serviceType === 'OTHER_PHOTO' && directJob.paper_size.toLowerCase().includes('4x6'))
      ? copies
      : 0;
  const ratePaise =
    serviceType === 'PASSPORT_PHOTO'
      ? rates.passport_sheet_paise
      : serviceType === 'OTHER_PHOTO'
        ? rates.other_photo_paise
        : directJob.color_mode === 'COLOR'
          ? rates.a4_color_paise
          : rates.a4_bw_paise;
  const amountPaise =
    serviceType === 'PASSPORT_PHOTO'
      ? copies * ratePaise
      : totalPrintedPages * ratePaise;
  const entryDate = toIstDateString(directJob.created_at);
  const entryCode = generateAccountingEntryCode(serviceType === 'PASSPORT_PHOTO' ? 'PSP' : opts?.documentCode ? 'LIB' : 'DIR');
  const sourceRefId = opts?.documentCode ? `${directJob.job_code} | ${opts.documentCode}` : directJob.job_code;
  const notes = opts?.notesOverride
    ? opts.notesOverride.slice(0, 300)
    : serviceType === 'PASSPORT_PHOTO'
      ? `Passport 4×6 Sheet (${photosPerSheet} photos/sheet)`
      : 'Admin Direct Print';

  db.prepare(
    `INSERT INTO accounting_entries (
      entry_code, dedupe_key, source_type, source_ref_id, service_type,
      printer_role, printer_name, color_mode, duplex_mode, paper_size,
      copies, pages_per_copy, total_printed_pages, actual_sheets_used,
      passport_photos_count, pvc_cards_count, photo_4x6_sheets_count,
      rate_paise, amount_paise, payment_mode,
      payment_verification_status, payment_verified_at, payment_verified_by,
      physical_confirmed, needs_admin_review, review_reason,
      print_status, verification_level, hardware_reconciled, notes, created_by_admin, entry_date, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  ).run(
    entryCode,
    dedupeKey,
    serviceType === 'PASSPORT_PHOTO' ? 'PASSPORT_STUDIO' : 'ORDER_A4',
    sourceRefId,
    serviceType,
    printerRole,
    directJob.assigned_printer,
    directJob.color_mode === 'COLOR' ? 'COLOR' : 'BW',
    duplexMode,
    directJob.paper_size || (isPassport ? '4x6' : 'A4'),
    copies,
    pagesPerCopy,
    totalPrintedPages,
    actualSheetsUsed,
    passportPhotosCount,
    photo4x6SheetsCount,
    ratePaise,
    amountPaise,
    paymentMode,
    payVer.status,
    payVer.verifiedAt,
    payVer.verifiedBy,
    payVer.needsAdminReview,
    payVer.reviewReason,
    incomingPrintStatus,
    incomingVerification,
    notes,
    opts?.actorAdmin || directJob.created_by_admin || 'Admin',
    entryDate,
    directJob.created_at || new Date().toISOString().replace('T', ' ').slice(0, 19),
  );

  return db.prepare('SELECT * FROM accounting_entries WHERE dedupe_key = ?').get(dedupeKey) as AccountingEntryRow;
}

/**
 * Idempotent, conservative backfill on startup.
 * - Never converts historical pending/spooler jobs to COMPLETED.
 * - Never guesses CASH or marks historical unpaid/legacy entries as verified paid.
 * - Flags uncertain legacy accounting rows for Admin review without deleting/altering amounts.
 */
export function backfillExistingAccounting(): void {
  const orders = db
    .prepare(
      `SELECT * FROM print_orders
       WHERE payment_status IN ('PAYMENT_APPROVED', 'CASH_RECEIVED')
          OR print_status IN ('QUEUED', 'PRINTING', 'COMPLETED', 'FAILED', 'CANCELLED')
       ORDER BY id ASC`,
    )
    .all() as PrintOrderRow[];
  for (const o of orders) {
    recordOrderAccounting(o, { isBackfill: true });
  }

  const pvcJobs = db
    .prepare(`SELECT * FROM pvc_print_jobs WHERE side != 'TEST' ORDER BY id ASC`)
    .all() as PvcPrintJobRow[];
  const sessionGroups = new Set<string>();
  for (const pj of pvcJobs) {
    recordPvcJobAccounting(pj, { isBackfill: true });
    if (pj.session_group_id) sessionGroups.add(pj.session_group_id);
  }
  for (const sg of sessionGroups) {
    reconcilePvcSessionGroup(sg);
  }

  const directJobs = db
    .prepare(`SELECT * FROM direct_print_jobs WHERE job_type != 'BROTHER_TEST_PDF' ORDER BY id ASC`)
    .all() as DirectPrintJobRow[];
  for (const dj of directJobs) {
    recordDirectJobAccounting(dj, { isBackfill: true });
  }

  // Flag any pre-existing legacy rows that still carry default LEGACY_REVIEW without an explicit review reason
  db.prepare(
    `UPDATE accounting_entries
     SET needs_admin_review = 1,
         review_reason = COALESCE(review_reason, 'Legacy record created prior to strict payment verification audit')
     WHERE payment_verification_status = 'LEGACY_REVIEW'
       AND payment_verified_at IS NULL
       AND payment_mode != 'INTERNAL_TEST'
       AND needs_admin_review = 0`,
  ).run();

  // Backfill UNPAID/INTERNAL_TEST legacy defaults honestly (never falsely flag UNPAID or INTERNAL_TEST)
  db.prepare(
    `UPDATE accounting_entries
     SET payment_verification_status = 'UNPAID',
         needs_admin_review = 0,
         review_reason = NULL
     WHERE payment_verification_status = 'LEGACY_REVIEW'
       AND payment_mode = 'UNPAID'`,
  ).run();

  db.prepare(
    `UPDATE accounting_entries
     SET payment_verification_status = 'INTERNAL_TEST',
         needs_admin_review = 0,
         review_reason = NULL
     WHERE payment_verification_status = 'LEGACY_REVIEW'
       AND payment_mode = 'INTERNAL_TEST'`,
  ).run();
}

export interface CreateManualPhotocopyInput {
  mode: 'SINGLE' | 'DOUBLE';
  originalsPages: number;
  setsCopies: number;
  ratePerPagePaise?: number;
  paymentMode: 'CASH' | 'UPI_QR' | 'UNPAID';
  cashConfirmed?: boolean;
  upiVerified?: boolean;
  hardwareReconciled?: boolean;
  notes?: string;
  entryDate?: string;
  idempotencyKey?: string;
  adminName: string;
}

export function createManualPhotocopyEntry(input: CreateManualPhotocopyInput): {
  entry: AccountingEntryRow;
  duplicate: boolean;
} {
  const paymentMode = parseStrictPaymentMode(input.paymentMode) as 'CASH' | 'UPI_QR' | 'UNPAID';
  const payVer = resolvePaymentVerification({
    paymentMode,
    cashConfirmed: input.cashConfirmed,
    upiVerified: input.upiVerified,
    actorAdmin: input.adminName,
  });

  const dedupeKey = input.idempotencyKey
    ? `PHOTOCOPY:${input.idempotencyKey.trim().slice(0, 120)}`
    : `PHOTOCOPY:${crypto.randomUUID()}`;

  const existing = db.prepare('SELECT * FROM accounting_entries WHERE dedupe_key = ?').get(dedupeKey) as
    | AccountingEntryRow
    | undefined;
  if (existing) {
    return { entry: existing, duplicate: true };
  }

  const settings = getSettings();
  const rates = getAccountingRates();
  const pagesPerCopy = Math.max(1, Math.min(5000, Math.floor(input.originalsPages)));
  const copies = Math.max(1, Math.min(1000, Math.floor(input.setsCopies)));
  const isDouble = input.mode === 'DOUBLE';
  const serviceType: AccountingServiceType = isDouble ? 'PHOTOCOPY_DOUBLE' : 'PHOTOCOPY_SINGLE';
  const duplexMode: 'SIMPLEX' | 'DUPLEX' = isDouble ? 'DUPLEX' : 'SIMPLEX';

  const totalPrintedPages = pagesPerCopy * copies;
  const actualSheetsUsed = computeActualSheets(pagesPerCopy, copies, duplexMode);

  const defaultRatePaise = isDouble ? rates.photocopy_double_paise : rates.photocopy_single_paise;
  const ratePaise =
    typeof input.ratePerPagePaise === 'number' && Number.isFinite(input.ratePerPagePaise) && input.ratePerPagePaise >= 0
      ? Math.round(input.ratePerPagePaise)
      : defaultRatePaise;

  const amountPaise = totalPrintedPages * ratePaise;
  const entryDate = isValidYmd(input.entryDate) ? input.entryDate : toIstDateString(new Date());
  const printerName = settings.selected_printer_name || 'Brother DCP-B7640DWB';
  const entryCode = generateAccountingEntryCode('CPY');

  db.prepare(
    `INSERT INTO accounting_entries (
      entry_code, dedupe_key, source_type, source_ref_id, service_type,
      printer_role, printer_name, color_mode, duplex_mode, paper_size,
      copies, pages_per_copy, total_printed_pages, actual_sheets_used,
      passport_photos_count, pvc_cards_count, photo_4x6_sheets_count,
      rate_paise, amount_paise, payment_mode,
      payment_verification_status, payment_verified_at, payment_verified_by,
      physical_confirmed, needs_admin_review, review_reason,
      print_status, verification_level, hardware_reconciled, notes, created_by_admin, entry_date
    ) VALUES (?, ?, 'MANUAL_PHOTOCOPY', ?, ?, 'BROTHER_A4', ?, 'BW', ?, 'A4', ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'COMPLETED', 'CONFIRMED_MANUAL', ?, ?, ?, ?)`,
  ).run(
    entryCode,
    dedupeKey,
    entryCode,
    serviceType,
    printerName,
    duplexMode,
    copies,
    pagesPerCopy,
    totalPrintedPages,
    actualSheetsUsed,
    ratePaise,
    amountPaise,
    paymentMode,
    payVer.status,
    payVer.verifiedAt,
    payVer.verifiedBy,
    payVer.needsAdminReview,
    payVer.reviewReason,
    input.hardwareReconciled ? 1 : 0,
    (input.notes || '').trim().slice(0, 300) ||
      `${isDouble ? 'Double-side' : 'Single-side'} Brother Photocopy (${pagesPerCopy} orig × ${copies} sets)`,
    input.adminName,
    entryDate,
  );

  const created = db.prepare('SELECT * FROM accounting_entries WHERE dedupe_key = ?').get(dedupeKey) as AccountingEntryRow;
  logAudit('ADMIN', input.adminName, 'MANUAL_PHOTOCOPY_ENTRY', null, {
    entry_code: created.entry_code,
    service_type: created.service_type,
    pages_per_copy: pagesPerCopy,
    copies,
    total_printed_pages: totalPrintedPages,
    actual_sheets_used: actualSheetsUsed,
    rate_paise: ratePaise,
    amount_paise: amountPaise,
    payment_mode: paymentMode,
    payment_verification_status: payVer.status,
    hardware_reconciled: Boolean(input.hardwareReconciled),
  });

  return { entry: created, duplicate: false };
}

export interface CreateManualServiceEntryInput {
  serviceType: AccountingServiceType;
  printerRole: AccountingPrinterRole;
  colorMode: 'BW' | 'COLOR';
  duplexMode: 'SIMPLEX' | 'DUPLEX';
  paperSize: string;
  pagesPerCopy: number;
  copies: number;
  passportPhotosCount?: number;
  pvcCardsCount?: number;
  photo4x6SheetsCount?: number;
  ratePaise: number;
  amountPaise?: number;
  paymentMode: 'CASH' | 'UPI_QR' | 'UNPAID';
  cashConfirmed?: boolean;
  upiVerified?: boolean;
  notes?: string;
  entryDate?: string;
  idempotencyKey?: string;
  adminName: string;
}

export function createManualServiceEntry(input: CreateManualServiceEntryInput): {
  entry: AccountingEntryRow;
  duplicate: boolean;
} {
  const paymentMode = parseStrictPaymentMode(input.paymentMode) as 'CASH' | 'UPI_QR' | 'UNPAID';
  const payVer = resolvePaymentVerification({
    paymentMode,
    cashConfirmed: input.cashConfirmed,
    upiVerified: input.upiVerified,
    actorAdmin: input.adminName,
  });

  const dedupeKey = input.idempotencyKey
    ? `MANUAL:${input.idempotencyKey.trim().slice(0, 120)}`
    : `MANUAL:${crypto.randomUUID()}`;

  const existing = db.prepare('SELECT * FROM accounting_entries WHERE dedupe_key = ?').get(dedupeKey) as
    | AccountingEntryRow
    | undefined;
  if (existing) {
    return { entry: existing, duplicate: true };
  }

  const settings = getSettings();
  const printerName =
    input.printerRole === 'EPSON_L8050'
      ? settings.pvc_printer_name || 'EPSON L8050 Series'
      : input.printerRole === 'BROTHER_A4'
        ? settings.selected_printer_name || 'Brother DCP-B7640DWB'
        : 'Counter Printer';

  const pagesPerCopy = Math.max(1, Math.min(5000, Math.floor(input.pagesPerCopy)));
  const copies = Math.max(1, Math.min(1000, Math.floor(input.copies)));
  const totalPrintedPages = pagesPerCopy * copies;
  const actualSheetsUsed = computeActualSheets(pagesPerCopy, copies, input.duplexMode);
  const passportPhotosCount =
    input.serviceType === 'PASSPORT_PHOTO' ? Math.max(0, Math.floor(input.passportPhotosCount ?? copies * 9)) : 0;
  const pvcCardsCount =
    input.serviceType === 'PVC_CARD' ? Math.max(0, Math.floor(input.pvcCardsCount ?? copies)) : 0;
  const photo4x6SheetsCount =
    input.serviceType === 'PASSPORT_PHOTO' || input.serviceType === 'OTHER_PHOTO'
      ? Math.max(0, Math.floor(input.photo4x6SheetsCount ?? (input.paperSize === '4x6' ? copies : 0)))
      : 0;

  const ratePaise = Math.max(0, Math.round(input.ratePaise));
  const computedAmount =
    input.serviceType === 'PVC_CARD'
      ? Math.max(1, pvcCardsCount) * ratePaise
      : input.serviceType === 'PASSPORT_PHOTO'
        ? Math.max(1, photo4x6SheetsCount || copies) * ratePaise
        : totalPrintedPages * ratePaise;
  const amountPaise =
    typeof input.amountPaise === 'number' && Number.isFinite(input.amountPaise) && input.amountPaise >= 0
      ? Math.round(input.amountPaise)
      : computedAmount;

  const entryDate = isValidYmd(input.entryDate) ? input.entryDate : toIstDateString(new Date());
  const entryCode = generateAccountingEntryCode('MAN');

  db.prepare(
    `INSERT INTO accounting_entries (
      entry_code, dedupe_key, source_type, source_ref_id, service_type,
      printer_role, printer_name, color_mode, duplex_mode, paper_size,
      copies, pages_per_copy, total_printed_pages, actual_sheets_used,
      passport_photos_count, pvc_cards_count, photo_4x6_sheets_count,
      rate_paise, amount_paise, payment_mode,
      payment_verification_status, payment_verified_at, payment_verified_by,
      physical_confirmed, needs_admin_review, review_reason,
      print_status, verification_level, hardware_reconciled, notes, created_by_admin, entry_date
    ) VALUES (?, ?, 'MANUAL_ENTRY', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'COMPLETED', 'CONFIRMED_MANUAL', 0, ?, ?, ?)`,
  ).run(
    entryCode,
    dedupeKey,
    entryCode,
    input.serviceType,
    input.printerRole,
    printerName,
    input.colorMode,
    input.duplexMode,
    (input.paperSize || 'A4').trim().slice(0, 40),
    copies,
    pagesPerCopy,
    totalPrintedPages,
    actualSheetsUsed,
    passportPhotosCount,
    pvcCardsCount,
    photo4x6SheetsCount,
    ratePaise,
    amountPaise,
    paymentMode,
    payVer.status,
    payVer.verifiedAt,
    payVer.verifiedBy,
    payVer.needsAdminReview,
    payVer.reviewReason,
    (input.notes || '').trim().slice(0, 300) || `Walk-in ${SERVICE_LABELS[input.serviceType].en}`,
    input.adminName,
    entryDate,
  );

  const created = db.prepare('SELECT * FROM accounting_entries WHERE dedupe_key = ?').get(dedupeKey) as AccountingEntryRow;
  logAudit('ADMIN', input.adminName, 'MANUAL_ACCOUNTING_ENTRY', null, {
    entry_code: created.entry_code,
    service_type: created.service_type,
    amount_paise: created.amount_paise,
    payment_mode: created.payment_mode,
    payment_verification_status: created.payment_verification_status,
  });

  return { entry: created, duplicate: false };
}

/**
 * Explicit Admin payment verification action (audit-logged).
 * Never silently marks cash received or UPI verified without explicit flags.
 */
export function verifyAccountingEntryPayment(input: {
  entryId: number;
  paymentMode: 'CASH' | 'UPI_QR' | 'UNPAID' | 'INTERNAL_TEST';
  cashConfirmed?: boolean;
  upiVerified?: boolean;
  referenceNote?: string;
  adminName: string;
}): AccountingEntryRow {
  const existing = db.prepare('SELECT * FROM accounting_entries WHERE id = ?').get(input.entryId) as
    | AccountingEntryRow
    | undefined;
  if (!existing) {
    throw new Error('Accounting entry not found');
  }

  const paymentMode = parseStrictPaymentMode(input.paymentMode, { allowInternalTest: true });
  const payVer = resolvePaymentVerification({
    paymentMode,
    cashConfirmed: input.cashConfirmed,
    upiVerified: input.upiVerified,
    actorAdmin: input.adminName,
  });

  const cleanRef = (input.referenceNote || '').trim().slice(0, 180);
  const nextNotes = cleanRef
    ? `${existing.notes || ''} [Payment ${payVer.status}: ${cleanRef}]`.trim().slice(0, 450)
    : existing.notes;

  db.prepare(
    `UPDATE accounting_entries
     SET payment_mode = ?,
         payment_verification_status = ?,
         payment_verified_at = ?,
         payment_verified_by = ?,
         needs_admin_review = ?,
         review_reason = ?,
         notes = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  ).run(
    paymentMode,
    payVer.status,
    payVer.verifiedAt,
    payVer.verifiedBy,
    payVer.needsAdminReview,
    payVer.reviewReason,
    nextNotes,
    existing.id,
  );

  const updated = db.prepare('SELECT * FROM accounting_entries WHERE id = ?').get(existing.id) as AccountingEntryRow;
  logAudit('ADMIN', input.adminName, 'ACCOUNTING_PAYMENT_VERIFIED', null, {
    entry_code: updated.entry_code,
    previous_mode: existing.payment_mode,
    previous_verification: existing.payment_verification_status,
    new_mode: updated.payment_mode,
    new_verification: updated.payment_verification_status,
    reference_note: cleanRef,
  });

  return updated;
}

export function resolveDatePreset(params: {
  preset?: string;
  dateFrom?: string;
  dateTo?: string;
  fyStartYear?: number;
  calendarYear?: number;
}): { preset: string; dateFrom: string; dateTo: string } {
  const now = getCurrentIstDateParts();
  const preset = (params.preset || 'THIS_MONTH').toUpperCase();

  if (preset === 'TODAY') {
    return { preset, dateFrom: now.dateStr, dateTo: now.dateStr };
  }
  if (preset === 'YESTERDAY') {
    const y = addDaysToYmd(now.dateStr, -1);
    return { preset, dateFrom: y, dateTo: y };
  }
  if (preset === 'THIS_WEEK') {
    const [y, m, d] = now.dateStr.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
    const mondayOffset = dow === 0 ? -6 : 1 - dow;
    const monday = addDaysToYmd(now.dateStr, mondayOffset);
    return { preset, dateFrom: monday, dateTo: now.dateStr };
  }
  if (preset === 'THIS_MONTH') {
    const first = `${now.year}-${String(now.month).padStart(2, '0')}-01`;
    const last = lastDayOfMonth(now.year, now.month);
    return { preset, dateFrom: first, dateTo: last };
  }
  if (preset === 'PREV_MONTH') {
    const prevMonth = now.month === 1 ? 12 : now.month - 1;
    const prevYear = now.month === 1 ? now.year - 1 : now.year;
    return {
      preset,
      dateFrom: `${prevYear}-${String(prevMonth).padStart(2, '0')}-01`,
      dateTo: lastDayOfMonth(prevYear, prevMonth),
    };
  }
  if (preset === 'THIS_YEAR' || preset === 'CALENDAR_YEAR') {
    const yr = params.calendarYear && params.calendarYear >= 2020 && params.calendarYear <= 2100 ? params.calendarYear : now.year;
    return { preset: 'THIS_YEAR', dateFrom: `${yr}-01-01`, dateTo: `${yr}-12-31` };
  }
  if (preset === 'FINANCIAL_YEAR') {
    const fy = params.fyStartYear && params.fyStartYear >= 2020 && params.fyStartYear <= 2100 ? params.fyStartYear : now.fyStartYear;
    return { preset: 'FINANCIAL_YEAR', dateFrom: `${fy}-04-01`, dateTo: `${fy + 1}-03-31` };
  }
  if (preset === 'CUSTOM' && isValidYmd(params.dateFrom) && isValidYmd(params.dateTo)) {
    const [a, b] = params.dateFrom <= params.dateTo ? [params.dateFrom, params.dateTo] : [params.dateTo, params.dateFrom];
    return { preset: 'CUSTOM', dateFrom: a, dateTo: b };
  }
  if (preset === 'ALL') {
    return { preset: 'ALL', dateFrom: '2020-01-01', dateTo: '2099-12-31' };
  }

  // Fallback to THIS_MONTH
  const first = `${now.year}-${String(now.month).padStart(2, '0')}-01`;
  return { preset: 'THIS_MONTH', dateFrom: first, dateTo: lastDayOfMonth(now.year, now.month) };
}

export interface AccountingQueryFilters {
  preset?: string;
  dateFrom?: string;
  dateTo?: string;
  dailyDate?: string;
  month?: number;
  year?: number;
  fyStartYear?: number;
  yearMode?: 'FY' | 'CALENDAR';
  printer?: 'ALL' | 'BROTHER_A4' | 'EPSON_L8050';
  serviceType?: 'ALL' | AccountingServiceType;
  paymentMode?: 'ALL' | 'CASH' | 'UPI_QR' | 'UNPAID';
  search?: string;
}

interface CounterRangeResult {
  opening_total: number | null;
  closing_total: number | null;
  delta_total: number | null;
  opening_copy: number | null;
  closing_copy: number | null;
  delta_copy: number | null;
  verified: boolean;
  source_method: string | null;
}

function getHardwareCounterRange(
  printerRole: 'BROTHER_A4' | 'EPSON_L8050',
  dateFrom: string,
  dateTo: string,
): CounterRangeResult {
  const rows = db
    .prepare(
      `SELECT * FROM printer_counter_snapshots
       WHERE printer_role = ?
         AND snapshot_date >= ?
         AND snapshot_date <= ?
         AND hardware_verified = 1
         AND total_page_counter IS NOT NULL
       ORDER BY snapshot_date ASC, recorded_at ASC, id ASC`,
    )
    .all(printerRole, dateFrom, dateTo) as PrinterCounterSnapshotRow[];

  if (rows.length === 0) {
    return {
      opening_total: null,
      closing_total: null,
      delta_total: null,
      opening_copy: null,
      closing_copy: null,
      delta_copy: null,
      verified: false,
      source_method: null,
    };
  }

  const first = rows[0];
  const last = rows[rows.length - 1];
  const copyRows = rows.filter((r) => r.copy_page_counter !== null);
  const openingCopy = copyRows.length > 0 ? copyRows[0].copy_page_counter : null;
  const closingCopy = copyRows.length > 0 ? copyRows[copyRows.length - 1].copy_page_counter : null;

  return {
    opening_total: first.total_page_counter,
    closing_total: last.total_page_counter,
    delta_total:
      first.total_page_counter !== null && last.total_page_counter !== null
        ? Math.max(0, last.total_page_counter - first.total_page_counter)
        : null,
    opening_copy: openingCopy,
    closing_copy: closingCopy,
    delta_copy:
      openingCopy !== null && closingCopy !== null ? Math.max(0, closingCopy - openingCopy) : null,
    verified: true,
    source_method: last.source_method,
  };
}

const UNIVERSAL_CAT_LABELS: Record<UniversalPrintCategory, { en: string; hi: string }> = {
  A4_DOCUMENT: { en: 'A4 Document', hi: 'A4 दस्तावेज़' },
  PAN_AADHAAR_DOCUMENT: { en: 'PAN / Aadhaar Document', hi: 'पैन / आधार दस्तावेज़' },
  PVC_CARD: { en: 'PVC Card', hi: 'PVC कार्ड' },
  PASSPORT_PHOTO: { en: 'Passport Photo', hi: 'पासपोर्ट फोटो' },
  PHOTO_4X6_SHEET: { en: '4×6 Photo Sheet', hi: '4×6 फोटो शीट' },
  OTHER_PHOTO: { en: 'Other Photo', hi: 'अन्य फोटो' },
  UNKNOWN_PRINT: { en: 'Unknown Print', hi: 'अज्ञात प्रिंट' },
};

const ALL_UNIVERSAL_CATS: UniversalPrintCategory[] = [
  'A4_DOCUMENT',
  'PAN_AADHAAR_DOCUMENT',
  'PVC_CARD',
  'PASSPORT_PHOTO',
  'PHOTO_4X6_SHEET',
  'OTHER_PHOTO',
  'UNKNOWN_PRINT',
];

export interface UnifiedAccountingEntry extends AccountingEntryRow {
  origin_channel: 'AVIRAJ_QR_ORDER' | 'AVIRAJ_COUNTER' | 'EXTERNAL_APP';
  source_app: string;
  classification_category?: UniversalPrintCategory;
  external_job_id?: number;
  windows_job_id?: number;
  estimated_amount_paise?: number;
}

function isCountedSuccess(e: AccountingEntryRow): boolean {
  if (e.payment_mode === 'INTERNAL_TEST') return false;
  if (e.print_status !== 'COMPLETED') return false;
  if (e.source_type === 'PVC_STUDIO') {
    return Boolean(e.physical_confirmed) && e.verification_level === 'CONFIRMED_MANUAL';
  }
  return true;
}

function isVerifiedCollectedCash(e: AccountingEntryRow): boolean {
  return (
    e.payment_mode === 'CASH' &&
    e.payment_verification_status === 'CASH_CONFIRMED' &&
    e.print_status !== 'FAILED' &&
    e.print_status !== 'CANCELLED'
  );
}

function isVerifiedCollectedUpi(e: AccountingEntryRow): boolean {
  return (
    e.payment_mode === 'UPI_QR' &&
    e.payment_verification_status === 'UPI_VERIFIED' &&
    e.print_status !== 'FAILED' &&
    e.print_status !== 'CANCELLED'
  );
}

function deriveAvirajSourceApp(e: AccountingEntryRow): {
  origin_channel: 'AVIRAJ_QR_ORDER' | 'AVIRAJ_COUNTER';
  source_app: string;
} {
  if (e.source_type === 'ORDER_A4') {
    return { origin_channel: 'AVIRAJ_QR_ORDER', source_app: 'AVIRAJ QR Counter' };
  }
  if (e.source_type === 'PVC_STUDIO') {
    return { origin_channel: 'AVIRAJ_COUNTER', source_app: 'AVIRAJ PVC Studio' };
  }
  if (e.source_type === 'PASSPORT_STUDIO') {
    return { origin_channel: 'AVIRAJ_COUNTER', source_app: 'AVIRAJ Passport / Doc Studio' };
  }
  if (e.source_type === 'MANUAL_PHOTOCOPY') {
    return { origin_channel: 'AVIRAJ_COUNTER', source_app: 'Brother Direct Photocopy' };
  }
  return { origin_channel: 'AVIRAJ_COUNTER', source_app: 'AVIRAJ Manual Counter' };
}

function mapExternalSpoolerJobToEntry(j: UniversalSpoolerJobRow): UnifiedAccountingEntry {
  const isPvc = j.classification_category === 'PVC_CARD';
  const isPassport = j.classification_category === 'PASSPORT_PHOTO';
  const is4x6 = j.classification_category === 'PHOTO_4X6_SHEET' || isPassport;
  const passportPhotosCount = isPassport ? j.actual_sheets_used * 9 : 0;
  const pvcCardsCount = isPvc ? j.copies : 0;
  const photo4x6SheetsCount = is4x6 ? j.actual_sheets_used : 0;
  const isVerifiedPay =
    j.payment_verification_status === 'CASH_CONFIRMED' || j.payment_verification_status === 'UPI_VERIFIED';
  const effectiveAmountPaise =
    (j.payment_mode === 'CASH' || j.payment_mode === 'UPI_QR') && isVerifiedPay ? j.recorded_amount_paise : 0;
  const unitRatePaise =
    j.actual_sheets_used > 0 ? Math.round(j.estimated_amount_paise / j.actual_sheets_used) : j.estimated_amount_paise;
  const noteParts = [
    `[${j.source_app}]`,
    j.document_title_sanitized ? j.document_title_sanitized : 'Untitled Spooler Job',
    j.notes ? `— ${j.notes}` : '',
  ].filter(Boolean);

  return {
    id: -j.id,
    entry_code: j.monitor_code,
    dedupe_key: j.dedupe_key,
    source_type: 'MANUAL_ENTRY',
    source_ref_id: `WinJob #${j.windows_job_id}`,
    service_type: j.accounting_service_type,
    printer_role: j.printer_role,
    printer_name: j.printer_name,
    color_mode: j.color_mode === 'COLOR' ? 'COLOR' : 'BW',
    duplex_mode: j.duplex_mode,
    paper_size: j.paper_size,
    copies: j.copies,
    pages_per_copy: j.pages_per_copy,
    total_printed_pages: j.total_pages,
    actual_sheets_used: j.actual_sheets_used,
    passport_photos_count: passportPhotosCount,
    pvc_cards_count: pvcCardsCount,
    photo_4x6_sheets_count: photo4x6SheetsCount,
    rate_paise: unitRatePaise,
    amount_paise: effectiveAmountPaise,
    payment_mode: j.payment_mode,
    payment_verification_status: j.payment_verification_status || 'UNPAID',
    payment_verified_at: j.payment_verified_at || null,
    payment_verified_by: j.payment_verified_by || null,
    physical_confirmed: 0,
    physical_confirmed_at: null,
    physical_confirmed_by: null,
    needs_admin_review: j.needs_admin_review || 0,
    review_reason: j.review_reason || null,
    print_status: j.job_status,
    verification_level: j.verification_level,
    hardware_reconciled: 0,
    notes: noteParts.join(' ').slice(0, 300),
    created_by_admin: j.windows_user || j.agent_id || 'Windows Spooler',
    entry_date: j.entry_date,
    created_at: j.submitted_at,
    updated_at: j.updated_at,
    origin_channel: 'EXTERNAL_APP',
    source_app: j.source_app,
    classification_category: j.classification_category,
    external_job_id: j.id,
    windows_job_id: j.windows_job_id,
    estimated_amount_paise: j.estimated_amount_paise,
  };
}

function aggregateMetrics(entries: UnifiedAccountingEntry[]) {
  let successful_print_jobs = 0;
  let total_pending_jobs = 0;
  let total_printed_pages = 0;
  let total_a4_sheets = 0;
  let total_a4_pages = 0;
  let total_photocopy_pages = 0;
  let total_photocopy_sheets = 0;
  let total_passport_photos = 0;
  let total_pvc_cards = 0;
  let total_photo_4x6_sheets = 0;
  let total_other_photos = 0;
  let total_failed_print_jobs = 0;
  let total_cancelled_print_jobs = 0;
  let pending_physical_confirmation_jobs = 0;

  let total_revenue_paise = 0;
  let verified_cash_collection_paise = 0;
  let verified_upi_collection_paise = 0;
  let unpaid_paise = 0;
  let pending_payment_verification_paise = 0;
  let pending_payment_verification_count = 0;
  let advance_verified_payment_paise = 0;
  let legacy_review_count = 0;
  let legacy_review_paise = 0;

  let jobs_submitted = 0;
  let pages_spooled = 0;
  let confirmed_manual_photocopies = 0;
  let hardware_reconciled_photocopies = 0;

  for (const e of entries) {
    if (e.payment_mode === 'INTERNAL_TEST') {
      continue;
    }

    if (e.print_status === 'CANCELLED') {
      total_cancelled_print_jobs += 1;
      continue;
    }

    if (
      e.origin_channel === 'EXTERNAL_APP' ||
      e.source_type === 'ORDER_A4' ||
      e.source_type === 'PVC_STUDIO' ||
      e.source_type === 'PASSPORT_STUDIO'
    ) {
      jobs_submitted += 1;
    }

    if (e.print_status === 'FAILED') {
      total_failed_print_jobs += 1;
      continue;
    }

    const monetaryAmount =
      e.origin_channel === 'EXTERNAL_APP'
        ? e.amount_paise > 0
          ? e.amount_paise
          : e.estimated_amount_paise || 0
        : e.amount_paise;

    // Separate payment verification accounting (applies to non-failed, non-cancelled jobs)
    const isCompletedSuccess = isCountedSuccess(e);
    if (isVerifiedCollectedCash(e)) {
      if (isCompletedSuccess) {
        verified_cash_collection_paise += e.amount_paise;
      } else {
        advance_verified_payment_paise += e.amount_paise;
      }
    } else if (isVerifiedCollectedUpi(e)) {
      if (isCompletedSuccess) {
        verified_upi_collection_paise += e.amount_paise;
      } else {
        advance_verified_payment_paise += e.amount_paise;
      }
    } else if (e.payment_mode === 'UNPAID' || e.payment_verification_status === 'UNPAID') {
      unpaid_paise += monetaryAmount;
    } else if (e.payment_verification_status === 'PENDING_VERIFICATION') {
      pending_payment_verification_count += 1;
      pending_payment_verification_paise += monetaryAmount;
    } else if (e.payment_verification_status === 'LEGACY_REVIEW' || e.needs_admin_review === 1) {
      legacy_review_count += 1;
      legacy_review_paise += monetaryAmount;
    }

    // Track spooler progress separately from confirmed physical completion
    if (
      (e.origin_channel === 'EXTERNAL_APP' ||
        e.source_type === 'ORDER_A4' ||
        e.source_type === 'PVC_STUDIO' ||
        e.source_type === 'PASSPORT_STUDIO') &&
      (e.verification_level === 'SPOOLED' ||
        e.verification_level === 'PRINTER_REPORTED' ||
        e.verification_level === 'CONFIRMED_MANUAL')
    ) {
      pages_spooled += e.total_printed_pages;
    }

    // PVC jobs require explicit manual physical confirmation to count as completed
    if (e.source_type === 'PVC_STUDIO' && !e.physical_confirmed) {
      total_pending_jobs += 1;
      pending_physical_confirmation_jobs += 1;
      continue;
    }

    if (isPendingPrintStatus(e.print_status)) {
      total_pending_jobs += 1;
      if (e.print_status === 'SPOOLER_DELIVERED' || e.source_type === 'PVC_STUDIO') {
        pending_physical_confirmation_jobs += 1;
      }
      continue;
    }

    if (!isCompletedSuccess) {
      total_pending_jobs += 1;
      continue;
    }

    // Confirmed successful print totals ONLY
    successful_print_jobs += 1;
    total_printed_pages += e.total_printed_pages;
    if (e.paper_size.toUpperCase() === 'A4') {
      total_a4_sheets += e.actual_sheets_used;
      total_a4_pages += e.total_printed_pages;
    }

    if (e.service_type === 'PHOTOCOPY_SINGLE' || e.service_type === 'PHOTOCOPY_DOUBLE') {
      total_photocopy_pages += e.total_printed_pages;
      total_photocopy_sheets += e.actual_sheets_used;
      if (e.source_type === 'MANUAL_PHOTOCOPY') {
        confirmed_manual_photocopies += e.total_printed_pages;
        if (e.hardware_reconciled) {
          hardware_reconciled_photocopies += e.total_printed_pages;
        }
      }
    }

    total_passport_photos += e.passport_photos_count;
    total_pvc_cards += e.pvc_cards_count;
    total_photo_4x6_sheets += e.photo_4x6_sheets_count;
    if (e.service_type === 'OTHER_PHOTO') {
      total_other_photos += e.total_printed_pages;
    }

    // Confirmed revenue = only completed non-failed/non-cancelled customer jobs
    total_revenue_paise += e.amount_paise;
  }

  return {
    total_print_jobs: successful_print_jobs,
    successful_print_jobs,
    total_pending_jobs,
    total_printed_pages,
    total_a4_sheets,
    total_a4_pages,
    total_photocopy_pages,
    total_photocopy_sheets,
    total_passport_photos,
    total_pvc_cards,
    total_photo_4x6_sheets,
    total_other_photos,
    total_failed_print_jobs,
    total_cancelled_print_jobs,
    pending_physical_confirmation_jobs,
    total_revenue_paise,
    cash_collection_paise: verified_cash_collection_paise,
    verified_cash_collection_paise,
    upi_collection_paise: verified_upi_collection_paise,
    verified_upi_collection_paise,
    unpaid_paise,
    pending_payment_verification_paise,
    pending_payment_verification_count,
    advance_verified_payment_paise,
    legacy_review_count,
    legacy_review_paise,
    jobs_submitted,
    pages_spooled,
    confirmed_manual_photocopies,
    hardware_reconciled_photocopies,
  };
}

function queryExternalSpoolerJobs(
  dateFrom: string,
  dateTo: string,
  filters: {
    printer?: string;
    serviceType?: string;
    paymentMode?: string;
    search?: string;
  },
): UniversalSpoolerJobRow[] {
  const clauses: string[] = ["origin_channel = 'EXTERNAL_APP'", 'entry_date >= ?', 'entry_date <= ?'];
  const params: Array<string | number> = [dateFrom, dateTo];

  if (filters.printer && filters.printer !== 'ALL') {
    clauses.push('printer_role = ?');
    params.push(filters.printer);
  }
  if (filters.serviceType && filters.serviceType !== 'ALL') {
    clauses.push('accounting_service_type = ?');
    params.push(filters.serviceType);
  }
  if (filters.paymentMode && filters.paymentMode !== 'ALL') {
    clauses.push('payment_mode = ?');
    params.push(filters.paymentMode);
  }
  if (filters.search && filters.search.trim()) {
    const q = `%${filters.search.trim().toLowerCase()}%`;
    clauses.push(
      `(LOWER(monitor_code) LIKE ? OR LOWER(source_app) LIKE ? OR LOWER(document_title_sanitized) LIKE ? OR LOWER(printer_name) LIKE ? OR CAST(windows_job_id AS TEXT) LIKE ?)`,
    );
    params.push(q, q, q, q, q);
  }

  const sql = `SELECT * FROM universal_spooler_jobs WHERE ${clauses.join(' AND ')} ORDER BY entry_date DESC, submitted_at DESC, id DESC`;
  return db.prepare(sql).all(...params) as UniversalSpoolerJobRow[];
}

function queryFilteredEntries(
  dateFrom: string,
  dateTo: string,
  filters: {
    printer?: string;
    serviceType?: string;
    paymentMode?: string;
    search?: string;
  },
): UnifiedAccountingEntry[] {
  const clauses: string[] = ['entry_date >= ?', 'entry_date <= ?'];
  const params: Array<string | number> = [dateFrom, dateTo];

  if (filters.printer && filters.printer !== 'ALL') {
    clauses.push('printer_role = ?');
    params.push(filters.printer);
  }
  if (filters.serviceType && filters.serviceType !== 'ALL') {
    clauses.push('service_type = ?');
    params.push(filters.serviceType);
  }
  if (filters.paymentMode && filters.paymentMode !== 'ALL') {
    clauses.push('payment_mode = ?');
    params.push(filters.paymentMode);
  }
  if (filters.search && filters.search.trim()) {
    const q = `%${filters.search.trim().toLowerCase()}%`;
    clauses.push(
      `(LOWER(entry_code) LIKE ? OR LOWER(COALESCE(source_ref_id, '')) LIKE ? OR LOWER(printer_name) LIKE ? OR LOWER(COALESCE(notes, '')) LIKE ?)`,
    );
    params.push(q, q, q, q);
  }

  const sql = `SELECT * FROM accounting_entries WHERE ${clauses.join(' AND ')} ORDER BY entry_date DESC, created_at DESC, id DESC`;
  const avirajRows = db.prepare(sql).all(...params) as AccountingEntryRow[];
  const unifiedAviraj: UnifiedAccountingEntry[] = avirajRows.map((r) => {
    const src = deriveAvirajSourceApp(r);
    return {
      ...r,
      origin_channel: src.origin_channel,
      source_app: src.source_app,
    };
  });

  const externalRows = queryExternalSpoolerJobs(dateFrom, dateTo, filters);
  const unifiedExternal = externalRows.map(mapExternalSpoolerJobToEntry);

  return [...unifiedAviraj, ...unifiedExternal].sort((a, b) => {
    if (a.entry_date !== b.entry_date) return a.entry_date < b.entry_date ? 1 : -1;
    return a.created_at < b.created_at ? 1 : -1;
  });
}

export function queryAccountingOverview(rawFilters: AccountingQueryFilters = {}) {
  const now = getCurrentIstDateParts();
  const settings = getSettings();
  const rates = getAccountingRates();

  const resolvedRange = resolveDatePreset({
    preset: rawFilters.preset,
    dateFrom: rawFilters.dateFrom,
    dateTo: rawFilters.dateTo,
    fyStartYear: rawFilters.fyStartYear,
    calendarYear: rawFilters.year,
  });

  const dailyDate = isValidYmd(rawFilters.dailyDate) ? rawFilters.dailyDate : now.dateStr;
  const selectedMonth =
    rawFilters.month && rawFilters.month >= 1 && rawFilters.month <= 12 ? Math.floor(rawFilters.month) : now.month;
  const selectedYear =
    rawFilters.year && rawFilters.year >= 2020 && rawFilters.year <= 2100 ? Math.floor(rawFilters.year) : now.year;
  const fyStartYear =
    rawFilters.fyStartYear && rawFilters.fyStartYear >= 2020 && rawFilters.fyStartYear <= 2100
      ? Math.floor(rawFilters.fyStartYear)
      : now.fyStartYear;
  const yearMode: 'FY' | 'CALENDAR' = rawFilters.yearMode === 'CALENDAR' ? 'CALENDAR' : 'FY';

  const filterClause = {
    printer: rawFilters.printer || 'ALL',
    serviceType: rawFilters.serviceType || 'ALL',
    paymentMode: rawFilters.paymentMode || 'ALL',
    search: rawFilters.search || '',
  };

  // 1. Filtered entries for Summary + Ledger
  const entries = queryFilteredEntries(resolvedRange.dateFrom, resolvedRange.dateTo, filterClause);
  const summaryAgg = aggregateMetrics(entries);

  const brotherEntries = entries.filter((e) => e.printer_role === 'BROTHER_A4');
  const epsonEntries = entries.filter((e) => e.printer_role === 'EPSON_L8050');
  const brotherAgg = aggregateMetrics(brotherEntries);
  const epsonAgg = aggregateMetrics(epsonEntries);

  const brotherRangeCounters = getHardwareCounterRange('BROTHER_A4', resolvedRange.dateFrom, resolvedRange.dateTo);
  const epsonRangeCounters = getHardwareCounterRange('EPSON_L8050', resolvedRange.dateFrom, resolvedRange.dateTo);

  const printerReportedPages =
    brotherRangeCounters.delta_total !== null || epsonRangeCounters.delta_total !== null
      ? (brotherRangeCounters.delta_total || 0) + (epsonRangeCounters.delta_total || 0)
      : null;

  const printerReportedCopies = brotherRangeCounters.delta_copy;
  const unreconciledHardwareCopyDelta =
    printerReportedCopies !== null
      ? Math.max(0, printerReportedCopies - summaryAgg.confirmed_manual_photocopies)
      : null;

  // 2. Strict 6-category breakdown
  const categoryBreakdown = ALL_SERVICE_TYPES.map((st) => {
    const subset = entries.filter((e) => e.service_type === st);
    const agg = aggregateMetrics(subset);
    return {
      service_type: st,
      label_en: SERVICE_LABELS[st].en,
      label_hi: SERVICE_LABELS[st].hi,
      jobs: agg.total_print_jobs,
      failed_jobs: agg.total_failed_print_jobs,
      printed_pages: agg.total_printed_pages,
      actual_sheets: agg.total_a4_sheets || subset.filter(isCountedSuccess).reduce((s, x) => s + x.actual_sheets_used, 0),
      passport_photos: agg.total_passport_photos,
      pvc_cards: agg.total_pvc_cards,
      photo_4x6_sheets: agg.total_photo_4x6_sheets,
      revenue_paise: agg.total_revenue_paise,
      cash_paise: agg.cash_collection_paise,
      upi_paise: agg.upi_collection_paise,
    };
  });

  // 3. Daily Accounting (Selected Date + Day-by-Day rows across the active range)
  const buildDailyRow = (dateStr: string, dayEntries: UnifiedAccountingEntry[]) => {
    const agg = aggregateMetrics(dayEntries);
    const bCounter = getHardwareCounterRange('BROTHER_A4', dateStr, dateStr);
    const eCounter = getHardwareCounterRange('EPSON_L8050', dateStr, dateStr);
    const bAgg = aggregateMetrics(dayEntries.filter((e) => e.printer_role === 'BROTHER_A4'));
    const eAgg = aggregateMetrics(dayEntries.filter((e) => e.printer_role === 'EPSON_L8050'));
    return {
      date: dateStr,
      brother_opening_counter: bCounter.opening_total,
      brother_closing_counter: bCounter.closing_total,
      brother_counter_verified: bCounter.verified,
      brother_copy_delta: bCounter.delta_copy,
      epson_opening_counter: eCounter.opening_total,
      epson_closing_counter: eCounter.closing_total,
      epson_counter_verified: eCounter.verified,
      total_print_jobs: agg.total_print_jobs,
      total_printed_pages: agg.total_printed_pages,
      total_a4_sheets: agg.total_a4_sheets,
      total_photocopy_pages: agg.total_photocopy_pages,
      total_photocopy_sheets: agg.total_photocopy_sheets,
      total_passport_photo_sheets: agg.total_photo_4x6_sheets,
      total_passport_photos: agg.total_passport_photos,
      total_pvc_cards: agg.total_pvc_cards,
      total_failed_jobs: agg.total_failed_print_jobs,
      total_cancelled_jobs: agg.total_cancelled_print_jobs,
      total_pending_jobs: agg.total_pending_jobs,
      pending_physical_confirmation_jobs: agg.pending_physical_confirmation_jobs,
      total_revenue_paise: agg.total_revenue_paise,
      cash_collection_paise: agg.cash_collection_paise,
      upi_collection_paise: agg.upi_collection_paise,
      unpaid_paise: agg.unpaid_paise,
      pending_payment_verification_paise: agg.pending_payment_verification_paise,
      brother_pages: bAgg.total_printed_pages,
      brother_revenue_paise: bAgg.total_revenue_paise,
      epson_jobs: eAgg.total_print_jobs,
      epson_revenue_paise: eAgg.total_revenue_paise,
    };
  };

  const selectedDayEntries = queryFilteredEntries(dailyDate, dailyDate, {
    printer: filterClause.printer,
    serviceType: filterClause.serviceType,
    paymentMode: filterClause.paymentMode,
  });
  const selectedDaySummary = buildDailyRow(dailyDate, selectedDayEntries);

  const byDateMap = new Map<string, UnifiedAccountingEntry[]>();
  for (const e of entries) {
    const arr = byDateMap.get(e.entry_date) || [];
    arr.push(e);
    byDateMap.set(e.entry_date, arr);
  }
  const dailyRows = Array.from(byDateMap.entries())
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([dt, list]) => buildDailyRow(dt, list));

  // 4. Monthly Accounting
  const monthStart = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}-01`;
  const monthEnd = lastDayOfMonth(selectedYear, selectedMonth);
  const monthEntries = queryFilteredEntries(monthStart, monthEnd, {
    printer: filterClause.printer,
    serviceType: filterClause.serviceType,
    paymentMode: filterClause.paymentMode,
  });
  const monthAgg = aggregateMetrics(monthEntries);
  const monthBrother = aggregateMetrics(monthEntries.filter((e) => e.printer_role === 'BROTHER_A4'));
  const monthEpson = aggregateMetrics(monthEntries.filter((e) => e.printer_role === 'EPSON_L8050'));

  const daysInMonth = Number(monthEnd.slice(-2));
  const monthDayMap = new Map<string, UnifiedAccountingEntry[]>();
  for (const e of monthEntries) {
    const list = monthDayMap.get(e.entry_date) || [];
    list.push(e);
    monthDayMap.set(e.entry_date, list);
  }
  const monthlyDailySeries = Array.from({ length: daysInMonth }, (_, idx) => {
    const dayNum = idx + 1;
    const ymd = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
    const list = monthDayMap.get(ymd) || [];
    const agg = aggregateMetrics(list);
    return {
      day: dayNum,
      date: ymd,
      printed_pages: agg.total_printed_pages,
      photocopy_pages: agg.total_photocopy_pages,
      pvc_cards: agg.total_pvc_cards,
      passport_sheets: agg.total_photo_4x6_sheets,
      revenue_paise: agg.total_revenue_paise,
      cash_paise: agg.cash_collection_paise,
      upi_paise: agg.upi_collection_paise,
    };
  });

  // 5. Yearly Accounting (Supports both April-March Financial Year AND Jan-Dec Calendar Year)
  const fyStart = `${fyStartYear}-04-01`;
  const fyEnd = `${fyStartYear + 1}-03-31`;
  const calStart = `${selectedYear}-01-01`;
  const calEnd = `${selectedYear}-12-31`;

  const yearStart = yearMode === 'FY' ? fyStart : calStart;
  const yearEnd = yearMode === 'FY' ? fyEnd : calEnd;
  const yearLabel =
    yearMode === 'FY'
      ? `FY ${fyStartYear}-${String(fyStartYear + 1).slice(-2)} (Apr ${fyStartYear} – Mar ${fyStartYear + 1})`
      : `Calendar Year ${selectedYear} (Jan – Dec ${selectedYear})`;

  const yearEntries = queryFilteredEntries(yearStart, yearEnd, {
    printer: filterClause.printer,
    serviceType: filterClause.serviceType,
    paymentMode: filterClause.paymentMode,
  });
  const yearAgg = aggregateMetrics(yearEntries);
  const yearBrother = aggregateMetrics(yearEntries.filter((e) => e.printer_role === 'BROTHER_A4'));
  const yearEpson = aggregateMetrics(yearEntries.filter((e) => e.printer_role === 'EPSON_L8050'));

  const monthBucketsOrder: Array<{ year: number; month: number; ym: string; label: string }> =
    yearMode === 'FY'
      ? Array.from({ length: 12 }, (_, i) => {
          const m = ((3 + i) % 12) + 1;
          const y = m >= 4 ? fyStartYear : fyStartYear + 1;
          return {
            year: y,
            month: m,
            ym: `${y}-${String(m).padStart(2, '0')}`,
            label: `${MONTH_NAMES[m - 1]} ${String(y).slice(-2)}`,
          };
        })
      : Array.from({ length: 12 }, (_, i) => {
          const m = i + 1;
          return {
            year: selectedYear,
            month: m,
            ym: `${selectedYear}-${String(m).padStart(2, '0')}`,
            label: `${MONTH_NAMES[m - 1]} ${String(selectedYear).slice(-2)}`,
          };
        });

  const yearMonthMap = new Map<string, UnifiedAccountingEntry[]>();
  for (const e of yearEntries) {
    const ym = e.entry_date.slice(0, 7);
    const list = yearMonthMap.get(ym) || [];
    list.push(e);
    yearMonthMap.set(ym, list);
  }

  const yearlyMonthsComparison = monthBucketsOrder.map((b) => {
    const list = yearMonthMap.get(b.ym) || [];
    const agg = aggregateMetrics(list);
    const bAgg = aggregateMetrics(list.filter((e) => e.printer_role === 'BROTHER_A4'));
    const eAgg = aggregateMetrics(list.filter((e) => e.printer_role === 'EPSON_L8050'));
    return {
      ym: b.ym,
      label: b.label,
      print_jobs: agg.total_print_jobs,
      printed_pages: agg.total_printed_pages,
      a4_pages: agg.total_a4_pages,
      a4_sheets: agg.total_a4_sheets,
      photocopy_pages: agg.total_photocopy_pages,
      photocopy_sheets: agg.total_photocopy_sheets,
      passport_photos: agg.total_passport_photos,
      photo_4x6_sheets: agg.total_photo_4x6_sheets,
      other_photos: agg.total_other_photos,
      pvc_cards: agg.total_pvc_cards,
      revenue_paise: agg.total_revenue_paise,
      cash_paise: agg.cash_collection_paise,
      upi_paise: agg.upi_collection_paise,
      brother_pages: bAgg.total_printed_pages,
      brother_revenue_paise: bAgg.total_revenue_paise,
      epson_jobs: eAgg.total_print_jobs,
      epson_revenue_paise: eAgg.total_revenue_paise,
    };
  });

  // 6. Hardware Counter Telemetry for both mapped printers
  const latestBrotherSnap = db
    .prepare(`SELECT * FROM printer_counter_snapshots WHERE printer_role = 'BROTHER_A4' ORDER BY recorded_at DESC, id DESC LIMIT 1`)
    .get() as PrinterCounterSnapshotRow | undefined;
  const latestEpsonSnap = db
    .prepare(`SELECT * FROM printer_counter_snapshots WHERE printer_role = 'EPSON_L8050' ORDER BY recorded_at DESC, id DESC LIMIT 1`)
    .get() as PrinterCounterSnapshotRow | undefined;

  const recentSnapshots = db
    .prepare(`SELECT * FROM printer_counter_snapshots ORDER BY recorded_at DESC, id DESC LIMIT 20`)
    .all() as PrinterCounterSnapshotRow[];

  // 7. Universal Windows Print Monitor Analytics (Channel separation, Application-wise totals, 7-category breakdown, Failed/Cancelled)
  const rawExternalJobs = queryExternalSpoolerJobs(resolvedRange.dateFrom, resolvedRange.dateTo, filterClause);
  const avirajOnlyEntries = entries.filter((e) => e.origin_channel !== 'EXTERNAL_APP');
  const externalOnlyEntries = entries.filter((e) => e.origin_channel === 'EXTERNAL_APP');
  const avirajAgg = aggregateMetrics(avirajOnlyEntries);
  const extAgg = aggregateMetrics(externalOnlyEntries);

  const extDeliveredCount = rawExternalJobs.filter((j) => j.job_status === 'SPOOLER_DELIVERED').length;
  const extEstimatedRevenuePaise = rawExternalJobs
    .filter((j) => j.job_status !== 'FAILED' && j.job_status !== 'CANCELLED' && j.payment_mode !== 'INTERNAL_TEST')
    .reduce((sum, j) => sum + j.estimated_amount_paise, 0);

  // Application-wise breakdown across BOTH external Windows software AND AVIRAJ QR / Counter channels
  const appBuckets = new Map<
    string,
    {
      source_app: string;
      origin_channel: 'EXTERNAL_APP' | 'AVIRAJ_QR_ORDER' | 'AVIRAJ_COUNTER';
      jobs: number;
      failed_jobs: number;
      cancelled_jobs: number;
      printed_pages: number;
      actual_sheets: number;
      brother_jobs: number;
      epson_jobs: number;
      revenue_paise: number;
    }
  >();

  for (const e of entries) {
    const key = `${e.origin_channel}::${e.source_app}`;
    const existing = appBuckets.get(key) || {
      source_app: e.source_app,
      origin_channel: e.origin_channel,
      jobs: 0,
      failed_jobs: 0,
      cancelled_jobs: 0,
      printed_pages: 0,
      actual_sheets: 0,
      brother_jobs: 0,
      epson_jobs: 0,
      revenue_paise: 0,
    };

    if (e.print_status === 'CANCELLED') {
      existing.cancelled_jobs += 1;
    } else {
      existing.jobs += 1;
      if (e.printer_role === 'BROTHER_A4') existing.brother_jobs += 1;
      else if (e.printer_role === 'EPSON_L8050') existing.epson_jobs += 1;
      if (e.print_status === 'FAILED') {
        existing.failed_jobs += 1;
      } else if (isCountedSuccess(e)) {
        existing.printed_pages += e.total_printed_pages;
        existing.actual_sheets += e.actual_sheets_used;
        existing.revenue_paise += e.amount_paise;
      }
    }
    appBuckets.set(key, existing);
  }

  const byApplication = Array.from(appBuckets.values()).sort(
    (a, b) => b.printed_pages - a.printed_pages || b.jobs - a.jobs,
  );

  const byClassification = ALL_UNIVERSAL_CATS.map((cat) => {
    const subset = rawExternalJobs.filter((j) => j.classification_category === cat);
    const active = subset.filter((j) => j.job_status !== 'FAILED' && j.job_status !== 'CANCELLED');
    const failedOrCancelled = subset.filter((j) => j.job_status === 'FAILED' || j.job_status === 'CANCELLED');
    return {
      category: cat,
      label_en: UNIVERSAL_CAT_LABELS[cat].en,
      label_hi: UNIVERSAL_CAT_LABELS[cat].hi,
      jobs: active.length,
      failed_or_cancelled: failedOrCancelled.length,
      printed_pages: active.reduce((s, j) => s + j.total_pages, 0),
      actual_sheets: active.reduce((s, j) => s + j.actual_sheets_used, 0),
    };
  });

  const failedAndCancelledExternal = rawExternalJobs
    .filter((j) => j.job_status === 'FAILED' || j.job_status === 'CANCELLED')
    .slice(0, 100);

  const latestHb = db
    .prepare('SELECT agent_id, agent_version, hostname, spooler_monitor_active, running_as_service, event_log_monitor_active, last_seen_at FROM agent_heartbeats ORDER BY last_seen_at DESC LIMIT 1')
    .get() as
    | {
        agent_id: string;
        agent_version: string;
        hostname: string;
        spooler_monitor_active: number;
        running_as_service: number;
        event_log_monitor_active: number;
        last_seen_at: string;
      }
    | undefined;

  // Also include customer print_orders awaiting Admin payment verification (not yet in accounting_entries)
  let pendingOrdersCount = 0;
  let pendingOrdersPaise = 0;
  if (
    (!filterClause.printer || filterClause.printer === 'ALL' || filterClause.printer === 'BROTHER_A4') &&
    (!filterClause.serviceType || filterClause.serviceType === 'ALL' || filterClause.serviceType === 'CUSTOMER_DOC_PRINT') &&
    (!filterClause.search || !filterClause.search.trim())
  ) {
    const orderPayClauses: string[] = [
      "o.cancelled_at IS NULL",
      "o.payment_status IN ('SCREENSHOT_SUBMITTED', 'ADMIN_VERIFICATION_PENDING', 'CASH_PENDING')",
      "NOT EXISTS (SELECT 1 FROM accounting_entries ae WHERE ae.dedupe_key = ('ORDER:' || o.id))",
      "date(o.created_at, '+5 hours', '+30 minutes') >= ?",
      "date(o.created_at, '+5 hours', '+30 minutes') <= ?",
    ];
    const orderParams: Array<string | number> = [resolvedRange.dateFrom, resolvedRange.dateTo];
    if (filterClause.paymentMode && filterClause.paymentMode !== 'ALL') {
      orderPayClauses.push('o.payment_mode = ?');
      orderParams.push(filterClause.paymentMode);
    }
    const pendingOrdRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(o.total_amount_paise), 0) AS amt
         FROM print_orders o
         WHERE ${orderPayClauses.join(' AND ')}`,
      )
      .get(...orderParams) as { cnt: number; amt: number } | undefined;
    pendingOrdersCount = pendingOrdRow?.cnt || 0;
    pendingOrdersPaise = pendingOrdRow?.amt || 0;
  }

  return {
    filters: {
      preset: resolvedRange.preset,
      date_from: resolvedRange.dateFrom,
      date_to: resolvedRange.dateTo,
      daily_date: dailyDate,
      month: selectedMonth,
      year: selectedYear,
      fy_start_year: fyStartYear,
      year_mode: yearMode,
      printer: filterClause.printer,
      service_type: filterClause.serviceType,
      payment_mode: filterClause.paymentMode,
      search: filterClause.search,
    },
    rates,
    summary: {
      total_print_jobs: summaryAgg.total_print_jobs,
      successful_print_jobs: summaryAgg.successful_print_jobs,
      total_pending_jobs: summaryAgg.total_pending_jobs,
      total_printed_pages: summaryAgg.total_printed_pages,
      total_a4_sheets: summaryAgg.total_a4_sheets,
      total_photocopy_pages: summaryAgg.total_photocopy_pages,
      total_photocopy_sheets: summaryAgg.total_photocopy_sheets,
      total_passport_photos: summaryAgg.total_passport_photos,
      total_pvc_cards: summaryAgg.total_pvc_cards,
      total_photo_4x6_sheets: summaryAgg.total_photo_4x6_sheets,
      total_failed_print_jobs: summaryAgg.total_failed_print_jobs,
      total_cancelled_print_jobs: summaryAgg.total_cancelled_print_jobs,
      pending_physical_confirmation_jobs: summaryAgg.pending_physical_confirmation_jobs,
      total_revenue_paise: summaryAgg.total_revenue_paise,
      cash_collection_paise: summaryAgg.verified_cash_collection_paise,
      verified_cash_collection_paise: summaryAgg.verified_cash_collection_paise,
      upi_collection_paise: summaryAgg.verified_upi_collection_paise,
      verified_upi_collection_paise: summaryAgg.verified_upi_collection_paise,
      unpaid_paise: summaryAgg.unpaid_paise,
      pending_payment_verification_paise: summaryAgg.pending_payment_verification_paise + pendingOrdersPaise,
      pending_payment_verification_count: summaryAgg.pending_payment_verification_count + pendingOrdersCount,
      advance_verified_payment_paise: summaryAgg.advance_verified_payment_paise,
      legacy_review_count: summaryAgg.legacy_review_count,
      legacy_review_paise: summaryAgg.legacy_review_paise,
    },
    by_printer: {
      brother: {
        printer_name: settings.selected_printer_name || 'Brother DCP-B7640DWB',
        total_jobs: brotherAgg.total_print_jobs,
        printed_pages: brotherAgg.total_printed_pages,
        a4_sheets: brotherAgg.total_a4_sheets,
        photocopy_pages: brotherAgg.total_photocopy_pages,
        photocopy_sheets: brotherAgg.total_photocopy_sheets,
        failed_jobs: brotherAgg.total_failed_print_jobs,
        revenue_paise: brotherAgg.total_revenue_paise,
        cash_paise: brotherAgg.cash_collection_paise,
        upi_paise: brotherAgg.upi_collection_paise,
      },
      epson: {
        printer_name: settings.pvc_printer_name || 'EPSON L8050 Series',
        total_jobs: epsonAgg.total_print_jobs,
        printed_pages: epsonAgg.total_printed_pages,
        passport_photos: epsonAgg.total_passport_photos,
        photo_4x6_sheets: epsonAgg.total_photo_4x6_sheets,
        pvc_cards: epsonAgg.total_pvc_cards,
        other_photos: epsonAgg.total_other_photos,
        failed_jobs: epsonAgg.total_failed_print_jobs,
        revenue_paise: epsonAgg.total_revenue_paise,
        cash_paise: epsonAgg.cash_collection_paise,
        upi_paise: epsonAgg.upi_collection_paise,
      },
    },
    verification_breakdown: {
      jobs_submitted: summaryAgg.jobs_submitted,
      pages_spooled: summaryAgg.pages_spooled,
      printer_reported_pages: printerReportedPages,
      printer_reported_copies: printerReportedCopies,
      confirmed_manual_photocopies: summaryAgg.confirmed_manual_photocopies,
      hardware_reconciled_photocopies: summaryAgg.hardware_reconciled_photocopies,
      unreconciled_hardware_copy_delta: unreconciledHardwareCopyDelta,
    },
    category_breakdown: categoryBreakdown,
    daily_report: {
      selected_date: dailyDate,
      selected_day: selectedDaySummary,
      rows: dailyRows,
    },
    monthly_report: {
      month: selectedMonth,
      year: selectedYear,
      label: `${MONTH_NAMES[selectedMonth - 1]} ${selectedYear}`,
      summary: {
        total_a4_pages: monthAgg.total_a4_pages,
        total_a4_sheets: monthAgg.total_a4_sheets,
        total_photocopy_pages: monthAgg.total_photocopy_pages,
        total_photocopy_sheets: monthAgg.total_photocopy_sheets,
        total_passport_photo_sheets: monthAgg.total_photo_4x6_sheets,
        total_passport_photos: monthAgg.total_passport_photos,
        total_pvc_cards: monthAgg.total_pvc_cards,
        total_revenue_paise: monthAgg.total_revenue_paise,
        cash_paise: monthAgg.cash_collection_paise,
        upi_paise: monthAgg.upi_collection_paise,
        brother_jobs: monthBrother.total_print_jobs,
        brother_pages: monthBrother.total_printed_pages,
        brother_sheets: monthBrother.total_a4_sheets,
        brother_revenue_paise: monthBrother.total_revenue_paise,
        epson_jobs: monthEpson.total_print_jobs,
        epson_pvc_cards: monthEpson.total_pvc_cards,
        epson_passport_sheets: monthEpson.total_photo_4x6_sheets,
        epson_revenue_paise: monthEpson.total_revenue_paise,
      },
      daily_series: monthlyDailySeries,
    },
    yearly_report: {
      mode: yearMode,
      label: yearLabel,
      fy_start_year: fyStartYear,
      calendar_year: selectedYear,
      date_from: yearStart,
      date_to: yearEnd,
      summary: {
        total_annual_print_pages: yearAgg.total_printed_pages,
        total_annual_a4_sheets: yearAgg.total_a4_sheets,
        total_annual_photocopy_pages: yearAgg.total_photocopy_pages,
        total_annual_photocopy_sheets: yearAgg.total_photocopy_sheets,
        total_photo_copies: yearAgg.total_passport_photos + yearAgg.total_other_photos,
        total_photo_4x6_sheets: yearAgg.total_photo_4x6_sheets,
        total_pvc_cards: yearAgg.total_pvc_cards,
        total_revenue_paise: yearAgg.total_revenue_paise,
        cash_paise: yearAgg.cash_collection_paise,
        upi_paise: yearAgg.upi_collection_paise,
        brother_jobs: yearBrother.total_print_jobs,
        brother_pages: yearBrother.total_printed_pages,
        brother_sheets: yearBrother.total_a4_sheets,
        brother_revenue_paise: yearBrother.total_revenue_paise,
        epson_jobs: yearEpson.total_print_jobs,
        epson_pvc_cards: yearEpson.total_pvc_cards,
        epson_passport_sheets: yearEpson.total_photo_4x6_sheets,
        epson_revenue_paise: yearEpson.total_revenue_paise,
      },
      months: yearlyMonthsComparison,
    },
    hardware_telemetry: {
      brother: {
        printer_name: settings.selected_printer_name || 'Brother DCP-B7640DWB',
        latest: latestBrotherSnap || null,
        supports_snmp_note:
          'Brother DCP-B7640DWB exposes Printer-MIB life counters over Wi-Fi/LAN SNMPv1 (OID 1.3.6.1.2.1.43.10.2.1.4.1.1) and EWS when BROTHER_PRINTER_IP is set. Over USB-only, standalone photocopies require Manual Entry or Opening/Closing odometer reading.',
      },
      epson: {
        printer_name: settings.pvc_printer_name || 'EPSON L8050 Series',
        latest: latestEpsonSnap || null,
        supports_snmp_note:
          'Epson EcoTank L8050 tracks Windows Print Spooler submitted/spooled jobs via Print Agent; hardware odometer is only marked verified if returned by device SNMP/web status or recorded manually.',
      },
      recent_snapshots: recentSnapshots,
    },
    universal_monitor: {
      agent_monitor_status: {
        online: latestHb ? Date.now() - new Date(latestHb.last_seen_at).getTime() < 25000 : false,
        agent_id: latestHb?.agent_id || null,
        agent_version: latestHb?.agent_version || '',
        hostname: latestHb?.hostname || '',
        spooler_monitor_active: Boolean(latestHb?.spooler_monitor_active),
        running_as_service: Boolean(latestHb?.running_as_service),
        event_log_monitor_active: Boolean(latestHb?.event_log_monitor_active),
        last_seen_at: latestHb?.last_seen_at || null,
      },
      channel_breakdown: {
        aviraj_qr_and_counter: {
          jobs: avirajAgg.total_print_jobs,
          failed_jobs: avirajAgg.total_failed_print_jobs,
          cancelled_jobs: avirajAgg.total_cancelled_print_jobs,
          printed_pages: avirajAgg.total_printed_pages,
          actual_sheets: avirajOnlyEntries.filter(isCountedSuccess).reduce((s, e) => s + e.actual_sheets_used, 0),
          revenue_paise: avirajAgg.total_revenue_paise,
        },
        external_windows_apps: {
          jobs: extAgg.total_print_jobs,
          delivered_jobs: extDeliveredCount,
          failed_jobs: extAgg.total_failed_print_jobs,
          cancelled_jobs: extAgg.total_cancelled_print_jobs,
          printed_pages: extAgg.total_printed_pages,
          actual_sheets: externalOnlyEntries.filter(isCountedSuccess).reduce((s, e) => s + e.actual_sheets_used, 0),
          estimated_revenue_paise: extEstimatedRevenuePaise,
          collected_revenue_paise: extAgg.total_revenue_paise,
        },
      },
      by_application: byApplication,
      by_classification: byClassification,
      failed_and_cancelled_jobs: failedAndCancelledExternal,
      monitored_jobs: rawExternalJobs.slice(0, 300),
    },
    transactions: entries,
  };
}

export type AccountingOverviewReport = ReturnType<typeof queryAccountingOverview>;
