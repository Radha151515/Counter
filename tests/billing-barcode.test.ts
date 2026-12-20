import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface TestResult {
  name: string;
  passed: boolean;
  error?: string;
}

// Valid minimal 1x1 PNG buffer so magic-bytes validation succeeds
const MINIMAL_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

async function runTests() {
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aviraj-bill-data-'));
  const tempStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aviraj-bill-store-'));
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
    const acctMod = await import('../server/accounting.ts');
    const billingMod = await import('../server/billing.ts');
    const barcodeLib = await import('../src/lib/barcode.ts');

    const { db } = dbMod;
    const { queryAccountingOverview } = acctMod;
    const {
      seedDefaultBillingItems,
      listBillingItems,
      createBillingItem,
      updateBillingItem,
      createBillingCustomer,
      createBillingInvoice,
      submitInvoicePayment,
      verifyInvoicePayment,
      recordInvoiceReprint,
      lookupBarcode,
      authorizePrintByBarcode,
      ensureEntityBarcodes,
      getEffectiveUpiConfig,
    } = billingMod;
    const {
      encodeCode128B,
      buildUpiPaymentUri,
      OFFICIAL_FALLBACK_UPI_ID,
      OFFICIAL_FALLBACK_UPI_NAME,
    } = barcodeLib;

    // 1. Seed default AVIRAJ services idempotently
    await test('seedDefaultBillingItems seeds 7 AVIRAJ services idempotently without duplicates', () => {
      seedDefaultBillingItems();
      seedDefaultBillingItems();
      const items = listBillingItems(true);
      assert.equal(items.length, 7);
      const codes = new Set(items.map((i) => i.barcode_code));
      assert.equal(codes.size, 7);
      assert.ok(items.some((i) => i.barcode_code === 'AVI-A4BW'));
      assert.ok(items.some((i) => i.barcode_code === 'AVI-PVCC'));
    });

    // 2. Duplicate barcode prevention across items and customers
    await test('Duplicate barcode assignment is blocked for items and customers', () => {
      const customItem = createBillingItem({
        itemName: 'Lamination Pouch A4',
        barcodeCode: 'lam-a4-01',
        ratePaise: 2000,
        taxRateBps: 1800,
        adminName: 'Admin',
      });
      assert.equal(customItem.barcode_code, 'LAM-A4-01');

      assert.throws(
        () =>
          createBillingItem({
            itemName: 'Duplicate Item',
            barcodeCode: 'LAM-A4-01',
            ratePaise: 1000,
            adminName: 'Admin',
          }),
        /DUPLICATE_BARCODE/,
      );

      assert.throws(
        () =>
          createBillingCustomer({
            fullName: 'Duplicate Customer',
            barcodeCode: 'LAM-A4-01',
            adminName: 'Admin',
          }),
        /DUPLICATE_BARCODE/,
      );
    });

    // 3. Pure TS Code 128B barcode encoder
    await test('encodeCode128B generates valid start/data/checksum/stop bar patterns', () => {
      const encoded = encodeCode128B('AVI-A4BW');
      assert.equal(encoded.text, 'AVI-A4BW');
      assert.ok(encoded.bars.length > 20);
      assert.ok(encoded.totalModules > 100);
      // Quiet zone respected on left and right
      assert.equal(encoded.bars[0].x, encoded.quietZone);
      const lastBar = encoded.bars[encoded.bars.length - 1];
      assert.equal(lastBar.x + lastBar.width + encoded.quietZone, encoded.totalModules);
    });

    // 4. Official fallback UPI config & dynamic UPI payment URI
    await test('getEffectiveUpiConfig and buildUpiPaymentUri use official fallback avirajgyansetu@ptyes', () => {
      const upi = getEffectiveUpiConfig();
      assert.equal(upi.upi_id, OFFICIAL_FALLBACK_UPI_ID);
      assert.equal(upi.payee_name, OFFICIAL_FALLBACK_UPI_NAME);
      assert.equal(upi.bank_api_connected, false);

      const uri = buildUpiPaymentUri({
        upiId: upi.upi_id,
        payeeName: upi.payee_name,
        amountPaise: 15050,
        invoiceNumber: 'INV-20261220-ABC123',
      });
      assert.ok(uri.startsWith('upi://pay?'));
      const parsed = new URL(uri);
      assert.equal(parsed.searchParams.get('pa'), 'avirajgyansetu@ptyes');
      assert.equal(parsed.searchParams.get('am'), '150.50');
      assert.equal(parsed.searchParams.get('cu'), 'INR');
      assert.equal(parsed.searchParams.get('tr'), 'INV-20261220-ABC123');
    });

    // 5. Server-side subtotal, proportional discount, GST, discount reason & inactive item enforcement
    await test('createBillingInvoice computes subtotal/discount/tax server-side and enforces discount reason & active status', () => {
      const items = listBillingItems(true);
      const a4Item = items.find((i) => i.barcode_code === 'AVI-A4BW')!;
      const lamItem = items.find((i) => i.barcode_code === 'LAM-A4-01')!;
      const inactiveItem = createBillingItem({
        itemName: 'Old Service',
        barcodeCode: 'OLD-SVC-99',
        ratePaise: 500,
        isActive: false,
        adminName: 'Admin',
      });

      assert.throws(
        () =>
          createBillingInvoice({
            items: [{ itemId: a4Item.id, quantity: 2 }],
            discountPaise: 100,
            discountReason: '',
            adminName: 'Admin',
          }),
        /DISCOUNT_REASON_REQUIRED/,
      );

      assert.throws(
        () =>
          createBillingInvoice({
            items: [{ itemId: lamItem.id, quantity: 1 }],
            discountPaise: 5000,
            discountReason: 'Too large',
            adminName: 'Admin',
          }),
        /DISCOUNT_CANNOT_EXCEED_SUBTOTAL/,
      );

      assert.throws(
        () =>
          createBillingInvoice({
            items: [{ itemId: inactiveItem.id, quantity: 1 }],
            adminName: 'Admin',
          }),
        /ITEM_INACTIVE/,
      );

      // Update a4Item rate to 1000 paise (Rs 10) temporarily to make math exact
      updateBillingItem(a4Item.id, { ratePaise: 1000, taxRateBps: 0, adminName: 'Admin' });
      // lamItem is 2000 paise @ 18% GST
      // Subtotal: 2*1000 + 1*2000 = 4000 paise
      // Discount: 400 paise (10% proportional -> 200 off a4, 200 off lam)
      // Taxable lam: 1800 -> GST 18% = 324 paise
      // Total: 4000 - 400 + 324 = 3924 paise
      const created = createBillingInvoice({
        customerName: 'Ramesh Kumar',
        customerMobile: '9876543210',
        items: [
          { itemId: a4Item.id, quantity: 2 },
          { itemId: lamItem.id, quantity: 1 },
        ],
        discountPaise: 400,
        discountReason: 'Regular customer discount',
        adminName: 'Admin',
      });

      assert.equal(created.invoice.subtotal_paise, 4000);
      assert.equal(created.invoice.discount_paise, 400);
      assert.equal(created.invoice.tax_paise, 324);
      assert.equal(created.invoice.total_amount_paise, 3924);
      assert.equal(created.invoice.balance_due_paise, 3924);
      assert.equal(created.invoice.payment_state, 'UNPAID');
    });

    // 6. Customer screenshot upload alone NEVER marks PAID
    let sharedInvoiceId = 0;
    let sharedPaymentId = 0;
    await test('Customer payment screenshot upload stays PENDING_VERIFICATION and creates zero accounting entries', () => {
      const a4Item = listBillingItems(true).find((i) => i.barcode_code === 'AVI-A4BW')!;
      const inv = createBillingInvoice({
        customerName: 'Sita Devi',
        items: [{ itemId: a4Item.id, quantity: 10 }], // 10000 paise = Rs 100
        adminName: 'Admin',
      });
      sharedInvoiceId = inv.invoice.id;

      const acctBefore = (db.prepare('SELECT COUNT(*) as c FROM accounting_entries').get() as { c: number }).c;

      const res = submitInvoicePayment({
        invoiceId: sharedInvoiceId,
        paymentMode: 'UPI_QR',
        amountPaise: 6000,
        utrReference: 'utr 1234 5678 abcd',
        screenshotBytes: MINIMAL_PNG,
        submittedBy: 'Customer',
        actorType: 'CUSTOMER',
        // Even if someone tried passing upiVerified: true as CUSTOMER, server must ignore it!
        upiVerified: true,
        cashConfirmed: true,
      });
      sharedPaymentId = res.payment.id;

      assert.equal(res.payment.verification_status, 'PENDING_VERIFICATION');
      assert.equal(res.payment.utr_normalized, 'UTR12345678ABCD');
      assert.ok(res.payment.screenshot_relpath, 'Screenshot should be stored privately');
      assert.equal(res.invoice.paid_verified_paise, 0);
      assert.equal(res.invoice.pending_verify_paise, 6000);
      assert.equal(res.invoice.balance_due_paise, 10000);
      assert.equal(res.invoice.payment_state, 'PENDING_VERIFICATION');

      const acctAfter = (db.prepare('SELECT COUNT(*) as c FROM accounting_entries').get() as { c: number }).c;
      assert.equal(acctAfter, acctBefore, 'Screenshot submission must NOT create accounting entry');
    });

    // 7. Duplicate UTR prevention across billing_payments AND print_orders
    await test('Duplicate UTR reference is blocked across billing_payments and print_orders', () => {
      const a4Item = listBillingItems(true).find((i) => i.barcode_code === 'AVI-A4BW')!;
      const inv2 = createBillingInvoice({
        customerName: 'Mohan Lal',
        items: [{ itemId: a4Item.id, quantity: 5 }],
        adminName: 'Admin',
      });

      assert.throws(
        () =>
          submitInvoicePayment({
            invoiceId: inv2.invoice.id,
            paymentMode: 'UPI_QR',
            amountPaise: 1000,
            utrReference: 'UTR12345678ABCD', // Same normalized UTR as test 6
            submittedBy: 'Admin',
            actorType: 'ADMIN',
          }),
        /DUPLICATE_UTR_REFERENCE/,
      );

      // Insert a print_order carrying UTR 'ORDUTR998877'
      db.prepare(
        `INSERT INTO print_orders (
          order_code, customer_name, customer_token_hash, total_a4_sheets, copies,
          rate_per_sheet_paise, total_amount_paise, print_mode, merged_print_pdf_relpath,
          payment_mode, payment_status, upi_utr_reference, expires_at, print_status
        ) VALUES ('ORD-UTR-CHK', 'Order User', 'tok-utr-chk', 2, 1, 1000, 2000, 'SIMPLEX', 'test/o.pdf',
          'UPI_QR', 'PAYMENT_APPROVED', 'ORDUTR 998877', ?, 'PRINT_QUEUED')`,
      ).run(new Date(Date.now() + 3600_000).toISOString());

      assert.throws(
        () =>
          submitInvoicePayment({
            invoiceId: inv2.invoice.id,
            paymentMode: 'UPI_QR',
            amountPaise: 1000,
            utrReference: 'ordutr998877',
            submittedBy: 'Admin',
            actorType: 'ADMIN',
          }),
        /DUPLICATE_UTR_REFERENCE/,
      );
    });

    // 8. Partial & multiple payments + explicit bank credit confirmation + accounting entries
    await test('Partial Cash + verified UPI payment updates invoice PARTIAL -> PAID and requires bankCreditConfirmed', () => {
      // First fail UPI verify when bankCreditConfirmed is false
      assert.throws(
        () =>
          verifyInvoicePayment({
            paymentId: sharedPaymentId,
            decision: 'VERIFY',
            bankCreditConfirmed: false,
            adminName: 'Admin',
          }),
        /EXPLICIT_BANK_UPI_CREDIT_CONFIRMATION_REQUIRED/,
      );

      // Now explicitly confirm bank/UPI credit for Rs 60 (6000 paise)
      const verUpi = verifyInvoicePayment({
        paymentId: sharedPaymentId,
        decision: 'VERIFY',
        bankCreditConfirmed: true,
        adminName: 'Admin',
      });
      assert.equal(verUpi.payment.verification_status, 'UPI_VERIFIED');
      assert.ok(verUpi.payment.accounting_entry_id);
      assert.equal(verUpi.invoice.paid_verified_paise, 6000);
      assert.equal(verUpi.invoice.balance_due_paise, 4000);
      assert.equal(verUpi.invoice.payment_state, 'PARTIAL');

      // Record remaining Rs 40 (4000 paise) as confirmed Cash
      const cashPay = submitInvoicePayment({
        invoiceId: sharedInvoiceId,
        paymentMode: 'CASH',
        amountPaise: 4000,
        cashConfirmed: true,
        submittedBy: 'Admin',
        actorType: 'ADMIN',
      });
      assert.equal(cashPay.payment.verification_status, 'CASH_CONFIRMED');
      assert.ok(cashPay.payment.accounting_entry_id);
      assert.equal(cashPay.invoice.paid_verified_paise, 10000);
      assert.equal(cashPay.invoice.balance_due_paise, 0);
      assert.equal(cashPay.invoice.payment_state, 'PAID');

      // Overpayment after PAID must be rejected
      assert.throws(
        () =>
          submitInvoicePayment({
            invoiceId: sharedInvoiceId,
            paymentMode: 'CASH',
            amountPaise: 100,
            cashConfirmed: true,
            submittedBy: 'Admin',
            actorType: 'ADMIN',
          }),
        /INVOICE_ALREADY_FULLY_PAID/,
      );
    });

    // 9. Invoice linked to existing print_orders does NOT double-count in accounting_entries
    await test('Invoice linked to existing print_orders skips creating duplicate accounting_entries row', () => {
      const orderRow = db.prepare("SELECT id FROM print_orders WHERE order_code = 'ORD-UTR-CHK'").get() as { id: number };
      const a4Item = listBillingItems(true).find((i) => i.barcode_code === 'AVI-A4BW')!;
      const linkedInv = createBillingInvoice({
        customerName: 'Order User',
        linkedOrderId: orderRow.id,
        items: [{ itemId: a4Item.id, quantity: 2 }],
        adminName: 'Admin',
      });
      const acctBefore = (db.prepare('SELECT COUNT(*) as c FROM accounting_entries').get() as { c: number }).c;
      const pay = submitInvoicePayment({
        invoiceId: linkedInv.invoice.id,
        paymentMode: 'CASH',
        amountPaise: 2000,
        cashConfirmed: true,
        submittedBy: 'Admin',
        actorType: 'ADMIN',
      });
      const acctAfter = (db.prepare('SELECT COUNT(*) as c FROM accounting_entries').get() as { c: number }).c;
      assert.equal(pay.payment.accounting_entry_id, null);
      assert.equal(acctAfter, acctBefore, 'Linked order invoice must not double-count accounting_entries');
    });

    // 10. Receipt reprint logs audit entry and creates zero payment/accounting rows
    await test('recordInvoiceReprint increments reprint_count, logs RECEIPT_REPRINT, creates zero financial entries', () => {
      const payBefore = (db.prepare('SELECT COUNT(*) as c FROM billing_payments').get() as { c: number }).c;
      const acctBefore = (db.prepare('SELECT COUNT(*) as c FROM accounting_entries').get() as { c: number }).c;

      const updated = recordInvoiceReprint(sharedInvoiceId, 'Admin');
      assert.equal(updated.reprint_count, 1);
      assert.ok(updated.last_reprinted_at);

      const logRow = db
        .prepare("SELECT action, entity_ref FROM barcode_scan_audit_logs WHERE action = 'RECEIPT_REPRINT' ORDER BY id DESC LIMIT 1")
        .get() as { action: string; entity_ref: string } | undefined;
      assert.ok(logRow);
      assert.equal(logRow.entity_ref, updated.invoice_number);

      assert.equal((db.prepare('SELECT COUNT(*) as c FROM billing_payments').get() as { c: number }).c, payBefore);
      assert.equal((db.prepare('SELECT COUNT(*) as c FROM accounting_entries').get() as { c: number }).c, acctBefore);
    });

    // 11. Barcode lookup resolves records, logs SCAN_LOOKUP & SCAN_NOT_FOUND, never auto-approves
    await test('lookupBarcode resolves customer/order/item/invoice and logs SCAN_LOOKUP & SCAN_NOT_FOUND', () => {
      ensureEntityBarcodes();
      const cust = createBillingCustomer({ fullName: 'Geeta Sharma', mobile: '9999911111', adminName: 'Admin' });
      const custRes = lookupBarcode(cust.barcode_code, 'SCANNER', 'Admin');
      assert.equal(custRes.found, true);
      assert.equal(custRes.entity_type, 'CUSTOMER');

      const orderRes = lookupBarcode('ORD-UTR-CHK', 'SCANNER', 'Admin');
      assert.equal(orderRes.found, true);
      assert.equal(orderRes.entity_type, 'JOB_ORDER');
      assert.equal(orderRes.can_authorize_print, true);

      const missRes = lookupBarcode('DOES-NOT-EXIST-999', 'MANUAL', 'Admin');
      assert.equal(missRes.found, false);

      const scanLogs = db
        .prepare("SELECT action, input_method FROM barcode_scan_audit_logs WHERE barcode_code IN (?, 'DOES-NOT-EXIST-999')")
        .all(cust.barcode_code) as Array<{ action: string; input_method: string }>;
      assert.ok(scanLogs.some((l) => l.action === 'SCAN_LOOKUP' && l.input_method === 'SCANNER'));
      assert.ok(scanLogs.some((l) => l.action === 'SCAN_NOT_FOUND' && l.input_method === 'MANUAL'));
    });

    // 12. authorizePrintByBarcode blocks unpaid orders and logs AUTHORIZE_PRINT for paid orders
    await test('authorizePrintByBarcode blocks unpaid order and allows & logs approved order', () => {
      db.prepare(
        `INSERT INTO print_orders (
          order_code, customer_name, customer_token_hash, total_a4_sheets, copies,
          rate_per_sheet_paise, total_amount_paise, print_mode, merged_print_pdf_relpath,
          payment_mode, payment_status, expires_at, print_status
        ) VALUES ('ORD-UNPAID-1', 'Unpaid User', 'tok-unpaid-1', 1, 1, 1000, 1000, 'SIMPLEX', 'test/u.pdf',
          'UPI_QR', 'SCREENSHOT_SUBMITTED', ?, 'AWAITING_PAYMENT')`,
      ).run(new Date(Date.now() + 3600_000).toISOString());
      ensureEntityBarcodes();

      assert.throws(
        () => authorizePrintByBarcode({ barcodeCode: 'ORD-UNPAID-1', adminName: 'Admin' }),
        /PAYMENT_VERIFICATION_REQUIRED_BEFORE_PRINTING/,
      );

      const authOk = authorizePrintByBarcode({ barcodeCode: 'ORD-UTR-CHK', adminName: 'Admin' });
      assert.equal(authOk.ok, true);
      assert.equal(authOk.target_tab, 'ORDERS');

      const logRow = db
        .prepare("SELECT action, entity_ref FROM barcode_scan_audit_logs WHERE action = 'AUTHORIZE_PRINT' AND entity_ref = 'ORD-UTR-CHK'")
        .get() as { action: string; entity_ref: string } | undefined;
      assert.ok(logRow);
    });

    // 13. Payment rejection restores invoice balance cleanly and logs PAYMENT_REJECTED
    await test('verifyInvoicePayment REJECT restores invoice state and logs PAYMENT_REJECTED', () => {
      const a4Item = listBillingItems(true).find((i) => i.barcode_code === 'AVI-A4BW')!;
      const inv = createBillingInvoice({
        customerName: 'Reject Test',
        items: [{ itemId: a4Item.id, quantity: 3 }], // 3000 paise
        adminName: 'Admin',
      });
      const sub = submitInvoicePayment({
        invoiceId: inv.invoice.id,
        paymentMode: 'UPI_QR',
        amountPaise: 3000,
        utrReference: 'REJUTR000111',
        submittedBy: 'Customer',
        actorType: 'CUSTOMER',
      });
      assert.equal(sub.invoice.payment_state, 'PENDING_VERIFICATION');

      const rej = verifyInvoicePayment({
        paymentId: sub.payment.id,
        decision: 'REJECT',
        rejectionReason: 'Credit not received in bank statement',
        adminName: 'Admin',
      });
      assert.equal(rej.payment.verification_status, 'REJECTED');
      assert.equal(rej.invoice.payment_state, 'UNPAID');
      assert.equal(rej.invoice.pending_verify_paise, 0);
      assert.equal(rej.invoice.balance_due_paise, 3000);
    });

    // 14. Accounting overview aggregates verified billing Cash & UPI totals accurately
    await test('queryAccountingOverview picks up verified billing Cash (4000) and UPI (6000) accurately', () => {
      const overview = queryAccountingOverview({ preset: 'TODAY' });
      assert.equal(overview.summary.verified_upi_collection_paise, 6000);
      assert.equal(overview.summary.verified_cash_collection_paise, 4000);
    });

    db.close();
  } finally {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
    fs.rmSync(tempStorageDir, { recursive: true, force: true });
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.length - passedCount;
  console.log(`\nSummary: ${passedCount}/${results.length} passed, ${failedCount} failed.`);
  if (failedCount > 0) {
    process.exitCode = 1;
  }
}

runTests();
