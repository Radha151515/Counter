import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.env.AVIRAJ_DATA_DIR || './private_data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'aviraj_counter.db');
export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

// Run additive migrations idempotently
const migrationFiles = [
  './db/migrations/001_aviraj_counter_init.sql',
  './db/migrations/002_epson_l8050_pvc_preset.sql',
  './db/migrations/003_dual_printer_diagnostics.sql',
  './db/migrations/004_printing_photocopy_accounting.sql',
  './db/migrations/005_important_document_library.sql',
  './db/migrations/006_universal_print_monitor.sql',
  './db/migrations/007_barcode_billing_upi.sql',
  './db/migrations/008_payment_approval_auto_print.sql',
];
for (const rel of migrationFiles) {
  const migrationSql = fs.readFileSync(path.resolve(rel), 'utf8');
  db.exec(migrationSql);
}

// Additive column helper (idempotent on existing SQLite databases)
function ensureColumn(tableName: string, columnName: string, definitionSql: string) {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definitionSql}`);
  }
}

// Additive columns on counter_settings for EPSON L8050 PVC ID CARD Preset
ensureColumn('counter_settings', 'pvc_printer_preset', "TEXT NOT NULL DEFAULT 'EPSON_L8050_PVC'");
ensureColumn('counter_settings', 'pvc_printer_name', "TEXT NOT NULL DEFAULT 'EPSON L8050 Series'");
ensureColumn('counter_settings', 'pvc_card_width_mm', 'REAL NOT NULL DEFAULT 86.0');
ensureColumn('counter_settings', 'pvc_card_height_mm', 'REAL NOT NULL DEFAULT 54.0');
ensureColumn('counter_settings', 'pvc_orientation', "TEXT NOT NULL DEFAULT 'LANDSCAPE'");
ensureColumn('counter_settings', 'pvc_print_quality', "TEXT NOT NULL DEFAULT 'HIGH'");
ensureColumn('counter_settings', 'pvc_default_side_mode', "TEXT NOT NULL DEFAULT 'BOTH_MANUAL_DUPLEX'");
ensureColumn('counter_settings', 'pvc_manual_duplex_confirm', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('counter_settings', 'pvc_tray_verified', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('counter_settings', 'pvc_preferred_default', 'INTEGER NOT NULL DEFAULT 1');

// Additive columns on counter_settings for Brother A4 & Public Counter QR URL
ensureColumn('counter_settings', 'public_counter_url', "TEXT NOT NULL DEFAULT ''");
ensureColumn('counter_settings', 'brother_paper_size', "TEXT NOT NULL DEFAULT 'A4'");
ensureColumn('counter_settings', 'brother_orientation', "TEXT NOT NULL DEFAULT 'PORTRAIT'");
ensureColumn('counter_settings', 'brother_print_quality', "TEXT NOT NULL DEFAULT 'STANDARD_BW'");
ensureColumn('counter_settings', 'epson_passport_paper_size', "TEXT NOT NULL DEFAULT '4x6'");
ensureColumn('counter_settings', 'epson_passport_quality', "TEXT NOT NULL DEFAULT 'BEST_PHOTO'");

// Additive columns on agent_heartbeats for dual printer reporting (Brother A4 + Epson L8050 PVC)
ensureColumn('agent_heartbeats', 'pvc_printer_name', "TEXT NOT NULL DEFAULT 'EPSON L8050 Series'");
ensureColumn('agent_heartbeats', 'pvc_printer_online', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('agent_heartbeats', 'pvc_printer_status_text', "TEXT NOT NULL DEFAULT 'Not Configured'");
ensureColumn('agent_heartbeats', 'installed_printers_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('agent_heartbeats', 'installed_printers_detail_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('agent_heartbeats', 'agent_version', "TEXT NOT NULL DEFAULT ''");
ensureColumn('agent_heartbeats', 'hostname', "TEXT NOT NULL DEFAULT ''");
ensureColumn('agent_heartbeats', 'os_info', "TEXT NOT NULL DEFAULT ''");

// Additive column on direct_print_jobs for Simplex/Duplex selection from Document Library
ensureColumn('direct_print_jobs', 'print_mode', "TEXT NOT NULL DEFAULT 'SIMPLEX'");

// Additive columns on agent_heartbeats for Universal Spooler Monitor & Windows Service telemetry
ensureColumn('agent_heartbeats', 'spooler_monitor_active', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('agent_heartbeats', 'running_as_service', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('agent_heartbeats', 'event_log_monitor_active', 'INTEGER NOT NULL DEFAULT 0');

// Additive column on counter_settings: Admin authorization toggle for customer-facing Universal ID Card Maker
ensureColumn('counter_settings', 'id_card_customer_enabled', 'INTEGER NOT NULL DEFAULT 0');

// Additive columns on accounting_entries for strict payment verification, physical PVC confirmation, and legacy audit review
ensureColumn('accounting_entries', 'payment_verification_status', "TEXT NOT NULL DEFAULT 'LEGACY_REVIEW'");
ensureColumn('accounting_entries', 'payment_verified_at', 'TEXT');
ensureColumn('accounting_entries', 'payment_verified_by', 'TEXT');
ensureColumn('accounting_entries', 'physical_confirmed', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('accounting_entries', 'physical_confirmed_at', 'TEXT');
ensureColumn('accounting_entries', 'physical_confirmed_by', 'TEXT');
ensureColumn('accounting_entries', 'needs_admin_review', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('accounting_entries', 'review_reason', 'TEXT');

// Additive columns on universal_spooler_jobs for strict payment verification and admin review tracking
ensureColumn('universal_spooler_jobs', 'payment_verification_status', "TEXT NOT NULL DEFAULT 'UNPAID'");
ensureColumn('universal_spooler_jobs', 'payment_verified_at', 'TEXT');
ensureColumn('universal_spooler_jobs', 'payment_verified_by', 'TEXT');
ensureColumn('universal_spooler_jobs', 'needs_admin_review', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('universal_spooler_jobs', 'review_reason', 'TEXT');

// Additive columns on important_document_print_links so print counts increment only on confirmed completion
ensureColumn('important_document_print_links', 'print_status', "TEXT NOT NULL DEFAULT 'QUEUED'");
ensureColumn('important_document_print_links', 'counted_in_doc_stats', 'INTEGER NOT NULL DEFAULT 0');

// Additive columns on print_orders for Admin Payment Approval Based Auto Print
ensureColumn('print_orders', 'canonical_payment_status', "TEXT NOT NULL DEFAULT 'PENDING'");
ensureColumn('print_orders', 'canonical_print_status', "TEXT NOT NULL DEFAULT 'WAITING_FOR_PAYMENT'");
ensureColumn('print_orders', 'service_type', "TEXT NOT NULL DEFAULT 'A4_DOCUMENT'");
ensureColumn('print_orders', 'printer_role', "TEXT NOT NULL DEFAULT 'BROTHER_A4'");
ensureColumn('print_orders', 'payment_confirmed_by_id', 'TEXT');
ensureColumn('print_orders', 'payment_confirmed_by_role', 'TEXT');
ensureColumn('print_orders', 'payment_approval_idempotency_key', 'TEXT');

// Additive columns on print_jobs for printer role routing and idempotency protection
ensureColumn('print_jobs', 'printer_role', "TEXT NOT NULL DEFAULT 'BROTHER_A4'");
ensureColumn('print_jobs', 'idempotency_key', 'TEXT');

// Unique partial indexes for duplicate approval / duplicate print job protection
db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_print_jobs_idempotency_key
    ON print_jobs(idempotency_key)
    WHERE idempotency_key IS NOT NULL AND idempotency_key != '';
  CREATE UNIQUE INDEX IF NOT EXISTS idx_print_orders_approval_idem_key
    ON print_orders(payment_approval_idempotency_key)
    WHERE payment_approval_idempotency_key IS NOT NULL AND payment_approval_idempotency_key != '';
`);

