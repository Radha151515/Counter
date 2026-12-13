-- AVIRAJ COUNTER — Additive Migration 002: EPSON L8050 PVC ID CARD Printer Preset & Two-Pass Print Queue
-- Preserves all existing Brother DCP-B7640DWB A4 order tables & data untouched.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS pvc_print_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_code TEXT UNIQUE NOT NULL,
    idempotency_key TEXT UNIQUE NOT NULL,
    session_group_id TEXT NOT NULL,
    doc_type TEXT NOT NULL DEFAULT 'AADHAAR',
    side TEXT NOT NULL CHECK (side IN ('FRONT', 'BACK', 'TEST')),
    printer_preset TEXT NOT NULL DEFAULT 'EPSON_L8050_PVC',
    assigned_printer TEXT NOT NULL DEFAULT 'EPSON L8050 Series',
    card_width_mm REAL NOT NULL DEFAULT 86.0,
    card_height_mm REAL NOT NULL DEFAULT 54.0,
    orientation TEXT NOT NULL DEFAULT 'LANDSCAPE' CHECK (orientation IN ('LANDSCAPE')),
    print_quality TEXT NOT NULL DEFAULT 'HIGH' CHECK (print_quality IN ('STANDARD', 'HIGH', 'BEST_PHOTO')),
    dpi INTEGER NOT NULL DEFAULT 300,
    scale_percent INTEGER NOT NULL DEFAULT 100,
    ephemeral_pdf_relpath TEXT NOT NULL,
    spooler_status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (
        spooler_status IN ('QUEUED', 'DISPATCHED', 'PRINTING', 'SPOOLER_SUBMITTED', 'SPOOLER_DELIVERED', 'FAILED', 'CANCELLED')
    ),
    spooler_job_id TEXT,
    spooler_message TEXT,
    physical_confirmed INTEGER NOT NULL DEFAULT 0,
    physical_confirmed_at TEXT,
    physical_confirmed_by TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_by_admin TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_pvc_print_jobs_status ON pvc_print_jobs (spooler_status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_pvc_print_jobs_session ON pvc_print_jobs (session_group_id, created_at DESC);
