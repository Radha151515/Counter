import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  Copy,
  Download,
  Eye,
  FileText,
  Loader2,
  LogOut,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import type { AdminDashboardData, AdminOrderRecord, PvcPrintJobRecord } from '../types';
import { apiRequest, formatRupees, formatStatusLabel, getStatusColorClass } from '../lib/api';
import { ReceiptModal } from '../components/ReceiptModal';
import { AadhaarPvcStudio, StudioImportedDocument } from '../components/AadhaarPvcStudio';
import { GovDocumentServices } from '../components/GovDocumentServices';
import { PassportPhotoMaker } from '../components/PassportPhotoMaker';
import { PrinterDiagnosticsPanel } from '../components/PrinterDiagnosticsPanel';
import AccountingDashboard from '../components/AccountingDashboard';
import ImportantDocumentLibrary from '../components/ImportantDocumentLibrary';
import { WhatsAppDocumentScanner } from '../components/WhatsAppDocumentScanner';
import { UniversalIdCardStudio } from '../components/UniversalIdCardStudio';
import { BillingBarcodeStudio } from '../components/BillingBarcodeStudio';
import {
  EPSON_L8050_PRESET,
  generateEpsonL8050TestCardBundle,
  type PvcDocumentType,
} from '../lib/aadhaarPvcEngine';

interface AdminDashboardPageProps {
  adminToken: string;
  onAdminTokenChange: (token: string) => void;
  onIdCardMenuChanged?: (enabled: boolean) => void;
}

type AdminTab = 'ORDERS' | 'ACCOUNTING' | 'BILLING' | 'DOC_LIBRARY' | 'GOV_SERVICES' | 'WA_SCANNER' | 'PVC_STUDIO' | 'ID_CARD_STUDIO' | 'PASSPORT_STUDIO' | 'PRINTERS' | 'SETTINGS' | 'AUDIT';
type OrderFilter = 'ALL' | 'UPI_PENDING' | 'CASH_PENDING' | 'QUEUE' | 'COMPLETED' | 'FAILED';