// Idempotent backfill of canonical statuses for pre-existing orders (safe on repeated startups)
db.exec(`
  UPDATE print_orders
  SET canonical_payment_status = CASE
    WHEN payment_status IN ('PAYMENT_APPROVED', 'CASH_RECEIVED') THEN 'PAID'
    WHEN payment_status = 'PAYMENT_REJECTED' THEN 'REJECTED'
    ELSE 'PENDING'
  END
  WHERE canonical_payment_status = 'PENDING'
    AND payment_status IN ('PAYMENT_APPROVED', 'CASH_RECEIVED', 'PAYMENT_REJECTED');

  UPDATE print_orders
  SET canonical_print_status = CASE
    WHEN print_status = 'COMPLETED' THEN 'PRINTED'
    WHEN print_status = 'FAILED' THEN 'FAILED'
    WHEN print_status IN ('PRINTING', 'SPOOLER_SUBMITTED') THEN 'PRINTING'
    WHEN print_status = 'PRINT_QUEUED' THEN 'QUEUED'
    ELSE 'WAITING_FOR_PAYMENT'
  END
  WHERE canonical_print_status = 'WAITING_FOR_PAYMENT'
    AND print_status IN ('COMPLETED', 'FAILED', 'PRINTING', 'SPOOLER_SUBMITTED', 'PRINT_QUEUED');

  UPDATE print_orders
  SET payment_confirmed_by_role = 'ADMIN'
  WHERE payment_confirmed_by_role IS NULL
    AND verified_by_admin IS NOT NULL
    AND payment_status IN ('PAYMENT_APPROVED', 'CASH_RECEIVED');
`);

