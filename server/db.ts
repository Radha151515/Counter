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

const migrationPath = path.resolve('./db/migrations/001_aviraj_counter_init.sql');
const migrationSql = fs.readFileSync(migrationPath, 'utf8');
db.exec(migrationSql);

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
