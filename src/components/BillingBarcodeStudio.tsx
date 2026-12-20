import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Barcode,
  CheckCircle2,
  Eye,
  Plus,
  Printer,
  QrCode,
  Receipt,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  ShoppingCart,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { BarcodeSvg } from './BarcodeSvg';
import {
  BillingReceiptModal,
  type ReceiptInvoice,
  type ReceiptLineItem,
  type ReceiptPayment,
} from './BillingReceiptModal';
import {
  buildUpiPaymentUri,
  OFFICIAL_FALLBACK_UPI_ID,
  OFFICIAL_FALLBACK_UPI_NAME,
  OFFICIAL_FALLBACK_UPI_QR_PATH,
} from '../lib/barcode';

interface BillingItem {
  id: number;
  item_code: string;
  barcode_code: string;
  item_name: string;
  item_name_hi: string;
  category: string;
  accounting_service_type: string;
  printer_role: 'BROTHER_A4' | 'EPSON_L8050' | 'OTHER';
  unit_label: string;
  rate_paise: number;
  tax_rate_bps: number;
  default_qty: number;
  is_active: number;
  is_system_service: number;
}

interface BillingCustomer {
  id: number;
  customer_code: string;
  barcode_code: string;
  full_name: string;
  mobile: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  created_at: string;
}

interface PendingPaymentRow extends ReceiptPayment {
  invoice_id: number;
  invoice_number: string;
  customer_name: string;
  invoice_barcode: string;
  invoice_total_paise: number;
  submitted_by: string;
  has_screenshot: boolean;
  screenshot_url: string | null;
}

interface ScanAuditRow {
  id: number;
  barcode_code: string;
  entity_type: string | null;
  entity_ref: string | null;
  action: string;
  input_method: string;
  actor_type: string;
  actor_name: string;
  details_json: string;
  created_at: string;
}

interface BillingOverview {
  kpis: {
    total_invoices: number;
    total_billed_paise: number;
    total_verified_collected_paise: number;
    total_pending_verify_paise: number;
    total_balance_due_paise: number;
    unpaid_count: number;
    partial_count: number;
    paid_count: number;
    pending_verification_count: number;
  };
  invoices: ReceiptInvoice[];
  items: BillingItem[];
  customers: BillingCustomer[];
  pending_payments: PendingPaymentRow[];
  scan_logs: ScanAuditRow[];
  upi_config: {
    upi_id: string;
    payee_name: string;
    static_qr_url: string;
    using_fallback_official_qr: boolean;
    bank_api_connected: boolean;
  };
}

interface CartLine {
  item: BillingItem;
  quantity: number;
}

interface LookupResult {
  found: boolean;
  barcode_code: string;
  entity_type?: 'CUSTOMER' | 'JOB_ORDER' | 'JOB_PVC' | 'JOB_DIRECT' | 'INVOICE' | 'SERVICE_ITEM';
  item?: BillingItem;
  customer?: BillingCustomer;
  invoices?: ReceiptInvoice[];
  invoice?: ReceiptInvoice;
  items?: ReceiptLineItem[];
  payments?: Array<ReceiptPayment & { screenshot_url?: string | null; has_screenshot?: boolean }>;
  order?: {
    id: number;
    order_code: string;
    customer_name: string | null;
    customer_mobile: string | null;
    total_a4_sheets: number;
    copies: number;
    total_amount_paise: number;
    print_mode: string;
    payment_mode: string;
    payment_status: string;
    print_status: string;
    upi_utr_reference: string | null;
    preview_url: string;
  };
  documents?: Array<{ id: number; display_name: string; doc_category: string; actual_a4_sheets: number }>;
  pvc_job?: {
    id: number;
    job_code: string;
    doc_type: string;
    side: string;
    spooler_status: string;
    physical_confirmed: number;
    preview_url: string;
  };
  direct_job?: {
    id: number;
    job_code: string;
    source_label: string;
    job_status: string;
    copies: number;
    pages_per_copy: number;
  };
  accounting_status?: string | null;
  can_authorize_print?: boolean;
}

interface BillingBarcodeStudioProps {
  token: string;
  onAuthExpired: () => void;
  onNavigateTab?: (tab: 'ORDERS' | 'PVC_STUDIO' | 'PRINTERS' | 'ACCOUNTING') => void;
  onRefreshMainDashboard?: () => void;
}

type SubTab = 'BILL' | 'SCAN' | 'INVOICES' | 'CATALOGUE' | 'CUSTOMERS';