// Isolated private records table for Universal ID Card Generator Studio outputs
db.exec(`
  CREATE TABLE IF NOT EXISTS id_card_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    card_code TEXT NOT NULL UNIQUE,
    owner_type TEXT NOT NULL CHECK (owner_type IN ('ADMIN', 'CUSTOMER')),
    owner_token_hash TEXT,
    category TEXT NOT NULL,
    orientation TEXT NOT NULL CHECK (orientation IN ('LANDSCAPE', 'PORTRAIT')),
    is_sample INTEGER NOT NULL DEFAULT 1,
    auth_attested INTEGER NOT NULL DEFAULT 0,
    holder_label TEXT NOT NULL DEFAULT '',
    organization_label TEXT NOT NULL DEFAULT '',
    card_number_masked TEXT NOT NULL DEFAULT '',
    front_jpg_relpath TEXT,
    back_jpg_relpath TEXT,
    pdf_relpath TEXT,
    created_by TEXT NOT NULL DEFAULT 'CUSTOMER',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_id_card_records_owner_hash ON id_card_records(owner_token_hash);
  CREATE INDEX IF NOT EXISTS idx_id_card_records_created ON id_card_records(created_at DESC);
`);

export interface InstalledPrinterDetail {
  name: string;
  online: boolean;
  status_text: string;
  driver_name: string;
  port_name: string;
  is_default: boolean;
}

export interface CounterSettingsRow {
  id: number;
  price_per_sheet_paise: number;
  max_file_size_mb: number;
  max_upload_files: number;
  max_copies: number;
  accepted_types: string;
  business_upi_id: string;
  business_upi_name: string;
  static_qr_filename: string;
  static_qr_mime: string;
  upi_enabled: number;
  cash_enabled: number;
  order_expiry_minutes: number;
  selected_printer_name: string;
  printer_connection_mode: 'USB' | 'WIFI';
  default_print_mode: 'SIMPLEX' | 'DUPLEX';
  document_retention_hours: number;
  pvc_printer_preset: string;
  pvc_printer_name: string;
  pvc_card_width_mm: number;
  pvc_card_height_mm: number;
  pvc_orientation: 'LANDSCAPE';
  pvc_print_quality: 'STANDARD' | 'HIGH' | 'BEST_PHOTO';
  pvc_default_side_mode: 'BOTH_MANUAL_DUPLEX' | 'FRONT_ONLY' | 'BACK_ONLY';
  pvc_manual_duplex_confirm: number;
  pvc_tray_verified: number;
  pvc_preferred_default: number;
  public_counter_url: string;
  brother_paper_size: string;
  brother_orientation: 'PORTRAIT' | 'LANDSCAPE';
  brother_print_quality: 'DRAFT_BW' | 'STANDARD_BW' | 'HIGH_BW';
  epson_passport_paper_size: string;
  epson_passport_quality: 'STANDARD' | 'HIGH' | 'BEST_PHOTO';
  id_card_customer_enabled: number;
  updated_by: string | null;
  updated_at: string;
}

