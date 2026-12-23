-- 008_payment_approval_auto_print.sql
-- Additive migration for Admin Payment Approval Based Auto Print.
-- Preserves all existing tables, columns, records, and constraints.
-- Column additions on print_orders and print_jobs are executed idempotently
-- by ensureColumn() in server/db.ts so re-running startup never fails on SQLite.

CREATE TABLE IF NOT EXISTS payment_approval_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES print_orders(id) ON DELETE CASCADE,
  order_code TEXT NOT NULL,
  payment_mode TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  idempotency_key TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('APPROVED_AND_QUEUED', 'DUPLICATE_BLOCKED', 'DENIED', 'FAILED')),
  print_job_id INTEGER,
  assigned_printer TEXT,
  printer_role TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_payment_approval_events_order ON payment_approval_events(order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_approval_events_idem ON payment_approval_events(idempotency_key);