export const AdminDashboardPage: React.FC<AdminDashboardPageProps> = ({
  adminToken,
  onAdminTokenChange,
  onIdCardMenuChanged,
}) => {
  const [authStatusChecked, setAuthStatusChecked] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [envPasswordConfigured, setEnvPasswordConfigured] = useState(false);

  const [setupName, setSetupName] = useState('AVIRAJ Admin');
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');

  const [tab, setTab] = useState<AdminTab>('ORDERS');
  const [orderFilter, setOrderFilter] = useState<OrderFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const [dashboard, setDashboard] = useState<AdminDashboardData | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<number | null>(null);
  const [pendingCashConfirmOrderId, setPendingCashConfirmOrderId] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const [inspectOrder, setInspectOrder] = useState<AdminOrderRecord | null>(null);
  const [assetPreview, setAssetPreview] = useState<{ url: string; mime: string; title: string } | null>(null);
  const [rejectTarget, setRejectTarget] = useState<AdminOrderRecord | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [receiptTarget, setReceiptTarget] = useState<AdminOrderRecord | null>(null);
  const [dispatchTarget, setDispatchTarget] = useState<{
    order: AdminOrderRecord;
    mode: 'UPI' | 'CASH' | 'RETRY';
    previewUrl: string;
    selectedPrinter: string;
    printMode: 'SIMPLEX' | 'DUPLEX';
  } | null>(null);
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [pendingStudioImport, setPendingStudioImport] = useState<StudioImportedDocument | null>(null);

  const handleImportToPvcStudio = useCallback((docType: PvcDocumentType, file?: File, sourceNote?: string) => {
    setPendingStudioImport({
      id: Date.now(),
      docType,
      file,
      sourceNote,
    });
    setTab('PVC_STUDIO');
  }, []);

  const [settingsForm, setSettingsForm] = useState({
    price_per_sheet_rupees: 10,
    max_file_size_mb: 5,
    max_upload_files: 20,
    max_copies: 50,
    business_upi_id: '',
    business_upi_name: 'AVIRAJ GYAN SETU',
    upi_enabled: true,
    cash_enabled: true,
    selected_printer_name: 'Brother DCP-B7640DWB',
    printer_connection_mode: 'WIFI' as 'USB' | 'WIFI',
    default_print_mode: 'SIMPLEX' as 'SIMPLEX' | 'DUPLEX',
    document_retention_hours: 24,
  });
  const [qrFile, setQrFile] = useState<File | null>(null);

  const [pvcSettingsForm, setPvcSettingsForm] = useState({
    pvc_printer_preset: 'EPSON_L8050_PVC' as 'EPSON_L8050_PVC' | 'STANDARD_PVC_600DPI',
    pvc_printer_name: 'EPSON L8050 Series',
    pvc_card_width_mm: EPSON_L8050_PRESET.widthMm as number,
    pvc_card_height_mm: EPSON_L8050_PRESET.heightMm as number,
    pvc_orientation: 'LANDSCAPE' as const,
    pvc_print_quality: 'HIGH' as 'STANDARD' | 'HIGH' | 'BEST_PHOTO',
    pvc_default_side_mode: 'BOTH_MANUAL_DUPLEX' as 'BOTH_MANUAL_DUPLEX' | 'FRONT_ONLY' | 'BACK_ONLY',
    pvc_manual_duplex_confirm: true,
    pvc_tray_verified: false,
    pvc_preferred_default: true,
  });
  const [pvcBusy, setPvcBusy] = useState(false);
  const [pvcJobActionId, setPvcJobActionId] = useState<number | null>(null);
  const [testCardPreview, setTestCardPreview] = useState<{
    previewUrl: string;
    pdfUrl: string;
    pdfBytes: Uint8Array;
    widthPx: number;
    heightPx: number;
    filename: string;
  } | null>(null);

  const closeTestCardPreview = useCallback(() => {
    setTestCardPreview((prev) => {
      if (prev) {
        URL.revokeObjectURL(prev.previewUrl);
        URL.revokeObjectURL(prev.pdfUrl);
      }
      return null;
    });
  }, []);

  useEffect(() => {
    return () => {
      if (testCardPreview) {
        URL.revokeObjectURL(testCardPreview.previewUrl);
        URL.revokeObjectURL(testCardPreview.pdfUrl);
      }
    };
  }, [testCardPreview]);

  const fetchDashboard = useCallback(async (token: string) => {
    try {
      const data = await apiRequest<AdminDashboardData>('/api/admin/dashboard', {}, { adminToken: token });
      setDashboard(data);
      setSettingsForm({
        price_per_sheet_rupees: data.settings.price_per_sheet_paise / 100,
        max_file_size_mb: data.settings.max_file_size_mb,
        max_upload_files: data.settings.max_upload_files,
        max_copies: data.settings.max_copies,
        business_upi_id: data.settings.business_upi_id,
        business_upi_name: data.settings.business_upi_name,
        upi_enabled: data.settings.upi_enabled,
        cash_enabled: data.settings.cash_enabled,
        selected_printer_name: data.settings.selected_printer_name,
        printer_connection_mode: data.settings.printer_connection_mode,
        default_print_mode: data.settings.default_print_mode,
        document_retention_hours: data.settings.document_retention_hours,
      });
      setPvcSettingsForm({
        pvc_printer_preset:
          data.settings.pvc_printer_preset === 'STANDARD_PVC_600DPI' ? 'STANDARD_PVC_600DPI' : 'EPSON_L8050_PVC',
        pvc_printer_name: data.settings.pvc_printer_name || 'EPSON L8050 Series',
        pvc_card_width_mm: data.settings.pvc_card_width_mm || EPSON_L8050_PRESET.widthMm,
        pvc_card_height_mm: data.settings.pvc_card_height_mm || EPSON_L8050_PRESET.heightMm,
        pvc_orientation: 'LANDSCAPE',
        pvc_print_quality: data.settings.pvc_print_quality || 'HIGH',
        pvc_default_side_mode: data.settings.pvc_default_side_mode || 'BOTH_MANUAL_DUPLEX',
        pvc_manual_duplex_confirm: data.settings.pvc_manual_duplex_confirm !== false,
        pvc_tray_verified: Boolean(data.settings.pvc_tray_verified),
        pvc_preferred_default: data.settings.pvc_preferred_default !== false,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load dashboard';
      if (msg.includes('ADMIN_AUTH') || msg.includes('ADMIN_SESSION')) {
        onAdminTokenChange('');
        setDashboard(null);
      } else {
        setErrorMsg(msg);
      }
    }
  }, [onAdminTokenChange]);

  useEffect(() => {
    apiRequest<{ needsSetup: boolean; envPasswordConfigured: boolean }>('/api/admin/auth/status')
      .then((res) => {
        setNeedsSetup(res.needsSetup);
        setEnvPasswordConfigured(res.envPasswordConfigured);
      })
      .finally(() => setAuthStatusChecked(true));
  }, []);

  useEffect(() => {
    if (!adminToken) return;
    fetchDashboard(adminToken);
    const interval = setInterval(() => fetchDashboard(adminToken), 10000);
    return () => clearInterval(interval);
  }, [adminToken, fetchDashboard]);

  const handleFirstRunSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    if (passwordInput.length < 8) {
      setErrorMsg('Admin password must be at least 8 characters long.');
      return;
    }
    if (passwordInput !== confirmPasswordInput) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiRequest<{ token: string }>('/api/admin/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ full_name: setupName, password: passwordInput }),
      });
      setNeedsSetup(false);
      setPasswordInput('');
      setConfirmPasswordInput('');
      onAdminTokenChange(res.token);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Admin setup failed');
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setLoading(true);
    try {
      const res = await apiRequest<{ token: string }>('/api/admin/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput }),
      });
      setPasswordInput('');
      onAdminTokenChange(res.token);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  const openSecureAsset = async (kind: 'SCREENSHOT' | 'PRINT_PDF', order: AdminOrderRecord) => {
    setErrorMsg('');
    setActionBusyId(order.id);
    try {
      const res = await apiRequest<{ url: string; mime: string }>(
        `/api/admin/orders/${order.id}/asset-token?kind=${kind}`,
        {},
        { adminToken },
      );
      setAssetPreview({
        url: res.url,
        mime: res.mime,
        title: `${kind === 'SCREENSHOT' ? 'Payment Screenshot' : 'Generated A4 Print PDF'} — ${order.order_code}`,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not open secure asset');
    } finally {
      setActionBusyId(null);
    }
  };

  const openDispatchPreview = async (order: AdminOrderRecord, mode: 'UPI' | 'CASH' | 'RETRY') => {
    setErrorMsg('');
    setActionBusyId(order.id);
    try {
      const res = await apiRequest<{ url: string; mime: string }>(
        `/api/admin/orders/${order.id}/asset-token?kind=PRINT_PDF`,
        {},
        { adminToken },
      );
      setDispatchTarget({
        order,
        mode,
        previewUrl: res.url,
        selectedPrinter: dashboard?.settings.selected_printer_name || 'Brother DCP-B7640DWB',
        printMode: order.print_mode || dashboard?.settings.default_print_mode || 'SIMPLEX',
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not load A4 print preview');
    } finally {
      setActionBusyId(null);
    }
  };

  const runOrderMutation = async (orderId: number, path: string, body: unknown, okMessage: string) => {
    setErrorMsg('');
    setSuccessMsg('');
    setActionBusyId(orderId);
    try {
      await apiRequest(
        path,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        { adminToken },
      );
      setSuccessMsg(okMessage);
      await fetchDashboard(adminToken);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setActionBusyId(null);
    }
  };

  const confirmPaymentAndPrint = async (
    order: AdminOrderRecord,
    opts?: {
      assignedPrinter?: string;
      printMode?: 'SIMPLEX' | 'DUPLEX';
      cashConfirmed?: boolean;
      upiVerified?: boolean;
    },
  ) => {
    setErrorMsg('');
    setSuccessMsg('');
    setActionBusyId(order.id);
    setPendingCashConfirmOrderId(null);
    try {
      const resp = await apiRequest<{
        ok: boolean;
        print_job_id: number;
        assigned_printer: string;
        printer_role: string;
        agent_online: boolean;
        duplicate_blocked?: boolean;
      }>(
        `/api/admin/orders/${order.id}/confirm-payment-and-print`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-idempotency-key': `admin-confirm-${order.id}`,
          },
          body: JSON.stringify({
            idempotency_key: `admin-confirm-${order.id}`,
            assigned_printer: opts?.assignedPrinter || undefined,
            print_mode: opts?.printMode || undefined,
            cash_confirmed: order.payment_mode === 'CASH' ? opts?.cashConfirmed === true : false,
            upi_verified: order.payment_mode === 'UPI_QR' ? opts?.upiVerified === true : false,
          }),
        },
        { adminToken },
      );

      if (resp.duplicate_blocked) {
        setSuccessMsg(
          `Already confirmed: Print job #${resp.print_job_id} is already linked to ${order.order_code} (${resp.assigned_printer}). No duplicate print job created.`,
        );
      } else if (!resp.agent_online) {
        setSuccessMsg(
          `Payment confirmed (PAID) & job #${resp.print_job_id} safely queued for ${resp.assigned_printer}. Print will start automatically when the Print Agent reconnects.`,
        );
      } else {
        setSuccessMsg(
          `Payment confirmed (PAID) & auto-print queued on ${resp.assigned_printer} (Job #${resp.print_job_id}) for ${order.order_code}.`,
        );
      }
      await fetchDashboard(adminToken);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Payment approval failed');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');
    setLoading(true);
    try {
      await apiRequest(
        '/api/admin/settings',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(settingsForm),
        },
        { adminToken },
      );
      setSuccessMsg('Counter settings updated successfully.');
      await fetchDashboard(adminToken);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setLoading(false);
    }
  };

  const handleUploadQr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!qrFile) return;
    setErrorMsg('');
    setSuccessMsg('');
    setLoading(true);
    try {
      const form = new FormData();
      form.append('qr_image', qrFile);
      await apiRequest('/api/admin/upload-business-qr', { method: 'POST', body: form }, { adminToken });
      setQrFile(null);
      setSuccessMsg('Official Business UPI QR image updated.');
      await fetchDashboard(adminToken);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'QR upload failed');
    } finally {
      setLoading(false);
    }
  };

  const handleSavePvcSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');
    setPvcBusy(true);
    try {
      await apiRequest(
        '/api/admin/pvc-settings',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(pvcSettingsForm),
        },
        { adminToken },
      );
      setSuccessMsg('EPSON L8050 – PVC ID CARD printer preset saved successfully.');
      await fetchDashboard(adminToken);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save Epson L8050 preset');
    } finally {
      setPvcBusy(false);
    }
  };

  const handleOpenTestCardPreview = async () => {
    setErrorMsg('');
    setPvcBusy(true);
    try {
      const bundle = await generateEpsonL8050TestCardBundle();
      setTestCardPreview((prev) => {
        if (prev) {
          URL.revokeObjectURL(prev.previewUrl);
          URL.revokeObjectURL(prev.pdfUrl);
        }
        return bundle;
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to generate Epson L8050 test card preview');
    } finally {
      setPvcBusy(false);
    }
  };

  const handleDispatchTestPrint = async (existingPdfBytes?: Uint8Array, existingFilename?: string) => {
    setErrorMsg('');
    setSuccessMsg('');
    setPvcBusy(true);
    try {
      let pdfBytes = existingPdfBytes;
      let filename = existingFilename || 'epson-l8050-pvc-86x54mm-test-card.pdf';
      if (!pdfBytes) {
        const bundle = await generateEpsonL8050TestCardBundle();
        pdfBytes = bundle.pdfBytes;
        filename = bundle.filename;
        URL.revokeObjectURL(bundle.previewUrl);
        URL.revokeObjectURL(bundle.pdfUrl);
      }

      const form = new FormData();
      form.append('card_pdf', new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' }), filename);
      form.append('side', 'TEST');
      form.append('doc_type', 'TEST_CALIBRATION');
      form.append('printer_name', pvcSettingsForm.pvc_printer_name || 'EPSON L8050 Series');
      form.append('print_quality', pvcSettingsForm.pvc_print_quality);
      form.append('session_group_id', `test-${Date.now()}`);
      form.append('idempotency_key', `epson-l8050-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

      const res = await apiRequest<{ job: PvcPrintJobRecord }>(
        '/api/admin/pvc-print/dispatch',
        { method: 'POST', body: form },
        { adminToken },
      );

      setSuccessMsg(
        `Test Print queued (${res.job.job_code}) for ${res.job.assigned_printer} at 86 × 54 mm Landscape (300 DPI, 100% scale). Check Windows Print Agent & confirm physical card alignment before production printing.`,
      );
      await fetchDashboard(adminToken);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to queue Epson L8050 Test Print');
    } finally {
      setPvcBusy(false);
    }
  };

  const handleConfirmPvcPhysical = async (job: PvcPrintJobRecord) => {
    setErrorMsg('');
    setSuccessMsg('');
    setPvcJobActionId(job.id);
    try {
      await apiRequest(
        `/api/admin/pvc-print/${job.id}/confirm-physical`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) },
        { adminToken },
      );
      setSuccessMsg(`Physically confirmed ${job.job_code} (${job.side}). Ephemeral card PDF cleared.`);
      await fetchDashboard(adminToken);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to confirm physical PVC print');
    } finally {
      setPvcJobActionId(null);
    }
  };

  const handleCancelPvcJob = async (job: PvcPrintJobRecord) => {
    setErrorMsg('');
    setSuccessMsg('');
    setPvcJobActionId(job.id);
    try {
      await apiRequest(
        `/api/admin/pvc-print/${job.id}/cancel`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) },
        { adminToken },
      );
      setSuccessMsg(`Cancelled PVC print job ${job.job_code}.`);
      await fetchDashboard(adminToken);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to cancel PVC job');
    } finally {
      setPvcJobActionId(null);
    }
  };

  const filteredOrders = useMemo(() => {
    const orders = dashboard?.orders || [];
    const q = searchQuery.trim().toLowerCase();
    return orders.filter((o) => {
      if (orderFilter === 'UPI_PENDING' && !['SCREENSHOT_SUBMITTED', 'ADMIN_VERIFICATION_PENDING'].includes(o.payment_status)) {
        return false;
      }
      if (orderFilter === 'CASH_PENDING' && o.payment_status !== 'CASH_PENDING') {
        return false;
      }
      if (orderFilter === 'QUEUE' && !['PRINT_QUEUED', 'PRINTING', 'SPOOLER_SUBMITTED'].includes(o.print_status)) {
        return false;
      }
      if (orderFilter === 'COMPLETED' && o.print_status !== 'COMPLETED') {
        return false;
      }
      if (orderFilter === 'FAILED' && o.print_status !== 'FAILED') {
        return false;
      }
      if (!q) return true;
      return (
        o.order_code.toLowerCase().includes(q) ||
        (o.customer_name || '').toLowerCase().includes(q) ||
        (o.customer_mobile || '').toLowerCase().includes(q) ||
        (o.upi_utr_reference || '').toLowerCase().includes(q)
      );
    });
  }, [dashboard?.orders, orderFilter, searchQuery]);

  if (!authStatusChecked) {
    return (
      <div className="py-16 flex justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-royalblue" />
      </div>
    );
  }

  // First-Run Setup or Sign-In Screen
  if (!adminToken) {
    return (
      <main className="max-w-md mx-auto px-4 py-12">
        <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-7 space-y-5">
          <div className="space-y-1">
            <p className="text-xs font-semibold text-saffron">AVIRAJ GYAN SETU · Admin Access</p>
            <h1 className="text-xl font-extrabold text-royalblue">
              {needsSetup ? 'Set Up Counter Admin Account' : 'Admin Dashboard Sign In'}
            </h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              {needsSetup
                ? 'First-time setup: create your Admin password (stored securely on the server with scrypt hashing). You can also override it anytime via ADMIN_PASSWORD in server secrets.'
                : envPasswordConfigured
                  ? 'Enter the ADMIN_PASSWORD configured in your server environment.'
                  : 'Enter your Admin password to manage UPI verification, Cash orders, and settings.'}
            </p>
          </div>

          {errorMsg && (
            <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3.5 py-2.5 rounded-lg text-xs font-medium">
              {errorMsg}
            </div>
          )}

          {needsSetup ? (
            <form onSubmit={handleFirstRunSetup} className="space-y-4 text-sm">
              <div>
                <label htmlFor="admin-name" className="block font-medium text-slate-700 mb-1">
                  Admin Name
                </label>
                <input
                  id="admin-name"
                  type="text"
                  required
                  value={setupName}
                  onChange={(e) => setSetupName(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3.5 py-2 focus:outline-none focus:border-royalblue"
                />
              </div>
              <div>
                <label htmlFor="setup-pass" className="block font-medium text-slate-700 mb-1">
                  Create Password (min 8 characters)
                </label>
                <input
                  id="setup-pass"
                  type="password"
                  required
                  minLength={8}
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3.5 py-2 focus:outline-none focus:border-royalblue"
                />
              </div>
              <div>
                <label htmlFor="setup-pass-confirm" className="block font-medium text-slate-700 mb-1">
                  Confirm Password
                </label>
                <input
                  id="setup-pass-confirm"
                  type="password"
                  required
                  minLength={8}
                  value={confirmPasswordInput}
                  onChange={(e) => setConfirmPasswordInput(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3.5 py-2 focus:outline-none focus:border-royalblue"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full bg-royalblue hover:bg-royalblue-dark disabled:opacity-60 text-white font-semibold py-2.5 rounded-lg transition-colors cursor-pointer"
              >
                {loading ? 'Creating Admin Account...' : 'Save Admin Password & Open Dashboard'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleLogin} className="space-y-4 text-sm">
              <div>
                <label htmlFor="login-pass" className="block font-medium text-slate-700 mb-1">
                  Admin Password
                </label>
                <input
                  id="login-pass"
                  type="password"
                  required
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3.5 py-2 focus:outline-none focus:border-royalblue"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full bg-royalblue hover:bg-royalblue-dark disabled:opacity-60 text-white font-semibold py-2.5 rounded-lg transition-colors cursor-pointer"
              >
                {loading ? 'Verifying...' : 'Sign In'}
              </button>
            </form>
          )}
        </div>
      </main>
    );
  }

  const s = dashboard?.summary;
  const agent = dashboard?.agent;

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Workspace Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="space-y-0.5">
          <h1 className="text-xl font-extrabold text-royalblue tracking-tight">
            Payment &amp; Print Management Console
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span>Signed in as {dashboard?.admin.name || 'Admin'}</span>
            <span aria-hidden="true">·</span>
            <span className={agent?.online ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
              Windows Print Agent: {agent?.online ? `Online (${agent.printer_name})` : 'Offline — Approved jobs queued'}
            </span>
            <span aria-hidden="true">·</span>
            <span
              className={
                agent?.online && agent.pvc_printer_online
                  ? 'text-emerald-700 font-semibold'
                  : 'text-amber-700 font-semibold'
              }
            >
              PVC Printer:{' '}
              {agent?.online
                ? `${agent.pvc_printer_name} (${agent.pvc_printer_online ? 'Ready' : agent.pvc_printer_status_text})`
                : `${dashboard?.settings.pvc_printer_name || 'EPSON L8050 Series'} (Agent Offline)`}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Segmented View Controls */}
          <div className="inline-flex flex-wrap items-center p-1 bg-slate-200/70 rounded-lg text-xs font-semibold">
            {(['ORDERS', 'ACCOUNTING', 'BILLING', 'DOC_LIBRARY', 'PRINTERS', 'GOV_SERVICES', 'WA_SCANNER', 'PVC_STUDIO', 'ID_CARD_STUDIO', 'PASSPORT_STUDIO', 'SETTINGS', 'AUDIT'] as AdminTab[]).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  tab === t ? 'bg-white text-royalblue shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {t === 'ORDERS'
                  ? 'Orders & Verification'
                  : t === 'ACCOUNTING'
                    ? 'Accounting / हिसाब'
                    : t === 'BILLING'
                      ? 'Billing & Barcode / बिलिंग'
                      : t === 'DOC_LIBRARY'
                        ? 'Document Library / लाइब्रेरी'
                      : t === 'PRINTERS'
                        ? 'Printers & Diagnostics'
                        : t === 'GOV_SERVICES'
                          ? 'Govt Document Services'
                          : t === 'WA_SCANNER'
                            ? 'WhatsApp Scanner'
                            : t === 'PVC_STUDIO'
                              ? 'PVC & Auto-Crop Studio'
                              : t === 'ID_CARD_STUDIO'
                                ? 'ID Card Maker'
                                : t === 'PASSPORT_STUDIO'
                                  ? 'Passport Photo Maker'
                                  : t === 'SETTINGS'
                                    ? 'Settings & UPI QR'
                                    : 'Audit Logs'}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => fetchDashboard(adminToken)}
            className="p-2 text-slate-600 hover:text-royalblue bg-white border border-slate-200 rounded-lg cursor-pointer"
            title="Refresh dashboard"
          >
            <RefreshCw className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              onAdminTokenChange('');
              setDashboard(null);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-red-700 bg-white border border-slate-200 hover:bg-red-50 rounded-lg cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </div>

      {errorMsg && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-lg text-sm font-medium">
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <div role="status" className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-4 py-3 rounded-lg text-sm font-semibold">
          {successMsg}
        </div>
      )}

      {/* 8 Summary KPI Strip (shown on Orders, Settings, Audit views) */}
      {!['ACCOUNTING', 'BILLING', 'DOC_LIBRARY', 'GOV_SERVICES', 'WA_SCANNER', 'PVC_STUDIO', 'ID_CARD_STUDIO', 'PASSPORT_STUDIO', 'PRINTERS'].includes(tab) && (
        <section className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: "Today's Total Orders", value: String(s?.todaysOrders ?? 0) },
            { label: 'UPI Payments Received', value: formatRupees(s?.upiReceivedPaise ?? 0) },
            { label: 'Cash Payments Received', value: formatRupees(s?.cashReceivedPaise ?? 0) },
            { label: 'Pending Payments', value: String(s?.pendingPayments ?? 0) },
            { label: 'Total Printing Sheets', value: String(s?.totalSheets ?? 0) },
            { label: 'Total Revenue', value: formatRupees(s?.totalRevenuePaise ?? 0) },
            { label: 'Completed Prints', value: String(s?.completedPrints ?? 0) },
            { label: 'Failed Prints', value: String(s?.failedPrints ?? 0) },
          ].map((metric) => (
            <div key={metric.label} className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
              <p className="text-xs text-slate-500">{metric.label}</p>
              <p className="text-xl font-extrabold font-mono tabular-nums text-royalblue mt-1">{metric.value}</p>
            </div>
          ))}
        </section>
      )}

      {/* ADMIN-ONLY COMPLETE PRINTING & PHOTOCOPY ACCOUNTING DASHBOARD */}
      {tab === 'ACCOUNTING' && (
        <AccountingDashboard
          token={adminToken}
          onAuthExpired={() => {
            onAdminTokenChange('');
            setDashboard(null);
          }}
          onRefreshMainDashboard={() => void fetchDashboard(adminToken)}
        />
      )}

      {/* ADMIN-ONLY BARCODE, BILLING & UPI PAYMENT RECEIVING STUDIO */}
      {tab === 'BILLING' && (
        <BillingBarcodeStudio
          token={adminToken}
          onAuthExpired={() => {
            onAdminTokenChange('');
            setDashboard(null);
          }}
          onNavigateTab={(target) => setTab(target)}
          onRefreshMainDashboard={() => void fetchDashboard(adminToken)}
        />
      )}

      {/* ADMIN-ONLY PERMANENT IMPORTANT DOCUMENT LIBRARY */}
      {tab === 'DOC_LIBRARY' && (
        <ImportantDocumentLibrary
          token={adminToken}
          dashboard={dashboard}
          onAuthExpired={() => {
            onAdminTokenChange('');
            setDashboard(null);
          }}
          onRefreshDashboard={() => void fetchDashboard(adminToken)}
        />
      )}

      {/* ADMIN-ONLY PRINTER DETECTION, DUAL MAPPING & DIAGNOSTICS */}
      {tab === 'PRINTERS' && dashboard && (
        <PrinterDiagnosticsPanel
          adminToken={adminToken}
          dashboard={dashboard}
          onRefreshDashboard={() => fetchDashboard(adminToken)}
          onOpenEpsonPreview={() => void handleOpenTestCardPreview()}
          onDispatchEpsonTest={() => handleDispatchTestPrint()}
          epsonBusy={pvcBusy}
        />
      )}

      {/* ADMIN-ONLY DIRECT GOVERNMENT DOCUMENT SERVICES */}
      {tab === 'GOV_SERVICES' && (
        <GovDocumentServices onImportToPvcStudio={handleImportToPvcStudio} />
      )}

      {/* ADMIN-ONLY WHATSAPP DOCUMENT SCANNER & ONE-PAGE A4 PDF STUDIO */}
      {tab === 'WA_SCANNER' && (
        <WhatsAppDocumentScanner
          isAdmin
          adminToken={adminToken}
          pricePerSheetPaise={dashboard?.settings.price_per_sheet_paise ?? 1000}
          brotherPrinterName={dashboard?.settings.selected_printer_name || 'Brother DCP-B7640DWB'}
          agentOnline={Boolean(agent?.online)}
          brotherOnline={Boolean(agent?.printer_online)}
          onRefreshDashboard={() => void fetchDashboard(adminToken)}
        />
      )}

      {/* ADMIN-ONLY ALL-DOCUMENT PVC & AUTO-CROP STUDIO */}
      {tab === 'PVC_STUDIO' && (
        <AadhaarPvcStudio
          adminToken={adminToken}
          pvcSettings={dashboard?.settings}
          agentOnline={Boolean(agent?.online)}
          pvcPrinterOnline={Boolean(agent?.pvc_printer_online)}
          pvcPrinterStatusText={agent?.pvc_printer_status_text || 'Not Connected'}
          importedDocument={pendingStudioImport}
          onConsumeImport={() => setPendingStudioImport(null)}
          onRefreshDashboard={() => void fetchDashboard(adminToken)}
        />
      )}

      {/* ADMIN-ONLY UNIVERSAL ID CARD GENERATOR STUDIO */}
      {tab === 'ID_CARD_STUDIO' && (
        <UniversalIdCardStudio
          isAdmin
          adminToken={adminToken}
          epsonPrinterName={dashboard?.settings.pvc_printer_name || 'EPSON L8050 Series'}
          agentOnline={Boolean(agent?.online)}
          epsonOnline={Boolean(agent?.pvc_printer_online)}
          trayVerified={Boolean(dashboard?.settings.pvc_tray_verified)}
          customerMenuEnabled={Boolean(dashboard?.settings.id_card_customer_enabled)}
          onCustomerMenuToggle={(enabled) => onIdCardMenuChanged?.(enabled)}
          onRefreshDashboard={() => void fetchDashboard(adminToken)}
        />
      )}

      {/* ADMIN-ONLY PASSPORT PHOTO MAKER & 9-COPY PRINT STUDIO */}
      {tab === 'PASSPORT_STUDIO' && (
        <PassportPhotoMaker
          adminToken={adminToken}
          epsonPrinterName={dashboard?.settings.pvc_printer_name || 'EPSON L8050 Series'}
          agentOnline={Boolean(agent?.online)}
          epsonOnline={Boolean(agent?.pvc_printer_online)}
          onRefreshDashboard={() => void fetchDashboard(adminToken)}
        />
      )}

      {/* ORDERS TAB */}
      {tab === 'ORDERS' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs font-medium">
              {(
                [
                  ['ALL', 'All Orders'],
                  ['UPI_PENDING', 'UPI Pending Verify'],
                  ['CASH_PENDING', 'Cash Pending'],
                  ['QUEUE', 'Print Queue'],
                  ['COMPLETED', 'Completed'],
                  ['FAILED', 'Failed'],
                ] as Array<[OrderFilter, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setOrderFilter(key)}
                  className={`px-2.5 py-1.5 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    orderFilter === key ? 'bg-white text-royalblue font-semibold shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Order ID, name, UTR..."
                className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            {filteredOrders.length === 0 ? (
              <div className="p-12 text-center text-sm text-slate-500">
                No matching print orders yet. Customer uploads from the Print Counter will appear here in real time.
              </div>
            ) : (
              <table className="w-full text-left text-xs sm:text-sm border-collapse">
                <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200 text-xs">
                  <tr>
                    <th className="py-3 px-4">Order ID &amp; Time</th>
                    <th className="py-3 px-4">Customer</th>
                    <th className="py-3 px-4">Documents &amp; Sheets</th>
                    <th className="py-3 px-4 text-right">Amount</th>
                    <th className="py-3 px-4">Payment Mode &amp; Status</th>
                    <th className="py-3 px-4">Print Status</th>
                    <th className="py-3 px-4">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredOrders.map((o) => {
                    const isBusy = actionBusyId === o.id;
                    const canonicalPay = o.canonical_payment_status || (
                      ['PAYMENT_APPROVED', 'CASH_RECEIVED'].includes(o.payment_status)
                        ? 'PAID'
                        : o.payment_status === 'PAYMENT_REJECTED'
                          ? 'REJECTED'
                          : 'PENDING'
                    );
                    const canonicalPrint = o.canonical_print_status || (
                      o.print_status === 'COMPLETED'
                        ? 'PRINTED'
                        : o.print_status === 'FAILED'
                          ? 'FAILED'
                          : ['PRINTING', 'SPOOLER_SUBMITTED'].includes(o.print_status)
                            ? 'PRINTING'
                            : o.print_status === 'PRINT_QUEUED'
                              ? 'QUEUED'
                              : 'WAITING_FOR_PAYMENT'
                    );
                    const awaitingUpiVerify =
                      o.payment_mode === 'UPI_QR' &&
                      ['PAYMENT_PENDING', 'SCREENSHOT_SUBMITTED', 'ADMIN_VERIFICATION_PENDING'].includes(
                        o.payment_status,
                      ) &&
                      !o.cancelled_at;
                    const awaitingCash =
                      o.payment_mode === 'CASH' && o.payment_status === 'CASH_PENDING' && !o.cancelled_at;
                    const isConfirmingCash = pendingCashConfirmOrderId === o.id;
                    const canRetryPrint =
                      o.print_status === 'FAILED' &&
                      ['PAYMENT_APPROVED', 'CASH_RECEIVED'].includes(o.payment_status);
                    const targetPrinterLabel =
                      o.service_type === 'PVC_CARD' || o.printer_role === 'EPSON_L8050'
                        ? 'PVC Card · Epson L8050'
                        : 'A4 Document · Brother A4';

                    return (
                      <tr key={o.id} className="hover:bg-slate-50/70 align-top">
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="font-mono font-bold text-royalblue tabular-nums">{o.order_code}</div>
                          <div className="text-[11px] font-semibold text-slate-700 mt-0.5">{targetPrinterLabel}</div>
                          <div className="text-xs text-slate-500 tabular-nums mt-0.5">
                            {new Date(o.created_at).toLocaleString('en-IN')}
                          </div>
                        </td>

                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-900">{o.customer_name || 'Walk-in Customer'}</div>
                          <div className="text-xs text-slate-500 font-mono tabular-nums">
                            {o.customer_mobile || 'No mobile'}
                          </div>
                        </td>

                        <td className="py-3 px-4 max-w-xs">
                          <div className="font-mono tabular-nums text-xs font-semibold text-slate-800">
                            {o.total_a4_sheets} A4 × {o.copies} copies · {formatRupees(o.rate_per_sheet_paise)}/sheet
                          </div>
                          <div className="text-xs text-slate-500 truncate mt-0.5">
                            {o.items.map((it) => it.display_name).join(', ')}
                          </div>
                        </td>

                        <td className="py-3 px-4 text-right whitespace-nowrap font-mono font-bold text-saffron tabular-nums">
                          {formatRupees(o.total_amount_paise)}
                        </td>

                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="text-xs text-slate-700 font-medium">
                            {o.payment_mode === 'UPI_QR' ? 'Online UPI' : o.payment_mode === 'CASH' ? 'Cash' : 'Unselected'}
                          </div>
                          <div className={`text-xs mt-0.5 ${getStatusColorClass(canonicalPay)}`}>
                            {canonicalPay} · {formatStatusLabel(o.payment_status)}
                          </div>
                          {o.upi_utr_reference && (
                            <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                              UTR: {o.upi_utr_reference}
                            </div>
                          )}
                          {o.verified_by_admin && (
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              By: {o.verified_by_admin}
                              {o.verified_at ? ` · ${new Date(o.verified_at).toLocaleTimeString('en-IN')}` : ''}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className={`text-xs ${getStatusColorClass(canonicalPrint)}`}>
                            {canonicalPrint}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {formatStatusLabel(o.print_job?.job_status || o.print_status)}
                          </div>
                          {o.print_job?.assigned_printer && (
                            <div className="text-[11px] font-mono text-slate-500 mt-0.5 max-w-[180px] truncate" title={o.print_job.assigned_printer}>
                              {o.print_job.assigned_printer}
                            </div>
                          )}
                          {o.print_job?.spooler_job_id && (
                            <div className="text-[10px] font-mono text-slate-400">Spooler #{o.print_job.spooler_job_id}</div>
                          )}
                          {o.print_error_message && (
                            <div className="text-[11px] text-red-600 max-w-[200px] whitespace-normal mt-0.5">
                              {o.print_error_message}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-4">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setInspectOrder(o)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap cursor-pointer"
                            >
                              <FileText className="w-3.5 h-3.5" />
                              View Order
                            </button>

                            {o.latest_proof && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => openSecureAsset('SCREENSHOT', o)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-royalblue bg-white border border-royalblue/40 hover:bg-blue-50 rounded-md whitespace-nowrap cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                View Screenshot
                              </button>
                            )}

                            {awaitingUpiVerify && (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void confirmPaymentAndPrint(o, { upiVerified: true })}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 rounded-md whitespace-nowrap cursor-pointer"
                                >
                                  <ShieldCheck className="w-3.5 h-3.5" />
                                  RECEIVED PAYMENT &amp; START PRINT
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void openDispatchPreview(o, 'UPI')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-300 hover:bg-emerald-100 disabled:opacity-60 rounded-md whitespace-nowrap cursor-pointer"
                                >
                                  <Printer className="w-3.5 h-3.5" />
                                  Preview &amp; Select Printer
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setRejectTarget(o);
                                    setRejectReason('');
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-md whitespace-nowrap cursor-pointer"
                                >
                                  <XCircle className="w-3.5 h-3.5" />
                                  Reject
                                </button>
                              </>
                            )}

                            {awaitingCash && !isConfirmingCash && (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setPendingCashConfirmOrderId(o.id)}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold text-white bg-saffron hover:bg-saffron-dark disabled:opacity-60 rounded-md whitespace-nowrap cursor-pointer"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  RECEIVED PAYMENT &amp; START PRINT
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void openDispatchPreview(o, 'CASH')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-saffron bg-orange-50 border border-orange-300 hover:bg-orange-100 disabled:opacity-60 rounded-md whitespace-nowrap cursor-pointer"
                                >
                                  <Printer className="w-3.5 h-3.5" />
                                  Preview &amp; Select Printer
                                </button>
                              </>
                            )}

                            {awaitingCash && isConfirmingCash && (
                              <div className="flex flex-wrap items-center gap-1.5 bg-orange-50 border border-orange-300 rounded-md px-2.5 py-1.5">
                                <span className="text-[11px] font-semibold text-orange-950">
                                  Confirm {formatRupees(o.total_amount_paise)} cash received?
                                </span>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void confirmPaymentAndPrint(o, { cashConfirmed: true })}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 rounded cursor-pointer whitespace-nowrap"
                                >
                                  <Check className="w-3 h-3" />
                                  Confirm &amp; Print
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setPendingCashConfirmOrderId(null)}
                                  className="px-2 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            )}

                            {canRetryPrint && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void openDispatchPreview(o, 'RETRY')}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-md whitespace-nowrap cursor-pointer"
                              >
                                <Printer className="w-3.5 h-3.5" />
                                Retry Print
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => setReceiptTarget(o)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap cursor-pointer"
                            >
                              <Receipt className="w-3.5 h-3.5" />
                              Receipt
                            </button>

                            {!o.cancelled_at && !['PRINTING', 'SPOOLER_SUBMITTED', 'COMPLETED'].includes(o.print_status) && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  runOrderMutation(
                                    o.id,
                                    `/api/admin/orders/${o.id}/cancel`,
                                    {},
                                    `Order ${o.order_code} cancelled.`,
                                  )
                                }
                                className="text-xs font-medium text-red-600 hover:underline px-1.5 py-1 whitespace-nowrap cursor-pointer"
                              >
                                Cancel
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}

      {/* SETTINGS & OFFICIAL STATIC UPI QR TAB */}
      {tab === 'SETTINGS' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <form
            onSubmit={handleSaveSettings}
            className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5 text-sm"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h2 className="text-base font-bold text-royalblue flex items-center gap-2">
                <Settings className="w-4 h-4 text-saffron" />
                Pricing, Payment &amp; Brother Printer Settings
              </h2>
              <span className="text-xs text-slate-500">100% Free UPI QR · No Gateway Fees</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Price Per A4 Sheet (₹)
                </label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  step={1}
                  value={settingsForm.price_per_sheet_rupees}
                  onChange={(e) => setSettingsForm({ ...settingsForm, price_per_sheet_rupees: Number(e.target.value) })}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Max File Size (MB)
                </label>
                <input
                  type="number"
                  min={1}
                  max={25}
                  value={settingsForm.max_file_size_mb}
                  onChange={(e) => setSettingsForm({ ...settingsForm, max_file_size_mb: Number(e.target.value) })}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Max Upload Files Per Order
                </label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={settingsForm.max_upload_files}
                  onChange={(e) => setSettingsForm({ ...settingsForm, max_upload_files: Number(e.target.value) })}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Max Copies Per Order
                </label>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={settingsForm.max_copies}
                  onChange={(e) => setSettingsForm({ ...settingsForm, max_copies: Number(e.target.value) })}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 font-mono tabular-nums"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Business UPI ID (Displayed on Customer Checkout)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={settingsForm.business_upi_id}
                    onChange={(e) => setSettingsForm({ ...settingsForm, business_upi_id: e.target.value })}
                    placeholder="e.g. avirajgyansetu@okaxis"
                    className="flex-1 border border-slate-300 rounded-lg px-3 py-2 font-mono"
                  />
                  {settingsForm.business_upi_id && (
                    <button
                      type="button"
                      onClick={async () => {
                        await navigator.clipboard.writeText(settingsForm.business_upi_id);
                        setCopiedUpi(true);
                        setTimeout(() => setCopiedUpi(false), 2000);
                      }}
                      className="px-3 py-2 text-xs font-semibold border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer inline-flex items-center gap-1"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      {copiedUpi ? 'Copied' : 'Copy'}
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Target Windows Printer Name
                </label>
                <input
                  type="text"
                  value={settingsForm.selected_printer_name}
                  onChange={(e) => setSettingsForm({ ...settingsForm, selected_printer_name: e.target.value })}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Brother DCP-B7640DWB Connection
                </label>
                <select
                  value={settingsForm.printer_connection_mode}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, printer_connection_mode: e.target.value as 'USB' | 'WIFI' })
                  }
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white"
                >
                  <option value="WIFI">Wi-Fi Network Printer</option>
                  <option value="USB">USB Cable Connection</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Default Print Mode
                </label>
                <select
                  value={settingsForm.default_print_mode}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, default_print_mode: e.target.value as 'SIMPLEX' | 'DUPLEX' })
                  }
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white"
                >
                  <option value="SIMPLEX">Single-Sided (Simplex)</option>
                  <option value="DUPLEX">Double-Sided (Duplex)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Document Retention (Hours)
                </label>
                <input
                  type="number"
                  min={1}
                  max={720}
                  value={settingsForm.document_retention_hours}
                  onChange={(e) => setSettingsForm({ ...settingsForm, document_retention_hours: Number(e.target.value) })}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 font-mono tabular-nums"
                />
              </div>

              <div className="sm:col-span-2 flex flex-wrap items-center gap-6 pt-2">
                <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settingsForm.upi_enabled}
                    onChange={(e) => setSettingsForm({ ...settingsForm, upi_enabled: e.target.checked })}
                  />
                  Enable Static UPI QR Payment
                </label>
                <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settingsForm.cash_enabled}
                    onChange={(e) => setSettingsForm({ ...settingsForm, cash_enabled: e.target.checked })}
                  />
                  Enable Cash at Counter
                </label>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="bg-royalblue hover:bg-royalblue-dark disabled:opacity-60 text-white font-semibold px-5 py-2.5 rounded-lg transition-colors cursor-pointer"
            >
              {loading ? 'Saving...' : 'Save Counter Settings'}
            </button>
          </form>

          {/* Right column: Official Static UPI QR Upload + Agent Configuration Status */}
          <div className="lg:col-span-5 space-y-6">
            <form onSubmit={handleUploadQr} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4 text-sm">
              <h2 className="text-base font-bold text-royalblue">Official Static Business UPI QR</h2>

              {dashboard?.settings.has_business_qr && dashboard.settings.business_qr_url ? (
                <div className="text-center space-y-2.5 bg-slate-50 border border-slate-200 rounded-lg p-4">
                  <img
                    src={dashboard.settings.business_qr_url}
                    alt="Current Official Business UPI QR"
                    referrerPolicy="no-referrer"
                    className="w-48 h-48 object-contain mx-auto bg-white p-2 rounded border border-slate-200"
                  />
                  <a
                    href={dashboard.settings.business_qr_url}
                    download="AVIRAJ-UPI-QR.png"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-royalblue hover:underline"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download Current QR
                  </a>
                </div>
              ) : (
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3.5 text-xs text-amber-900 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>No official UPI QR image uploaded yet. Upload your GPay/PhonePe/Paytm/Bank QR (JPG or PNG).</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Upload / Replace QR Image (JPG or PNG · Max 5 MB)
                </label>
                <input
                  type="file"
                  accept=".jpg,.jpeg,.png"
                  required
                  onChange={(e) => setQrFile(e.target.files?.[0] || null)}
                  className="block w-full text-xs border border-slate-300 rounded-lg p-2 bg-white"
                />
              </div>

              <button
                type="submit"
                disabled={loading || !qrFile}
                className="w-full bg-saffron hover:bg-saffron-dark disabled:opacity-60 text-white font-semibold py-2.5 rounded-lg transition-colors cursor-pointer"
              >
                Upload Official Business QR
              </button>
            </form>

            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3 text-xs">
              <h3 className="text-sm font-bold text-royalblue">Windows 10 Local Print Agent Status</h3>
              <p className="text-slate-600 leading-relaxed">
                Agent Token Configured on Server:{' '}
                <strong className={dashboard?.agent_token_configured ? 'text-emerald-700' : 'text-amber-700'}>
                  {dashboard?.agent_token_configured ? 'Yes (PRINT_AGENT_TOKEN set)' : 'Not configured yet'}
                </strong>
              </p>
              <div className="grid grid-cols-1 gap-2 bg-slate-50 border border-slate-200 rounded-lg p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-700">A4 Printer (Brother):</span>
                  <span className={agent?.online && agent.printer_online ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                    {agent?.online ? `${agent.printer_name} · ${agent.printer_status_text}` : 'Agent Offline'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-700">PVC Printer (Epson L8050):</span>
                  <span className={agent?.online && agent.pvc_printer_online ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                    {agent?.online ? `${agent.pvc_printer_name} · ${agent.pvc_printer_status_text}` : 'Agent Offline'}
                  </span>
                </div>
              </div>
              {!dashboard?.agent_token_configured && (
                <p className="text-slate-600 leading-relaxed">
                  Set <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">PRINT_AGENT_TOKEN</code> in server environment secrets and match it in <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">print-agent/.env</code> on your Windows 10 shop PC to connect Brother DCP-B7640DWB and EPSON L8050.
                </p>
              )}
              <p className="text-slate-500">
                Last Heartbeat:{' '}
                <span className="font-mono tabular-nums">
                  {agent?.last_seen_at ? new Date(agent.last_seen_at).toLocaleString('en-IN') : 'Never connected'}
                </span>
              </p>
            </div>
          </div>

          {/* FULL-WIDTH DEDICATED EPSON L8050 – PVC ID CARD PRINTER PRESET SETTINGS */}
          <div className="lg:col-span-12 bg-white border border-slate-200 rounded-xl p-6 space-y-5 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-base font-bold text-royalblue flex items-center gap-2">
                  <Printer className="w-4 h-4 text-saffron" />
                  EPSON L8050 – PVC ID CARD Printer Preset Settings
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Dedicated CR80 PVC ID card configuration matching Epson Photo+ (Card 54 × 86 mm · Landscape · 300 DPI · 1016 × 638 px · 100% Scale · Safe Two-Pass Manual Duplex).
                </p>
              </div>
              <span className="font-mono text-xs font-semibold text-royalblue bg-blue-50 border border-blue-200 px-3 py-1 rounded-md">
                86 × 54 mm · 300 DPI · 1016 × 638 px
              </span>
            </div>

            {/* Hardware Safety Warning Banner */}
            <div className="bg-amber-50 border border-amber-300 rounded-lg p-3.5 text-xs text-amber-950 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold">Hardware &amp; Media Safety Notice (Epson EcoTank L8050)</p>
                <p className="leading-relaxed">
                  Use <strong>ONLY Epson-supported white inkjet-printable coated PVC cards (0.76 mm thickness)</strong> loaded in the <strong>compatible Epson ID Card Tray</strong>. Never feed ordinary/uncoated PVC cards through the regular paper feeder. Browser printing cannot directly override Epson Photo+ or Windows ID Card Tray settings — use the <strong>Windows Local Print Agent</strong> or export the exact <code className="font-mono">86 × 54 mm</code> PDF/JPGs into <strong>Epson Photo+</strong> (Paper Size: <em>Card 54 × 86 mm</em>, Orientation: <em>Landscape</em>, Layout: <em>2-Sided</em>). Always run a <strong>Test Print</strong> to verify driver and tray alignment before production printing.
                </p>
              </div>
            </div>

            <form onSubmit={handleSavePvcSettings} className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div>
                  <label htmlFor="pvc-printer-preset" className="block text-xs font-semibold text-slate-700 mb-1">
                    PVC Printer Preset
                  </label>
                  <select
                    id="pvc-printer-preset"
                    value={pvcSettingsForm.pvc_printer_preset}
                    onChange={(e) => {
                      const next = e.target.value as 'EPSON_L8050_PVC' | 'STANDARD_PVC_600DPI';
                      setPvcSettingsForm({
                        ...pvcSettingsForm,
                        pvc_printer_preset: next,
                        pvc_card_width_mm: next === 'EPSON_L8050_PVC' ? 86.0 : 85.6,
                        pvc_card_height_mm: 54.0,
                      });
                    }}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white"
                  >
                    <option value="EPSON_L8050_PVC">EPSON L8050 – PVC ID CARD (86 × 54 mm · 300 DPI)</option>
                    <option value="STANDARD_PVC_600DPI">Standard PVC Archive (85.6 × 54 mm · 600 DPI)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="pvc-printer-name" className="block text-xs font-semibold text-slate-700 mb-1">
                    Installed Windows PVC Printer Selection
                  </label>
                  <input
                    id="pvc-printer-name"
                    list="installed-windows-printers"
                    type="text"
                    value={pvcSettingsForm.pvc_printer_name}
                    onChange={(e) => setPvcSettingsForm({ ...pvcSettingsForm, pvc_printer_name: e.target.value })}
                    placeholder="EPSON L8050 Series"
                    className="w-full border border-slate-300 rounded-lg px-3 py-2"
                  />
                  <datalist id="installed-windows-printers">
                    <option value="EPSON L8050 Series" />
                    {(agent?.installed_printers || []).map((p) => (
                      <option key={p} value={p} />
                    ))}
                  </datalist>
                  {agent?.installed_printers && agent.installed_printers.length > 0 && (
                    <p className="text-[11px] text-slate-500 mt-1">
                      Detected on shop PC: {agent.installed_printers.join(', ')}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    PVC Card Size &amp; Orientation
                  </label>
                  <div className="w-full border border-slate-200 bg-slate-50 rounded-lg px-3 py-2 font-mono text-xs text-slate-800">
                    {pvcSettingsForm.pvc_card_width_mm} × {pvcSettingsForm.pvc_card_height_mm} mm · CR80 · Landscape · 100% Scale
                  </div>
                </div>

                <div>
                  <label htmlFor="pvc-print-quality" className="block text-xs font-semibold text-slate-700 mb-1">
                    Print Quality
                  </label>
                  <select
                    id="pvc-print-quality"
                    value={pvcSettingsForm.pvc_print_quality}
                    onChange={(e) =>
                      setPvcSettingsForm({
                        ...pvcSettingsForm,
                        pvc_print_quality: e.target.value as 'STANDARD' | 'HIGH' | 'BEST_PHOTO',
                      })
                    }
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white"
                  >
                    <option value="STANDARD">Standard (Fast Coated PVC)</option>
                    <option value="HIGH">High (Recommended CR80 Sharp Text/QR)</option>
                    <option value="BEST_PHOTO">Best Photo (Maximum Inkjet Photo Fidelity)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="pvc-side-mode" className="block text-xs font-semibold text-slate-700 mb-1">
                    Default Front / Back Selection
                  </label>
                  <select
                    id="pvc-side-mode"
                    value={pvcSettingsForm.pvc_default_side_mode}
                    onChange={(e) =>
                      setPvcSettingsForm({
                        ...pvcSettingsForm,
                        pvc_default_side_mode: e.target.value as 'BOTH_MANUAL_DUPLEX' | 'FRONT_ONLY' | 'BACK_ONLY',
                      })
                    }
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white"
                  >
                    <option value="BOTH_MANUAL_DUPLEX">Both Sides (Safe Two-Pass Manual Flip)</option>
                    <option value="FRONT_ONLY">Front Side Only</option>
                    <option value="BACK_ONLY">Back Side Only</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Supported Media &amp; A4 Fallback Policy
                  </label>
                  <div className="w-full border border-slate-200 bg-slate-50 rounded-lg px-3 py-2 text-xs text-slate-700">
                    0.76 mm Coated PVC · <strong>No Silent A4 Fallback</strong>
                  </div>
                </div>
              </div>

              <div className="space-y-2.5 pt-1">
                <label className="flex items-start gap-2.5 text-xs text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={pvcSettingsForm.pvc_manual_duplex_confirm}
                    onChange={(e) =>
                      setPvcSettingsForm({ ...pvcSettingsForm, pvc_manual_duplex_confirm: e.target.checked })
                    }
                  />
                  <span>
                    <strong>Manual Duplex Confirmation (Required for L8050):</strong> Pause after Pass 1 (Front), display tray remove/flip/reinsert steps, and wait for explicit Admin confirmation before unlocking Pass 2 (Back).
                  </span>
                </label>

                <label className="flex items-start gap-2.5 text-xs text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={pvcSettingsForm.pvc_preferred_default}
                    onChange={(e) =>
                      setPvcSettingsForm({ ...pvcSettingsForm, pvc_preferred_default: e.target.checked })
                    }
                  />
                  <span>
                    <strong>Save EPSON L8050 – PVC ID CARD as preferred PVC printer preset</strong> across PVC &amp; Auto-Crop Studio.
                  </span>
                </label>

                <label className="flex items-start gap-2.5 text-xs text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={pvcSettingsForm.pvc_tray_verified}
                    onChange={(e) => setPvcSettingsForm({ ...pvcSettingsForm, pvc_tray_verified: e.target.checked })}
                  />
                  <span>
                    <strong>Driver &amp; ID Card Tray Verified:</strong> I have confirmed the Epson L8050 Windows driver uses exact <code className="font-mono">Card 54 × 86 mm</code> (Landscape, 100% scale) and only white inkjet-coated 0.76 mm PVC cards are loaded in the Epson ID Card Tray.
                  </span>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="submit"
                  disabled={pvcBusy}
                  className="bg-royalblue hover:bg-royalblue-dark disabled:opacity-60 text-white font-semibold px-5 py-2.5 rounded-lg transition-colors cursor-pointer"
                >
                  {pvcBusy ? 'Saving...' : 'Save Epson L8050 Preset'}
                </button>

                <button
                  type="button"
                  disabled={pvcBusy}
                  onClick={handleOpenTestCardPreview}
                  className="inline-flex items-center gap-1.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 font-semibold px-4 py-2.5 rounded-lg transition-colors cursor-pointer"
                >
                  <Eye className="w-4 h-4 text-royalblue" />
                  Print Preview (86 × 54 mm)
                </button>

                <button
                  type="button"
                  disabled={pvcBusy}
                  onClick={() => void handleDispatchTestPrint()}
                  className="inline-flex items-center gap-1.5 bg-saffron hover:bg-saffron-dark disabled:opacity-60 text-white font-semibold px-4 py-2.5 rounded-lg transition-colors cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  Test Print (Alignment Card)
                </button>
              </div>
            </form>

            {/* Recent Epson L8050 PVC Print Jobs (Spooler Status strictly separate from Physical Confirmation) */}
            <div className="border-t border-slate-200 pt-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Recent Epson L8050 PVC Print Queue (Spooler vs Physical Confirmation)
                </h3>
                <span className="text-[11px] text-slate-500">
                  Spooler delivery is tracked separately from Admin physical confirmation
                </span>
              </div>

              {(dashboard?.pvc_print_jobs || []).length === 0 ? (
                <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-4 py-3">
                  No Epson L8050 PVC print jobs dispatched yet. Run a Test Print above or print a card from the PVC &amp; Auto-Crop Studio.
                </p>
              ) : (
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                      <tr>
                        <th className="py-2.5 px-3">Job Code &amp; Time</th>
                        <th className="py-2.5 px-3">Doc / Side</th>
                        <th className="py-2.5 px-3">Specs &amp; Printer</th>
                        <th className="py-2.5 px-3">Windows Spooler Status</th>
                        <th className="py-2.5 px-3">Physical Confirmation</th>
                        <th className="py-2.5 px-3">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {(dashboard?.pvc_print_jobs || []).slice(0, 12).map((job) => (
                        <tr key={job.id} className="hover:bg-slate-50/70 align-top">
                          <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                            <div className="font-bold text-royalblue">{job.job_code}</div>
                            <div className="text-[11px] text-slate-500">
                              {new Date(job.created_at).toLocaleString('en-IN')}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="font-semibold text-slate-800">{job.doc_type}</div>
                            <div className="text-[11px] font-mono text-saffron font-bold">{job.side}</div>
                          </td>
                          <td className="py-2.5 px-3 text-[11px] text-slate-600">
                            <div className="font-medium text-slate-800">{job.assigned_printer}</div>
                            <div className="font-mono">
                              {job.card_width_mm}×{job.card_height_mm} mm · {job.dpi} DPI · {job.scale_percent}% · {job.print_quality}
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <div
                              className={`font-semibold ${
                                job.spooler_status === 'SPOOLER_DELIVERED'
                                  ? 'text-emerald-700'
                                  : job.spooler_status === 'FAILED' || job.spooler_status === 'CANCELLED'
                                    ? 'text-red-700'
                                    : 'text-royalblue'
                              }`}
                            >
                              {formatStatusLabel(job.spooler_status)}
                            </div>
                            {job.spooler_message && (
                              <div className="text-[11px] text-slate-500 max-w-xs mt-0.5">{job.spooler_message}</div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {job.physical_confirmed ? (
                              <div className="text-emerald-700 font-semibold">
                                Confirmed ({job.physical_confirmed_by || 'Admin'})
                              </div>
                            ) : (
                              <div className="text-amber-700 font-medium">Awaiting Admin Check</div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              {!job.physical_confirmed && job.spooler_status !== 'CANCELLED' && (
                                <button
                                  type="button"
                                  disabled={pvcJobActionId === job.id}
                                  onClick={() => void handleConfirmPvcPhysical(job)}
                                  className="px-2.5 py-1 text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded cursor-pointer"
                                >
                                  Confirm Physical Print
                                </button>
                              )}
                              {['QUEUED', 'DISPATCHED', 'FAILED'].includes(job.spooler_status) && !job.physical_confirmed && (
                                <button
                                  type="button"
                                  disabled={pvcJobActionId === job.id}
                                  onClick={() => void handleCancelPvcJob(job)}
                                  className="text-[11px] font-medium text-red-600 hover:underline cursor-pointer"
                                >
                                  Cancel
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* AUDIT LOGS TAB */}
      {tab === 'AUDIT' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                <tr>
                  <th className="py-3 px-4">Timestamp</th>
                  <th className="py-3 px-4">Actor</th>
                  <th className="py-3 px-4">Action</th>
                  <th className="py-3 px-4">Order ID</th>
                  <th className="py-3 px-4">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {(dashboard?.audit_logs || []).map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono tabular-nums whitespace-nowrap text-slate-600">
                      {new Date(log.created_at).toLocaleString('en-IN')}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-800 whitespace-nowrap">
                      {log.actor_type} · {log.actor_identifier}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-royalblue font-semibold whitespace-nowrap">
                      {log.action}
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600">
                      {log.order_id ?? '—'}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600 break-all">
                      {log.details_json}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* ORDER INSPECT & AADHAAR SWAP MODAL */}
      {inspectOrder && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full overflow-hidden shadow-xl">
            <div className="flex items-center justify-between px-5 py-3.5 bg-royalblue text-white">
              <span className="font-semibold text-sm font-mono">Order {inspectOrder.order_code}</span>
              <button
                type="button"
                onClick={() => setInspectOrder(null)}
                className="p-1 hover:bg-white/15 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-sm">
              <div className="space-y-2">
                {inspectOrder.items.map((it, idx) => (
                  <div
                    key={it.id || idx}
                    className="flex items-center justify-between gap-3 border border-slate-200 rounded-lg px-3.5 py-2.5"
                  >
                    <div>
                      <p className="font-semibold text-slate-900">{it.display_name}</p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums">
                        {it.actual_a4_sheets} A4 Sheet(s) · {it.doc_category}
                      </p>
                    </div>
                    {it.doc_category === 'AADHAAR_PAIR' &&
                      it.id &&
                      !['PRINT_QUEUED', 'PRINTING', 'SPOOLER_SUBMITTED', 'COMPLETED'].includes(
                        inspectOrder.print_status,
                      ) && (
                        <button
                          type="button"
                          disabled={actionBusyId === inspectOrder.id}
                          onClick={() =>
                            runOrderMutation(
                              inspectOrder.id,
                              `/api/admin/orders/${inspectOrder.id}/swap-aadhaar`,
                              { item_id: it.id },
                              'Swapped Aadhaar Front & Back and rebuilt the single-sheet A4 PDF.',
                            )
                          }
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-saffron border border-saffron/40 hover:bg-orange-50 px-2.5 py-1.5 rounded-md cursor-pointer"
                        >
                          <ArrowLeftRight className="w-3.5 h-3.5" />
                          Swap Front / Back
                        </button>
                      )}
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={() => openSecureAsset('PRINT_PDF', inspectOrder)}
                className="w-full bg-royalblue hover:bg-royalblue-dark text-white font-semibold py-2.5 rounded-lg cursor-pointer"
              >
                Preview Generated Print A4 PDF (120s Secure Link)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SECURE 120s ASSET PREVIEW MODAL */}
      {assetPreview && (
        <div className="fixed inset-0 z-50 bg-slate-900/65 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-xl border border-slate-200 max-w-4xl w-full overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-5 py-3.5 bg-royalblue text-white">
              <span className="font-semibold text-sm truncate pr-4">{assetPreview.title}</span>
              <button
                type="button"
                onClick={() => setAssetPreview(null)}
                className="p-1 hover:bg-white/15 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 bg-slate-100">
              {assetPreview.mime === 'application/pdf' ? (
                <iframe
                  src={assetPreview.url}
                  title={assetPreview.title}
                  className="w-full h-[72vh] rounded-lg border border-slate-300 bg-white"
                />
              ) : (
                <img
                  src={assetPreview.url}
                  alt={assetPreview.title}
                  referrerPolicy="no-referrer"
                  className="max-h-[72vh] mx-auto rounded-lg border border-slate-300 bg-white object-contain"
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* REJECT PAYMENT REASON MODAL */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-5 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-red-700">
              Reject Payment — {rejectTarget.order_code}
            </h3>
            <p className="text-xs text-slate-600">
              Enter the exact rejection reason. The customer will see this reason and can upload a corrected screenshot.
            </p>
            <textarea
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="e.g., Payment not received in bank account / Screenshot unclear / Amount mismatch"
              className="w-full border border-slate-300 rounded-lg p-3 text-sm focus:outline-none focus:border-red-600"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 border border-slate-300 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!rejectReason.trim() || actionBusyId === rejectTarget.id}
                onClick={async () => {
                  const target = rejectTarget;
                  setRejectTarget(null);
                  await runOrderMutation(
                    target.id,
                    `/api/admin/orders/${target.id}/reject-payment`,
                    { reason: rejectReason.trim() },
                    `Payment rejected for ${target.order_code}.`,
                  );
                }}
                className="px-4 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-lg cursor-pointer"
              >
                Confirm Rejection
              </button>
            </div>
          </div>
        </div>
      )}

      {receiptTarget && (
        <ReceiptModal order={receiptTarget} items={receiptTarget.items} onClose={() => setReceiptTarget(null)} />
      )}

      {/* ADMIN PRINT PREVIEW & PRINTER SELECTION MODAL */}
      {dispatchTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/65 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-xl border border-slate-200 max-w-4xl w-full overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-5 py-3.5 bg-royalblue text-white">
              <span className="font-semibold text-sm">
                Print Preview &amp; Printer Routing — {dispatchTarget.order.order_code} ({dispatchTarget.order.total_a4_sheets} A4 × {dispatchTarget.order.copies}x)
              </span>
              <button
                type="button"
                onClick={() => setDispatchTarget(null)}
                className="p-1 hover:bg-white/15 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-7 bg-slate-100 rounded-lg border border-slate-300 overflow-hidden">
                <iframe
                  src={dispatchTarget.previewUrl}
                  title={`A4 Print Preview ${dispatchTarget.order.order_code}`}
                  className="w-full h-[58vh] bg-white"
                />
              </div>
              <div className="lg:col-span-5 space-y-4 text-xs">
                <div className="border border-slate-200 rounded-lg p-3.5 space-y-1.5 bg-slate-50">
                  <p className="font-bold text-royalblue">Order Summary</p>
                  <p>Customer: <strong>{dispatchTarget.order.customer_name || 'Walk-in Customer'}</strong></p>
                  <p>
                    Sheets &amp; Amount:{' '}
                    <strong className="font-mono tabular-nums">
                      {dispatchTarget.order.total_a4_sheets} A4 × {dispatchTarget.order.copies} copies ={' '}
                      {formatRupees(dispatchTarget.order.total_amount_paise)}
                    </strong>
                  </p>
                  <p>Payment Status: <strong className={getStatusColorClass(dispatchTarget.order.payment_status)}>{formatStatusLabel(dispatchTarget.order.payment_status)}</strong></p>
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Target Windows Printer</label>
                    <select
                      value={dispatchTarget.selectedPrinter}
                      onChange={(e) =>
                        setDispatchTarget({ ...dispatchTarget, selectedPrinter: e.target.value })
                      }
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white font-mono text-xs"
                    >
                      {Array.from(
                        new Set([
                          dashboard?.settings.selected_printer_name || 'Brother DCP-B7640DWB',
                          ...(dashboard?.agent.installed_printers || []),
                          dashboard?.settings.pvc_printer_name || 'EPSON L8050 Series',
                        ].filter(Boolean)),
                      ).map((pName) => (
                        <option key={pName} value={pName}>
                          {pName}
                          {pName === dashboard?.settings.selected_printer_name ? ' (Mapped Brother A4 Default)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Print Sides</label>
                    <select
                      value={dispatchTarget.printMode}
                      onChange={(e) =>
                        setDispatchTarget({
                          ...dispatchTarget,
                          printMode: e.target.value as 'SIMPLEX' | 'DUPLEX',
                        })
                      }
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white text-xs"
                    >
                      <option value="SIMPLEX">Single-Sided (Simplex)</option>
                      <option value="DUPLEX">Double-Sided (Duplex)</option>
                    </select>
                  </div>
                </div>

                {!agent?.online && (
                  <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-lg p-2.5">
                    Windows Print Agent is currently offline. Confirming will mark payment verified and queue the job safely until the agent reconnects.
                  </div>
                )}

                <div className="pt-2 flex flex-col gap-2">
                  <button
                    type="button"
                    disabled={actionBusyId === dispatchTarget.order.id}
                    onClick={async () => {
                      const target = dispatchTarget;
                      setDispatchTarget(null);
                      if (target.mode === 'UPI' || target.mode === 'CASH') {
                        await confirmPaymentAndPrint(target.order, {
                          assignedPrinter: target.selectedPrinter,
                          printMode: target.printMode,
                          upiVerified: target.mode === 'UPI',
                          cashConfirmed: target.mode === 'CASH',
                        });
                        return;
                      }
                      await runOrderMutation(
                        target.order.id,
                        `/api/admin/orders/${target.order.id}/retry-print`,
                        {
                          assigned_printer: target.selectedPrinter,
                          print_mode: target.printMode,
                        },
                        `Re-queued ${target.order.order_code} to ${target.selectedPrinter}.`,
                      );
                    }}
                    className="w-full inline-flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-bold py-2.5 px-4 rounded-lg cursor-pointer"
                  >
                    <Printer className="w-4 h-4" />
                    {dispatchTarget.mode === 'UPI'
                      ? 'RECEIVED PAYMENT & START PRINT (UPI)'
                      : dispatchTarget.mode === 'CASH'
                        ? 'RECEIVED PAYMENT & START PRINT (Cash)'
                        : 'Send Retry Job to Printer'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDispatchTarget(null)}
                    className="w-full py-2 text-slate-600 border border-slate-300 rounded-lg font-semibold hover:bg-slate-50 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* EPSON L8050 TEST CARD PRINT PREVIEW MODAL */}
      {testCardPreview && (
        <div className="fixed inset-0 z-50 bg-slate-900/65 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-xl border border-slate-200 max-w-2xl w-full overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-5 py-3.5 bg-royalblue text-white">
              <span className="font-semibold text-sm">
                EPSON L8050 – PVC ID CARD Print Preview (86 × 54 mm · 300 DPI · {testCardPreview.widthPx} × {testCardPreview.heightPx} px)
              </span>
              <button
                type="button"
                onClick={closeTestCardPreview}
                className="p-1 hover:bg-white/15 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="bg-slate-100 border border-slate-200 rounded-lg p-4 flex justify-center">
                <img
                  src={testCardPreview.previewUrl}
                  alt="Epson L8050 86x54mm PVC Test Card Preview"
                  className="w-full max-w-lg rounded border border-slate-300 bg-white shadow-sm"
                />
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Verify that your Epson L8050 Windows driver is set to <strong>Card 54 × 86 mm</strong>, <strong>Landscape</strong>, <strong>100% Scale (No Fit-to-Page)</strong>, and load a white inkjet-printable coated 0.76 mm PVC card in the Epson ID Card Tray.
              </p>
              <div className="flex flex-wrap items-center justify-end gap-2.5">
                <a
                  href={testCardPreview.pdfUrl}
                  download={testCardPreview.filename}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-royalblue bg-white border border-royalblue/40 hover:bg-blue-50 rounded-lg"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download 86×54 mm PDF (Epson Photo+)
                </a>
                <button
                  type="button"
                  disabled={pvcBusy}
                  onClick={() => void handleDispatchTestPrint(testCardPreview.pdfBytes, testCardPreview.filename)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-saffron hover:bg-saffron-dark disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print via Local Agent
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
