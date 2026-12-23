import {
  db,
  getSettings,
  logAudit,
  type CounterSettingsRow,
  type PrintOrderRow,
} from './db.ts';
import { recordOrderAccounting } from './accounting.ts';
import { PRINT_DOCS_DIR, resolveSafePrivatePath, type AuthRole } from './security.ts';
import fs from 'fs';

export type CanonicalPaymentStatus = 'PENDING' | 'PAID' | 'REJECTED';
export type CanonicalPrintStatus = 'WAITING_FOR_PAYMENT' | 'QUEUED' | 'PRINTING' | 'PRINTED' | 'FAILED';
export type OrderServiceType = 'A4_DOCUMENT' | 'PVC_CARD' | 'OTHER';
export type OrderPrinterRole = 'BROTHER_A4' | 'EPSON_L8050';

export interface ConfirmPaymentAndPrintInput {
  orderId: number;
  actorId: string;
  actorName: string;
  actorRole: AuthRole | string;
  expectedMode?: 'UPI_QR' | 'CASH';
  cashConfirmed?: boolean;
  upiVerified?: boolean;
  overridePrinter?: string;
  overrideMode?: 'SIMPLEX' | 'DUPLEX' | '';
  idempotencyKey?: string;
  /** Default true in production API routes; tests may still write a real temp PDF. */
  verifyFileOnDisk?: boolean;
}

export interface ConfirmPaymentAndPrintResult {
  ok: true;
  order_id: number;
  order_code: string;
  payment_mode: 'UPI_QR' | 'CASH';
  payment_status: CanonicalPaymentStatus;
  legacy_payment_status: string;
  print_status: CanonicalPrintStatus;
  legacy_print_status: string;
  print_job_id: number;
  assigned_printer: string;
  printer_role: OrderPrinterRole;
  service_type: OrderServiceType;
  print_mode: 'SIMPLEX' | 'DUPLEX';
  verified_at: string;
  verified_by_admin: string;
  verified_by_role: string;
  duplicate_blocked: boolean;
  already_paid: boolean;
  agent_online: boolean;
}

export class PaymentApprovalError extends Error {
  statusCode: number;
  code: string;

