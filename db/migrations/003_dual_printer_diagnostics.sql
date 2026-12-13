-- AVIRAJ COUNTER — Additive Migration 003: Dual-Printer Mapping, Direct Print Jobs (Brother A4 Test & Epson 4x6 Passport), and Diagnostics
-- Preserves all existing Brother A4 order tables, UPI/Cash payment verification, and Epson PVC tables untouched.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS direct_print_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_code TEXT UNIQUE NOT NULL,
    idempotency_key TEXT UNIQUE NOT NULL,
    job_type TEXT NOT NULL CHECK (job_type IN ('BROTHER_TEST_PDF', 'PASSPORT_4X6_SHEET', 'ADMIN_DIRECT_PDF')),
    printer_role TEXT NOT NULL CHECK (printer_role IN ('A4_BROTHER', 'EPSON_PHOTO_4X6', 'CUSTOM')),
    assigned_printer TEXT NOT NULL,
    paper_size TEXT NOT NULL DEFAULT 'A4',
    orientation TEXT NOT NULL DEFAULT 'PORTRAIT' CHECK (orientation IN ('PORTRAIT', 'LANDSCAPE')),
    color_mode TEXT NOT NULL DEFAULT 'MONOCHROME' CHECK (color_mode IN ('MONOCHROME', 'COLOR')),
    print_quality TEXT NOT NULL DEFAULT 'STANDARD',
    copies INTEGER NOT NULL DEFAULT 1 CHECK (copies >= 1 AND copies <= 50),
    scale_percent INTEGER NOT NULL DEFAULT 100,
    pdf_relpath TEXT NOT NULL,
    job_status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (
        job_status IN ('QUEUED', 'DISPATCHED', 'PRINTING', 'SPOOLER_SUBMITTED', 'COMPLETED', 'FAILED', 'CANCELLED')
    ),
    spooler_job_id TEXT,
    spooler_message TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_by_admin TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_direct_print_jobs_status ON direct_print_jobs (job_status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_direct_print_jobs_created ON direct_print_jobs (created_at DESC);
