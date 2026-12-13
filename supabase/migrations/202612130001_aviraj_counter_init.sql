-- AVIRAJ COUNTER — Optional PostgreSQL / Supabase Migration
-- Use this file if deploying Static Frontend (StableServer Enhance) + Supabase Free Tier.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.admin_users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    auth_user_id UUID UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    full_name TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.counter_settings (
    id INTEGER PRIMARY KEY DEFAULT 1,
    price_per_sheet_paise INTEGER NOT NULL DEFAULT 1000 CHECK (price_per_sheet_paise >= 100),
    max_file_size_mb INTEGER NOT NULL DEFAULT 5 CHECK (max_file_size_mb BETWEEN 1 AND 25),
    max_upload_files INTEGER NOT NULL DEFAULT 20 CHECK (max_upload_files BETWEEN 1 AND 50),
    max_copies INTEGER NOT NULL DEFAULT 50 CHECK (max_copies BETWEEN 1 AND 200),
    accepted_types TEXT NOT NULL DEFAULT 'application/pdf,image/jpeg,image/png',
    business_upi_id TEXT NOT NULL DEFAULT '',
    business_upi_name TEXT NOT NULL DEFAULT 'AVIRAJ GYAN SETU',
    static_qr_storage_path TEXT NOT NULL DEFAULT '',
    upi_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    cash_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    order_expiry_minutes INTEGER NOT NULL DEFAULT 60,
    selected_printer_name TEXT NOT NULL DEFAULT 'Brother DCP-B7640DWB',
    printer_connection_mode TEXT NOT NULL DEFAULT 'WIFI' CHECK (printer_connection_mode IN ('USB', 'WIFI')),
    default_print_mode TEXT NOT NULL DEFAULT 'SIMPLEX' CHECK (default_print_mode IN ('SIMPLEX', 'DUPLEX')),
    document_retention_hours INTEGER NOT NULL DEFAULT 24,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT single_counter_settings CHECK (id = 1)
);

INSERT INTO public.counter_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.print_orders (
    id BIGSERIAL PRIMARY KEY,
    order_code TEXT UNIQUE NOT NULL,
    customer_name TEXT,
    customer_mobile TEXT,
    customer_token_hash TEXT NOT NULL,
    total_a4_sheets INTEGER NOT NULL CHECK (total_a4_sheets >= 1),
    copies INTEGER NOT NULL DEFAULT 1 CHECK (copies >= 1),
    rate_per_sheet_paise INTEGER NOT NULL CHECK (rate_per_sheet_paise >= 100),
    total_amount_paise INTEGER NOT NULL CHECK (total_amount_paise >= 100),
    print_mode TEXT NOT NULL DEFAULT 'SIMPLEX' CHECK (print_mode IN ('SIMPLEX', 'DUPLEX')),
    merged_print_pdf_path TEXT NOT NULL,
    payment_mode TEXT NOT NULL DEFAULT 'UNSELECTED' CHECK (payment_mode IN ('UNSELECTED', 'UPI_QR', 'CASH')),
    payment_status TEXT NOT NULL DEFAULT 'PAYMENT_PENDING' CHECK (
        payment_status IN (
            'PAYMENT_PENDING', 'SCREENSHOT_SUBMITTED', 'ADMIN_VERIFICATION_PENDING',
            'PAYMENT_APPROVED', 'PAYMENT_REJECTED', 'CASH_PENDING', 'CASH_RECEIVED',
            'EXPIRED', 'REFUNDED'
        )
    ),
    upi_utr_reference TEXT,
    screenshot_submitted_at TIMESTAMPTZ,
    payment_rejection_reason TEXT,
    verified_by_admin_id UUID REFERENCES public.admin_users(id),
    verified_by_admin_name TEXT,
    verified_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ NOT NULL,
    print_status TEXT NOT NULL DEFAULT 'AWAITING_PAYMENT' CHECK (
        print_status IN ('AWAITING_PAYMENT', 'PRINT_QUEUED', 'PRINTING', 'SPOOLER_SUBMITTED', 'COMPLETED', 'FAILED')
    ),
    print_error_message TEXT,
    cancelled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.print_order_items (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES public.print_orders(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    doc_category TEXT NOT NULL DEFAULT 'GENERAL' CHECK (doc_category IN ('GENERAL', 'AADHAAR_PAIR', 'PAN', 'CERTIFICATE', 'MARKSHEET')),
    front_source_path TEXT,
    back_source_path TEXT,
    aadhaar_uncertain BOOLEAN NOT NULL DEFAULT FALSE,
    raw_page_count INTEGER NOT NULL,
    actual_a4_sheets INTEGER NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.order_payment_proofs (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES public.print_orders(id) ON DELETE CASCADE,
    storage_path TEXT NOT NULL,
    original_filename TEXT NOT NULL,
    detected_mime TEXT NOT NULL,
    file_size_bytes INTEGER NOT NULL,
    upi_utr_reference TEXT,
    is_latest BOOLEAN NOT NULL DEFAULT TRUE,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.print_jobs (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT UNIQUE NOT NULL REFERENCES public.print_orders(id) ON DELETE CASCADE,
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
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.agent_heartbeats (
    agent_id TEXT PRIMARY KEY,
    printer_name TEXT NOT NULL,
    printer_online BOOLEAN NOT NULL DEFAULT FALSE,
    printer_status_text TEXT NOT NULL DEFAULT 'Offline',
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.counter_audit_logs (
    id BIGSERIAL PRIMARY KEY,
    actor_type TEXT NOT NULL CHECK (actor_type IN ('ADMIN', 'CUSTOMER', 'AGENT', 'SYSTEM')),
    actor_identifier TEXT NOT NULL,
    action TEXT NOT NULL,
    order_id BIGINT REFERENCES public.print_orders(id) ON DELETE SET NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.counter_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.print_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.print_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_payment_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.print_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_heartbeats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.counter_audit_logs ENABLE ROW LEVEL SECURITY;

INSERT INTO storage.buckets (id, name, public)
VALUES
    ('print-docs', 'print-docs', FALSE),
    ('payment-proofs', 'payment-proofs', FALSE),
    ('business-qr', 'business-qr', FALSE)
ON CONFLICT (id) DO UPDATE SET public = FALSE;