  constructor(code: string, statusCode = 400, message?: string) {
    super(message || code);
    this.name = 'PaymentApprovalError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function canApprovePayment(role: string | undefined | null): boolean {
  const normalized = String(role || '').trim().toUpperCase();
  return normalized === 'ADMIN' || normalized === 'SUPER_ADMIN';
}

export function mapCanonicalPaymentStatus(legacyStatus: string): CanonicalPaymentStatus {
  if (legacyStatus === 'PAYMENT_APPROVED' || legacyStatus === 'CASH_RECEIVED') return 'PAID';
  if (legacyStatus === 'PAYMENT_REJECTED') return 'REJECTED';
  return 'PENDING';
}

export function mapCanonicalPrintStatus(legacyStatus: string): CanonicalPrintStatus {
  if (legacyStatus === 'COMPLETED') return 'PRINTED';
  if (legacyStatus === 'FAILED') return 'FAILED';
  if (legacyStatus === 'PRINTING' || legacyStatus === 'SPOOLER_SUBMITTED' || legacyStatus === 'DISPATCHED') {
    return 'PRINTING';
  }
  if (legacyStatus === 'PRINT_QUEUED' || legacyStatus === 'QUEUED') return 'QUEUED';
  return 'WAITING_FOR_PAYMENT';
}

export function normalizeOrderServiceType(raw: unknown): OrderServiceType {
  const val = String(raw || '').trim().toUpperCase();
  if (val === 'PVC_CARD' || val === 'PVC') return 'PVC_CARD';
  if (val === 'OTHER') return 'OTHER';
  return 'A4_DOCUMENT';
}

export function resolveOrderPrinterMapping(
  order: Pick<PrintOrderRow, 'service_type' | 'printer_role'>,
  settings: CounterSettingsRow,
  overridePrinter?: string,
): { printerRole: OrderPrinterRole; assignedPrinter: string } {
  const serviceType = normalizeOrderServiceType(order.service_type);
  const isPvc = serviceType === 'PVC_CARD' || order.printer_role === 'EPSON_L8050';
  const printerRole: OrderPrinterRole = isPvc ? 'EPSON_L8050' : 'BROTHER_A4';
  const custom = String(overridePrinter || '').trim().slice(0, 120);
  if (custom) {
    return { printerRole, assignedPrinter: custom };
  }
  if (isPvc) {
    return {
      printerRole: 'EPSON_L8050',
      assignedPrinter: settings.pvc_printer_name || 'EPSON L8050 Series',
    };
  }
  return {
    printerRole: 'BROTHER_A4',
    assignedPrinter: settings.selected_printer_name || 'Brother DCP-B7640DWB',
  };
}

export function isPrintAgentOnline(maxAgeMs = 25000): boolean {
  const hb = db
    .prepare('SELECT last_seen_at FROM agent_heartbeats ORDER BY last_seen_at DESC LIMIT 1')
    .get() as { last_seen_at: string } | undefined;
  if (!hb?.last_seen_at) return false;
  const ts = new Date(hb.last_seen_at).getTime();
  return Number.isFinite(ts) && Date.now() - ts < maxAgeMs;
}

function recordApprovalEvent(params: {
  orderId: number;
  orderCode: string;
  paymentMode: string;
  actorId: string;
  actorName: string;
  actorRole: string;
  idempotencyKey?: string;
  outcome: 'APPROVED_AND_QUEUED' | 'DUPLICATE_BLOCKED' | 'DENIED' | 'FAILED';
  printJobId?: number | null;
  assignedPrinter?: string | null;
  printerRole?: string | null;
  details?: Record<string, unknown>;
}) {
  db.prepare(
    `INSERT INTO payment_approval_events (
      order_id, order_code, payment_mode, actor_id, actor_name, actor_role,
      idempotency_key, outcome, print_job_id, assigned_printer, printer_role, details_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    params.orderId,
    params.orderCode,
    params.paymentMode,
    params.actorId,
    params.actorName,
    params.actorRole,
    params.idempotencyKey || null,
    params.outcome,
    params.printJobId ?? null,
    params.assignedPrinter ?? null,
    params.printerRole ?? null,
    JSON.stringify(params.details || {}),
  );
}

/**
 * Atomic, idempotent server-authoritative payment approval and print job enqueueing.
 *
 * Guarantees:
 * - Only ADMIN or SUPER_ADMIN can approve payment.
 * - Never trusts client-supplied amounts or payment statuses.
 * - One approved order creates AT MOST ONE print_jobs row (DB UNIQUE + tx.immediate()).
 * - Repeated clicks / duplicate API requests return duplicate_blocked=true without creating another job.
 * - Routes A4 jobs to Brother printer mapping and PVC jobs to Epson L8050 mapping.
 */
export function confirmOrderPaymentAndEnqueuePrint(
  input: ConfirmPaymentAndPrintInput,
): ConfirmPaymentAndPrintResult {
  const orderId = Number(input.orderId);
  const actorRole = String(input.actorRole || '').trim().toUpperCase();
  const actorName = String(input.actorName || 'AVIRAJ Admin').trim().slice(0, 80) || 'AVIRAJ Admin';
  const actorId = String(input.actorId || actorName).trim().slice(0, 80) || actorName;
  const cleanIdemKey = String(input.idempotencyKey || '').trim().slice(0, 128) || undefined;
  const verifyFileOnDisk = input.verifyFileOnDisk !== false;

  // Strict RBAC guard BEFORE touching order state
  if (!canApprovePayment(actorRole)) {
    const existingOrder = Number.isInteger(orderId) && orderId > 0
      ? (db.prepare('SELECT id, order_code, payment_mode FROM print_orders WHERE id = ?').get(orderId) as
          | { id: number; order_code: string; payment_mode: string }
          | undefined)
      : undefined;

    logAudit(
      actorRole === 'CUSTOMER' ? 'CUSTOMER' : 'ADMIN',
      actorName,
      'PAYMENT_APPROVAL_DENIED',
      existingOrder ? existingOrder.id : null,
      { actor_id: actorId, actor_role: actorRole, attempted_order_id: orderId },
    );
    if (existingOrder) {
      recordApprovalEvent({
        orderId: existingOrder.id,
        orderCode: existingOrder.order_code,
        paymentMode: existingOrder.payment_mode,
        actorId,
        actorName,
        actorRole,
        idempotencyKey: cleanIdemKey,
        outcome: 'DENIED',
        details: { reason: 'PAYMENT_APPROVAL_ADMIN_ONLY' },
      });
    }
    throw new PaymentApprovalError('PAYMENT_APPROVAL_ADMIN_ONLY', 403);
  }

  if (!Number.isInteger(orderId) || orderId <= 0) {
    throw new PaymentApprovalError('INVALID_ORDER_ID', 400);
  }

  const tx = db.transaction(() => {
    const order = db.prepare('SELECT * FROM print_orders WHERE id = ?').get(orderId) as PrintOrderRow | undefined;
    if (!order) {
      throw new PaymentApprovalError('ORDER_NOT_FOUND', 404);
    }

    const serviceType = normalizeOrderServiceType(order.service_type);
    const settings = getSettings();
    const { printerRole, assignedPrinter } = resolveOrderPrinterMapping(order, settings, input.overridePrinter);

    // Check if an identical approval request or already-approved order exists (idempotency & double-click protection)
    const existingJob = db
      .prepare('SELECT id, assigned_printer, printer_role, job_status, print_mode FROM print_jobs WHERE order_id = ?')
      .get(orderId) as
      | { id: number; assigned_printer: string; printer_role?: string; job_status: string; print_mode: string }
      | undefined;

    const alreadyPaid =
      order.payment_status === 'PAYMENT_APPROVED' ||
      order.payment_status === 'CASH_RECEIVED' ||
      order.canonical_payment_status === 'PAID';

    if (alreadyPaid && existingJob) {
      logAudit('ADMIN', actorName, 'DUPLICATE_APPROVAL_BLOCKED', orderId, {
        order_code: order.order_code,
        actor_id: actorId,
        actor_role: actorRole,
        idempotency_key: cleanIdemKey || null,
        existing_print_job_id: existingJob.id,
      });
      recordApprovalEvent({
        orderId,
        orderCode: order.order_code,
        paymentMode: order.payment_mode,
        actorId,
        actorName,
        actorRole,
        idempotencyKey: cleanIdemKey,
        outcome: 'DUPLICATE_BLOCKED',
        printJobId: existingJob.id,
        assignedPrinter: existingJob.assigned_printer,
        printerRole: existingJob.printer_role || printerRole,
        details: { existing_job_status: existingJob.job_status },
      });
      return {
        ok: true as const,
        order_id: order.id,
        order_code: order.order_code,
        payment_mode: (order.payment_mode === 'CASH' ? 'CASH' : 'UPI_QR') as 'UPI_QR' | 'CASH',
        payment_status: 'PAID' as CanonicalPaymentStatus,
        legacy_payment_status: order.payment_status,
        print_status: mapCanonicalPrintStatus(existingJob.job_status || order.print_status),
        legacy_print_status: order.print_status,
        print_job_id: existingJob.id,
        assigned_printer: existingJob.assigned_printer,
        printer_role: (existingJob.printer_role === 'EPSON_L8050' ? 'EPSON_L8050' : printerRole) as OrderPrinterRole,
        service_type: serviceType,
        print_mode: (existingJob.print_mode === 'DUPLEX' ? 'DUPLEX' : 'SIMPLEX') as 'SIMPLEX' | 'DUPLEX',
        verified_at: order.verified_at || order.updated_at,
        verified_by_admin: order.verified_by_admin || actorName,
        verified_by_role: order.payment_confirmed_by_role || 'ADMIN',
        duplicate_blocked: true,
        already_paid: true,
        agent_online: isPrintAgentOnline(),
      };
    }

    if (order.cancelled_at || order.payment_status === 'EXPIRED') {
      throw new PaymentApprovalError('ORDER_CANCELLED_OR_EXPIRED', 409);
    }

    if (order.payment_mode !== 'UPI_QR' && order.payment_mode !== 'CASH') {
      throw new PaymentApprovalError('PAYMENT_MODE_NOT_SELECTED', 400);
    }

    if (input.expectedMode && order.payment_mode !== input.expectedMode) {
      throw new PaymentApprovalError(
        input.expectedMode === 'CASH' ? 'NOT_A_CASH_ORDER' : 'NOT_A_UPI_ORDER',
        400,
      );
    }

    // Enforce explicit confirmation flag per payment mode
    if (order.payment_mode === 'CASH' && input.cashConfirmed !== true) {
      throw new PaymentApprovalError('CASH_CONFIRMATION_REQUIRED', 400);
    }
    if (order.payment_mode === 'UPI_QR' && input.upiVerified !== true) {
      throw new PaymentApprovalError('UPI_VERIFICATION_CONFIRMATION_REQUIRED', 400);
    }

    // Only pending/unpaid (or re-checked rejected after manual verification) orders may be approved
    const allowedUpiPending = ['PAYMENT_PENDING', 'SCREENSHOT_SUBMITTED', 'ADMIN_VERIFICATION_PENDING'];
    if (order.payment_mode === 'UPI_QR' && !allowedUpiPending.includes(order.payment_status)) {
      throw new PaymentApprovalError(`ORDER_NOT_AWAITING_VERIFICATION:${order.payment_status}`, 409);
    }
    if (order.payment_mode === 'CASH' && order.payment_status !== 'CASH_PENDING') {
      throw new PaymentApprovalError(`ORDER_NOT_CASH_PENDING:${order.payment_status}`, 409);
    }

    // Validate required print details & document integrity on server
    if (!Number.isFinite(order.total_a4_sheets) || order.total_a4_sheets < 1) {
      throw new PaymentApprovalError('INVALID_ORDER_SHEET_COUNT', 400);
    }
    if (!Number.isFinite(order.copies) || order.copies < 1) {
      throw new PaymentApprovalError('INVALID_ORDER_COPY_COUNT', 400);
    }
    if (!order.merged_print_pdf_relpath || !order.merged_print_pdf_relpath.trim()) {
      throw new PaymentApprovalError('ORDER_DOCUMENT_MISSING', 400);
    }
    if (verifyFileOnDisk) {
      try {
        const docPath = resolveSafePrivatePath(PRINT_DOCS_DIR, order.merged_print_pdf_relpath);
        const stat = fs.statSync(docPath);
        if (!stat.isFile() || stat.size === 0) {
          throw new PaymentApprovalError('ORDER_DOCUMENT_FILE_EMPTY', 400);
        }
      } catch (err) {
        if (err instanceof PaymentApprovalError) throw err;
        throw new PaymentApprovalError('ORDER_DOCUMENT_FILE_MISSING', 400);
      }
    }

    const effectiveMode: 'SIMPLEX' | 'DUPLEX' =
      input.overrideMode === 'DUPLEX' || input.overrideMode === 'SIMPLEX'
        ? input.overrideMode
        : order.print_mode === 'DUPLEX'
          ? 'DUPLEX'
          : 'SIMPLEX';
    const nextLegacyPaymentStatus = order.payment_mode === 'CASH' ? 'CASH_RECEIVED' : 'PAYMENT_APPROVED';
    const nowIso = new Date().toISOString();
    const jobIdemKey = cleanIdemKey || `order-approval:${order.id}`;

    // Atomic state update on print_orders
    db.prepare(
      `UPDATE print_orders
       SET payment_status = ?,
           canonical_payment_status = 'PAID',
           print_status = 'PRINT_QUEUED',
           canonical_print_status = 'QUEUED',
           printer_role = ?,
           print_mode = ?,
           verified_by_admin = ?,
           verified_at = ?,
           payment_confirmed_by_id = ?,
           payment_confirmed_by_role = ?,
           payment_approval_idempotency_key = ?,
           payment_rejection_reason = NULL,
           print_error_message = NULL,
           updated_at = datetime('now')
       WHERE id = ?`,
    ).run(
      nextLegacyPaymentStatus,
      printerRole,
      effectiveMode,
      actorName,
      nowIso,
      actorId,
      actorRole,
      jobIdemKey,
      orderId,
    );

    let printJobId: number;
    if (existingJob) {
      // Defensive branch if a job row existed from legacy partial state: never insert a duplicate row
      printJobId = existingJob.id;
    } else {
      const jobInfo = db
        .prepare(
          `INSERT INTO print_jobs (
            order_id, assigned_printer, printer_role, printer_connection_mode, copies, print_mode,
            job_status, approved_by_admin, idempotency_key
          ) VALUES (?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?)`,
        )
        .run(
          orderId,
          assignedPrinter,
          printerRole,
          settings.printer_connection_mode,
          order.copies,
          effectiveMode,
          actorName,
          jobIdemKey,
        );
      printJobId = Number(jobInfo.lastInsertRowid);
    }

    const auditAction =
      order.payment_mode === 'CASH' ? 'RECEIVED_CASH_AND_PRINT' : 'VERIFY_PAYMENT_AND_PRINT';
    logAudit('ADMIN', actorName, auditAction, orderId, {
      order_code: order.order_code,
      payment_mode: order.payment_mode,
      canonical_payment_status: 'PAID',
      canonical_print_status: 'QUEUED',
      service_type: serviceType,
      printer_role: printerRole,
      amount_paise: order.total_amount_paise,
      upi_utr_reference: order.upi_utr_reference,
      assigned_printer: assignedPrinter,
      print_mode: effectiveMode,
      print_job_id: printJobId,
      actor_id: actorId,
      actor_role: actorRole,
      idempotency_key: jobIdemKey,
    });

    recordApprovalEvent({
      orderId,
      orderCode: order.order_code,
      paymentMode: order.payment_mode,
      actorId,
      actorName,
      actorRole,
      idempotencyKey: jobIdemKey,
      outcome: 'APPROVED_AND_QUEUED',
      printJobId,
      assignedPrinter,
      printerRole,
      details: {
        amount_paise: order.total_amount_paise,
        print_mode: effectiveMode,
        service_type: serviceType,
      },
    });

    recordOrderAccounting(orderId, {
      assignedPrinter,
      printStatus: 'QUEUED',
      verificationLevel: 'SUBMITTED',
      actorAdmin: actorName,
      cashConfirmed: order.payment_mode === 'CASH',
      upiVerified: order.payment_mode === 'UPI_QR',
    });

    return {
      ok: true as const,
      order_id: order.id,
      order_code: order.order_code,
      payment_mode: order.payment_mode as 'UPI_QR' | 'CASH',
      payment_status: 'PAID' as CanonicalPaymentStatus,
      legacy_payment_status: nextLegacyPaymentStatus,
      print_status: 'QUEUED' as CanonicalPrintStatus,
      legacy_print_status: 'PRINT_QUEUED',
      print_job_id: printJobId,
      assigned_printer: assignedPrinter,
      printer_role: printerRole,
      service_type: serviceType,
      print_mode: effectiveMode,
      verified_at: nowIso,
      verified_by_admin: actorName,
      verified_by_role: actorRole,
      duplicate_blocked: false,
      already_paid: false,
      agent_online: isPrintAgentOnline(),
    };
  });

  return tx.immediate();
}

/**
 * Atomically claim the next approved & queued print job for the Print Agent.
 * Strictly blocks unpaid, pending, rejected, or cancelled orders.
 */
export function claimNextApprovedPrintJob(agentId: string) {
  const safeAgentId = String(agentId || 'counter-win10-1').slice(0, 80);
  const claimTx = db.transaction(() => {
    const row = db
      .prepare(
        `SELECT j.id AS job_id, j.order_id, o.order_code, j.assigned_printer,
                COALESCE(j.printer_role, o.printer_role, 'BROTHER_A4') AS printer_role,
                COALESCE(o.service_type, 'A4_DOCUMENT') AS service_type,
                j.printer_connection_mode, j.copies, j.print_mode
         FROM print_jobs j
         INNER JOIN print_orders o ON o.id = j.order_id
         WHERE j.job_status = 'QUEUED'
           AND o.cancelled_at IS NULL
           AND o.canonical_payment_status != 'REJECTED'
           AND (
             (o.payment_mode = 'UPI_QR' AND o.payment_status = 'PAYMENT_APPROVED')
             OR
             (o.payment_mode = 'CASH' AND o.payment_status = 'CASH_RECEIVED')
           )
         ORDER BY j.created_at ASC, j.id ASC
         LIMIT 1`,
      )
      .get() as
      | {
          job_id: number;
          order_id: number;
          order_code: string;
          assigned_printer: string;
          printer_role: string;
          service_type: string;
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
       SET print_status = 'PRINTING',
           canonical_print_status = 'PRINTING',
           updated_at = datetime('now')
       WHERE id = ?`,
    ).run(row.order_id);

    logAudit('AGENT', safeAgentId, 'JOB_CLAIMED', row.order_id, {
      job_id: row.job_id,
      assigned_printer: row.assigned_printer,
      printer_role: row.printer_role,
    });
    return row;
  });

  return claimTx.immediate();
}

