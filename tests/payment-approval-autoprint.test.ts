import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface TestResult {
  name: string;
  passed: boolean;
  error?: string;
}

const MINIMAL_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>endobj\ntrailer<< /Root 1 0 R >>\n%%EOF\n',
  'utf8',
);

async function runTests() {
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aviraj-payappr-data-'));
  const tempStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aviraj-payappr-store-'));
  process.env.AVIRAJ_DATA_DIR = tempDataDir;
  process.env.AVIRAJ_STORAGE_DIR = tempStorageDir;

  const results: TestResult[] = [];
  const test = async (name: string, fn: () => void | Promise<void>) => {
    try {
      await fn();
      results.push({ name, passed: true });
      console.log(`PASS  ${name}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ name, passed: false, error: msg });
      console.error(`FAIL  ${name}\n      ${msg}`);
    }
  };

  try {
    const dbMod = await import('../server/db.ts');
    const secMod = await import('../server/security.ts');
    const paMod = await import('../server/paymentApproval.ts');

    const { db, getSettings } = dbMod;
    const {
      PRINT_DOCS_DIR,
      writePrivateFile,
      issueAdminSessionToken,
      verifyAdminSessionToken,
    } = secMod;
    const {
      confirmOrderPaymentAndEnqueuePrint,
      claimNextApprovedPrintJob,
      recordAgentPrintJobStatus,
      PaymentApprovalError,
      isPrintAgentOnline,
    } = paMod;

    let orderSeq = 0;
    const createTestOrder = (opts: {
      paymentMode: 'UPI_QR' | 'CASH';
      paymentStatus?: string;
      serviceType?: 'A4_DOCUMENT' | 'PVC_CARD';
      sheets?: number;
      copies?: number;
    }) => {
      orderSeq += 1;
      const orderCode = `AVJ-TEST-${String(orderSeq).padStart(4, '0')}`;
      const relpath = `${orderCode}/master_print.pdf`;
      writePrivateFile(PRINT_DOCS_DIR, relpath, MINIMAL_PDF);
      const sheets = opts.sheets ?? 2;
      const copies = opts.copies ?? 1;
      const ratePaise = 1000;
      const totalPaise = sheets * copies * ratePaise;
      const serviceType = opts.serviceType ?? 'A4_DOCUMENT';
      const printerRole = serviceType === 'PVC_CARD' ? 'EPSON_L8050' : 'BROTHER_A4';
      const defaultPayStatus =
        opts.paymentMode === 'CASH' ? 'CASH_PENDING' : 'ADMIN_VERIFICATION_PENDING';
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();

      const info = db
        .prepare(
          `INSERT INTO print_orders (
            order_code, customer_name, customer_mobile, customer_token_hash,
            total_a4_sheets, copies, rate_per_sheet_paise, total_amount_paise,
            print_mode, service_type, printer_role, merged_print_pdf_relpath,
            payment_mode, payment_status, canonical_payment_status,
            print_status, canonical_print_status, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SIMPLEX', ?, ?, ?, ?, ?, 'PENDING', 'AWAITING_PAYMENT', 'WAITING_FOR_PAYMENT', ?)`,
        )
        .run(
          orderCode,
          `Customer ${orderSeq}`,
          '9999999999',
          `hash-${orderCode}`,
          sheets,
          copies,
          ratePaise,
          totalPaise,
          serviceType,
          printerRole,
          relpath,
          opts.paymentMode,
          opts.paymentStatus ?? defaultPayStatus,
          expiresAt,
        );
      return Number(info.lastInsertRowid);
    };

    const countPrintJobs = (orderId: number) => {
      const row = db
        .prepare('SELECT COUNT(*) AS c FROM print_jobs WHERE order_id = ?')
        .get(orderId) as { c: number };
      return row.c;
    };

    const getOrder = (orderId: number) =>
      db.prepare('SELECT * FROM print_orders WHERE id = ?').get(orderId) as Record<string, unknown>;

    // Configure deterministic printer names matching production setup
    db.prepare(
      `UPDATE counter_settings
       SET selected_printer_name = 'Brother DCP-B7640DWB',
           pvc_printer_name = 'EPSON L8050 Series'
       WHERE id = 1`,
    ).run();

    let upiOrderId = 0;
    let cashOrderId = 0;
    let pvcOrderId = 0;
    let upiJobId = 0;

    await test('1. Customer submits UPI order -> stays PENDING / WAITING_FOR_PAYMENT with no print job', () => {
      upiOrderId = createTestOrder({ paymentMode: 'UPI_QR', paymentStatus: 'ADMIN_VERIFICATION_PENDING' });
      const o = getOrder(upiOrderId);
      assert.equal(o.canonical_payment_status, 'PENDING');
      assert.equal(o.canonical_print_status, 'WAITING_FOR_PAYMENT');
      assert.equal(countPrintJobs(upiOrderId), 0);
      assert.equal(claimNextApprovedPrintJob('agent-1'), null);
    });

    await test('2. Customer submits Cash order -> stays PENDING / WAITING_FOR_PAYMENT with no print job', () => {
      cashOrderId = createTestOrder({ paymentMode: 'CASH', paymentStatus: 'CASH_PENDING' });
      const o = getOrder(cashOrderId);
      assert.equal(o.canonical_payment_status, 'PENDING');
      assert.equal(o.canonical_print_status, 'WAITING_FOR_PAYMENT');
      assert.equal(countPrintJobs(cashOrderId), 0);
      assert.equal(claimNextApprovedPrintJob('agent-1'), null);
    });

    await test('3. Admin confirms UPI payment -> PAID / QUEUED, exactly 1 print job, audit & accounting recorded', () => {
      // Missing explicit confirmation flag must be rejected
      assert.throws(
        () =>
          confirmOrderPaymentAndEnqueuePrint({
            orderId: upiOrderId,
            actorId: 'admin-1',
            actorName: 'AVIRAJ Admin',
            actorRole: 'ADMIN',
            upiVerified: false,
          }),
        (err: unknown) =>
          err instanceof PaymentApprovalError && err.code === 'UPI_VERIFICATION_CONFIRMATION_REQUIRED',
      );
      assert.equal(countPrintJobs(upiOrderId), 0);

      const res = confirmOrderPaymentAndEnqueuePrint({
        orderId: upiOrderId,
        actorId: 'admin-1',
        actorName: 'AVIRAJ Admin',
        actorRole: 'ADMIN',
        upiVerified: true,
        idempotencyKey: `idem-upi-${upiOrderId}`,
      });
      upiJobId = res.print_job_id;
      assert.equal(res.ok, true);
      assert.equal(res.payment_status, 'PAID');
      assert.equal(res.print_status, 'QUEUED');
      assert.equal(res.duplicate_blocked, false);
      assert.equal(res.printer_role, 'BROTHER_A4');
      assert.equal(res.assigned_printer, 'Brother DCP-B7640DWB');
      assert.equal(countPrintJobs(upiOrderId), 1);

      const acct = db
        .prepare('SELECT payment_verification_status FROM accounting_entries WHERE dedupe_key = ?')
        .get(`ORDER:${upiOrderId}`) as { payment_verification_status: string } | undefined;
      assert.equal(acct?.payment_verification_status, 'UPI_VERIFIED');

      const audit = db
        .prepare('SELECT COUNT(*) AS c FROM counter_audit_logs WHERE order_id = ? AND action = ?')
        .get(upiOrderId, 'VERIFY_PAYMENT_AND_PRINT') as { c: number };
      assert.equal(audit.c, 1);
    });

    await test('4. Admin confirms Cash payment -> requires cashConfirmed=true, creates exactly 1 print job', () => {
      assert.throws(
        () =>
          confirmOrderPaymentAndEnqueuePrint({
            orderId: cashOrderId,
            actorId: 'admin-1',
            actorName: 'AVIRAJ Admin',
            actorRole: 'SUPER_ADMIN',
            cashConfirmed: false,
          }),
        (err: unknown) => err instanceof PaymentApprovalError && err.code === 'CASH_CONFIRMATION_REQUIRED',
      );
      assert.equal(countPrintJobs(cashOrderId), 0);

      const res = confirmOrderPaymentAndEnqueuePrint({
        orderId: cashOrderId,
        actorId: 'super-1',
        actorName: 'Owner',
        actorRole: 'SUPER_ADMIN',
        cashConfirmed: true,
        idempotencyKey: `idem-cash-${cashOrderId}`,
      });
      assert.equal(res.payment_status, 'PAID');
      assert.equal(res.print_status, 'QUEUED');
      assert.equal(res.verified_by_role, 'SUPER_ADMIN');
      assert.equal(countPrintJobs(cashOrderId), 1);

      const acct = db
        .prepare('SELECT payment_verification_status FROM accounting_entries WHERE dedupe_key = ?')
        .get(`ORDER:${cashOrderId}`) as { payment_verification_status: string } | undefined;
      assert.equal(acct?.payment_verification_status, 'CASH_CONFIRMED');
    });

    await test('5. Customer role cannot approve payment -> 403 error, 0 print jobs, audit recorded', () => {
      const custOrderId = createTestOrder({ paymentMode: 'UPI_QR' });
      const custToken = issueAdminSessionToken('Mallory Customer', 'CUSTOMER');
      assert.equal(verifyAdminSessionToken(custToken).role, 'CUSTOMER');

      assert.throws(
        () =>
          confirmOrderPaymentAndEnqueuePrint({
            orderId: custOrderId,
            actorId: 'cust-1',
            actorName: 'Mallory Customer',
            actorRole: verifyAdminSessionToken(custToken).role,
            upiVerified: true,
          }),
        (err: unknown) =>
          err instanceof PaymentApprovalError &&
          err.statusCode === 403 &&
          err.code === 'PAYMENT_APPROVAL_ADMIN_ONLY',
      );
      assert.equal(countPrintJobs(custOrderId), 0);
      const denied = db
        .prepare('SELECT COUNT(*) AS c FROM counter_audit_logs WHERE order_id = ? AND action = ?')
        .get(custOrderId, 'PAYMENT_APPROVAL_DENIED') as { c: number };
      assert.equal(denied.c, 1);
    });

    await test('6. CSC Operator role cannot approve payment (and token is never coerced to ADMIN)', () => {
      const opOrderId = createTestOrder({ paymentMode: 'CASH' });
      const opToken = issueAdminSessionToken('Operator One', 'CSC_OPERATOR');
      const verified = verifyAdminSessionToken(opToken);
      assert.equal(verified.role, 'CSC_OPERATOR');

      assert.throws(
        () =>
          confirmOrderPaymentAndEnqueuePrint({
            orderId: opOrderId,
            actorId: 'op-1',
            actorName: 'Operator One',
            actorRole: verified.role,
            cashConfirmed: true,
          }),
        (err: unknown) => err instanceof PaymentApprovalError && err.statusCode === 403,
      );
      assert.equal(countPrintJobs(opOrderId), 0);
    });

    await test('7. Duplicate Admin click on already approved order creates NO duplicate print job', () => {
      const dup = confirmOrderPaymentAndEnqueuePrint({
        orderId: upiOrderId,
        actorId: 'admin-1',
        actorName: 'AVIRAJ Admin',
        actorRole: 'ADMIN',
        upiVerified: true,
      });
      assert.equal(dup.duplicate_blocked, true);
      assert.equal(dup.already_paid, true);
      assert.equal(dup.print_job_id, upiJobId);
      assert.equal(countPrintJobs(upiOrderId), 1);

      const blockedLog = db
        .prepare('SELECT COUNT(*) AS c FROM counter_audit_logs WHERE order_id = ? AND action = ?')
        .get(upiOrderId, 'DUPLICATE_APPROVAL_BLOCKED') as { c: number };
      assert.ok(blockedLog.c >= 1);
    });

    await test('8. Repeated API request with identical idempotency_key creates NO duplicate print job', () => {
      const dup = confirmOrderPaymentAndEnqueuePrint({
        orderId: cashOrderId,
        actorId: 'admin-1',
        actorName: 'AVIRAJ Admin',
        actorRole: 'ADMIN',
        cashConfirmed: true,
        idempotencyKey: `idem-cash-${cashOrderId}`,
      });
      assert.equal(dup.duplicate_blocked, true);
      assert.equal(countPrintJobs(cashOrderId), 1);
    });

    await test('9. Agent offline -> approved job remains safely QUEUED with PAID status', () => {
      // No heartbeat recorded -> agent is offline
      assert.equal(isPrintAgentOnline(), false);
      const offlineOrderId = createTestOrder({ paymentMode: 'UPI_QR' });
      const res = confirmOrderPaymentAndEnqueuePrint({
        orderId: offlineOrderId,
        actorId: 'admin-1',
        actorName: 'AVIRAJ Admin',
        actorRole: 'ADMIN',
        upiVerified: true,
      });
      assert.equal(res.agent_online, false);
      assert.equal(res.payment_status, 'PAID');
      assert.equal(res.print_status, 'QUEUED');
      assert.equal(getOrder(offlineOrderId).canonical_print_status, 'QUEUED');
    });

    await test('10. Agent reconnects -> claims queued approved job atomically and completes to PRINTED', () => {
      db.prepare(
        `INSERT OR REPLACE INTO agent_heartbeats (agent_id, printer_name, printer_online, printer_status_text, last_seen_at)
         VALUES ('agent-win10', 'Brother DCP-B7640DWB', 1, 'Ready', ?)`,
      ).run(new Date().toISOString());
      assert.equal(isPrintAgentOnline(), true);

      const claimed = claimNextApprovedPrintJob('agent-win10');
      assert.ok(claimed !== null);
      assert.equal(claimed.order_id, upiOrderId);
      assert.equal(getOrder(upiOrderId).canonical_print_status, 'PRINTING');

      const completed = recordAgentPrintJobStatus({
        jobId: claimed.job_id,
        orderId: claimed.order_id,
        status: 'COMPLETED',
        spoolerJobId: 'SP-1001',
        message: 'Printed cleanly',
        agentId: 'agent-win10',
      });
      assert.equal(completed.ok, true);
      assert.equal(getOrder(upiOrderId).canonical_print_status, 'PRINTED');

      // Terminal COMPLETED job must not be overwritten by late FAILED callback
      const late = recordAgentPrintJobStatus({
        jobId: claimed.job_id,
        orderId: claimed.order_id,
        status: 'FAILED',
        spoolerJobId: 'SP-1001',
        message: 'Late error',
        agentId: 'agent-win10',
      });
      assert.equal(late.ignored_terminal, true);
      assert.equal(getOrder(upiOrderId).canonical_print_status, 'PRINTED');
    });

    await test('11. Failed print preserves FAILED status (never silently marked PRINTED)', () => {
      const claimedCash = claimNextApprovedPrintJob('agent-win10');
      assert.ok(claimedCash !== null);
      assert.equal(claimedCash.order_id, cashOrderId);

      recordAgentPrintJobStatus({
        jobId: claimedCash.job_id,
        orderId: claimedCash.order_id,
        status: 'FAILED',
        spoolerJobId: null,
        message: 'Paper jam detected',
        agentId: 'agent-win10',
      });
      const o = getOrder(cashOrderId);
      assert.equal(o.print_status, 'FAILED');
      assert.equal(o.canonical_print_status, 'FAILED');
      assert.equal(o.print_error_message, 'Paper jam detected');
    });

    await test('12. PVC card orders route to EPSON_L8050 and A4 orders route to BROTHER_A4', () => {
      const settings = getSettings();
      assert.equal(settings.selected_printer_name, 'Brother DCP-B7640DWB');
      assert.equal(settings.pvc_printer_name, 'EPSON L8050 Series');

      pvcOrderId = createTestOrder({ paymentMode: 'UPI_QR', serviceType: 'PVC_CARD', sheets: 1 });
      const res = confirmOrderPaymentAndEnqueuePrint({
        orderId: pvcOrderId,
        actorId: 'admin-1',
        actorName: 'AVIRAJ Admin',
        actorRole: 'ADMIN',
        upiVerified: true,
      });
      assert.equal(res.service_type, 'PVC_CARD');
      assert.equal(res.printer_role, 'EPSON_L8050');
      assert.equal(res.assigned_printer, 'EPSON L8050 Series');

      const jobRow = db
        .prepare('SELECT printer_role, assigned_printer FROM print_jobs WHERE order_id = ?')
        .get(pvcOrderId) as { printer_role: string; assigned_printer: string };
      assert.equal(jobRow.printer_role, 'EPSON_L8050');
      assert.equal(jobRow.assigned_printer, 'EPSON L8050 Series');

      // Verify existing PVC manual two-pass table still intact and untouched
      const pvcTable = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='pvc_print_jobs'")
        .get();
      assert.ok(pvcTable, 'Existing pvc_print_jobs table must remain intact');
    });

    db.close();
  } finally {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
    fs.rmSync(tempStorageDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.length - passed;
  console.log(`\nSummary: ${passed}/${results.length} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
