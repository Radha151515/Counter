-- AVIRAJ COUNTER — Additive Migration 006: Universal Windows Print Spooler Monitor (All Software)
-- Strictly additive. Preserves all existing orders, PVC jobs, direct jobs, Document Library, and accounting entries.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS universal_spooler_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    monitor_code TEXT UNIQUE NOT NULL,
    dedupe_key TEXT UNIQUE NOT NULL,
    agent_id TEXT NOT NULL,
    host_name TEXT NOT NULL DEFAULT '',
    windows_job_id INTEGER NOT NULL,
    printer_name TEXT NOT NULL,
    printer_role TEXT NOT NULL CHECK (printer_role IN ('BROTHER_A4', 'EPSON_L8050', 'OTHER')),
    origin_channel TEXT NOT NULL DEFAULT 'EXTERNAL_APP' CHECK (
        origin_channel IN ('EXTERNAL_APP', 'AVIRAJ_AGENT')
    ),
    linked_aviraj_job_code TEXT,
    source_app TEXT NOT NULL DEFAULT 'Unknown Application',
    document_title_sanitized TEXT NOT NULL DEFAULT '',
    windows_user TEXT NOT NULL DEFAULT '',
    submitted_at TEXT NOT NULL,
    entry_date TEXT NOT NULL,
    pages_per_copy INTEGER NOT NULL DEFAULT 1 CHECK (pages_per_copy >= 1),
    copies INTEGER NOT NULL DEFAULT 1 CHECK (copies >= 1),
    total_pages INTEGER NOT NULL DEFAULT 1 CHECK (total_pages >= 0),
    actual_sheets_used INTEGER NOT NULL DEFAULT 1 CHECK (actual_sheets_used >= 0),
    paper_size TEXT NOT NULL DEFAULT 'UNKNOWN',
    color_mode TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (color_mode IN ('BW', 'COLOR', 'UNKNOWN')),
    duplex_mode TEXT NOT NULL DEFAULT 'SIMPLEX' CHECK (duplex_mode IN ('SIMPLEX', 'DUPLEX')),
    job_status TEXT NOT NULL DEFAULT 'SPOOLER_SUBMITTED' CHECK (
        job_status IN ('SPOOLER_SUBMITTED', 'SPOOLER_DELIVERED', 'FAILED', 'CANCELLED')
    ),
    verification_level TEXT NOT NULL DEFAULT 'SPOOLED' CHECK (
        verification_level IN ('SUBMITTED', 'SPOOLED', 'PRINTER_REPORTED', 'CONFIRMED_MANUAL')
    ),
    classification_category TEXT NOT NULL DEFAULT 'UNKNOWN_PRINT' CHECK (
        classification_category IN (
            'A4_DOCUMENT',
            'PAN_AADHAAR_DOCUMENT',
            'PVC_CARD',
            'PASSPORT_PHOTO',
            'PHOTO_4X6_SHEET',
            'OTHER_PHOTO',
            'UNKNOWN_PRINT'
        )
    ),
    classification_reason TEXT NOT NULL DEFAULT '',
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
    estimated_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (estimated_amount_paise >= 0),
    recorded_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (recorded_amount_paise >= 0),
    payment_mode TEXT NOT NULL DEFAULT 'UNPAID' CHECK (
        payment_mode IN ('CASH', 'UPI_QR', 'UNPAID', 'INTERNAL_TEST')
    ),
    capture_source TEXT NOT NULL DEFAULT 'SPOOLER_POLL' CHECK (
        capture_source IN ('SPOOLER_POLL', 'WINDOWS_EVENT_LOG', 'BOTH')
    ),
    status_message TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_universal_spooler_date ON universal_spooler_jobs (entry_date DESC, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_universal_spooler_origin ON universal_spooler_jobs (origin_channel, entry_date);
CREATE INDEX IF NOT EXISTS idx_universal_spooler_printer ON universal_spooler_jobs (printer_role, entry_date);
CREATE INDEX IF NOT EXISTS idx_universal_spooler_app ON universal_spooler_jobs (source_app, entry_date);
CREATE INDEX IF NOT EXISTS idx_universal_spooler_status ON universal_spooler_jobs (job_status, entry_date);
CREATE INDEX IF NOT EXISTS idx_universal_spooler_category ON universal_spooler_jobs (classification_category, entry_date);
