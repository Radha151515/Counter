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

// Additive columns on agent_heartbeats for dual printer reporting (Brother A4 + Epson L8050 PVC)
ensureColumn('agent_heartbeats', 'pvc_printer_name', "TEXT NOT NULL DEFAULT 'EPSON L8050 Series'");
ensureColumn('agent_heartbeats', 'pvc_printer_online', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('agent_heartbeats', 'pvc_printer_status_text', "TEXT NOT NULL DEFAULT 'Not Configured'");
ensureColumn('agent_heartbeats', 'installed_printers_json', "TEXT NOT NULL DEFAULT '[]'");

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
  updated_by: string | null;
  updated_at: string;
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

export function getSettings(): CounterSettingsRow {
  return db.prepare('SELECT * FROM counter_settings WHERE id = 1').get() as CounterSettingsRow;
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
