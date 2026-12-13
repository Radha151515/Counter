-- AVIRAJ COUNTER — Additive Migration 004: Complete Printing & Photocopy Accounting, Rates, and Hardware Counter Snapshots
-- Strictly additive. Preserves all existing orders, UPI/Cash verification, PVC jobs, direct jobs, and audit logs.

PRAGMA foreign_keys = ON;

-- 1. Separate Service Pricing Rates (editing rates NEVER alters historical accounting_entries)
CREATE TABLE IF NOT EXISTS accounting_rates (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    a4_bw_paise INTEGER NOT NULL DEFAULT 1000,
    a4_color_paise INTEGER NOT NULL DEFAULT 2000,
    photocopy_single_paise INTEGER NOT NULL DEFAULT 200,
    photocopy_double_paise INTEGER NOT NULL DEFAULT 300,
    passport_sheet_paise INTEGER NOT NULL DEFAULT 5000,
    pvc_card_paise INTEGER NOT NULL DEFAULT 5000,
    other_photo_paise INTEGER NOT NULL DEFAULT 3000,
    updated_by_admin TEXT NOT NULL DEFAULT 'SYSTEM',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO accounting_rates (id) VALUES (1);

-- 2. Unified, Duplicate-Proof Printing & Photocopy Accounting Ledger (6 separated service categories)
CREATE TABLE IF NOT EXISTS accounting_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_code TEXT UNIQUE NOT NULL,
    dedupe_key TEXT UNIQUE NOT NULL,
    source_type TEXT NOT NULL CHECK (
        source_type IN ('ORDER_A4', 'PVC_STUDIO', 'PASSPORT_STUDIO', 'MANUAL_PHOTOCOPY', 'MANUAL_ENTRY')
    ),
    source_ref_id TEXT,
    service_type TEXT NOT NULL CHECK (
        service_type IN (
            'CUSTOMER_DOC_PRINT',
            'PHOTOCOPY_SINGLE',
            'PHOTOCOPY_DOUBLE',
            'PASSPORT_PHOTO',
            'PVC_CARD',
            'OTHER_PHOTO'
        )
    ),
    printer_role TEXT NOT NULL CHECK (printer_role IN ('BROTHER_A4', 'EPSON_L8050', 'OTHER')),
    printer_name TEXT NOT NULL,
    color_mode TEXT NOT NULL DEFAULT 'BW' CHECK (color_mode IN ('BW', 'COLOR')),
    duplex_mode TEXT NOT NULL DEFAULT 'SIMPLEX' CHECK (duplex_mode IN ('SIMPLEX', 'DUPLEX')),
    paper_size TEXT NOT NULL DEFAULT 'A4',
    copies INTEGER NOT NULL DEFAULT 1 CHECK (copies >= 1),
    pages_per_copy INTEGER NOT NULL DEFAULT 1 CHECK (pages_per_copy >= 1),
    total_printed_pages INTEGER NOT NULL DEFAULT 1 CHECK (total_printed_pages >= 0),
    actual_sheets_used INTEGER NOT NULL DEFAULT 1 CHECK (actual_sheets_used >= 0),
    passport_photos_count INTEGER NOT NULL DEFAULT 0 CHECK (passport_photos_count >= 0),
    pvc_cards_count INTEGER NOT NULL DEFAULT 0 CHECK (pvc_cards_count >= 0),
    photo_4x6_sheets_count INTEGER NOT NULL DEFAULT 0 CHECK (photo_4x6_sheets_count >= 0),
    rate_paise INTEGER NOT NULL DEFAULT 0 CHECK (rate_paise >= 0),
    amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (amount_paise >= 0),
    payment_mode TEXT NOT NULL DEFAULT 'CASH' CHECK (
        payment_mode IN ('CASH', 'UPI_QR', 'UNPAID', 'INTERNAL_TEST')
    ),
    print_status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (
        print_status IN (
            'QUEUED', 'DISPATCHED', 'PRINTING', 'SPOOLER_SUBMITTED',
            'SPOOLER_DELIVERED', 'COMPLETED', 'FAILED', 'CANCELLED'
        )
    ),
    verification_level TEXT NOT NULL DEFAULT 'CONFIRMED_MANUAL' CHECK (
        verification_level IN ('SUBMITTED', 'SPOOLED', 'PRINTER_REPORTED', 'CONFIRMED_MANUAL')
    ),
    hardware_reconciled INTEGER NOT NULL DEFAULT 0 CHECK (hardware_reconciled IN (0, 1)),
    notes TEXT,
    created_by_admin TEXT NOT NULL DEFAULT 'SYSTEM',
    entry_date TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_accounting_entries_date ON accounting_entries (entry_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_accounting_entries_service ON accounting_entries (service_type, entry_date);
CREATE INDEX IF NOT EXISTS idx_accounting_entries_printer ON accounting_entries (printer_role, entry_date);
CREATE INDEX IF NOT EXISTS idx_accounting_entries_status ON accounting_entries (print_status, entry_date);
CREATE INDEX IF NOT EXISTS idx_accounting_entries_payment ON accounting_entries (payment_mode, entry_date);

-- 3. Automatic Printer Hardware Counter & Spooler Snapshots (Opening/Closing daily odometer where hardware supports it)
CREATE TABLE IF NOT EXISTS printer_counter_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    snapshot_date TEXT NOT NULL,
    printer_role TEXT NOT NULL CHECK (printer_role IN ('BROTHER_A4', 'EPSON_L8050')),
    printer_name TEXT NOT NULL,
    source_method TEXT NOT NULL CHECK (
        source_method IN ('SNMP_MIB2', 'PRINTER_WEB_STATUS', 'WINDOWS_SPOOLER', 'MANUAL_READING')
    ),
    hardware_verified INTEGER NOT NULL DEFAULT 0 CHECK (hardware_verified IN (0, 1)),
    total_page_counter INTEGER,
    copy_page_counter INTEGER,
    print_page_counter INTEGER,
    spooler_jobs_submitted INTEGER NOT NULL DEFAULT 0,
    spooler_pages_spooled INTEGER NOT NULL DEFAULT 0,
    device_ip TEXT,
    diagnostic_note TEXT,
    agent_id TEXT,
    recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_counter_snapshots_date_role ON printer_counter_snapshots (snapshot_date, printer_role, recorded_at);
