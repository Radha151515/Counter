-- AVIRAJ COUNTER — Additive Migration 007: Barcode Management, Product/Service Billing & UPI Payment Receiving
-- Strictly additive. Does NOT DROP, DELETE, TRUNCATE, or ALTER any existing tables or records.

PRAGMA foreign_keys = ON;

-- 1. Global Unique Barcode Registry (prevents duplicate barcode assignments across customers, jobs, invoices & items)
CREATE TABLE IF NOT EXISTS barcode_registry (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    barcode_code TEXT NOT NULL UNIQUE,
    entity_type TEXT NOT NULL CHECK (
        entity_type IN ('CUSTOMER', 'JOB_ORDER', 'JOB_PVC', 'JOB_DIRECT', 'INVOICE', 'SERVICE_ITEM')
    ),
    entity_id INTEGER NOT NULL,
    entity_ref TEXT NOT NULL,
    created_by TEXT NOT NULL DEFAULT 'SYSTEM',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (entity_type, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_barcode_registry_entity ON barcode_registry (entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_barcode_registry_ref ON barcode_registry (entity_ref);

-- 2. Billing Customers (walk-in / repeat customers with unique barcode)
CREATE TABLE IF NOT EXISTS billing_customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_code TEXT NOT NULL UNIQUE,
    barcode_code TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    mobile TEXT,
    email TEXT,
    address TEXT,
    notes TEXT,
    created_by_admin TEXT NOT NULL DEFAULT 'AVIRAJ Admin',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_billing_customers_mobile ON billing_customers (mobile);
CREATE INDEX IF NOT EXISTS idx_billing_customers_name ON billing_customers (full_name);

-- 3. Barcode-enabled Service & Product Catalogue
CREATE TABLE IF NOT EXISTS billing_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_code TEXT NOT NULL UNIQUE,
    barcode_code TEXT NOT NULL UNIQUE,
    item_name TEXT NOT NULL,
    item_name_hi TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'PRINT_SERVICE',
    accounting_service_type TEXT NOT NULL DEFAULT 'CUSTOMER_DOC_PRINT' CHECK (
        accounting_service_type IN (
            'CUSTOMER_DOC_PRINT',
            'PHOTOCOPY_SINGLE',
            'PHOTOCOPY_DOUBLE',
            'PASSPORT_PHOTO',
            'PVC_CARD',
            'OTHER_PHOTO'
        )
    ),
    printer_role TEXT NOT NULL DEFAULT 'BROTHER_A4' CHECK (
        printer_role IN ('BROTHER_A4', 'EPSON_L8050', 'OTHER')
    ),
    unit_label TEXT NOT NULL DEFAULT 'Unit',
    rate_paise INTEGER NOT NULL CHECK (rate_paise >= 0),
    tax_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps >= 0 AND tax_rate_bps <= 2800),
    default_qty INTEGER NOT NULL DEFAULT 1 CHECK (default_qty >= 1),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    is_system_service INTEGER NOT NULL DEFAULT 0 CHECK (is_system_service IN (0, 1)),
    created_by_admin TEXT NOT NULL DEFAULT 'SYSTEM',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_billing_items_active ON billing_items (is_active, category);

-- 4. Invoices / Bills (unique invoice number & barcode, linked optionally to existing jobs)
CREATE TABLE IF NOT EXISTS billing_invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_number TEXT NOT NULL UNIQUE,
    barcode_code TEXT NOT NULL UNIQUE,
    customer_id INTEGER REFERENCES billing_customers(id) ON DELETE SET NULL,
    customer_name TEXT NOT NULL DEFAULT 'Walk-in Customer',
    customer_mobile TEXT,
    linked_order_id INTEGER REFERENCES print_orders(id) ON DELETE SET NULL,
    linked_order_code TEXT,
    linked_pvc_job_id INTEGER REFERENCES pvc_print_jobs(id) ON DELETE SET NULL,
    linked_direct_job_id INTEGER REFERENCES direct_print_jobs(id) ON DELETE SET NULL,
    subtotal_paise INTEGER NOT NULL CHECK (subtotal_paise >= 0),
    discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
    discount_reason TEXT,
    discount_authorized_by TEXT,
    tax_paise INTEGER NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
    total_amount_paise INTEGER NOT NULL CHECK (total_amount_paise >= 0),
    paid_verified_paise INTEGER NOT NULL DEFAULT 0 CHECK (paid_verified_paise >= 0),
    pending_verify_paise INTEGER NOT NULL DEFAULT 0 CHECK (pending_verify_paise >= 0),
    balance_due_paise INTEGER NOT NULL CHECK (balance_due_paise >= 0),
    payment_state TEXT NOT NULL DEFAULT 'UNPAID' CHECK (
        payment_state IN ('UNPAID', 'PENDING_VERIFICATION', 'PARTIAL', 'PAID')
    ),
    upi_id_snapshot TEXT NOT NULL DEFAULT '',
    upi_payee_name_snapshot TEXT NOT NULL DEFAULT '',
    notes TEXT,
    reprint_count INTEGER NOT NULL DEFAULT 0 CHECK (reprint_count >= 0),
    last_reprinted_at TEXT,
    invoice_date TEXT NOT NULL,
    created_by_admin TEXT NOT NULL DEFAULT 'AVIRAJ Admin',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_billing_invoices_date ON billing_invoices (invoice_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_billing_invoices_state ON billing_invoices (payment_state);
CREATE INDEX IF NOT EXISTS idx_billing_invoices_customer ON billing_invoices (customer_id);

-- 5. Invoice Line Items
CREATE TABLE IF NOT EXISTS billing_invoice_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL REFERENCES billing_invoices(id) ON DELETE CASCADE,
    item_id INTEGER REFERENCES billing_items(id) ON DELETE SET NULL,
    item_code TEXT NOT NULL,
    barcode_code TEXT NOT NULL,
    item_name TEXT NOT NULL,
    accounting_service_type TEXT NOT NULL,
    printer_role TEXT NOT NULL,
    unit_label TEXT NOT NULL DEFAULT 'Unit',
    quantity INTEGER NOT NULL CHECK (quantity >= 1),
    unit_rate_paise INTEGER NOT NULL CHECK (unit_rate_paise >= 0),
    tax_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps >= 0),
    line_subtotal_paise INTEGER NOT NULL CHECK (line_subtotal_paise >= 0),
    line_tax_paise INTEGER NOT NULL CHECK (line_tax_paise >= 0),
    line_total_paise INTEGER NOT NULL CHECK (line_total_paise >= 0),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_billing_invoice_items_inv ON billing_invoice_items (invoice_id);

-- 6. Invoice Payments (supports CASH, UPI_QR, partial & multiple payments, duplicate UTR prevention & screenshot proofs)
CREATE TABLE IF NOT EXISTS billing_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    payment_code TEXT NOT NULL UNIQUE,
    invoice_id INTEGER NOT NULL REFERENCES billing_invoices(id) ON DELETE CASCADE,
    payment_mode TEXT NOT NULL CHECK (payment_mode IN ('CASH', 'UPI_QR')),
    amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
    utr_reference TEXT,
    utr_normalized TEXT UNIQUE,
    screenshot_relpath TEXT,
    screenshot_mime TEXT,
    verification_status TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION' CHECK (
        verification_status IN ('PENDING_VERIFICATION', 'CASH_CONFIRMED', 'UPI_VERIFIED', 'REJECTED')
    ),
    rejection_reason TEXT,
    submitted_by TEXT NOT NULL DEFAULT 'CUSTOMER',
    verified_by_admin TEXT,
    verified_at TEXT,
    accounting_entry_id INTEGER,
    accounting_dedupe_key TEXT UNIQUE,
    notes TEXT,
    payment_date TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_billing_payments_inv ON billing_payments (invoice_id);
CREATE INDEX IF NOT EXISTS idx_billing_payments_status ON billing_payments (verification_status);

-- 7. Complete Barcode Scan, Print Authorization & Receipt Reprint Audit Log
CREATE TABLE IF NOT EXISTS barcode_scan_audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    barcode_code TEXT NOT NULL,
    entity_type TEXT,
    entity_ref TEXT,
    action TEXT NOT NULL CHECK (
        action IN (
            'SCAN_LOOKUP',
            'SCAN_NOT_FOUND',
            'AUTHORIZE_PRINT',
            'RECEIPT_REPRINT',
            'INVOICE_CREATED',
            'PAYMENT_SUBMITTED',
            'PAYMENT_VERIFIED',
            'PAYMENT_REJECTED',
            'DISCOUNT_APPLIED',
            'BARCODE_ASSIGNED'
        )
    ),
    input_method TEXT NOT NULL DEFAULT 'MANUAL' CHECK (input_method IN ('SCANNER', 'MANUAL', 'SYSTEM')),
    actor_type TEXT NOT NULL DEFAULT 'ADMIN' CHECK (actor_type IN ('ADMIN', 'CUSTOMER', 'SYSTEM')),
    actor_name TEXT NOT NULL DEFAULT 'SYSTEM',
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_barcode_audit_created ON barcode_scan_audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_barcode_audit_code ON barcode_scan_audit_logs (barcode_code);
