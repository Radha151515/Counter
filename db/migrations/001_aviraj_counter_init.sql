-- AVIRAJ COUNTER — Additive Standalone SQLite Schema
-- 100% Free UPI QR + Payment Screenshot + Manual Admin Verification + Cash + Print Queue

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS admin_credentials (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    full_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS counter_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    price_per_sheet_paise INTEGER NOT NULL DEFAULT 1000 CHECK (price_per_sheet_paise >= 100),
    max_file_size_mb INTEGER NOT NULL DEFAULT 5 CHECK (max_file_size_mb BETWEEN 1 AND 25),
    max_upload_files INTEGER NOT NULL DEFAULT 20 CHECK (max_upload_files BETWEEN 1 AND 50),
    max_copies INTEGER NOT NULL DEFAULT 50 CHECK (max_copies BETWEEN 1 AND 200),
    accepted_types TEXT NOT NULL DEFAULT 'application/pdf,image/jpeg,image/png',
    business_upi_id TEXT NOT NULL DEFAULT '',
    business_upi_name TEXT NOT NULL DEFAULT 'AVIRAJ GYAN SETU',
    static_qr_filename TEXT NOT NULL DEFAULT '',
    static_qr_mime TEXT NOT NULL DEFAULT '',
    upi_enabled INTEGER NOT NULL DEFAULT 1,
    cash_enabled INTEGER NOT NULL DEFAULT 1,
    order_expiry_minutes INTEGER NOT NULL DEFAULT 60,
    selected_printer_name TEXT NOT NULL DEFAULT 'Brother DCP-B7640DWB',
    printer_connection_mode TEXT NOT NULL DEFAULT 'WIFI' CHECK (printer_connection_mode IN ('USB', 'WIFI')),
    default_print_mode TEXT NOT NULL DEFAULT 'SIMPLEX' CHECK (default_print_mode IN ('SIMPLEX', 'DUPLEX')),
    document_retention_hours INTEGER NOT NULL DEFAULT 24,
    updated_by TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO counter_settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS print_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_code TEXT UNIQUE NOT NULL,
    customer_name TEXT,
    customer_mobile TEXT,
    customer_token_hash TEXT NOT NULL,

    total_a4_sheets INTEGER NOT NULL CHECK (total_a4_sheets >= 1),
    copies INTEGER NOT NULL DEFAULT 1 CHECK (copies >= 1),
    rate_per_sheet_paise INTEGER NOT NULL CHECK (rate_per_sheet_paise >= 100),
    total_amount_paise INTEGER NOT NULL CHECK (total_amount_paise >= 100),
    print_mode TEXT NOT NULL DEFAULT 'SIMPLEX' CHECK (print_mode IN ('SIMPLEX', 'DUPLEX')),
    merged_print_pdf_relpath TEXT NOT NULL,

    payment_mode TEXT NOT NULL DEFAULT 'UNSELECTED' CHECK (payment_mode IN ('UNSELECTED', 'UPI_QR', 'CASH')),
    payment_status TEXT NOT NULL DEFAULT 'PAYMENT_PENDING' CHECK (
        payment_status IN (
            'PAYMENT_PENDING',
            'SCREENSHOT_SUBMITTED',
            'ADMIN_VERIFICATION_PENDING',
            'PAYMENT_APPROVED',
            'PAYMENT_REJECTED',
            'CASH_PENDING',
            'CASH_RECEIVED',
            'EXPIRED',
            'REFUNDED'
        )
    ),
    upi_utr_reference TEXT,
    screenshot_submitted_at TEXT,
    payment_rejection_reason TEXT,
    verified_by_admin TEXT,
    verified_at TEXT,
    expires_at TEXT NOT NULL,

    print_status TEXT NOT NULL DEFAULT 'AWAITING_PAYMENT' CHECK (
        print_status IN ('AWAITING_PAYMENT', 'PRINT_QUEUED', 'PRINTING', 'SPOOLER_SUBMITTED', 'COMPLETED', 'FAILED')
    ),
    print_error_message TEXT,
    cancelled_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_print_orders_created ON print_orders (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_print_orders_statuses ON print_orders (payment_status, print_status);

CREATE TABLE IF NOT EXISTS print_order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES print_orders(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    doc_category TEXT NOT NULL DEFAULT 'GENERAL' CHECK (
        doc_category IN ('GENERAL', 'AADHAAR_PAIR', 'PAN', 'CERTIFICATE', 'MARKSHEET')
    ),
    front_source_relpath TEXT,
    back_source_relpath TEXT,
    aadhaar_uncertain INTEGER NOT NULL DEFAULT 0,
    raw_page_count INTEGER NOT NULL,
    actual_a4_sheets INTEGER NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS order_payment_proofs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES print_orders(id) ON DELETE CASCADE,
    storage_relpath TEXT NOT NULL,
    original_filename TEXT NOT NULL,
    detected_mime TEXT NOT NULL,
    file_size_bytes INTEGER NOT NULL,
    upi_utr_reference TEXT,
    is_latest INTEGER NOT NULL DEFAULT 1,
    uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS print_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER UNIQUE NOT NULL REFERENCES print_orders(id) ON DELETE CASCADE,
    assigned_printer TEXT NOT NULL DEFAULT 'Brother DCP-B7640DWB',
    printer_connection_mode TEXT NOT NULL DEFAULT 'WIFI',
    copies INTEGER NOT NULL DEFAULT 1,
    print_mode TEXT NOT NULL DEFAULT 'SIMPLEX',
    job_status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (
        job_status IN ('QUEUED', 'DISPATCHED', 'PRINTING', 'SPOOLER_SUBMITTED', 'COMPLETED', 'FAILED')
    ),
    approved_by_admin TEXT NOT NULL,
    spooler_job_id TEXT,
    spooler_message TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS agent_heartbeats (
    agent_id TEXT PRIMARY KEY,
    printer_name TEXT NOT NULL,
    printer_online INTEGER NOT NULL DEFAULT 0,
    printer_status_text TEXT NOT NULL DEFAULT 'Offline',
    last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS counter_audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_type TEXT NOT NULL CHECK (actor_type IN ('ADMIN', 'CUSTOMER', 'AGENT', 'SYSTEM')),
    actor_identifier TEXT NOT NULL,
    action TEXT NOT NULL,
    order_id INTEGER REFERENCES print_orders(id) ON DELETE SET NULL,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
