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
  public_counter_url: string;
  id_card_customer_enabled?: boolean;
}

export interface IdCardSavedRecord {
  id: number;
  card_code: string;
  owner_type: 'ADMIN' | 'CUSTOMER';
  category: string;
  orientation: 'LANDSCAPE' | 'PORTRAIT';
  is_sample: boolean;
  auth_attested: boolean;
  holder_label: string;
  organization_label: string;
  card_number_masked: string;
  has_front_jpg: boolean;
  has_back_jpg: boolean;
  has_pdf: boolean;
  created_at: string;
}

export interface InstalledPrinterDetail {
  name: string;
  online: boolean;
  status_text: string;
  driver_name: string;
  port_name: string;
  is_default: boolean;
}

export interface CustomerOrderSummary {
  order_code: string;
  customer_name: string | null;
  total_a4_sheets: number;
  copies: number;
  rate_per_sheet_paise: number;
  total_amount_paise: number;
  print_mode: 'SIMPLEX' | 'DUPLEX';
  service_type?: 'A4_DOCUMENT' | 'PVC_CARD' | 'OTHER';
  printer_role?: 'BROTHER_A4' | 'EPSON_L8050';
  payment_mode: 'UNSELECTED' | 'UPI_QR' | 'CASH';
  payment_status: string;
  canonical_payment_status?: 'PENDING' | 'PAID' | 'REJECTED';
  payment_rejection_reason: string | null;
  print_status: string;
  canonical_print_status?: 'WAITING_FOR_PAYMENT' | 'QUEUED' | 'PRINTING' | 'PRINTED' | 'FAILED';
  upi_utr_reference: string | null;
  screenshot_submitted_at: string | null;
  verified_at?: string | null;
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
  payment_confirmed_by_id?: string | null;
  payment_confirmed_by_role?: string | null;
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
    assigned_printer: string;
    printer_role?: string;
    job_status: string;
    attempts: number;
    spooler_job_id: string | null;
    spooler_message: string | null;
    updated_at: string;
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

export interface DirectPrintJobRecord {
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
  job_status: 'QUEUED' | 'DISPATCHED' | 'PRINTING' | 'SPOOLER_SUBMITTED' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  spooler_job_id: string | null;
  spooler_message: string | null;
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

export interface DiagnosticsSummary {
  brother_mapped_detected: boolean;
  epson_mapped_detected: boolean;
  pending_jobs_count: number;
  failed_jobs_count: number;
  last_successful_job: {
    source: 'ORDER' | 'PVC' | 'DIRECT';
    job_code: string;
    printer_name: string;
    status: string;
    updated_at: string;
  } | null;
  failed_jobs: Array<{
    source: 'ORDER' | 'PVC' | 'DIRECT';
    id: number;
    job_code: string;
    printer_name: string;
    status: string;
    error_message: string;
    updated_at: string;
  }>;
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
    agent_id: string | null;
    agent_version: string;
    hostname: string;
    os_info: string;
    printer_name: string;
    printer_online: boolean;
    printer_status_text: string;
    pvc_printer_name: string;
    pvc_printer_online: boolean;
    pvc_printer_status_text: string;
    installed_printers: string[];
    installed_printers_detail: InstalledPrinterDetail[];
    last_seen_at: string | null;
  };
  diagnostics: DiagnosticsSummary;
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
    public_counter_url: string;
    brother_paper_size: string;
    brother_orientation: 'PORTRAIT' | 'LANDSCAPE';
    brother_print_quality: 'DRAFT_BW' | 'STANDARD_BW' | 'HIGH_BW';
    epson_passport_paper_size: string;
    epson_passport_quality: 'STANDARD' | 'HIGH' | 'BEST_PHOTO';
    id_card_customer_enabled?: boolean;
  } & PvcPrinterSettings;
  orders: AdminOrderRecord[];
  pvc_print_jobs: PvcPrintJobRecord[];
  direct_print_jobs: DirectPrintJobRecord[];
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

export type AccountingServiceType =
  | 'CUSTOMER_DOC_PRINT'
  | 'PHOTOCOPY_SINGLE'
  | 'PHOTOCOPY_DOUBLE'
  | 'PASSPORT_PHOTO'
  | 'PVC_CARD'
  | 'OTHER_PHOTO';

export interface AccountingRates {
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

export type UniversalPrintCategory =
  | 'A4_DOCUMENT'
  | 'PAN_AADHAAR_DOCUMENT'
  | 'PVC_CARD'
  | 'PASSPORT_PHOTO'
  | 'PHOTO_4X6_SHEET'
  | 'OTHER_PHOTO'
  | 'UNKNOWN_PRINT';

export type PaymentVerificationStatus =
  | 'UNPAID'
  | 'PENDING_VERIFICATION'
  | 'CASH_CONFIRMED'
  | 'UPI_VERIFIED'
  | 'INTERNAL_TEST'
  | 'LEGACY_REVIEW';

export interface UniversalSpoolerJob {
  id: number;
  monitor_code: string;
  dedupe_key: string;
  agent_id: string;
  host_name: string;
  windows_job_id: number;
  printer_name: string;
  printer_role: 'BROTHER_A4' | 'EPSON_L8050' | 'OTHER';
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
  verification_level: 'SUBMITTED' | 'SPOOLED' | 'CONFIRMED_MANUAL';
  classification_category: UniversalPrintCategory;
  classification_reason: string;
  accounting_service_type: AccountingServiceType;
  estimated_amount_paise: number;
  recorded_amount_paise: number;
  payment_mode: 'CASH' | 'UPI_QR' | 'UNPAID' | 'INTERNAL_TEST';
  payment_verification_status?: PaymentVerificationStatus;
  payment_verified_at?: string | null;
  payment_verified_by?: string | null;
  needs_admin_review?: number;
  review_reason?: string | null;
  capture_source: 'SPOOLER_POLL' | 'WINDOWS_EVENT_LOG' | 'BOTH';
  status_message: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface AccountingEntry {
  id: number;
  entry_code: string;
  dedupe_key: string;
  source_type: 'ORDER_A4' | 'PVC_STUDIO' | 'PASSPORT_STUDIO' | 'MANUAL_PHOTOCOPY' | 'MANUAL_ENTRY' | 'EXTERNAL_SPOOLER';
  source_ref_id: string | null;
  service_type: AccountingServiceType;
  printer_role: 'BROTHER_A4' | 'EPSON_L8050' | 'OTHER';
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
  payment_verification_status?: PaymentVerificationStatus;
  payment_verified_at?: string | null;
  payment_verified_by?: string | null;
  physical_confirmed?: number;
  physical_confirmed_at?: string | null;
  physical_confirmed_by?: string | null;
  needs_admin_review?: number;
  review_reason?: string | null;
  print_status: string;
  verification_level: 'SUBMITTED' | 'SPOOLED' | 'PRINTER_REPORTED' | 'CONFIRMED_MANUAL';
  hardware_reconciled: number;
  notes: string | null;
  created_by_admin: string;
  entry_date: string;
  created_at: string;
  updated_at: string;
  origin_channel?: 'AVIRAJ_QR_ORDER' | 'AVIRAJ_COUNTER' | 'EXTERNAL_APP';
  source_app?: string;
  classification_category?: UniversalPrintCategory;
  external_job_id?: number;
  windows_job_id?: number;
  estimated_amount_paise?: number;
}

export interface DailyAccountingRow {
  date: string;
  brother_opening_counter: number | null;
  brother_closing_counter: number | null;
  brother_counter_verified: boolean;
  brother_copy_delta: number | null;
  epson_opening_counter: number | null;
  epson_closing_counter: number | null;
  epson_counter_verified: boolean;
  total_print_jobs: number;
  total_printed_pages: number;
  total_a4_sheets: number;
  total_photocopy_pages: number;
  total_photocopy_sheets: number;
  total_passport_photo_sheets: number;
  total_passport_photos: number;
  total_pvc_cards: number;
  total_failed_jobs: number;
  total_cancelled_jobs?: number;
  total_pending_jobs?: number;
  pending_physical_confirmation_jobs?: number;
  total_revenue_paise: number;
  cash_collection_paise: number;
  upi_collection_paise: number;
  unpaid_paise?: number;
  pending_payment_verification_paise?: number;
  brother_pages: number;
  brother_revenue_paise: number;
  epson_jobs: number;
  epson_revenue_paise: number;
}

export interface HardwareCounterSnapshot {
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

export interface AccountingOverviewData {
  filters: {
    preset: string;
    date_from: string;
    date_to: string;
    daily_date: string;
    month: number;
    year: number;
    fy_start_year: number;
    year_mode: 'FY' | 'CALENDAR';
    printer: string;
    service_type: string;
    payment_mode: string;
    search: string;
  };
  rates: AccountingRates;
  summary: {
    total_print_jobs: number;
    successful_print_jobs: number;
    total_pending_jobs: number;
    total_printed_pages: number;
    total_a4_sheets: number;
    total_photocopy_pages: number;
    total_photocopy_sheets: number;
    total_passport_photos: number;
    total_pvc_cards: number;
    total_photo_4x6_sheets: number;
    total_failed_print_jobs: number;
    total_cancelled_print_jobs: number;
    pending_physical_confirmation_jobs: number;
    total_revenue_paise: number;
    cash_collection_paise: number;
    verified_cash_collection_paise: number;
    upi_collection_paise: number;
    verified_upi_collection_paise: number;
    unpaid_paise: number;
    pending_payment_verification_paise: number;
    pending_payment_verification_count: number;
    advance_verified_payment_paise: number;
    legacy_review_count: number;
    legacy_review_paise: number;
  };
  by_printer: {
    brother: {
      printer_name: string;
      total_jobs: number;
      printed_pages: number;
      a4_sheets: number;
      photocopy_pages: number;
      photocopy_sheets: number;
      failed_jobs: number;
      revenue_paise: number;
      cash_paise: number;
      upi_paise: number;
    };
    epson: {
      printer_name: string;
      total_jobs: number;
      printed_pages: number;
      passport_photos: number;
      photo_4x6_sheets: number;
      pvc_cards: number;
      other_photos: number;
      failed_jobs: number;
      revenue_paise: number;
      cash_paise: number;
      upi_paise: number;
    };
  };
  verification_breakdown: {
    jobs_submitted: number;
    pages_spooled: number;
    printer_reported_pages: number | null;
    printer_reported_copies: number | null;
    confirmed_manual_photocopies: number;
    hardware_reconciled_photocopies: number;
    unreconciled_hardware_copy_delta: number | null;
  };
  category_breakdown: Array<{
    service_type: AccountingServiceType;
    label_en: string;
    label_hi: string;
    jobs: number;
    failed_jobs: number;
    printed_pages: number;
    actual_sheets: number;
    passport_photos: number;
    pvc_cards: number;
    photo_4x6_sheets: number;
    revenue_paise: number;
    cash_paise: number;
    upi_paise: number;
  }>;
  daily_report: {
    selected_date: string;
    selected_day: DailyAccountingRow;
    rows: DailyAccountingRow[];
  };
  monthly_report: {
    month: number;
    year: number;
    label: string;
    summary: {
      total_a4_pages: number;
      total_a4_sheets: number;
      total_photocopy_pages: number;
      total_photocopy_sheets: number;
      total_passport_photo_sheets: number;
      total_passport_photos: number;
      total_pvc_cards: number;
      total_revenue_paise: number;
      cash_paise: number;
      upi_paise: number;
      brother_jobs: number;
      brother_pages: number;
      brother_sheets: number;
      brother_revenue_paise: number;
      epson_jobs: number;
      epson_pvc_cards: number;
      epson_passport_sheets: number;
      epson_revenue_paise: number;
    };
    daily_series: Array<{
      day: number;
      date: string;
      printed_pages: number;
      photocopy_pages: number;
      pvc_cards: number;
      passport_sheets: number;
      revenue_paise: number;
      cash_paise: number;
      upi_paise: number;
    }>;
  };
  yearly_report: {
    mode: 'FY' | 'CALENDAR';
    label: string;
    fy_start_year: number;
    calendar_year: number;
    date_from: string;
    date_to: string;
    summary: {
      total_annual_print_pages: number;
      total_annual_a4_sheets: number;
      total_annual_photocopy_pages: number;
      total_annual_photocopy_sheets: number;
      total_photo_copies: number;
      total_photo_4x6_sheets: number;
      total_pvc_cards: number;
      total_revenue_paise: number;
      cash_paise: number;
      upi_paise: number;
      brother_jobs: number;
      brother_pages: number;
      brother_sheets: number;
      brother_revenue_paise: number;
      epson_jobs: number;
      epson_pvc_cards: number;
      epson_passport_sheets: number;
      epson_revenue_paise: number;
    };
    months: Array<{
      ym: string;
      label: string;
      print_jobs: number;
      printed_pages: number;
      a4_pages: number;
      a4_sheets: number;
      photocopy_pages: number;
      photocopy_sheets: number;
      passport_photos: number;
      photo_4x6_sheets: number;
      other_photos: number;
      pvc_cards: number;
      revenue_paise: number;
      cash_paise: number;
      upi_paise: number;
      brother_pages: number;
      brother_revenue_paise: number;
      epson_jobs: number;
      epson_revenue_paise: number;
    }>;
  };
  hardware_telemetry: {
    brother: {
      printer_name: string;
      latest: HardwareCounterSnapshot | null;
      supports_snmp_note: string;
    };
    epson: {
      printer_name: string;
      latest: HardwareCounterSnapshot | null;
      supports_snmp_note: string;
    };
    recent_snapshots: HardwareCounterSnapshot[];
  };
  universal_monitor?: {
    agent_monitor_status: {
      online: boolean;
      agent_id: string | null;
      agent_version: string;
      hostname: string;
      spooler_monitor_active: boolean;
      running_as_service: boolean;
      event_log_monitor_active: boolean;
      last_seen_at: string | null;
    };
    channel_breakdown: {
      aviraj_qr_and_counter: {
        jobs: number;
        failed_jobs: number;
        cancelled_jobs: number;
        printed_pages: number;
        actual_sheets: number;
        revenue_paise: number;
      };
      external_windows_apps: {
        jobs: number;
        delivered_jobs: number;
        failed_jobs: number;
        cancelled_jobs: number;
        printed_pages: number;
        actual_sheets: number;
        estimated_revenue_paise: number;
        collected_revenue_paise: number;
      };
    };
    by_application: Array<{
      source_app: string;
      origin_channel: 'EXTERNAL_APP' | 'AVIRAJ_QR_ORDER' | 'AVIRAJ_COUNTER';
      jobs: number;
      failed_jobs: number;
      cancelled_jobs: number;
      printed_pages: number;
      actual_sheets: number;
      brother_jobs: number;
      epson_jobs: number;
      revenue_paise: number;
    }>;
    by_classification: Array<{
      category: UniversalPrintCategory;
      label_en: string;
      label_hi: string;
      jobs: number;
      failed_or_cancelled: number;
      printed_pages: number;
      actual_sheets: number;
    }>;
    failed_and_cancelled_jobs: UniversalSpoolerJob[];
    monitored_jobs: UniversalSpoolerJob[];
  };
  transactions: AccountingEntry[];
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

export interface LibraryCategoryOption {
  id: ImportantDocumentCategory;
  en: string;
  hi: string;
}

export interface LibraryDocumentListItem {
  id: number;
  doc_code: string;
  document_name: string;
  category: ImportantDocumentCategory;
  description: string;
  customer_reference_name: string;
  reference_number_masked: string;
  current_version_number: number;
  current_version_id: number | null;
  version_count: number;
  current_filename: string;
  current_mime: string;
  current_file_size_bytes: number;
  current_page_count: number;
  total_prints: number;
  last_printed_at: string | null;
  uploaded_date: string;
  created_by_admin: string;
  updated_by_admin: string;
  created_at: string;
  updated_at: string;
}

export interface LibraryDocumentVersion {
  id: number;
  document_id: number;
  version_number: number;
  original_filename: string;
  detected_mime: string;
  file_size_bytes: number;
  page_count: number;
  sha256_checksum: string;
  change_note: string;
  uploaded_by_admin: string;
  created_at: string;
}

export interface LibraryPrintLink {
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
  service_type: AccountingServiceType;
  accounting_dedupe_key: string;
  print_status?: string;
  counted_in_doc_stats?: number;
  created_by_admin: string;
  created_at: string;
}

export interface LibraryDocumentDetailResponse {
  document: Omit<
    LibraryDocumentListItem,
    'version_count' | 'current_filename' | 'current_mime' | 'current_file_size_bytes' | 'current_page_count'
  >;
  versions: LibraryDocumentVersion[];
  print_history: LibraryPrintLink[];
}

export interface LibraryStorageStats {
  total_documents: number;
  total_versions: number;
  total_library_prints: number;
  pending_library_prints?: number;
  failed_library_prints?: number;
  tracked_bytes: number;
  disk_bytes: number;
  category_counts: Record<string, number>;
  settings: {
    id: number;
    retention_policy_days: number;
    auto_backup_reminder_days: number;
    max_file_size_mb: number;
    last_backup_at: string | null;
    last_backup_filename: string | null;
    last_backup_by: string | null;
    updated_by_admin: string;
    updated_at: string;
  };
}

export interface LibraryOverviewResponse {
  categories: LibraryCategoryOption[];
  documents: LibraryDocumentListItem[];
  stats: LibraryStorageStats;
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

