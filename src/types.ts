export interface PublicSettings {
  price_per_sheet_paise: number;
  max_file_size_mb: number;
  max_upload_files: number;
  max_copies: number;
  accepted_types: string;
  business_upi_id: string;
  business_upi_name: string;
  upi_enabled: boolean;
  cash_enabled: boolean;
  default_print_mode: 'SIMPLEX' | 'DUPLEX';
  has_business_qr: boolean;
  business_qr_url: string;
}

export interface CustomerOrderSummary {
  order_code: string;
  customer_name: string | null;
  total_a4_sheets: number;
  copies: number;
  rate_per_sheet_paise: number;
  total_amount_paise: number;
  print_mode: 'SIMPLEX' | 'DUPLEX';
  payment_mode: 'UNSELECTED' | 'UPI_QR' | 'CASH';
  payment_status: string;
  payment_rejection_reason: string | null;
  print_status: string;
  upi_utr_reference: string | null;
  screenshot_submitted_at: string | null;
  expires_at: string;
  created_at: string;
}

export interface OrderItemPublic {
  id?: number;
  display_name: string;
  doc_category: 'GENERAL' | 'AADHAAR_PAIR' | 'PAN' | 'CERTIFICATE' | 'MARKSHEET';
  actual_a4_sheets: number;
  aadhaar_uncertain?: boolean;
}

export interface ActiveCustomerOrderSession {
  token: string;
  order: CustomerOrderSummary;
  items: OrderItemPublic[];
}

export interface AdminOrderRecord extends CustomerOrderSummary {
  id: number;
  customer_mobile: string | null;
  verified_by_admin: string | null;
  verified_at: string | null;
  print_error_message: string | null;
  cancelled_at: string | null;
  items: OrderItemPublic[];
  latest_proof: {
    id: number;
    original_filename: string;
    detected_mime: string;
    file_size_bytes: number;
    uploaded_at: string;
  } | null;
  print_job: {
    id: number;
    job_status: string;
    attempts: number;
    spooler_message: string | null;
  } | null;
}

export interface PvcPrintJobRecord {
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
  spooler_status: 'QUEUED' | 'DISPATCHED' | 'PRINTING' | 'SPOOLER_SUBMITTED' | 'SPOOLER_DELIVERED' | 'FAILED' | 'CANCELLED';
  spooler_job_id: string | null;
  spooler_message: string | null;
  physical_confirmed: boolean;
  physical_confirmed_at: string | null;
  physical_confirmed_by: string | null;
  attempts: number;
  created_by_admin: string;
  created_at: string;
  updated_at: string;
}

export interface PvcPrinterSettings {
  pvc_printer_preset: string;
  pvc_printer_name: string;
  pvc_card_width_mm: number;
  pvc_card_height_mm: number;
  pvc_orientation: 'LANDSCAPE';
  pvc_print_quality: 'STANDARD' | 'HIGH' | 'BEST_PHOTO';
  pvc_default_side_mode: 'BOTH_MANUAL_DUPLEX' | 'FRONT_ONLY' | 'BACK_ONLY';
  pvc_manual_duplex_confirm: boolean;
  pvc_tray_verified: boolean;
  pvc_preferred_default: boolean;
}

export interface AdminDashboardData {
  admin: { name: string };
  agent_token_configured: boolean;
  summary: {
    todaysOrders: number;
    upiReceivedPaise: number;
    cashReceivedPaise: number;
    pendingPayments: number;
    totalSheets: number;
    totalRevenuePaise: number;
    completedPrints: number;
    failedPrints: number;
  };
  agent: {
    online: boolean;
    printer_name: string;
    printer_online: boolean;
    printer_status_text: string;
    pvc_printer_name: string;
    pvc_printer_online: boolean;
    pvc_printer_status_text: string;
    installed_printers: string[];
    last_seen_at: string | null;
  };
  settings: {
    price_per_sheet_paise: number;
    max_file_size_mb: number;
    max_upload_files: number;
    max_copies: number;
    accepted_types: string;
    business_upi_id: string;
    business_upi_name: string;
    upi_enabled: boolean;
    cash_enabled: boolean;
    selected_printer_name: string;
    printer_connection_mode: 'USB' | 'WIFI';
    default_print_mode: 'SIMPLEX' | 'DUPLEX';
    document_retention_hours: number;
    has_business_qr: boolean;
    business_qr_url: string;
  } & PvcPrinterSettings;
  orders: AdminOrderRecord[];
  pvc_print_jobs: PvcPrintJobRecord[];
  audit_logs: Array<{
    id: number;
    actor_type: string;
    actor_identifier: string;
    action: string;
    order_id: number | null;
    details_json: string;
    created_at: string;
  }>;
}
