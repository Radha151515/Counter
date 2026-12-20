import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';

interface TestResult {
  name: string;
  passed: boolean;
  error?: string;
}

async function runTests() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aviraj-acct-audit-'));
  process.env.AVIRAJ_DATA_DIR = tempDir;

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
    const acctMod = await import('../server/accounting.ts');
    const libMod = await import('../server/library.ts');
    const monMod = await import('../server/universalMonitor.ts');

    const { db } = dbMod;
    const {
      parseStrictPaymentMode,
      recordPvcJobAccounting,
      reconcilePvcSessionGroup,
      recordOrderAccounting,
      backfillExistingAccounting,
      createManualPhotocopyEntry,
      createManualServiceEntry,
      verifyAccountingEntryPayment,
      queryAccountingOverview,
      toIstDateString,
    } = acctMod;
    const {
      createLibraryDocument,
      dispatchLibraryDocumentPrint,
      syncLibraryPrintLinkStatus,
      getLibraryStorageStats,
    } = libMod;
    const { ingestUniversalSpoolerJobs, updateUniversalSpoolerJob } = monMod;

    const today = toIstDateString(new Date());

    const insertPvcJob = (overrides: Record<string, unknown> = {}) => {
      const code = `PVC-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      const info = db
        .prepare(
          `INSERT INTO pvc_print_jobs (
            job_code, idempotency_key, session_group_id, doc_type, side,
            printer_preset, assigned_printer, card_width_mm, card_height_mm,
            orientation, print_quality, dpi, scale_percent,
            ephemeral_pdf_relpath, spooler_status, physical_confirmed, created_by_admin
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          overrides.job_code ?? code,
          overrides.idempotency_key ?? `idem-${code}`,
          overrides.session_group_id ?? `SES-${code}`,
          overrides.doc_type ?? 'AADHAAR',
          overrides.side ?? 'FRONT',
          overrides.printer_preset ?? 'EPSON_L8050_PVC_TRAY',
          overrides.assigned_printer ?? 'Epson EcoTank L8050',
          overrides.card_width_mm ?? 86,
          overrides.card_height_mm ?? 54,
          overrides.orientation ?? 'LANDSCAPE',
          overrides.print_quality ?? 'BEST_PHOTO',
          overrides.dpi ?? 300,
          overrides.scale_percent ?? 100,
          overrides.ephemeral_pdf_relpath ?? 'test/fake.pdf',
          overrides.spooler_status ?? 'QUEUED',
          overrides.physical_confirmed ?? 0,
          overrides.created_by_admin ?? 'Test Admin',
        );
      return Number(info.lastInsertRowid);
    };

    const insertOrder = (overrides: Record<string, unknown> = {}) => {
      const code = `ORD-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      const info = db
        .prepare(
          `INSERT INTO print_orders (
            order_code, customer_name, customer_token_hash, total_a4_sheets, copies,
            rate_per_sheet_paise, total_amount_paise, print_mode, merged_print_pdf_relpath,
            payment_mode, payment_status, expires_at, print_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          overrides.order_code ?? code,
          overrides.customer_name ?? 'Customer A',
          overrides.customer_token_hash ?? `tok-${code}`,
          overrides.total_a4_sheets ?? 3,
          overrides.copies ?? 1,
          overrides.rate_per_sheet_paise ?? 1000,
          overrides.total_amount_paise ?? 3000,
          overrides.print_mode ?? 'SIMPLEX',
          overrides.merged_print_pdf_relpath ?? 'test/order.pdf',
          overrides.payment_mode ?? 'UPI_QR',
          overrides.payment_status ?? 'SCREENSHOT_SUBMITTED',
          overrides.expires_at ?? new Date(Date.now() + 3600_000).toISOString(),
          overrides.print_status ?? 'PRINT_QUEUED',
        );
      return Number(info.lastInsertRowid);
    };

    const resetTables = () => {
      db.exec(`
        DELETE FROM important_document_print_links;
        DELETE FROM important_document_versions;
        DELETE FROM important_documents;
        DELETE FROM accounting_entries;
        DELETE FROM universal_spooler_jobs;
        DELETE FROM pvc_print_jobs;
        DELETE FROM direct_print_jobs;
        DELETE FROM print_jobs;
        DELETE FROM print_orders;
      `);
    };

    // 1. Strict payment mode validation
    await test('parseStrictPaymentMode rejects missing, empty, or invalid payment modes', () => {
      assert.throws(() => parseStrictPaymentMode(undefined), /payment_mode/i);
      assert.throws(() => parseStrictPaymentMode(null), /payment_mode/i);
      assert.throws(() => parseStrictPaymentMode(''), /payment_mode/i);
      assert.throws(() => parseStrictPaymentMode('   '), /payment_mode/i);
      assert.throws(() => parseStrictPaymentMode('CARD'), /payment_mode/i);
      assert.throws(() => parseStrictPaymentMode('FREE'), /payment_mode/i);
      assert.throws(() => parseStrictPaymentMode('UPI'), /payment_mode/i);
      assert.throws(() => parseStrictPaymentMode('INTERNAL_TEST'), /payment_mode/i);
      assert.equal(parseStrictPaymentMode('INTERNAL_TEST', { allowInternalTest: true }), 'INTERNAL_TEST');
      assert.equal(parseStrictPaymentMode('cash'), 'CASH');
      assert.equal(parseStrictPaymentMode('UPI_QR'), 'UPI_QR');
      assert.equal(parseStrictPaymentMode('unpaid'), 'UNPAID');
    });

    // 2. Full PVC status lifecycle
    await test('PVC lifecycle: QUEUED -> DISPATCHED -> PRINTING -> SPOOLER_SUBMITTED -> SPOOLER_DELIVERED -> COMPLETED (physical confirm)', () => {
      resetTables();
      const jobId = insertPvcJob({ spooler_status: 'QUEUED', physical_confirmed: 0 });
      recordPvcJobAccounting(jobId, { paymentMode: 'CASH', cashConfirmed: true, actorAdmin: 'Admin' });

      const checkSummary = () => queryAccountingOverview({ preset: 'TODAY' }).summary;

      for (const status of ['QUEUED', 'DISPATCHED', 'PRINTING', 'SPOOLER_SUBMITTED', 'SPOOLER_DELIVERED']) {
        db.prepare('UPDATE pvc_print_jobs SET spooler_status = ?, physical_confirmed = 0 WHERE id = ?').run(status, jobId);
        recordPvcJobAccounting(jobId, { actorAdmin: 'Admin' });
        const s = checkSummary();
        assert.equal(s.total_pending_jobs, 1, `status=${status} should be pending`);
        assert.equal(s.successful_print_jobs, 0, `status=${status} must NOT be counted as successful`);
        assert.equal(s.total_pvc_cards, 0, `status=${status} must NOT count PVC card before physical confirm`);
        assert.equal(s.total_revenue_paise, 0, `status=${status} must NOT count completed revenue`);
        assert.equal(s.pending_physical_confirmation_jobs, 1, `status=${status} must count pending physical confirm`);
        assert.equal(s.verified_cash_collection_paise, 0, `status=${status} cash must not be in completed verified cash`);
        assert.equal(s.advance_verified_payment_paise, 5000, `status=${status} advance cash should be tracked separately`);
      }

      // Now physically confirm
      db.prepare("UPDATE pvc_print_jobs SET spooler_status = ?, physical_confirmed = 1, physical_confirmed_at = datetime('now'), physical_confirmed_by = 'Admin' WHERE id = ?").run('SPOOLER_DELIVERED', jobId);
      recordPvcJobAccounting(jobId, { verificationLevel: 'CONFIRMED_MANUAL', actorAdmin: 'Admin' });

      const done = checkSummary();
      assert.equal(done.total_pending_jobs, 0);
      assert.equal(done.successful_print_jobs, 1);
      assert.equal(done.total_pvc_cards, 1);
      assert.equal(done.total_revenue_paise, 5000);
      assert.equal(done.verified_cash_collection_paise, 5000);
      assert.equal(done.pending_physical_confirmation_jobs, 0);

      // Out-of-order delayed spooler event MUST NOT regress COMPLETED back to PRINTING
      db.prepare('UPDATE pvc_print_jobs SET spooler_status = ? WHERE id = ?').run('PRINTING', jobId);
      recordPvcJobAccounting(jobId, { actorAdmin: 'Agent' });
      const afterLate = checkSummary();
      assert.equal(afterLate.successful_print_jobs, 1);
      assert.equal(afterLate.total_pvc_cards, 1);
    });

    // 3. PVC FAILED and CANCELLED jobs excluded from revenue & totals
    await test('PVC FAILED and CANCELLED jobs are excluded from revenue, PVC count, and successful totals', () => {
      resetTables();
      const failedId = insertPvcJob({ spooler_status: 'FAILED' });
      const cancelledId = insertPvcJob({ spooler_status: 'CANCELLED' });
      recordPvcJobAccounting(failedId, { paymentMode: 'CASH', cashConfirmed: true, actorAdmin: 'Admin' });
      recordPvcJobAccounting(cancelledId, { paymentMode: 'UPI_QR', upiVerified: true, actorAdmin: 'Admin' });

      const s = queryAccountingOverview({ preset: 'TODAY' }).summary;
      assert.equal(s.total_failed_print_jobs, 1);
      assert.equal(s.total_cancelled_print_jobs, 1);
      assert.equal(s.successful_print_jobs, 0);
      assert.equal(s.total_pvc_cards, 0);
      assert.equal(s.total_revenue_paise, 0);
      assert.equal(s.verified_cash_collection_paise, 0);
      assert.equal(s.verified_upi_collection_paise, 0);
    });

    // 4. PVC FRONT + BACK session deduplication + FRONT fail -> BACK promotion
    await test('PVC FRONT + BACK session counts 1 physical card & 1 fee, and promotes BACK if FRONT fails', () => {
      resetTables();
      const groupId = 'SES-DUP-CHECK-001';
      const frontId = insertPvcJob({ side: 'FRONT', session_group_id: groupId, spooler_status: 'SPOOLER_DELIVERED', physical_confirmed: 1 });
      const backId = insertPvcJob({ side: 'BACK', session_group_id: groupId, spooler_status: 'SPOOLER_DELIVERED', physical_confirmed: 1 });

      recordPvcJobAccounting(frontId, { paymentMode: 'UPI_QR', upiVerified: true, actorAdmin: 'Admin' });
      recordPvcJobAccounting(backId, { paymentMode: 'UPI_QR', upiVerified: true, actorAdmin: 'Admin' });
      reconcilePvcSessionGroup(groupId);

      let s = queryAccountingOverview({ preset: 'TODAY' }).summary;
      assert.equal(s.total_pvc_cards, 1, 'FRONT+BACK session must count exactly 1 PVC card');
      assert.equal(s.total_revenue_paise, 5000, 'FRONT+BACK session must bill 1 card fee');

      // Now simulate FRONT failing while BACK succeeded
      db.prepare("UPDATE pvc_print_jobs SET spooler_status = 'FAILED', physical_confirmed = 0 WHERE id = ?").run(frontId);
      db.prepare("UPDATE accounting_entries SET print_status = 'FAILED', physical_confirmed = 0, verification_level = 'SUBMITTED' WHERE dedupe_key = ?").run(`PVC_JOB:${frontId}`);
      reconcilePvcSessionGroup(groupId);

      s = queryAccountingOverview({ preset: 'TODAY' }).summary;
      assert.equal(s.total_pvc_cards, 1, 'BACK must be promoted to carry the 1 PVC card when FRONT fails');
      assert.equal(s.total_revenue_paise, 5000, 'BACK must be promoted to carry the 1 card fee when FRONT fails');
      assert.equal(s.total_failed_print_jobs, 1, 'Failed FRONT remains visible in failed count');
    });

    // 5. Cash confirmation vs unconfirmed Cash
    await test('CASH is only collected when explicitly confirmed (CASH_CONFIRMED)', () => {
      resetTables();
      const { entry: unconf } = createManualPhotocopyEntry({
        mode: 'SINGLE',
        originalsPages: 5,
        setsCopies: 1,
        ratePerPagePaise: 200,
        paymentMode: 'CASH',
        cashConfirmed: false,
        idempotencyKey: 'cash-unconf-1',
        adminName: 'Admin',
      });
      assert.equal(unconf.payment_verification_status, 'PENDING_VERIFICATION');

      let s = queryAccountingOverview({ preset: 'TODAY' }).summary;
      assert.equal(s.verified_cash_collection_paise, 0);
      assert.equal(s.pending_payment_verification_paise, 1000);
      assert.equal(s.pending_payment_verification_count, 1);

      verifyAccountingEntryPayment({
        entryId: unconf.id,
        paymentMode: 'CASH',
        cashConfirmed: true,
        referenceNote: 'Cash placed in drawer',
        adminName: 'Admin',
      });

      s = queryAccountingOverview({ preset: 'TODAY' }).summary;
      assert.equal(s.verified_cash_collection_paise, 1000);
      assert.equal(s.pending_payment_verification_paise, 0);
      assert.equal(s.pending_payment_verification_count, 0);
    });

    // 6. UPI verification vs unverified UPI (screenshot alone never verifies)
    await test('UPI_QR is only collected after explicit bank credit verification (UPI_VERIFIED)', () => {
      resetTables();
      const { entry: unver } = createManualServiceEntry({
        serviceType: 'OTHER_PHOTO',
        printerRole: 'EPSON_L8050',
        colorMode: 'COLOR',
        duplexMode: 'SIMPLEX',
        paperSize: '4x6',
        pagesPerCopy: 1,
        copies: 1,
        ratePaise: 3000,
        paymentMode: 'UPI_QR',
        upiVerified: false,
        idempotencyKey: 'upi-unver-1',
        adminName: 'Admin',
      });
      assert.equal(unver.payment_verification_status, 'PENDING_VERIFICATION');

      let s = queryAccountingOverview({ preset: 'TODAY' }).summary;
      assert.equal(s.verified_upi_collection_paise, 0);
      assert.equal(s.pending_payment_verification_paise, 3000);

      verifyAccountingEntryPayment({
        entryId: unver.id,
        paymentMode: 'UPI_QR',
        upiVerified: true,
        referenceNote: 'UTR 998877665544 verified in bank app',
        adminName: 'Admin',
      });

      s = queryAccountingOverview({ preset: 'TODAY' }).summary;
      assert.equal(s.verified_upi_collection_paise, 3000);
      assert.equal(s.pending_payment_verification_paise, 0);
    });

    // 7. UNPAID stays outstanding
    await test('UNPAID entries remain outstanding and never enter Cash or UPI totals', () => {
      resetTables();
      const { entry } = createManualPhotocopyEntry({
        mode: 'DOUBLE',
        originalsPages: 4,
        setsCopies: 2,
        ratePerPagePaise: 300,
        paymentMode: 'UNPAID',
        idempotencyKey: 'unpaid-1',
        adminName: 'Admin',
      });
      assert.equal(entry.payment_verification_status, 'UNPAID');
      assert.equal(entry.actual_sheets_used, 4);

      const s = queryAccountingOverview({ preset: 'TODAY' }).summary;
      assert.equal(s.unpaid_paise, 2400);
      assert.equal(s.verified_cash_collection_paise, 0);
      assert.equal(s.verified_upi_collection_paise, 0);
    });

    // 8. Duplicate idempotency key prevention
    await test('Duplicate idempotency_key prevents duplicate ledger rows', () => {
      resetTables();
      const first = createManualPhotocopyEntry({
        mode: 'SINGLE',
        originalsPages: 2,
        setsCopies: 1,
        ratePerPagePaise: 200,
        paymentMode: 'UNPAID',
        idempotencyKey: 'dup-key-xyz',
        adminName: 'Admin',
      });
      const second = createManualPhotocopyEntry({
        mode: 'SINGLE',
        originalsPages: 2,
        setsCopies: 1,
        ratePerPagePaise: 200,
        paymentMode: 'UNPAID',
        idempotencyKey: 'dup-key-xyz',
        adminName: 'Admin',
      });
      assert.equal(first.duplicate, false);
      assert.equal(second.duplicate, true);
      assert.equal(first.entry.id, second.entry.id);
      const count = (db.prepare('SELECT COUNT(*) as c FROM accounting_entries').get() as { c: number }).c;
      assert.equal(count, 1);
    });

    // 9. Backfill safety & idempotency
    await test('backfillExistingAccounting is idempotent, flags legacy rows as LEGACY_REVIEW, never converts pending/unpaid', () => {
      resetTables();
      insertOrder({
        order_code: 'ORD-LEGACY-PEND',
        total_amount_paise: 3000,
        payment_mode: 'UPI_QR',
        payment_status: 'SCREENSHOT_SUBMITTED',
        print_status: 'AWAITING_PAYMENT',
      });

      // Insert a legacy accounting entry in LEGACY_REVIEW with payment_mode = CASH
      db.prepare(
        `INSERT INTO accounting_entries (
          entry_code, dedupe_key, source_type, service_type, printer_role, printer_name,
          color_mode, duplex_mode, paper_size, copies, pages_per_copy, total_printed_pages, actual_sheets_used,
          rate_paise, amount_paise, payment_mode, payment_verification_status, physical_confirmed,
          needs_admin_review, print_status, verification_level, created_by_admin, entry_date
        ) VALUES (?, ?, 'MANUAL_ENTRY', 'OTHER_PHOTO', 'EPSON_L8050', 'Epson L8050',
          'COLOR', 'SIMPLEX', '4x6', 1, 1, 1, 1, 3000, 3000, 'CASH', 'LEGACY_REVIEW', 1, 1, 'COMPLETED', 'CONFIRMED_MANUAL', 'OldAdmin', ?)`,
      ).run('LEG-001', 'LEGACY:001', today);

      const legacyPvcId = insertPvcJob({ spooler_status: 'SPOOLER_SUBMITTED', physical_confirmed: 0 });

      backfillExistingAccounting();
      backfillExistingAccounting();

      const pvcEntry = db.prepare('SELECT * FROM accounting_entries WHERE dedupe_key = ?').get(`PVC_JOB:${legacyPvcId}`) as {
        print_status: string;
        payment_verification_status: string;
        needs_admin_review: number;
      };
      assert.ok(pvcEntry, 'Backfill must create entry for missing PVC job');
      assert.equal(pvcEntry.print_status, 'SPOOLER_SUBMITTED', 'Pending PVC job must stay pending');
      assert.equal(pvcEntry.payment_verification_status, 'UNPAID', 'Backfill must keep missing PVC job payment as UNPAID (never auto-mark paid)');
      const legacyRow = db.prepare('SELECT payment_verification_status, needs_admin_review FROM accounting_entries WHERE dedupe_key = ?').get('LEGACY:001') as {
        payment_verification_status: string;
        needs_admin_review: number;
      };
      assert.equal(legacyRow.payment_verification_status, 'LEGACY_REVIEW', 'Pre-existing legacy entry must remain flagged LEGACY_REVIEW');
      assert.equal(legacyRow.needs_admin_review, 1);

      const s = queryAccountingOverview({ preset: 'TODAY' }).summary;
      assert.equal(s.verified_cash_collection_paise, 0, 'Legacy CASH must NOT inflate Verified Cash');
      assert.equal(s.legacy_review_count >= 1, true);
      assert.equal(s.pending_payment_verification_count >= 1, true, 'Pending screenshot order must appear in pending verification');
      assert.equal(s.pending_payment_verification_paise >= 3000, true);

      const pvcCount = (db.prepare('SELECT COUNT(*) as c FROM accounting_entries WHERE dedupe_key = ?').get(`PVC_JOB:${legacyPvcId}`) as { c: number }).c;
      assert.equal(pvcCount, 1);
    });

    // 10. Important Document Library accounting
    await test('Important Document Library increments total_prints only on COMPLETED, never on QUEUED or FAILED', async () => {
      resetTables();
      const pdfDoc = await PDFDocument.create();
      pdfDoc.addPage([595, 842]);
      const pdfBytes = Buffer.from(await pdfDoc.save());

      const { document } = await createLibraryDocument({
        fileBuffer: pdfBytes,
        originalFilename: 'sample-aadhaar.pdf',
        documentName: 'Test Aadhaar PDF',
        category: 'AADHAAR',
        adminName: 'Admin',
      });

      assert.equal(document.total_prints, 0);
      assert.equal(document.last_printed_at, null);

      const dispatch1 = await dispatchLibraryDocumentPrint({
        documentId: document.id,
        copies: 1,
        paperSize: 'A4',
        paymentMode: 'UNPAID',
        idempotencyKey: 'lib-print-fail-1',
        adminName: 'Admin',
      });
      const job1Row = db.prepare('SELECT id FROM direct_print_jobs WHERE job_code = ?').get(dispatch1.job_code) as { id: number };
      assert.ok(job1Row);

      let row = db.prepare('SELECT total_prints, last_printed_at FROM important_documents WHERE id = ?').get(document.id) as {
        total_prints: number;
        last_printed_at: string | null;
      };
      assert.equal(row.total_prints, 0, 'QUEUED print must NOT increment total_prints');
      assert.equal(row.last_printed_at, null, 'QUEUED print must NOT set last_printed_at');

      syncLibraryPrintLinkStatus(dispatch1.job_source, job1Row.id, 'FAILED', false);
      row = db.prepare('SELECT total_prints, last_printed_at FROM important_documents WHERE id = ?').get(document.id) as {
        total_prints: number;
        last_printed_at: string | null;
      };
      assert.equal(row.total_prints, 0, 'FAILED print must NOT increment total_prints');
      assert.equal(row.last_printed_at, null);

      const statsAfterFail = getLibraryStorageStats();
      assert.equal(statsAfterFail.total_library_prints, 0);
      assert.equal(statsAfterFail.failed_library_prints, 1);

      const dispatch2 = await dispatchLibraryDocumentPrint({
        documentId: document.id,
        copies: 1,
        paperSize: 'A4',
        paymentMode: 'UNPAID',
        idempotencyKey: 'lib-print-ok-2',
        adminName: 'Admin',
      });
      const job2Row = db.prepare('SELECT id FROM direct_print_jobs WHERE job_code = ?').get(dispatch2.job_code) as { id: number };
      assert.ok(job2Row);

      await assert.rejects(
        () =>
          dispatchLibraryDocumentPrint({
            documentId: document.id,
            copies: 1,
            paperSize: 'A4',
            paymentMode: 'UNPAID',
            idempotencyKey: 'lib-print-ok-2',
            adminName: 'Admin',
          }),
        /DUPLICATE_LIBRARY_PRINT_PREVENTED/,
      );

      syncLibraryPrintLinkStatus(dispatch2.job_source, job2Row.id, 'COMPLETED', true);
      syncLibraryPrintLinkStatus(dispatch2.job_source, job2Row.id, 'COMPLETED', true);

      row = db.prepare('SELECT total_prints, last_printed_at FROM important_documents WHERE id = ?').get(document.id) as {
        total_prints: number;
        last_printed_at: string | null;
      };
      assert.equal(row.total_prints, 1, 'COMPLETED print must increment total_prints exactly once');
      assert.ok(row.last_printed_at, 'COMPLETED print must set last_printed_at');
    });

    // 11. Universal Monitor strict payment verification
    await test('Universal Monitor updateUniversalSpoolerJob requires explicit confirmation for CASH/UPI', () => {
      resetTables();
      ingestUniversalSpoolerJobs('test-agent-1', [
        {
          host_name: 'TEST-PC',
          windows_job_id: 42,
          printer_name: 'Brother DCP-B7640DWB',
          document_title: 'chrome_form.pdf',
          source_app: 'Chrome',
          submitted_at: new Date().toISOString(),
          pages_per_copy: 2,
          copies: 1,
          paper_size: 'A4',
          color_mode: 'BW',
          duplex_mode: 'SIMPLEX',
          job_status: 'SPOOLER_DELIVERED',
        },
      ]);
      const job = db.prepare('SELECT * FROM universal_spooler_jobs LIMIT 1').get() as { id: number };
      assert.ok(job);

      const unconfirmed = updateUniversalSpoolerJob({
        id: job.id,
        adminName: 'Admin',
        paymentMode: 'CASH',
        cashConfirmed: false,
        recordedAmountRupees: 20,
      });
      assert.equal(unconfirmed.payment_verification_status, 'PENDING_VERIFICATION');

      const confirmed = updateUniversalSpoolerJob({
        id: job.id,
        adminName: 'Admin',
        paymentMode: 'CASH',
        cashConfirmed: true,
        recordedAmountRupees: 20,
      });
      assert.equal(confirmed.payment_verification_status, 'CASH_CONFIRMED');
      assert.ok(confirmed.payment_verified_at);
    });

    // 12. Print order awaiting payment verification appears in overview without double counting + cancel respects CHECK constraint
    await test('Pending print_order payment verification shows up in overview without double counting & cancel records CANCELLED', () => {
      resetTables();
      const orderId = insertOrder({
        order_code: 'ORD-VER-1',
        total_amount_paise: 6000,
        total_a4_sheets: 3,
        copies: 2,
        payment_mode: 'UPI_QR',
        payment_status: 'SCREENSHOT_SUBMITTED',
        print_status: 'AWAITING_PAYMENT',
      });

      let s = queryAccountingOverview({ preset: 'TODAY' }).summary;
      assert.equal(s.pending_payment_verification_count, 1);
      assert.equal(s.pending_payment_verification_paise, 6000);

      recordOrderAccounting(orderId, {
        upiVerified: false,
        printStatus: 'QUEUED',
        actorAdmin: 'Admin',
      });
      s = queryAccountingOverview({ preset: 'TODAY' }).summary;
      assert.equal(s.pending_payment_verification_count, 1, 'Must not double-count order in pending payment verify');
      assert.equal(s.pending_payment_verification_paise, 6000);

      // Cancel order safely using allowed print_orders CHECK status + cancelled_at
      db.prepare(
        "UPDATE print_orders SET cancelled_at = datetime('now'), payment_status = 'EXPIRED', print_status = 'FAILED', print_error_message = 'Cancelled by Admin' WHERE id = ?",
      ).run(orderId);
      recordOrderAccounting(orderId, { printStatus: 'CANCELLED', actorAdmin: 'Admin' });
      s = queryAccountingOverview({ preset: 'TODAY' }).summary;
      assert.equal(s.total_cancelled_print_jobs, 1, 'Cancelled order must count in cancelled jobs');
      assert.equal(s.total_revenue_paise, 0);
    });

    db.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.length - passedCount;
  console.log(`\nSummary: ${passedCount}/${results.length} passed, ${failedCount} failed.`);
  if (failedCount > 0) {
    process.exitCode = 1;
  }
}

runTests();