function fmtRs(paise: number): string {
  return `₹${((paise || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const BillingBarcodeStudio: React.FC<BillingBarcodeStudioProps> = ({
  token,
  onAuthExpired,
  onNavigateTab,
  onRefreshMainDashboard,
}) => {
  const [subTab, setSubTab] = useState<SubTab>('BILL');
  const [data, setData] = useState<BillingOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  // Barcode scanner input (supports USB keyboard-wedge scanners + manual typing)
  const [billScanInput, setBillScanInput] = useState('');
  const [lookupInput, setLookupInput] = useState('');
  const [lookupResult, setLookupResult] = useState<LookupResult | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  const lastKeyTimeRef = useRef<number>(0);
  const rapidKeyCountRef = useRef<number>(0);

  // Cart / New Invoice state
  const [cart, setCart] = useState<CartLine[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [walkinName, setWalkinName] = useState('Walk-in Customer');
  const [walkinMobile, setWalkinMobile] = useState('');
  const [discountRupees, setDiscountRupees] = useState('0');
  const [discountReason, setDiscountReason] = useState('');
  const [invoiceNotes, setInvoiceNotes] = useState('');
  const [creatingBill, setCreatingBill] = useState(false);

  // Modals: Receipt, Payment Receiving / Dynamic UPI QR, Verify Payment, Screenshot Preview
  const [receiptBundle, setReceiptBundle] = useState<{
    invoice: ReceiptInvoice;
    items: ReceiptLineItem[];
    payments: ReceiptPayment[];
  } | null>(null);
  const [payInvoice, setPayInvoice] = useState<ReceiptInvoice | null>(null);
  const [payMode, setPayMode] = useState<'UPI_QR' | 'CASH'>('UPI_QR');
  const [payAmountRupees, setPayAmountRupees] = useState('');
  const [payUtr, setPayUtr] = useState('');
  const [payFile, setPayFile] = useState<File | null>(null);
  const [payCashConfirmed, setPayCashConfirmed] = useState(false);
  const [payUpiVerified, setPayUpiVerified] = useState(false);
  const [payNotes, setPayNotes] = useState('');
  const [payBusy, setPayBusy] = useState(false);

  const [verifyTarget, setVerifyTarget] = useState<PendingPaymentRow | null>(null);
  const [verBankConfirm, setVerBankConfirm] = useState(false);
  const [verCashConfirm, setVerCashConfirm] = useState(false);
  const [verUtrEdit, setVerUtrEdit] = useState('');
  const [verRejectReason, setVerRejectReason] = useState('');
  const [previewModal, setPreviewModal] = useState<{ url: string; mime: string; title: string } | null>(null);

  // Catalogue Add Item Form
  const [newItemName, setNewItemName] = useState('');
  const [newItemNameHi, setNewItemNameHi] = useState('');
  const [newItemBarcode, setNewItemBarcode] = useState('');
  const [newItemRate, setNewItemRate] = useState('');
  const [newItemTax, setNewItemTax] = useState('0');
  const [newItemUnit, setNewItemUnit] = useState('Unit');
  const [newItemSvc, setNewItemSvc] = useState('CUSTOMER_DOC_PRINT');
  const [newItemPrinter, setNewItemPrinter] = useState<'BROTHER_A4' | 'EPSON_L8050' | 'OTHER'>('BROTHER_A4');
  const [labelPreview, setLabelPreview] = useState<{ title: string; subtitle: string; code: string } | null>(null);

  // Customer Add Form
  const [newCustName, setNewCustName] = useState('');
  const [newCustMobile, setNewCustMobile] = useState('');
  const [newCustBarcode, setNewCustBarcode] = useState('');
  const [newCustAddress, setNewCustAddress] = useState('');

  const showNotice = (msg: string) => {
    setSuccessMsg(msg);
    setTimeout(() => setSuccessMsg(''), 5000);
  };

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await fetch('/api/admin/billing/overview', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.status === 401) {
        onAuthExpired();
        return;
      }
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Failed to load billing overview');
      setData(json);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load billing data');
    } finally {
      setLoading(false);
    }
  }, [token, onAuthExpired]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  // Track rapid keystroke cadence typical of USB HID keyboard-wedge barcode scanners
  const handleScanKeyDown = (e: React.KeyboardEvent<HTMLInputElement>, onSubmit: (method: 'SCANNER' | 'MANUAL') => void) => {
    const now = Date.now();
    const delta = now - lastKeyTimeRef.current;
    lastKeyTimeRef.current = now;
    if (e.key.length === 1) {
      if (delta < 45) rapidKeyCountRef.current += 1;
      else rapidKeyCountRef.current = 0;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      const method = rapidKeyCountRef.current >= 4 ? 'SCANNER' : 'MANUAL';
      rapidKeyCountRef.current = 0;
      onSubmit(method);
    }
  };

  const addItemToCart = (item: BillingItem) => {
    if (!item.is_active) {
      setErrorMsg(`Item "${item.item_name}" is inactive.`);
      return;
    }
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.item.id === item.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: next[idx].quantity + 1 };
        return next;
      }
      return [...prev, { item, quantity: Math.max(1, item.default_qty || 1) }];
    });
  };

  const handleBillBarcodeScan = async (method: 'SCANNER' | 'MANUAL') => {
    const raw = billScanInput.trim();
    if (!raw) return;
    setErrorMsg('');
    try {
      const resp = await fetch(`/api/admin/billing/barcode/${encodeURIComponent(raw)}?method=${method}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.status === 401) {
        onAuthExpired();
        return;
      }
      const json: LookupResult = await resp.json();
      if (!resp.ok || !json.found) {
        setErrorMsg(`Barcode "${raw}" not found.`);
        return;
      }
      if (json.entity_type === 'SERVICE_ITEM' && json.item) {
        addItemToCart(json.item);
        showNotice(`Added ${json.item.item_name} (${json.barcode_code}) via ${method}.`);
      } else if (json.entity_type === 'CUSTOMER' && json.customer) {
        setSelectedCustomerId(String(json.customer.id));
        setWalkinName(json.customer.full_name);
        setWalkinMobile(json.customer.mobile || '');
        showNotice(`Selected customer ${json.customer.full_name}.`);
      } else {
        setLookupResult(json);
        setLookupInput(raw);
        setSubTab('SCAN');
        showNotice(`Opened ${json.entity_type} record for barcode ${json.barcode_code} (no auto-print/payment).`);
      }
      setBillScanInput('');
      void loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Scan failed');
    }
  };

  const handleLookupBarcode = async (method: 'SCANNER' | 'MANUAL') => {
    const raw = lookupInput.trim();
    if (!raw) return;
    setLookupBusy(true);
    setErrorMsg('');
    try {
      const resp = await fetch(`/api/admin/billing/barcode/${encodeURIComponent(raw)}?method=${method}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.status === 401) {
        onAuthExpired();
        return;
      }
      const json: LookupResult = await resp.json();
      setLookupResult(json);
      if (!resp.ok || !json.found) {
        setErrorMsg(`Barcode "${raw}" not found in registry.`);
      }
      void loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Barcode lookup failed');
    } finally {
      setLookupBusy(false);
    }
  };

  const handleAuthorizePrint = async (barcodeCode: string) => {
    setErrorMsg('');
    try {
      const resp = await fetch('/api/admin/billing/barcode/authorize-print', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          barcode_code: barcodeCode,
          note: 'Admin reviewed barcode record and clicked Send to Print Workflow',
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Cannot authorize print');
      showNotice(`Print workflow authorized & logged for ${barcodeCode}. Opening ${json.target_tab}.`);
      void loadOverview();
      if (json.target_tab && onNavigateTab) {
        onNavigateTab(json.target_tab);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Print authorization denied');
    }
  };

  const cartTotals = useMemo(() => {
    const subtotalPaise = cart.reduce((s, line) => s + line.item.rate_paise * line.quantity, 0);
    const discountPaise = Math.max(0, Math.min(subtotalPaise, Math.round((Number(discountRupees) || 0) * 100)));
    let remainingDisc = discountPaise;
    let taxPaise = 0;
    cart.forEach((line, i) => {
      const lineSub = line.item.rate_paise * line.quantity;
      const lineDisc =
        discountPaise > 0 && subtotalPaise > 0
          ? i === cart.length - 1
            ? remainingDisc
            : Math.min(lineSub, Math.round((discountPaise * lineSub) / subtotalPaise))
          : 0;
      remainingDisc -= lineDisc;
      const taxable = Math.max(0, lineSub - lineDisc);
      taxPaise += line.item.tax_rate_bps > 0 ? Math.round((taxable * line.item.tax_rate_bps) / 10000) : 0;
    });
    return {
      subtotalPaise,
      discountPaise,
      taxPaise,
      totalPaise: Math.max(0, subtotalPaise - discountPaise + taxPaise),
    };
  }, [cart, discountRupees]);

  const handleCreateInvoice = async () => {
    if (cart.length === 0) {
      setErrorMsg('Add or scan at least one item/service.');
      return;
    }
    if (cartTotals.discountPaise > 0 && !discountReason.trim()) {
      setErrorMsg('Enter an Admin discount authorization reason.');
      return;
    }
    setCreatingBill(true);
    setErrorMsg('');
    try {
      const resp = await fetch('/api/admin/billing/invoices', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_id: selectedCustomerId ? Number(selectedCustomerId) : null,
          customer_name: walkinName.trim() || 'Walk-in Customer',
          customer_mobile: walkinMobile.trim() || undefined,
          discount_paise: cartTotals.discountPaise,
          discount_reason: discountReason.trim(),
          notes: invoiceNotes.trim(),
          items: cart.map((c) => ({ item_id: c.item.id, quantity: c.quantity })),
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Failed to create invoice');
      setCart([]);
      setDiscountRupees('0');
      setDiscountReason('');
      setInvoiceNotes('');
      setReceiptBundle({ invoice: json.invoice, items: json.items, payments: json.payments || [] });
      showNotice(`Created invoice ${json.invoice.invoice_number} (Barcode: ${json.invoice.barcode_code}).`);
      void loadOverview();
      onRefreshMainDashboard?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Invoice creation failed');
    } finally {
      setCreatingBill(false);
    }
  };

  const openReceipt = async (invoiceId: number) => {
    try {
      const resp = await fetch(`/api/admin/billing/invoices/${invoiceId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Failed to load invoice');
      setReceiptBundle({ invoice: json.invoice, items: json.items, payments: json.payments });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to open receipt');
    }
  };

  const openPaymentModal = (inv: ReceiptInvoice) => {
    setPayInvoice(inv);
    setPayMode('UPI_QR');
    setPayAmountRupees((inv.balance_due_paise / 100).toFixed(2));
    setPayUtr('');
    setPayFile(null);
    setPayCashConfirmed(false);
    setPayUpiVerified(false);
    setPayNotes('');
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payInvoice) return;
    setPayBusy(true);
    setErrorMsg('');
    try {
      const form = new FormData();
      form.append('payment_mode', payMode);
      form.append('amount_rupees', payAmountRupees);
      if (payUtr.trim()) form.append('utr_reference', payUtr.trim());
      if (payNotes.trim()) form.append('notes', payNotes.trim());
      if (payFile) form.append('screenshot', payFile);
      form.append('cash_confirmed', String(payMode === 'CASH' && payCashConfirmed));
      form.append('upi_verified', String(payMode === 'UPI_QR' && payUpiVerified));

      const resp = await fetch(`/api/admin/billing/invoices/${payInvoice.id}/payments`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Payment submission failed');
      setPayInvoice(null);
      showNotice(
        `Payment ${json.payment.payment_code} saved as ${json.payment.verification_status}. Invoice balance: ${fmtRs(json.invoice.balance_due_paise)}.`,
      );
      void loadOverview();
      onRefreshMainDashboard?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Payment error');
    } finally {
      setPayBusy(false);
    }
  };

  const handleVerifyDecision = async (decision: 'VERIFY' | 'REJECT') => {
    if (!verifyTarget) return;
    setErrorMsg('');
    try {
      const resp = await fetch(`/api/admin/billing/payments/${verifyTarget.id}/verify`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision,
          bank_credit_confirmed: verBankConfirm,
          cash_received_confirmed: verCashConfirm,
          utr_reference: verUtrEdit.trim() || undefined,
          rejection_reason: verRejectReason.trim() || undefined,
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Verification failed');
      setVerifyTarget(null);
      setVerBankConfirm(false);
      setVerCashConfirm(false);
      setVerRejectReason('');
      showNotice(
        decision === 'VERIFY'
          ? `Verified ${json.payment.payment_code}. Invoice state: ${json.invoice.payment_state}.`
          : `Rejected ${json.payment.payment_code}.`,
      );
      void loadOverview();
      onRefreshMainDashboard?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Verification error');
    }
  };

  const openAuthenticatedAsset = async (url: string, title = 'Private Asset Preview') => {
    try {
      const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!resp.ok) throw new Error('Unable to load private preview asset');
      const blob = await resp.blob();
      const mime = (resp.headers.get('content-type') || blob.type || '').toLowerCase();
      setPreviewModal((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return { url: URL.createObjectURL(blob), mime, title };
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Preview load failed');
    }
  };

  const closePreviewModal = () => {
    setPreviewModal((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  };

  const handleCreateItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    try {
      const resp = await fetch('/api/admin/billing/items', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          item_name: newItemName,
          item_name_hi: newItemNameHi,
          barcode_code: newItemBarcode || undefined,
          rate_rupees: Number(newItemRate || 0),
          tax_percent: Number(newItemTax || 0),
          unit_label: newItemUnit,
          accounting_service_type: newItemSvc,
          printer_role: newItemPrinter,
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Failed to add service/item');
      setNewItemName('');
      setNewItemNameHi('');
      setNewItemBarcode('');
      setNewItemRate('');
      setNewItemTax('0');
      showNotice(`Added catalogue item "${json.item.item_name}" (${json.item.barcode_code}).`);
      void loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Item creation failed');
    }
  };

  const handleToggleItemActive = async (item: BillingItem) => {
    try {
      const resp = await fetch(`/api/admin/billing/items/${item.id}/update`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: !item.is_active }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Update failed');
      void loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    try {
      const resp = await fetch('/api/admin/billing/customers', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          full_name: newCustName,
          mobile: newCustMobile,
          barcode_code: newCustBarcode || undefined,
          address: newCustAddress,
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Customer registration failed');
      setNewCustName('');
      setNewCustMobile('');
      setNewCustBarcode('');
      setNewCustAddress('');
      showNotice(`Registered customer "${json.customer.full_name}" (${json.customer.barcode_code}).`);
      void loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Customer error');
    }
  };

  const upiCfg = data?.upi_config || {
    upi_id: OFFICIAL_FALLBACK_UPI_ID,
    payee_name: OFFICIAL_FALLBACK_UPI_NAME,
    static_qr_url: OFFICIAL_FALLBACK_UPI_QR_PATH,
    using_fallback_official_qr: true,
    bank_api_connected: false,
  };

  const stateBadge = (state: string) => {
    if (state === 'PAID' || state === 'CASH_CONFIRMED' || state === 'UPI_VERIFIED')
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    if (state === 'PARTIAL' || state === 'PENDING_VERIFICATION')
      return 'bg-amber-50 text-amber-800 border-amber-200';
    return 'bg-rose-50 text-rose-700 border-rose-200';
  };

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-[#1E3A8A] text-white rounded-xl p-4 sm:p-5 border-b-4 border-[#FF6B00] shadow-sm flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-orange-300 font-semibold">
            <Barcode className="w-4 h-4" />
            AVIRAJ GYAN SETU • Barcode, Billing &amp; UPI Payment Receiving
          </div>
          <h2 className="text-xl sm:text-2xl font-bold mt-1">
            Barcode, Billing &amp; UPI Receiving / बारकोड व बिलिंग
          </h2>
          <p className="text-xs text-blue-100 mt-1">
            USB keyboard barcode scanner + manual entry • Dynamic UPI QR ({upiCfg.upi_id}) • Manual bank credit verification only
          </p>
        </div>
        <button
          type="button"
          onClick={loadOverview}
          className="inline-flex items-center gap-1.5 bg-white text-[#1E3A8A] hover:bg-blue-50 text-xs font-bold px-3.5 py-2 rounded-lg self-start cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {errorMsg && (
        <div className="bg-red-50 border border-red-200 text-red-800 px-4 py-2.5 rounded-lg text-xs font-semibold flex items-center justify-between gap-2">
          <span className="flex items-center gap-2"><AlertTriangle className="w-4 h-4 shrink-0" /> {errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg('')} className="cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
      )}
      {successMsg && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-2.5 rounded-lg text-xs font-semibold flex items-center justify-between gap-2">
          <span className="flex items-center gap-2"><CheckCircle2 className="w-4 h-4 shrink-0" /> {successMsg}</span>
          <button type="button" onClick={() => setSuccessMsg('')} className="cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* Summary KPIs */}
      {data && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {[
            { label: 'Total Invoices', val: data.kpis.total_invoices, accent: 'border-l-[#1E3A8A]' },
            { label: 'Verified Collected', val: fmtRs(data.kpis.total_verified_collected_paise), accent: 'border-l-emerald-600' },
            { label: 'Pending Verify', val: fmtRs(data.kpis.total_pending_verify_paise), sub: `${data.kpis.pending_verification_count} proof(s)`, accent: 'border-l-amber-500' },
            { label: 'Balance Due (Unpaid)', val: fmtRs(data.kpis.total_balance_due_paise), sub: `${data.kpis.unpaid_count} unpaid • ${data.kpis.partial_count} partial`, accent: 'border-l-rose-500' },
            { label: 'Paid Invoices', val: data.kpis.paid_count, sub: `Bank API: Off (Manual Verify)`, accent: 'border-l-blue-600' },
          ].map((k) => (
            <div key={k.label} className={`bg-white border border-slate-200 border-l-4 ${k.accent} rounded-lg p-3 shadow-xs`}>
              <div className="text-[11px] font-semibold text-slate-600">{k.label}</div>
              <div className="text-lg font-bold text-slate-900 mt-0.5 tabular-nums">{k.val}</div>
              {k.sub && <div className="text-[10px] text-slate-500 truncate">{k.sub}</div>}
            </div>
          ))}
        </div>
      )}

      {/* Sub-navigation */}
      <div className="bg-white border border-slate-200 rounded-xl p-1.5 flex flex-wrap gap-1.5 shadow-xs">
        {(
          [
            { id: 'BILL', label: 'New Bill & Scan', icon: ShoppingCart },
            { id: 'SCAN', label: 'Barcode Lookup / Job ID', icon: ScanLine },
            {
              id: 'INVOICES',
              label: `Invoices & UPI Verify${data?.kpis.pending_verification_count ? ` (${data.kpis.pending_verification_count})` : ''}`,
              icon: QrCode,
            },
            { id: 'CATALOGUE', label: 'Service Catalogue', icon: Barcode },
            { id: 'CUSTOMERS', label: 'Customers & Audit Log', icon: Users },
          ] as Array<{ id: SubTab; label: string; icon: React.ComponentType<{ className?: string }> }>
        ).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
                subTab === t.id ? 'bg-[#1E3A8A] text-white' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Icon className="w-4 h-4" /> {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: NEW BILL & BARCODE SCAN */}
      {subTab === 'BILL' && data && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 space-y-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 shadow-xs">
              <label className="block text-xs font-bold text-[#1E3A8A]">
                Scan Service / Customer / Job Barcode (USB Scanner or Manual Entry)
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={billScanInput}
                  onChange={(e) => setBillScanInput(e.target.value)}
                  onKeyDown={(e) => handleScanKeyDown(e, handleBillBarcodeScan)}
                  placeholder="Scan barcode e.g. AVI-A4BW, AVJ-..., AVC-..."
                  className="flex-1 border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono uppercase focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]"
                />
                <button
                  type="button"
                  onClick={() => void handleBillBarcodeScan('MANUAL')}
                  className="bg-[#FF6B00] hover:bg-[#e55f00] text-white text-xs font-bold px-4 rounded-lg cursor-pointer"
                >
                  Scan / Add
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                Scanning a barcode never authorizes payment or printing automatically.
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 shadow-xs">
              <h3 className="text-xs font-bold text-slate-800 uppercase">Active AVIRAJ Services &amp; Products</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {data.items.filter((i) => i.is_active).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => addItemToCart(item)}
                    className="text-left border border-slate-200 hover:border-[#1E3A8A] hover:bg-blue-50/40 rounded-lg p-3 transition cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-bold text-slate-900">{item.item_name}</div>
                        <div className="text-[10px] font-mono text-slate-500">{item.barcode_code}</div>
                      </div>
                      <span className="text-xs font-extrabold text-[#FF6B00] tabular-nums">{fmtRs(item.rate_paise)}</span>
                    </div>
                    <div className="text-[10px] text-slate-500 mt-1">
                      /{item.unit_label} {item.tax_rate_bps > 0 ? `• GST ${(item.tax_rate_bps / 100).toFixed(1)}%` : '• No Tax'}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Right Cart / Bill Summary */}
          <div className="lg:col-span-5 bg-white border-2 border-[#1E3A8A]/25 rounded-xl p-4 space-y-4 shadow-xs h-fit">
            <h3 className="text-sm font-bold text-[#1E3A8A] flex items-center gap-2">
              <Receipt className="w-4 h-4 text-[#FF6B00]" /> Bill Cart ({cart.length} item{cart.length === 1 ? '' : 's'})
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Registered Customer (Optional)</label>
                <select
                  value={selectedCustomerId}
                  onChange={(e) => {
                    setSelectedCustomerId(e.target.value);
                    const c = data.customers.find((x) => String(x.id) === e.target.value);
                    if (c) {
                      setWalkinName(c.full_name);
                      setWalkinMobile(c.mobile || '');
                    }
                  }}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs bg-white"
                >
                  <option value="">Walk-in Customer</option>
                  {data.customers.map((c) => (
                    <option key={c.id} value={c.id}>{c.full_name} ({c.barcode_code})</option>
                  ))}
                </select>
              </div>
              <input
                type="text"
                value={walkinName}
                onChange={(e) => setWalkinName(e.target.value)}
                placeholder="Customer name"
                className="border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
              />
              <input
                type="text"
                value={walkinMobile}
                onChange={(e) => setWalkinMobile(e.target.value)}
                placeholder="Mobile (optional)"
                className="border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
              />
            </div>

            <div className="divide-y divide-slate-100 border-t border-b border-slate-200 max-h-60 overflow-y-auto">
              {cart.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400">Scan or click services to add to bill.</div>
              ) : (
                cart.map((line) => (
                  <div key={line.item.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-slate-900 truncate">{line.item.item_name}</div>
                      <div className="text-[10px] text-slate-500">{fmtRs(line.item.rate_paise)} × {line.quantity}</div>
                    </div>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={line.quantity}
                      onChange={(e) => {
                        const qty = Math.max(1, Math.floor(Number(e.target.value) || 1));
                        setCart((prev) => prev.map((c) => (c.item.id === line.item.id ? { ...c, quantity: qty } : c)));
                      }}
                      className="w-16 border border-slate-300 rounded px-2 py-1 text-right tabular-nums"
                    />
                    <span className="font-bold w-16 text-right tabular-nums">{fmtRs(line.item.rate_paise * line.quantity)}</span>
                    <button
                      type="button"
                      onClick={() => setCart((prev) => prev.filter((c) => c.item.id !== line.item.id))}
                      className="text-red-500 hover:text-red-700 p-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Admin Discount (₹)</label>
                <input
                  type="number"
                  min={0}
                  step="0.5"
                  value={discountRupees}
                  onChange={(e) => setDiscountRupees(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Discount Reason*</label>
                <input
                  type="text"
                  value={discountReason}
                  onChange={(e) => setDiscountReason(e.target.value)}
                  placeholder="Required if > 0"
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
            <input
              type="text"
              value={invoiceNotes}
              onChange={(e) => setInvoiceNotes(e.target.value)}
              placeholder="Optional bill notes..."
              className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
            />

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1 text-xs">
              <div className="flex justify-between"><span>Subtotal</span><span className="font-mono">{fmtRs(cartTotals.subtotalPaise)}</span></div>
              <div className="flex justify-between text-emerald-700"><span>Discount</span><span className="font-mono">-{fmtRs(cartTotals.discountPaise)}</span></div>
              <div className="flex justify-between"><span>Tax (GST)</span><span className="font-mono">{fmtRs(cartTotals.taxPaise)}</span></div>
              <div className="flex justify-between text-base font-extrabold text-[#1E3A8A] border-t border-slate-200 pt-1.5">
                <span>Total Bill</span><span className="font-mono text-[#FF6B00]">{fmtRs(cartTotals.totalPaise)}</span>
              </div>
            </div>

            <button
              type="button"
              disabled={creatingBill || cart.length === 0}
              onClick={() => void handleCreateInvoice()}
              className="w-full bg-[#FF6B00] hover:bg-[#e55f00] disabled:opacity-50 text-white font-bold py-2.5 rounded-lg text-sm cursor-pointer"
            >
              {creatingBill ? 'Generating Invoice...' : 'Generate Unpaid Invoice & Receipt'}
            </button>
          </div>
        </div>
      )}

      {/* TAB 2: BARCODE LOOKUP & JOB IDENTIFICATION */}
      {subTab === 'SCAN' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 shadow-xs">
            <h3 className="text-sm font-bold text-[#1E3A8A]">Scan / Enter Any Barcode (Customer, Order, PVC Job, Invoice or Service)</h3>
            <div className="flex gap-2">
              <input
                type="text"
                value={lookupInput}
                onChange={(e) => setLookupInput(e.target.value)}
                onKeyDown={(e) => handleScanKeyDown(e, handleLookupBarcode)}
                placeholder="Enter or scan barcode (e.g. AVJ-..., INV-..., PVC-..., AVC-...)"
                className="flex-1 border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono uppercase"
              />
              <button
                type="button"
                disabled={lookupBusy}
                onClick={() => void handleLookupBarcode('MANUAL')}
                className="bg-[#1E3A8A] hover:bg-[#162d6d] text-white text-xs font-bold px-4 rounded-lg cursor-pointer"
              >
                {lookupBusy ? 'Searching...' : 'Lookup'}
              </button>
            </div>
            <p className="text-[11px] text-slate-500">
              Security rule: Barcode scan ONLY opens the record and logs the scan. It NEVER authorizes payment or starts printing.
            </p>
          </div>

          {lookupResult && lookupResult.found && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                <div>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-blue-50 text-[#1E3A8A] border border-blue-200">
                    {lookupResult.entity_type}
                  </span>
                  <span className="ml-2 font-mono font-bold text-slate-900">{lookupResult.barcode_code}</span>
                </div>
                <BarcodeSvg value={lookupResult.barcode_code} height={32} barWidth={1.2} showLabel={false} />
              </div>

              {lookupResult.entity_type === 'JOB_ORDER' && lookupResult.order && (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-slate-50 p-3 rounded-lg">
                    <div><span className="text-slate-500 block">Order</span><strong>{lookupResult.order.order_code}</strong></div>
                    <div><span className="text-slate-500 block">Customer</span><strong>{lookupResult.order.customer_name || 'Customer'}</strong></div>
                    <div><span className="text-slate-500 block">Payment Status</span><strong>{lookupResult.order.payment_status}</strong></div>
                    <div><span className="text-slate-500 block">Print Status</span><strong>{lookupResult.order.print_status}</strong></div>
                  </div>
                  {lookupResult.documents && lookupResult.documents.length > 0 && (
                    <div>
                      <div className="font-bold text-slate-700 mb-1">Uploaded Documents</div>
                      <ul className="space-y-1">
                        {lookupResult.documents.map((d) => (
                          <li key={d.id} className="bg-slate-50 px-2.5 py-1.5 rounded flex justify-between">
                            <span>{d.display_name} ({d.doc_category})</span>
                            <span className="font-mono">{d.actual_a4_sheets} A4</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void openAuthenticatedAsset(
                          lookupResult.order!.preview_url,
                          `Order PDF — ${lookupResult.order!.order_code}`,
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-slate-700 font-semibold cursor-pointer"
                    >
                      <Eye className="w-4 h-4" /> Preview Job PDF
                    </button>
                    <button
                      type="button"
                      disabled={!lookupResult.can_authorize_print}
                      onClick={() => void handleAuthorizePrint(lookupResult.barcode_code)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-40 text-white font-bold cursor-pointer"
                    >
                      <Printer className="w-4 h-4" /> Authorize &amp; Open Print Workflow
                    </button>
                  </div>
                </div>
              )}

              {lookupResult.entity_type === 'JOB_PVC' && lookupResult.pvc_job && (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-slate-50 p-3 rounded-lg">
                    <div><span className="text-slate-500 block">PVC Job</span><strong>{lookupResult.pvc_job.job_code}</strong></div>
                    <div><span className="text-slate-500 block">Type / Side</span><strong>{lookupResult.pvc_job.doc_type} • {lookupResult.pvc_job.side}</strong></div>
                    <div><span className="text-slate-500 block">Spooler</span><strong>{lookupResult.pvc_job.spooler_status}</strong></div>
                    <div><span className="text-slate-500 block">Physical Confirm</span><strong>{lookupResult.pvc_job.physical_confirmed ? 'Confirmed' : 'Pending'}</strong></div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void openAuthenticatedAsset(
                          lookupResult.pvc_job!.preview_url,
                          `PVC Job Preview — ${lookupResult.pvc_job!.job_code}`,
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-slate-700 font-semibold cursor-pointer"
                    >
                      <Eye className="w-4 h-4" /> Preview PVC PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleAuthorizePrint(lookupResult.barcode_code)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 text-white font-bold cursor-pointer"
                    >
                      <Printer className="w-4 h-4" /> Authorize &amp; Open PVC Studio
                    </button>
                  </div>
                </div>
              )}

              {lookupResult.entity_type === 'INVOICE' && lookupResult.invoice && (
                <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div>
                    <div className="font-bold text-slate-900">{lookupResult.invoice.invoice_number} — {lookupResult.invoice.customer_name}</div>
                    <div>Total {fmtRs(lookupResult.invoice.total_amount_paise)} • Paid {fmtRs(lookupResult.invoice.paid_verified_paise)} • Due <strong className="text-rose-700">{fmtRs(lookupResult.invoice.balance_due_paise)}</strong></div>
                  </div>
                  <div className="flex gap-2">
                    {lookupResult.invoice.balance_due_paise > 0 && (
                      <button type="button" onClick={() => openPaymentModal(lookupResult.invoice!)} className="px-3 py-1.5 rounded-lg bg-[#FF6B00] text-white font-bold cursor-pointer">
                        Receive Payment
                      </button>
                    )}
                    <button type="button" onClick={() => void openReceipt(lookupResult.invoice!.id)} className="px-3 py-1.5 rounded-lg bg-[#1E3A8A] text-white font-bold cursor-pointer">
                      View Receipt
                    </button>
                  </div>
                </div>
              )}

              {lookupResult.entity_type === 'CUSTOMER' && lookupResult.customer && (
                <div className="text-xs space-y-2">
                  <div className="font-bold text-slate-900">{lookupResult.customer.full_name} ({lookupResult.customer.mobile || 'No mobile'})</div>
                  <div className="text-slate-600">{lookupResult.invoices?.length || 0} linked invoice(s)</div>
                </div>
              )}

              {lookupResult.entity_type === 'SERVICE_ITEM' && lookupResult.item && (
                <div className="flex items-center justify-between text-xs">
                  <div><strong>{lookupResult.item.item_name}</strong> — {fmtRs(lookupResult.item.rate_paise)} / {lookupResult.item.unit_label}</div>
                  <button type="button" onClick={() => { addItemToCart(lookupResult.item!); setSubTab('BILL'); }} className="px-3 py-1.5 rounded-lg bg-[#FF6B00] text-white font-bold cursor-pointer">
                    Add to New Bill
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: INVOICES & UPI PAYMENT VERIFICATION */}
      {subTab === 'INVOICES' && data && (
        <div className="space-y-4">
          {/* Official UPI QR Banner */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs">
            <div className="space-y-1 text-xs">
              <div className="font-bold text-[#1E3A8A] flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600" /> Official AVIRAJ UPI Receiving Configuration
              </div>
              <div>UPI ID: <strong className="font-mono text-slate-900">{upiCfg.upi_id}</strong> ({upiCfg.payee_name})</div>
              <div className="text-slate-500">
                No automatic bank API connected. Screenshots alone <strong>never</strong> mark invoices PAID — verify actual bank/UPI credit first.
              </div>
            </div>
            <img
              src={upiCfg.static_qr_url}
              alt="Official AVIRAJ Paytm UPI QR"
              className="w-20 h-20 object-contain rounded-lg border border-slate-200 bg-white shrink-0"
            />
          </div>

          {/* Pending Payment Proofs Queue */}
          {data.pending_payments.length > 0 && (
            <div className="bg-amber-50/60 border border-amber-200 rounded-xl p-4 space-y-2.5">
              <h3 className="text-xs font-bold text-amber-900 uppercase">
                Pending Payment Verification Queue ({data.pending_payments.length})
              </h3>
              <div className="space-y-2">
                {data.pending_payments.map((p) => (
                  <div key={p.id} className="bg-white border border-amber-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div>
                      <div className="font-bold text-slate-900">
                        {p.invoice_number} • {p.customer_name} • <span className="text-[#FF6B00]">{fmtRs(p.amount_paise)}</span> ({p.payment_mode})
                      </div>
                      <div className="text-[11px] text-slate-600 font-mono">
                        {p.payment_code} • UTR: {p.utr_reference || 'Not provided'} • Submitted by {p.submitted_by}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {p.screenshot_url && (
                        <button
                          type="button"
                          onClick={() =>
                            void openAuthenticatedAsset(
                              p.screenshot_url!,
                              `Payment Proof — ${p.payment_code} (${p.invoice_number})`,
                            )
                          }
                          className="px-2.5 py-1.5 rounded border border-slate-300 text-slate-700 font-semibold cursor-pointer"
                        >
                          View Screenshot
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setVerifyTarget(p);
                          setVerUtrEdit(p.utr_reference || '');
                          setVerBankConfirm(false);
                          setVerCashConfirm(false);
                          setVerRejectReason('');
                        }}
                        className="px-3 py-1.5 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer"
                      >
                        Verify / Reject
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* All Invoices Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2.5">Invoice / Barcode</th>
                    <th className="px-3 py-2.5">Customer</th>
                    <th className="px-3 py-2.5 text-right">Total</th>
                    <th className="px-3 py-2.5 text-right">Paid</th>
                    <th className="px-3 py-2.5 text-right">Balance</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.invoices.length === 0 ? (
                    <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-400">No invoices created yet.</td></tr>
                  ) : (
                    data.invoices.map((inv) => (
                      <tr key={inv.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2.5">
                          <div className="font-mono font-bold text-[#1E3A8A]">{inv.invoice_number}</div>
                          <div className="text-[10px] font-mono text-slate-400">{inv.barcode_code}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-semibold text-slate-900">{inv.customer_name}</div>
                          <div className="text-[10px] text-slate-500">{inv.invoice_date}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold">{fmtRs(inv.total_amount_paise)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-emerald-700">{fmtRs(inv.paid_verified_paise)}</td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-rose-700">{fmtRs(inv.balance_due_paise)}</td>
                        <td className="px-3 py-2.5">
                          <span className={`px-2 py-0.5 rounded border text-[10px] font-bold ${stateBadge(inv.payment_state)}`}>
                            {inv.payment_state}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-1.5">
                          {inv.balance_due_paise > 0 && (
                            <button type="button" onClick={() => openPaymentModal(inv)} className="px-2.5 py-1 rounded bg-[#FF6B00] text-white text-[11px] font-bold cursor-pointer">
                              Pay / UPI
                            </button>
                          )}
                          <button type="button" onClick={() => void openReceipt(inv.id)} className="px-2.5 py-1 rounded bg-[#1E3A8A] text-white text-[11px] font-bold cursor-pointer">
                            Receipt
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: BARCODE-ENABLED SERVICE CATALOGUE */}
      {subTab === 'CATALOGUE' && data && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <form onSubmit={handleCreateItem} className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-4 space-y-3 shadow-xs h-fit">
            <h3 className="text-sm font-bold text-[#1E3A8A] flex items-center gap-1.5"><Plus className="w-4 h-4" /> Add Service / Product</h3>
            <input required value={newItemName} onChange={(e) => setNewItemName(e.target.value)} placeholder="Item / Service Name *" className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs" />
            <input value={newItemNameHi} onChange={(e) => setNewItemNameHi(e.target.value)} placeholder="Hindi Label (optional)" className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs" />
            <input value={newItemBarcode} onChange={(e) => setNewItemBarcode(e.target.value)} placeholder="Custom Barcode (leave blank to auto-generate)" className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-mono uppercase" />
            <div className="grid grid-cols-2 gap-2">
              <input required type="number" min={0} step="0.5" value={newItemRate} onChange={(e) => setNewItemRate(e.target.value)} placeholder="Rate (₹) *" className="border border-slate-300 rounded-lg px-2.5 py-2 text-xs" />
              <input type="number" min={0} max={28} step="0.5" value={newItemTax} onChange={(e) => setNewItemTax(e.target.value)} placeholder="GST %" className="border border-slate-300 rounded-lg px-2.5 py-2 text-xs" />
              <input value={newItemUnit} onChange={(e) => setNewItemUnit(e.target.value)} placeholder="Unit (Page/Card)" className="border border-slate-300 rounded-lg px-2.5 py-2 text-xs" />
              <select value={newItemPrinter} onChange={(e) => setNewItemPrinter(e.target.value as 'BROTHER_A4' | 'EPSON_L8050' | 'OTHER')} className="border border-slate-300 rounded-lg px-2 py-2 text-xs bg-white">
                <option value="BROTHER_A4">Brother A4</option>
                <option value="EPSON_L8050">Epson L8050</option>
                <option value="OTHER">Other / Non-Print</option>
              </select>
            </div>
            <select value={newItemSvc} onChange={(e) => setNewItemSvc(e.target.value)} className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs bg-white">
              <option value="CUSTOMER_DOC_PRINT">Customer Document Print</option>
              <option value="PHOTOCOPY_SINGLE">Photocopy Single Side</option>
              <option value="PHOTOCOPY_DOUBLE">Photocopy Double Side</option>
              <option value="PASSPORT_PHOTO">Passport Photo</option>
              <option value="PVC_CARD">PVC ID Card</option>
              <option value="OTHER_PHOTO">Other Photo</option>
            </select>
            <button type="submit" className="w-full bg-[#1E3A8A] text-white text-xs font-bold py-2.5 rounded-lg cursor-pointer">
              Save Barcode Service
            </button>
          </form>

          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2.5">Item</th>
                    <th className="px-3 py-2.5">Barcode</th>
                    <th className="px-3 py-2.5 text-right">Rate</th>
                    <th className="px-3 py-2.5 text-right">GST</th>
                    <th className="px-3 py-2.5 text-center">Status</th>
                    <th className="px-3 py-2.5 text-right">Label</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.items.map((it) => (
                    <tr key={it.id}>
                      <td className="px-3 py-2">
                        <div className="font-semibold text-slate-900">{it.item_name}</div>
                        <div className="text-[10px] text-slate-400">{it.item_code} • {it.printer_role}</div>
                      </td>
                      <td className="px-3 py-2 font-mono font-bold text-[#1E3A8A]">{it.barcode_code}</td>
                      <td className="px-3 py-2 text-right font-mono font-bold">{fmtRs(it.rate_paise)}</td>
                      <td className="px-3 py-2 text-right font-mono">{(it.tax_rate_bps / 100).toFixed(1)}%</td>
                      <td className="px-3 py-2 text-center">
                        <button type="button" onClick={() => void handleToggleItemActive(it)} className={`px-2 py-0.5 rounded border text-[10px] font-bold cursor-pointer ${it.is_active ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-300'}`}>
                          {it.is_active ? 'ACTIVE' : 'INACTIVE'}
                        </button>
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button type="button" onClick={() => setLabelPreview({ title: it.item_name, subtitle: `${fmtRs(it.rate_paise)} / ${it.unit_label}`, code: it.barcode_code })} className="text-[#1E3A8A] hover:underline font-semibold cursor-pointer">
                          Barcode
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: CUSTOMERS & COMPLETE AUDIT LOG */}
      {subTab === 'CUSTOMERS' && data && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <form onSubmit={handleCreateCustomer} className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-4 space-y-3 shadow-xs h-fit">
              <h3 className="text-sm font-bold text-[#1E3A8A] flex items-center gap-1.5"><UserPlus className="w-4 h-4" /> Register Customer Barcode</h3>
              <input required value={newCustName} onChange={(e) => setNewCustName(e.target.value)} placeholder="Customer Full Name *" className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs" />
              <input value={newCustMobile} onChange={(e) => setNewCustMobile(e.target.value)} placeholder="Mobile Number" className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs" />
              <input value={newCustBarcode} onChange={(e) => setNewCustBarcode(e.target.value)} placeholder="Custom Barcode (optional)" className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-mono uppercase" />
              <input value={newCustAddress} onChange={(e) => setNewCustAddress(e.target.value)} placeholder="Address (optional)" className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs" />
              <button type="submit" className="w-full bg-[#1E3A8A] text-white text-xs font-bold py-2.5 rounded-lg cursor-pointer">
                Create Customer &amp; Barcode
              </button>
            </form>

            <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2.5">Customer</th>
                      <th className="px-3 py-2.5">Mobile</th>
                      <th className="px-3 py-2.5">Barcode</th>
                      <th className="px-3 py-2.5 text-right">Label</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.customers.length === 0 ? (
                      <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-400">No customers registered yet.</td></tr>
                    ) : (
                      data.customers.map((c) => (
                        <tr key={c.id}>
                          <td className="px-3 py-2 font-semibold text-slate-900">{c.full_name}</td>
                          <td className="px-3 py-2 font-mono">{c.mobile || '—'}</td>
                          <td className="px-3 py-2 font-mono font-bold text-[#1E3A8A]">{c.barcode_code}</td>
                          <td className="px-3 py-2 text-right">
                            <button type="button" onClick={() => setLabelPreview({ title: c.full_name, subtitle: c.mobile || c.customer_code, code: c.barcode_code })} className="text-[#1E3A8A] hover:underline font-semibold cursor-pointer">
                              Print Card
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-bold text-[#1E3A8A]">
              Scan, Print Authorization &amp; Reprint Audit Logs ({data.scan_logs.length})
            </div>
            <div className="overflow-x-auto max-h-80">
              <table className="w-full text-[11px] text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-3 py-2">Time (UTC)</th>
                    <th className="px-3 py-2">Action</th>
                    <th className="px-3 py-2">Barcode</th>
                    <th className="px-3 py-2">Method</th>
                    <th className="px-3 py-2">Actor</th>
                    <th className="px-3 py-2">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.scan_logs.map((l) => (
                    <tr key={l.id}>
                      <td className="px-3 py-1.5 font-mono whitespace-nowrap">{l.created_at}</td>
                      <td className="px-3 py-1.5 font-bold">{l.action}</td>
                      <td className="px-3 py-1.5 font-mono">{l.barcode_code}</td>
                      <td className="px-3 py-1.5">{l.input_method}</td>
                      <td className="px-3 py-1.5">{l.actor_name}</td>
                      <td className="px-3 py-1.5 text-slate-500 max-w-xs truncate">{l.details_json}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: RECEIVE PAYMENT (DYNAMIC UPI QR / PARTIAL / CASH) */}
      {payInvoice && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <form onSubmit={handleSubmitPayment} className="bg-white rounded-xl max-w-md w-full p-5 shadow-2xl space-y-3 border border-slate-200 my-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <h4 className="font-bold text-[#1E3A8A] text-sm">Receive Payment — {payInvoice.invoice_number}</h4>
              <button type="button" onClick={() => setPayInvoice(null)} className="cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="bg-slate-50 rounded-lg p-2.5 text-xs flex justify-between">
              <span>Balance Due</span>
              <strong className="text-rose-700 font-mono">{fmtRs(payInvoice.balance_due_paise)}</strong>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => { setPayMode('UPI_QR'); setPayCashConfirmed(false); }} className={`py-2 rounded-lg text-xs font-bold border cursor-pointer ${payMode === 'UPI_QR' ? 'bg-[#1E3A8A] text-white border-[#1E3A8A]' : 'border-slate-300'}`}>
                UPI QR
              </button>
              <button type="button" onClick={() => { setPayMode('CASH'); setPayUpiVerified(false); }} className={`py-2 rounded-lg text-xs font-bold border cursor-pointer ${payMode === 'CASH' ? 'bg-[#1E3A8A] text-white border-[#1E3A8A]' : 'border-slate-300'}`}>
                CASH
              </button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Amount (₹) — Partial allowed</label>
              <input type="number" min="0.5" max={(payInvoice.balance_due_paise / 100).toFixed(2)} step="0.01" required value={payAmountRupees} onChange={(e) => setPayAmountRupees(e.target.value)} className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-bold" />
            </div>

            {payMode === 'UPI_QR' && (
              <div className="bg-blue-50/70 border border-blue-200 rounded-lg p-3 flex flex-col items-center text-center space-y-2">
                <div className="bg-white p-2 rounded border border-slate-200">
                  <QRCodeSVG
                    value={buildUpiPaymentUri({
                      upiId: upiCfg.upi_id,
                      payeeName: upiCfg.payee_name,
                      amountPaise: Math.round((Number(payAmountRupees) || 0) * 100),
                      invoiceNumber: payInvoice.invoice_number,
                    })}
                    size={130}
                    level="M"
                  />
                </div>
                <div className="text-[11px] font-mono font-bold text-[#1E3A8A]">{upiCfg.upi_id}</div>
                <div className="text-[10px] text-slate-600">
                  Pay exact amount in any UPI app, enter UTR &amp; upload screenshot. Screenshot alone never marks PAID.
                </div>
                <input value={payUtr} onChange={(e) => setPayUtr(e.target.value)} placeholder="UTR / Reference No. (unique, min 6 chars)" className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-mono uppercase" />
                <input type="file" accept="image/jpeg,image/png" onChange={(e) => setPayFile(e.target.files?.[0] || null)} className="w-full text-[11px]" />
                <label className="flex items-start gap-2 text-[11px] text-left text-blue-950 cursor-pointer">
                  <input type="checkbox" checked={payUpiVerified} onChange={(e) => setPayUpiVerified(e.target.checked)} className="mt-0.5" />
                  <span>I have verified actual bank/UPI credit received (leave unchecked to submit as PENDING_VERIFICATION).</span>
                </label>
              </div>
            )}

            {payMode === 'CASH' && (
              <label className="flex items-start gap-2 text-xs text-emerald-950 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5 cursor-pointer">
                <input type="checkbox" checked={payCashConfirmed} onChange={(e) => setPayCashConfirmed(e.target.checked)} className="mt-0.5" />
                <span>I confirm cash has been physically received at the counter.</span>
              </label>
            )}

            <input value={payNotes} onChange={(e) => setPayNotes(e.target.value)} placeholder="Notes (optional)" className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPayInvoice(null)} className="px-3 py-2 text-xs font-semibold text-slate-600 cursor-pointer">Cancel</button>
              <button type="submit" disabled={payBusy} className="px-4 py-2 rounded-lg bg-[#FF6B00] text-white text-xs font-bold cursor-pointer">
                {payBusy ? 'Saving...' : 'Record Payment'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: ADMIN VERIFY / REJECT PAYMENT PROOF */}
      {verifyTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-md w-full p-5 shadow-2xl space-y-3 border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <h4 className="font-bold text-[#1E3A8A] text-sm">Verify Payment — {verifyTarget.payment_code}</h4>
              <button type="button" onClick={() => setVerifyTarget(null)} className="cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="bg-slate-50 rounded-lg p-2.5 text-xs space-y-1">
              <div>Invoice: <strong>{verifyTarget.invoice_number}</strong> • {verifyTarget.customer_name}</div>
              <div>Amount: <strong className="text-[#FF6B00]">{fmtRs(verifyTarget.amount_paise)}</strong> ({verifyTarget.payment_mode})</div>
            </div>
            <input value={verUtrEdit} onChange={(e) => setVerUtrEdit(e.target.value)} placeholder="UTR / Reference No." className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-mono uppercase" />
            {verifyTarget.payment_mode === 'UPI_QR' ? (
              <label className="flex items-start gap-2 text-xs bg-blue-50 border border-blue-200 rounded-lg p-2.5 cursor-pointer">
                <input type="checkbox" checked={verBankConfirm} onChange={(e) => setVerBankConfirm(e.target.checked)} className="mt-0.5" />
                <span>I confirm actual UPI / bank credit is visible in my bank/Paytm account (not screenshot alone).</span>
              </label>
            ) : (
              <label className="flex items-start gap-2 text-xs bg-emerald-50 border border-emerald-200 rounded-lg p-2.5 cursor-pointer">
                <input type="checkbox" checked={verCashConfirm} onChange={(e) => setVerCashConfirm(e.target.checked)} className="mt-0.5" />
                <span>I confirm physical cash has been received.</span>
              </label>
            )}
            <input value={verRejectReason} onChange={(e) => setVerRejectReason(e.target.value)} placeholder="Rejection reason (required only if rejecting)" className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => void handleVerifyDecision('REJECT')} className="px-3 py-2 rounded-lg bg-red-600 text-white text-xs font-bold cursor-pointer">Reject</button>
              <button type="button" onClick={() => void handleVerifyDecision('VERIFY')} className="px-4 py-2 rounded-lg bg-emerald-700 text-white text-xs font-bold cursor-pointer">Confirm Verified</button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: BARCODE LABEL PREVIEW */}
      {labelPreview && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-xs w-full p-5 shadow-2xl space-y-3 text-center print-only-container">
            <div className="text-xs font-bold text-[#1E3A8A]">AVIRAJ GYAN SETU</div>
            <div className="text-sm font-extrabold text-slate-900">{labelPreview.title}</div>
            <div className="text-xs text-slate-600">{labelPreview.subtitle}</div>
            <div className="flex justify-center py-2">
              <BarcodeSvg value={labelPreview.code} height={50} barWidth={1.6} />
            </div>
            <div className="no-print flex gap-2">
              <button type="button" onClick={() => window.print()} className="flex-1 bg-[#1E3A8A] text-white text-xs font-bold py-2 rounded-lg cursor-pointer">Print Label</button>
              <button type="button" onClick={() => setLabelPreview(null)} className="px-4 py-2 border border-slate-300 rounded-lg text-xs font-semibold cursor-pointer">Close</button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: SCREENSHOT / PDF PREVIEW */}
      {previewModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/70 flex items-center justify-center p-4"
          onClick={closePreviewModal}
        >
          <div
            className={`bg-white rounded-xl w-full p-3 space-y-2 ${previewModal.mime.includes('pdf') ? 'max-w-4xl' : 'max-w-lg'}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-between items-center text-xs font-bold text-slate-700">
              <span>{previewModal.title}</span>
              <button type="button" onClick={closePreviewModal} className="cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            {previewModal.mime.includes('pdf') ? (
              <iframe
                src={previewModal.url}
                title={previewModal.title}
                className="w-full h-[72vh] rounded border border-slate-200 bg-slate-50"
              />
            ) : (
              <img
                src={previewModal.url}
                alt={previewModal.title}
                className="max-h-[70vh] mx-auto rounded border border-slate-200"
              />
            )}
          </div>
        </div>
      )}

      {/* RECEIPT MODAL */}
      {receiptBundle && (
        <BillingReceiptModal
          invoice={receiptBundle.invoice}
          items={receiptBundle.items}
          payments={receiptBundle.payments}
          upiConfig={upiCfg}
          token={token}
          onReprinted={(cnt) => {
            setReceiptBundle((prev) => (prev ? { ...prev, invoice: { ...prev.invoice, reprint_count: cnt } } : null));
            void loadOverview();
          }}
          onClose={() => setReceiptBundle(null)}
        />
      )}
    </div>
  );
};