export interface IdCardRecordRow {
  id: number;
  card_code: string;
  owner_type: 'ADMIN' | 'CUSTOMER';
  owner_token_hash: string | null;
  category: string;
  orientation: 'LANDSCAPE' | 'PORTRAIT';
  is_sample: number;
  auth_attested: number;
  holder_label: string;
  organization_label: string;
  card_number_masked: string;
  front_jpg_relpath: string | null;
  back_jpg_relpath: string | null;
  pdf_relpath: string | null;
  created_by: string;
  created_at: string;
}

export interface PrintOrderRow {
  id: number;
  order_code: string;
  customer_name: string | null;
  customer_mobile: string | null;
  customer_token_hash: string;
  total_a4_sheets: number;
  copies: number;
  rate_per_sheet_paise: number;
  total_amount_paise: number;
  print_mode: 'SIMPLEX' | 'DUPLEX';
  merged_print_pdf_relpath: string;
  payment_mode: 'UNSELECTED' | 'UPI_QR' | 'CASH';
  payment_status: string;
  upi_utr_reference: string | null;
  screenshot_submitted_at: string | null;
  payment_rejection_reason: string | null;
  verified_by_admin: string | null;
  verified_at: string | null;
  expires_at: string;
  print_status: string;
  canonical_payment_status?: 'PENDING' | 'PAID' | 'REJECTED';
  canonical_print_status?: 'WAITING_FOR_PAYMENT' | 'QUEUED' | 'PRINTING' | 'PRINTED' | 'FAILED';
  service_type?: 'A4_DOCUMENT' | 'PVC_CARD' | 'OTHER';
  printer_role?: 'BROTHER_A4' | 'EPSON_L8050';
  payment_confirmed_by_id?: string | null;
  payment_confirmed_by_role?: string | null;
  payment_approval_idempotency_key?: string | null;
  print_error_message: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PrintOrderItemRow {
  id: number;
  order_id: number;
  display_name: string;
  doc_category: 'GENERAL' | 'AADHAAR_PAIR' | 'PAN' | 'CERTIFICATE' | 'MARKSHEET';
  front_source_relpath: string | null;
  back_source_relpath: string | null;
  aadhaar_uncertain: number;
  raw_page_count: number;
  actual_a4_sheets: number;
  sort_order: number;
  created_at: string;
}

export interface PvcPrintJobRow {
  id: number;
  job_code: string;
  idempotency_key: string;
  session_group_id: string;
  doc_type: string;
  side: 'FRONT' | 'BACK' | 'TEST';
  printer_preset: string;
  assigned_printer: string;
  card_width_mm: number;
  card_height_mm: number;
  orientation: 'LANDSCAPE';
  print_quality: 'STANDARD' | 'HIGH' | 'BEST_PHOTO';
  dpi: number;
  scale_percent: number;
  ephemeral_pdf_relpath: string;
  spooler_status: 'QUEUED' | 'DISPATCHED' | 'PRINTING' | 'SPOOLER_SUBMITTED' | 'SPOOLER_DELIVERED' | 'FAILED' | 'CANCELLED';
  spooler_job_id: string | null;
  spooler_message: string | null;
  physical_confirmed: number;
  physical_confirmed_at: string | null;
  physical_confirmed_by: string | null;
  attempts: number;
  created_by_admin: string;
  created_at: string;
  updated_at: string;
}

export interface DirectPrintJobRow {
  id: number;
  job_code: string;
  idempotency_key: string;
  job_type: 'BROTHER_TEST_PDF' | 'PASSPORT_4X6_SHEET' | 'ADMIN_DIRECT_PDF';
  printer_role: 'A4_BROTHER' | 'EPSON_PHOTO_4X6' | 'CUSTOM';
  assigned_printer: string;
  paper_size: string;
  orientation: 'PORTRAIT' | 'LANDSCAPE';
  color_mode: 'MONOCHROME' | 'COLOR';
  print_quality: string;
  copies: number;
  scale_percent: number;
  print_mode?: 'SIMPLEX' | 'DUPLEX';
  pdf_relpath: string;
  job_status: 'QUEUED' | 'DISPATCHED' | 'PRINTING' | 'SPOOLER_SUBMITTED' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  spooler_job_id: string | null;
  spooler_message: string | null;
  attempts: number;
  created_by_admin: string;
  created_at: string;
  updated_at: string;
}

export type ImportantDocumentCategory =
  | 'AADHAAR'
  | 'PAN'
  | 'JAN_AADHAAR'
  | 'GOVT_CERTIFICATES'
  | 'GST_UDYAM_FSSAI'
  | 'BANKING'
  | 'APPLICATIONS_FORMS'
  | 'PERSONAL'
  | 'OTHER';

export interface ImportantDocumentRow {
  id: number;
  doc_code: string;
  document_name: string;
  category: ImportantDocumentCategory;
  description: string;
  customer_reference_name: string;
  reference_number_masked: string;
  reference_number_hash: string;
  reference_last4: string;
  current_version_number: number;
  current_version_id: number | null;
  total_prints: number;
  last_printed_at: string | null;
  uploaded_date: string;
  created_by_admin: string;
  updated_by_admin: string;
  created_at: string;
  updated_at: string;
}

export interface ImportantDocumentVersionRow {
  id: number;
  document_id: number;
  version_number: number;
  original_filename: string;
  detected_mime: 'application/pdf' | 'image/jpeg' | 'image/png';
  file_size_bytes: number;
  page_count: number;
  sha256_checksum: string;
  storage_relpath: string;
  change_note: string;
  uploaded_by_admin: string;
  created_at: string;
}

export interface ImportantDocumentSettingsRow {
  id: number;
  retention_policy_days: number;
  auto_backup_reminder_days: number;
  max_file_size_mb: number;
  allowed_delete_role: string;
  last_backup_at: string | null;
  last_backup_filename: string | null;
  last_backup_by: string | null;
  updated_by_admin: string;
  updated_at: string;
}

export interface ImportantDocumentPrintLinkRow {
  id: number;
  document_id: number;
  version_id: number;
  job_source: 'DIRECT_JOB' | 'PVC_JOB';
  job_ref_id: number;
  job_code: string;
  printer_name: string;
  paper_size: string;
  pages_selected: string;
  pages_per_copy: number;
  copies: number;
  actual_sheets_used: number;
  service_type: string;
  accounting_dedupe_key: string;
  print_status: string;
  counted_in_doc_stats: number;
  created_by_admin: string;
  created_at: string;
}

export type AccountingServiceType =
  | 'CUSTOMER_DOC_PRINT'
  | 'PHOTOCOPY_SINGLE'
  | 'PHOTOCOPY_DOUBLE'
  | 'PASSPORT_PHOTO'
  | 'PVC_CARD'
  | 'OTHER_PHOTO';

export type AccountingPrinterRole = 'BROTHER_A4' | 'EPSON_L8050' | 'OTHER';

export type AccountingVerificationLevel =
  | 'SUBMITTED'
  | 'SPOOLED'
  | 'PRINTER_REPORTED'
  | 'CONFIRMED_MANUAL';

export type PaymentVerificationStatus =
  | 'UNPAID'
  | 'PENDING_VERIFICATION'
  | 'CASH_CONFIRMED'
  | 'UPI_VERIFIED'
  | 'INTERNAL_TEST'
  | 'LEGACY_REVIEW';

export interface AccountingRatesRow {
  id: number;
  a4_bw_paise: number;
  a4_color_paise: number;
  photocopy_single_paise: number;
  photocopy_double_paise: number;
  passport_sheet_paise: number;
  pvc_card_paise: number;
  other_photo_paise: number;
  updated_by_admin: string;
  updated_at: string;
}

export interface AccountingEntryRow {
  id: number;
  entry_code: string;
  dedupe_key: string;
  source_type: 'ORDER_A4' | 'PVC_STUDIO' | 'PASSPORT_STUDIO' | 'MANUAL_PHOTOCOPY' | 'MANUAL_ENTRY';
  source_ref_id: string | null;
  service_type: AccountingServiceType;
  printer_role: AccountingPrinterRole;
  printer_name: string;
  color_mode: 'BW' | 'COLOR';
  duplex_mode: 'SIMPLEX' | 'DUPLEX';
  paper_size: string;
  copies: number;
  pages_per_copy: number;
  total_printed_pages: number;
  actual_sheets_used: number;
  passport_photos_count: number;
  pvc_cards_count: number;
  photo_4x6_sheets_count: number;
  rate_paise: number;
  amount_paise: number;
  payment_mode: 'CASH' | 'UPI_QR' | 'UNPAID' | 'INTERNAL_TEST';
  payment_verification_status: PaymentVerificationStatus;
  payment_verified_at: string | null;
  payment_verified_by: string | null;
  physical_confirmed: number;
  physical_confirmed_at: string | null;
  physical_confirmed_by: string | null;
  needs_admin_review: number;
  review_reason: string | null;
  print_status:
    | 'QUEUED'
    | 'DISPATCHED'
    | 'PRINTING'
    | 'SPOOLER_SUBMITTED'
    | 'SPOOLER_DELIVERED'
    | 'COMPLETED'
    | 'FAILED'
    | 'CANCELLED';
  verification_level: AccountingVerificationLevel;
  hardware_reconciled: number;
  notes: string | null;
  created_by_admin: string;
  entry_date: string;
  created_at: string;
  updated_at: string;
}

export interface PrinterCounterSnapshotRow {
  id: number;
  snapshot_date: string;
  printer_role: 'BROTHER_A4' | 'EPSON_L8050';
  printer_name: string;
  source_method: 'SNMP_MIB2' | 'PRINTER_WEB_STATUS' | 'WINDOWS_SPOOLER' | 'MANUAL_READING';
  hardware_verified: number;
  total_page_counter: number | null;
  copy_page_counter: number | null;
  print_page_counter: number | null;
  spooler_jobs_submitted: number;
  spooler_pages_spooled: number;
  device_ip: string | null;
  diagnostic_note: string | null;
  agent_id: string | null;
  recorded_at: string;
}

export type UniversalPrintCategory =
  | 'A4_DOCUMENT'
  | 'PAN_AADHAAR_DOCUMENT'
  | 'PVC_CARD'
  | 'PASSPORT_PHOTO'
  | 'PHOTO_4X6_SHEET'
  | 'OTHER_PHOTO'
  | 'UNKNOWN_PRINT';

export interface UniversalSpoolerJobRow {
  id: number;
  monitor_code: string;
  dedupe_key: string;
  agent_id: string;
  host_name: string;
  windows_job_id: number;
  printer_name: string;
  printer_role: AccountingPrinterRole;
  origin_channel: 'EXTERNAL_APP' | 'AVIRAJ_AGENT';
  linked_aviraj_job_code: string | null;
  source_app: string;
  document_title_sanitized: string;
  windows_user: string;
  submitted_at: string;
  entry_date: string;
  pages_per_copy: number;
  copies: number;
  total_pages: number;
  actual_sheets_used: number;
  paper_size: string;
  color_mode: 'BW' | 'COLOR' | 'UNKNOWN';
  duplex_mode: 'SIMPLEX' | 'DUPLEX';
  job_status: 'SPOOLER_SUBMITTED' | 'SPOOLER_DELIVERED' | 'FAILED' | 'CANCELLED';
  verification_level: AccountingVerificationLevel;
  classification_category: UniversalPrintCategory;
  classification_reason: string;
  accounting_service_type: AccountingServiceType;
  estimated_amount_paise: number;
  recorded_amount_paise: number;
  payment_mode: 'CASH' | 'UPI_QR' | 'UNPAID' | 'INTERNAL_TEST';
  payment_verification_status: PaymentVerificationStatus;
  payment_verified_at: string | null;
  payment_verified_by: string | null;
  needs_admin_review: number;
  review_reason: string | null;
  capture_source: 'SPOOLER_POLL' | 'WINDOWS_EVENT_LOG' | 'BOTH';
  status_message: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

export function getSettings(): CounterSettingsRow {
  return db.prepare('SELECT * FROM counter_settings WHERE id = 1').get() as CounterSettingsRow;
}

export function getAccountingRates(): AccountingRatesRow {
  return db.prepare('SELECT * FROM accounting_rates WHERE id = 1').get() as AccountingRatesRow;
}

export function getImportantDocumentSettings(): ImportantDocumentSettingsRow {
  return db.prepare('SELECT * FROM important_document_settings WHERE id = 1').get() as ImportantDocumentSettingsRow;
}

export function logAudit(
  actorType: 'ADMIN' | 'CUSTOMER' | 'AGENT' | 'SYSTEM',
  actorIdentifier: string,
  action: string,
  orderId: number | null,
  details: Record<string, unknown>,
) {
  db.prepare(
    `INSERT INTO counter_audit_logs (actor_type, actor_identifier, action, order_id, details_json)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(actorType, actorIdentifier, action, orderId, JSON.stringify(details));
}