/**
 * Sync Print Agent execution status back into print_jobs, print_orders, and accounting.
 * Never overwrites a terminal COMPLETED or CANCELLED job.
 */
export function recordAgentPrintJobStatus(params: {
  jobId: number;
  orderId: number;
  status: string;
  spoolerJobId: string | null;
  message: string;
  agentId: string;
}): { ok: true; ignored_terminal?: boolean } {
  const status = String(params.status || '').toUpperCase();
  if (!['DISPATCHED', 'PRINTING', 'SPOOLER_SUBMITTED', 'COMPLETED', 'FAILED'].includes(status)) {
    throw new PaymentApprovalError('INVALID_AGENT_STATUS_PAYLOAD', 400);
  }
  const orderPrintStatus = status === 'DISPATCHED' ? 'PRINTING' : status;
  const canonicalPrintStatus: CanonicalPrintStatus = mapCanonicalPrintStatus(status);
  const safeAgentId = String(params.agentId || 'counter-win10-1').slice(0, 80);
  const safeMessage = String(params.message || '').slice(0, 500);

  let ignoredTerminal = false;
  const tx = db.transaction(() => {
    const existingJob = db
      .prepare('SELECT job_status FROM print_jobs WHERE id = ? AND order_id = ?')
      .get(params.jobId, params.orderId) as { job_status: string } | undefined;
    if (existingJob && ['COMPLETED', 'CANCELLED'].includes(existingJob.job_status)) {
      ignoredTerminal = true;
      return;
    }

    db.prepare(
      `UPDATE print_jobs
       SET job_status = ?, spooler_job_id = ?, spooler_message = ?, updated_at = datetime('now')
       WHERE id = ? AND order_id = ?`,
    ).run(status, params.spoolerJobId, safeMessage, params.jobId, params.orderId);

    db.prepare(
      `UPDATE print_orders
       SET print_status = ?,
           canonical_print_status = ?,
           print_error_message = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    ).run(orderPrintStatus, canonicalPrintStatus, status === 'FAILED' ? safeMessage : null, params.orderId);

    logAudit('AGENT', safeAgentId, `PRINT_${status}`, params.orderId, {
      job_id: params.jobId,
      spooler_job_id: params.spoolerJobId,
      message: safeMessage,
      canonical_print_status: canonicalPrintStatus,
    });

    recordOrderAccounting(params.orderId, {
      printStatus: status,
      verificationLevel: status === 'COMPLETED' || status === 'SPOOLER_SUBMITTED' ? 'SPOOLED' : 'SUBMITTED',
    });
  });

  tx.immediate();
  return ignoredTerminal ? { ok: true, ignored_terminal: true } : { ok: true };
}
