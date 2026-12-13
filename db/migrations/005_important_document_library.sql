-- AVIRAJ COUNTER — Additive Migration 005: Permanent Important Document Library
-- Strictly additive. Preserves all existing orders, accounting, PVC jobs, direct jobs, and audit logs.

PRAGMA foreign_keys = ON;

-- 1. Library Retention & Backup Settings (single row; NEVER silently deletes saved documents)
CREATE TABLE IF NOT EXISTS important_document_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    retention_policy_days INTEGER NOT NULL DEFAULT 0 CHECK (retention_policy_days >= 0),
    auto_backup_reminder_days INTEGER NOT NULL DEFAULT 7 CHECK (auto_backup_reminder_days >= 1),
    max_file_size_mb INTEGER NOT NULL DEFAULT 25 CHECK (max_file_size_mb >= 1 AND max_file_size_mb <= 50),
    allowed_delete_role TEXT NOT NULL DEFAULT 'ADMIN',
    last_backup_at TEXT,
    last_backup_filename TEXT,
    last_backup_by TEXT,
    updated_by_admin TEXT NOT NULL DEFAULT 'SYSTEM',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO important_document_settings (id) VALUES (1);

-- 2. Permanent Important Documents Master Table (Private Admin-Only Vault)
CREATE TABLE IF NOT EXISTS important_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    doc_code TEXT UNIQUE NOT NULL,
    document_name TEXT NOT NULL,
    category TEXT NOT NULL CHECK (
        category IN (
            'AADHAAR',
            'PAN',
            'JAN_AADHAAR',
            'GOVT_CERTIFICATES',
            'GST_UDYAM_FSSAI',
            'BANKING',
            'APPLICATIONS_FORMS',
            'PERSONAL',
            'OTHER'
        )
    ),
    description TEXT NOT NULL DEFAULT '',
    customer_reference_name TEXT NOT NULL DEFAULT '',
    reference_number_masked TEXT NOT NULL DEFAULT '',
    reference_number_hash TEXT NOT NULL DEFAULT '',
    reference_last4 TEXT NOT NULL DEFAULT '',
    current_version_number INTEGER NOT NULL DEFAULT 1,
    current_version_id INTEGER,
    total_prints INTEGER NOT NULL DEFAULT 0,
    last_printed_at TEXT,
    uploaded_date TEXT NOT NULL,
    created_by_admin TEXT NOT NULL,
    updated_by_admin TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_imp_docs_category ON important_documents (category, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_imp_docs_date ON important_documents (uploaded_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_imp_docs_ref_hash ON important_documents (reference_number_hash);
CREATE INDEX IF NOT EXISTS idx_imp_docs_ref_last4 ON important_documents (reference_last4);

-- 3. Immutable Version History for Every Document (Preserves all prior uploads/replacements)
CREATE TABLE IF NOT EXISTS important_document_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES important_documents(id) ON DELETE CASCADE,
    version_number INTEGER NOT NULL CHECK (version_number >= 1),
    original_filename TEXT NOT NULL,
    detected_mime TEXT NOT NULL CHECK (detected_mime IN ('application/pdf', 'image/jpeg', 'image/png')),
    file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes > 0),
    page_count INTEGER NOT NULL DEFAULT 1 CHECK (page_count >= 1),
    sha256_checksum TEXT NOT NULL,
    storage_relpath TEXT NOT NULL,
    change_note TEXT NOT NULL DEFAULT '',
    uploaded_by_admin TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (document_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_imp_doc_versions_doc ON important_document_versions (document_id, version_number DESC);

-- 4. Print History & Accounting Linkage for Important Document Library Prints
CREATE TABLE IF NOT EXISTS important_document_print_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES important_documents(id) ON DELETE CASCADE,
    version_id INTEGER NOT NULL REFERENCES important_document_versions(id) ON DELETE CASCADE,
    job_source TEXT NOT NULL CHECK (job_source IN ('DIRECT_JOB', 'PVC_JOB')),
    job_ref_id INTEGER NOT NULL,
    job_code TEXT NOT NULL,
    printer_name TEXT NOT NULL,
    paper_size TEXT NOT NULL,
    pages_selected TEXT NOT NULL DEFAULT 'ALL',
    pages_per_copy INTEGER NOT NULL DEFAULT 1,
    copies INTEGER NOT NULL DEFAULT 1,
    actual_sheets_used INTEGER NOT NULL DEFAULT 1,
    service_type TEXT NOT NULL,
    accounting_dedupe_key TEXT UNIQUE NOT NULL,
    created_by_admin TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_imp_doc_prints_doc ON important_document_print_links (document_id, created_at DESC);
