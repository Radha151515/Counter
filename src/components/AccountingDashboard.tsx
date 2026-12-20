import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Calendar,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  Edit3,
  FileSpreadsheet,
  FileText,
  Gauge,
  IndianRupee,
  Layers,
  Monitor,
  PlusCircle,
  Printer,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type {
  AccountingEntry,
  AccountingOverviewData,
  AccountingServiceType,
  UniversalPrintCategory,
  UniversalSpoolerJob,
} from '../types';

interface AccountingDashboardProps {
  token: string;
  onAuthExpired: () => void;
  onRefreshMainDashboard?: () => void;
}

type SubTab = 'SUMMARY' | 'MONITOR' | 'DAILY' | 'MONTHLY' | 'YEARLY' | 'LEDGER' | 'RATES';

const UNIVERSAL_CATEGORY_OPTIONS: Array<{ id: UniversalPrintCategory; en: string; hi: string; badgeClass: string }> = [
  { id: 'A4_DOCUMENT', en: 'A4 Document', hi: 'A4 दस्तावेज़', badgeClass: 'bg-blue-50 text-[#1E3A8A] border-blue-200' },
  { id: 'PAN_AADHAAR_DOCUMENT', en: 'PAN / Aadhaar Document', hi: 'पैन / आधार दस्तावेज़', badgeClass: 'bg-amber-50 text-amber-800 border-amber-200' },
  { id: 'PVC_CARD', en: 'PVC Card', hi: 'PVC कार्ड', badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
  { id: 'PASSPORT_PHOTO', en: 'Passport Photo', hi: 'पासपोर्ट फोटो', badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  { id: 'PHOTO_4X6_SHEET', en: '4×6 Photo Sheet', hi: '4×6 फोटो शीट', badgeClass: 'bg-teal-50 text-teal-800 border-teal-200' },
  { id: 'OTHER_PHOTO', en: 'Other Photo', hi: 'अन्य फोटो', badgeClass: 'bg-purple-50 text-purple-800 border-purple-200' },
  { id: 'UNKNOWN_PRINT', en: 'Unknown Print', hi: 'अज्ञात प्रिंट', badgeClass: 'bg-slate-100 text-slate-700 border-slate-300' },
];

const SERVICE_META: Record<AccountingServiceType, { en: string; hi: string; badgeClass: string }> = {
  CUSTOMER_DOC_PRINT: {
    en: 'Customer Document Print',
    hi: 'ग्राहक डॉक्यूमेंट प्रिंट',
    badgeClass: 'bg-blue-50 text-[#1E3A8A] border-blue-200',
  },
  PHOTOCOPY_SINGLE: {
    en: 'Photocopy – Single Side',
    hi: 'फोटोकॉपी (सिंगल साइड)',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  PHOTOCOPY_DOUBLE: {
    en: 'Photocopy – Double Side',
    hi: 'फोटोकॉपी (डबल साइड)',
    badgeClass: 'bg-orange-50 text-[#FF6B00] border-orange-200',
  },
  PASSPORT_PHOTO: {
    en: 'Passport Photo Print',
    hi: 'पासपोर्ट फोटो प्रिंट',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  PVC_CARD: {
    en: 'PVC Card Print',
    hi: 'PVC कार्ड प्रिंट',
    badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  },
  OTHER_PHOTO: {
    en: 'Other Photo Print',
    hi: 'अन्य फोटो प्रिंट',
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-300',
  },
};

const DATE_PRESETS: Array<{ id: string; en: string; hi: string }> = [
  { id: 'TODAY', en: 'Today', hi: 'आज' },
  { id: 'YESTERDAY', en: 'Yesterday', hi: 'कल' },
  { id: 'THIS_WEEK', en: 'This Week', hi: 'इस सप्ताह' },
  { id: 'THIS_MONTH', en: 'This Month', hi: 'इस माह' },
  { id: 'PREV_MONTH', en: 'Prev Month', hi: 'पिछला माह' },
  { id: 'THIS_YEAR', en: 'This Year', hi: 'यह वर्ष' },
  { id: 'FINANCIAL_YEAR', en: 'Financial Year', hi: 'वित्त वर्ष' },
  { id: 'CUSTOM', en: 'Custom Range', hi: 'कस्टम तिथि' },
];

const MONTHS_LIST = [
  { num: 1, label: 'January / जनवरी' },
  { num: 2, label: 'February / फ़रवरी' },
  { num: 3, label: 'March / मार्च' },
  { num: 4, label: 'April / अप्रैल' },
  { num: 5, label: 'May / मई' },
  { num: 6, label: 'June / जून' },
  { num: 7, label: 'July / जुलाई' },
  { num: 8, label: 'August / अगस्त' },
  { num: 9, label: 'September / सितंबर' },
  { num: 10, label: 'October / अक्टूबर' },
  { num: 11, label: 'November / नवंबर' },
  { num: 12, label: 'December / दिसंबर' },
];

function formatRupees(paise: number): string {
  const val = (paise || 0) / 100;
  return `₹${val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function getTodayIstYmd(): string {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${String(ist.getUTCDate()).padStart(2, '0')}`;
}

export default function AccountingDashboard({
  token,
  onAuthExpired,
  onRefreshMainDashboard,
}: AccountingDashboardProps) {
  const todayIst = useMemo(() => getTodayIstYmd(), []);
  const currentYear = Number(todayIst.slice(0, 4));
  const currentMonth = Number(todayIst.slice(5, 7));
  const defaultFyStart = currentMonth >= 4 ? currentYear : currentYear - 1;

  const [subTab, setSubTab] = useState<SubTab>('SUMMARY');
  const [data, setData] = useState<AccountingOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Filters
  const [preset, setPreset] = useState<string>('THIS_MONTH');
  const [dateFrom, setDateFrom] = useState<string>(todayIst);
  const [dateTo, setDateTo] = useState<string>(todayIst);
  const [dailyDate, setDailyDate] = useState<string>(todayIst);
  const [selectedMonth, setSelectedMonth] = useState<number>(currentMonth);
  const [selectedYear, setSelectedYear] = useState<number>(currentYear);
  const [fyStartYear, setFyStartYear] = useState<number>(defaultFyStart);
  const [yearMode, setYearMode] = useState<'FY' | 'CALENDAR'>('FY');
  const [printerFilter, setPrinterFilter] = useState<string>('ALL');
  const [serviceFilter, setServiceFilter] = useState<string>('ALL');
  const [paymentFilter, setPaymentFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Quick Manual Photocopy Entry Form (Brother DCP-B7640DWB)
  const [pcSinglePages, setPcSinglePages] = useState<string>('1');
  const [pcDoublePages, setPcDoublePages] = useState<string>('0');
  const [pcSets, setPcSets] = useState<string>('1');
  const [pcSingleRate, setPcSingleRate] = useState<string>('2');
  const [pcDoubleRate, setPcDoubleRate] = useState<string>('3');
  const [pcPaymentMode, setPcPaymentMode] = useState<'CASH' | 'UPI_QR' | 'UNPAID'>('CASH');
  const [pcCashConfirmed, setPcCashConfirmed] = useState<boolean>(false);
  const [pcUpiVerified, setPcUpiVerified] = useState<boolean>(false);
  const [pcHardwareReconciled, setPcHardwareReconciled] = useState<boolean>(false);
  const [pcNotes, setPcNotes] = useState<string>('');
  const [pcSaving, setPcSaving] = useState<boolean>(false);

  // Manual Walk-in Service Entry (Other Photo / Color A4 / Walk-in)
  const [showManualModal, setShowManualModal] = useState(false);
  const [manService, setManService] = useState<AccountingServiceType>('OTHER_PHOTO');
  const [manPrinter, setManPrinter] = useState<'BROTHER_A4' | 'EPSON_L8050'>('EPSON_L8050');
  const [manColor, setManColor] = useState<'BW' | 'COLOR'>('COLOR');
  const [manPaperSize, setManPaperSize] = useState<string>('4x6');
  const [manPages, setManPages] = useState<string>('1');
  const [manCopies, setManCopies] = useState<string>('1');
  const [manRate, setManRate] = useState<string>('30');
  const [manPayment, setManPayment] = useState<'CASH' | 'UPI_QR' | 'UNPAID'>('CASH');
  const [manCashConfirmed, setManCashConfirmed] = useState<boolean>(false);
  const [manUpiVerified, setManUpiVerified] = useState<boolean>(false);
  const [manNotes, setManNotes] = useState<string>('');

  // Manual Machine Odometer Modal (Opening / Closing Counter)
  const [showCounterModal, setShowCounterModal] = useState(false);
  const [cntRole, setCntRole] = useState<'BROTHER_A4' | 'EPSON_L8050'>('BROTHER_A4');
  const [cntDate, setCntDate] = useState<string>(todayIst);
  const [cntTotal, setCntTotal] = useState<string>('');
  const [cntCopy, setCntCopy] = useState<string>('');
  const [cntNote, setCntNote] = useState<string>('');

  // Audit-Logged Correction Modal
  const [correctingEntry, setCorrectingEntry] = useState<AccountingEntry | null>(null);
  const [corrPayment, setCorrPayment] = useState<'CASH' | 'UPI_QR' | 'UNPAID'>('CASH');
  const [corrCashConfirmed, setCorrCashConfirmed] = useState<boolean>(false);
  const [corrUpiVerified, setCorrUpiVerified] = useState<boolean>(false);
  const [corrAmount, setCorrAmount] = useState<string>('');
  const [corrCopies, setCorrCopies] = useState<string>('');
  const [corrPages, setCorrPages] = useState<string>('');
  const [corrReason, setCorrReason] = useState<string>('');

  // Explicit Payment Verification Modal
  const [verifyingEntry, setVerifyingEntry] = useState<AccountingEntry | null>(null);
  const [verPayment, setVerPayment] = useState<'CASH' | 'UPI_QR' | 'UNPAID' | 'INTERNAL_TEST'>('CASH');
  const [verCashConfirmed, setVerCashConfirmed] = useState<boolean>(false);
  const [verUpiVerified, setVerUpiVerified] = useState<boolean>(false);
  const [verRefNote, setVerRefNote] = useState<string>('');

  // Universal Monitor External Job Payment / Category Modal
  const [monitorFeedFilter, setMonitorFeedFilter] = useState<'ALL' | 'FAILED_CANCELLED'>('ALL');
  const [editingExternalJob, setEditingExternalJob] = useState<UniversalSpoolerJob | null>(null);
  const [extPayment, setExtPayment] = useState<'CASH' | 'UPI_QR' | 'UNPAID' | 'INTERNAL_TEST'>('CASH');
  const [extCashConfirmed, setExtCashConfirmed] = useState<boolean>(false);
  const [extUpiVerified, setExtUpiVerified] = useState<boolean>(false);
  const [extAmount, setExtAmount] = useState<string>('');
  const [extCategory, setExtCategory] = useState<UniversalPrintCategory>('A4_DOCUMENT');
  const [extNotes, setExtNotes] = useState<string>('');

  // Editable Rate Card Form
  const [rateForm, setRateForm] = useState({
    a4_bw_rupees: '10',
    a4_color_rupees: '20',
    photocopy_single_rupees: '2',
    photocopy_double_rupees: '3',
    passport_sheet_rupees: '50',
    pvc_card_rupees: '50',
    other_photo_rupees: '30',
  });
  const [ratesInitialized, setRatesInitialized] = useState(false);

  const buildQueryParams = useCallback(
    (overrides?: Record<string, string | number>) => {
      const qs = new URLSearchParams();
      qs.set('preset', preset);
      if (preset === 'CUSTOM') {
        qs.set('date_from', dateFrom);
        qs.set('date_to', dateTo);
      }
      qs.set('daily_date', dailyDate);
      qs.set('month', String(selectedMonth));
      qs.set('year', String(selectedYear));
      qs.set('fy_start_year', String(fyStartYear));
      qs.set('year_mode', yearMode);
      qs.set('printer', printerFilter);
      qs.set('service_type', serviceFilter);
      qs.set('payment_mode', paymentFilter);
      if (searchQuery.trim()) qs.set('search', searchQuery.trim());
      if (overrides) {
        for (const [k, v] of Object.entries(overrides)) {
          qs.set(k, String(v));
        }
      }
      return qs.toString();
    },
    [
      preset,
      dateFrom,
      dateTo,
      dailyDate,
      selectedMonth,
      selectedYear,
      fyStartYear,
      yearMode,
      printerFilter,
      serviceFilter,
      paymentFilter,
      searchQuery,
    ],
  );

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const resp = await fetch(`/api/admin/accounting/overview?${buildQueryParams()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.status === 401) {
        onAuthExpired();
        return;
      }
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Failed to load accounting overview');
      setData(json);
      if (!ratesInitialized && json.rates) {
        setRateForm({
          a4_bw_rupees: String((json.rates.a4_bw_paise || 1000) / 100),
          a4_color_rupees: String((json.rates.a4_color_paise || 2000) / 100),
          photocopy_single_rupees: String((json.rates.photocopy_single_paise || 200) / 100),
          photocopy_double_rupees: String((json.rates.photocopy_double_paise || 300) / 100),
          passport_sheet_rupees: String((json.rates.passport_sheet_paise || 5000) / 100),
          pvc_card_rupees: String((json.rates.pvc_card_paise || 5000) / 100),
          other_photo_rupees: String((json.rates.other_photo_paise || 3000) / 100),
        });
        setPcSingleRate(String((json.rates.photocopy_single_paise || 200) / 100));
        setPcDoubleRate(String((json.rates.photocopy_double_paise || 300) / 100));
        setManRate(String((json.rates.other_photo_paise || 3000) / 100));
        setRatesInitialized(true);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load accounting report');
    } finally {
      setLoading(false);
    }
  }, [buildQueryParams, token, onAuthExpired, ratesInitialized]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const showNotice = (msg: string) => {
    setSuccessMsg(msg);
    setTimeout(() => setSuccessMsg(null), 5000);
  };

  const handleExport = async (format: 'xlsx' | 'csv' | 'pdf', scope: 'ALL' | 'DAILY' | 'MONTHLY' | 'YEARLY' = 'ALL') => {
    setBusyMsg(`Generating ${format.toUpperCase()} report...`);
    setErrorMsg(null);
    try {
      const qs = buildQueryParams({ format, scope });
      const resp = await fetch(`/api/admin/accounting/export?${qs}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.status === 401) {
        onAuthExpired();
        return;
      }
      if (!resp.ok) {
        const j = await resp.json().catch(() => ({}));
        throw new Error(j.error || 'Export failed');
      }
      const blob = await resp.blob();
      const cd = resp.headers.get('Content-Disposition') || '';
      const fnameMatch = cd.match(/filename="([^"]+)"/);
      const filename = fnameMatch ? fnameMatch[1] : `AVIRAJ_Accounting_${scope}.${format}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showNotice(`Downloaded ${filename}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setBusyMsg(null);
    }
  };

  // Live calculation for Quick Manual Photocopy Entry
  const pcCalc = useMemo(() => {
    const sOrig = Math.max(0, Math.floor(Number(pcSinglePages) || 0));
    const dOrig = Math.max(0, Math.floor(Number(pcDoublePages) || 0));
    const sets = Math.max(1, Math.floor(Number(pcSets) || 1));
    const sRate = Math.max(0, Number(pcSingleRate) || 0);
    const dRate = Math.max(0, Number(pcDoubleRate) || 0);

    const singlePrintedPages = sOrig * sets;
    const singleSheets = sOrig * sets;
    const doublePrintedPages = dOrig * sets;
    const doubleSheets = dOrig > 0 ? Math.ceil(dOrig / 2) * sets : 0;

    const totalPages = singlePrintedPages + doublePrintedPages;
    const totalSheets = singleSheets + doubleSheets;
    const totalRupees = singlePrintedPages * sRate + doublePrintedPages * dRate;

    return {
      sOrig,
      dOrig,
      sets,
      singlePrintedPages,
      singleSheets,
      doublePrintedPages,
      doubleSheets,
      totalPages,
      totalSheets,
      totalRupees,
    };
  }, [pcSinglePages, pcDoublePages, pcSets, pcSingleRate, pcDoubleRate]);

  const handleSavePhotocopy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pcCalc.sOrig <= 0 && pcCalc.dOrig <= 0) {
      setErrorMsg('Enter at least 1 Single-Side or Double-Side photocopy page.');
      return;
    }
    setPcSaving(true);
    setErrorMsg(null);
    try {
      const idemKey = `ui-pc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const resp = await fetch('/api/admin/accounting/photocopy', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          single_side_copies: pcCalc.sOrig,
          double_side_copies: pcCalc.dOrig,
          sets_copies: pcCalc.sets,
          single_rate_rupees: Number(pcSingleRate) || 0,
          double_rate_rupees: Number(pcDoubleRate) || 0,
          payment_mode: pcPaymentMode,
          cash_confirmed: pcPaymentMode === 'CASH' && pcCashConfirmed,
          upi_verified: pcPaymentMode === 'UPI_QR' && pcUpiVerified,
          hardware_reconciled: pcHardwareReconciled,
          notes: pcNotes,
          idempotency_key: idemKey,
        }),
      });
      if (resp.status === 401) {
        onAuthExpired();
        return;
      }
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Failed to save photocopy entry');
      const statusLabel =
        pcPaymentMode === 'UNPAID'
          ? 'Unpaid'
          : pcPaymentMode === 'CASH'
            ? pcCashConfirmed
              ? 'Cash Confirmed'
              : 'Cash Pending Confirmation'
            : pcUpiVerified
              ? 'UPI Verified'
              : 'UPI Pending Verification';
      setPcSinglePages('1');
      setPcDoublePages('0');
      setPcSets('1');
      setPcNotes('');
      setPcCashConfirmed(false);
      setPcUpiVerified(false);
      setPcHardwareReconciled(false);
      showNotice(
        `Photocopy saved! ${pcCalc.totalPages} pages (${pcCalc.totalSheets} A4 sheets) — ₹${pcCalc.totalRupees.toFixed(2)} (${statusLabel}).`,
      );
      await loadOverview();
      onRefreshMainDashboard?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save photocopy entry');
    } finally {
      setPcSaving(false);
    }
  };

  const handleSaveRates = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyMsg('Saving service rate card...');
    setErrorMsg(null);
    try {
      const resp = await fetch('/api/admin/accounting/rates', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          a4_bw_rupees: Number(rateForm.a4_bw_rupees),
          a4_color_rupees: Number(rateForm.a4_color_rupees),
          photocopy_single_rupees: Number(rateForm.photocopy_single_rupees),
          photocopy_double_rupees: Number(rateForm.photocopy_double_rupees),
          passport_sheet_rupees: Number(rateForm.passport_sheet_rupees),
          pvc_card_rupees: Number(rateForm.pvc_card_rupees),
          other_photo_rupees: Number(rateForm.other_photo_rupees),
        }),
      });
      if (resp.status === 401) {
        onAuthExpired();
        return;
      }
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Failed to save rates');
      setPcSingleRate(rateForm.photocopy_single_rupees);
      setPcDoubleRate(rateForm.photocopy_double_rupees);
      showNotice('Pricing rates updated for future transactions. Historical records remain unchanged.');
      await loadOverview();
      onRefreshMainDashboard?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Rate update failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleSaveManualService = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyMsg('Saving walk-in entry...');
    setErrorMsg(null);
    try {
      const resp = await fetch('/api/admin/accounting/manual-entry', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          service_type: manService,
          printer_role: manPrinter,
          color_mode: manColor,
          paper_size: manPaperSize,
          pages_per_copy: Math.max(1, Number(manPages) || 1),
          copies: Math.max(1, Number(manCopies) || 1),
          rate_rupees: Math.max(0, Number(manRate) || 0),
          payment_mode: manPayment,
          cash_confirmed: manPayment === 'CASH' && manCashConfirmed,
          upi_verified: manPayment === 'UPI_QR' && manUpiVerified,
          notes: manNotes,
        }),
      });
      if (resp.status === 401) {
        onAuthExpired();
        return;
      }
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Failed to save entry');
      setShowManualModal(false);
      setManCashConfirmed(false);
      setManUpiVerified(false);
      setManNotes('');
      showNotice(`Walk-in entry saved (${json.entry?.entry_code}).`);
      await loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Manual entry failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleSaveHardwareCounter = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyMsg('Saving printer odometer reading...');
    setErrorMsg(null);
    try {
      const resp = await fetch('/api/admin/accounting/hardware-counter', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          printer_role: cntRole,
          snapshot_date: cntDate,
          total_page_counter: Number(cntTotal),
          copy_page_counter: cntCopy.trim() === '' ? null : Number(cntCopy),
          diagnostic_note: cntNote || undefined,
        }),
      });
      if (resp.status === 401) {
        onAuthExpired();
        return;
      }
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Failed to record counter');
      setShowCounterModal(false);
      setCntTotal('');
      setCntCopy('');
      setCntNote('');
      showNotice('Hardware printer odometer reading recorded.');
      await loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to record counter');
    } finally {
      setBusyMsg(null);
    }
  };

  const openCorrectionModal = (entry: AccountingEntry) => {
    setCorrectingEntry(entry);
    setCorrPayment(entry.payment_mode === 'UPI_QR' ? 'UPI_QR' : entry.payment_mode === 'UNPAID' ? 'UNPAID' : 'CASH');
    setCorrCashConfirmed(entry.payment_verification_status === 'CASH_CONFIRMED');
    setCorrUpiVerified(entry.payment_verification_status === 'UPI_VERIFIED');
    setCorrAmount(String((entry.amount_paise / 100).toFixed(2)));
    setCorrCopies(String(entry.copies));
    setCorrPages(String(entry.pages_per_copy));
    setCorrReason('');
  };

  const handleSaveCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!correctingEntry) return;
    if (!corrReason.trim()) {
      setErrorMsg('Audit reason is mandatory for any accounting correction.');
      return;
    }
    setBusyMsg('Saving audit-logged correction...');
    setErrorMsg(null);
    try {
      const resp = await fetch(`/api/admin/accounting/entries/${correctingEntry.id}/correct`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          payment_mode: corrPayment,
          cash_confirmed: corrPayment === 'CASH' && corrCashConfirmed,
          upi_verified: corrPayment === 'UPI_QR' && corrUpiVerified,
          amount_rupees: Number(corrAmount),
          copies: Number(corrCopies),
          pages_per_copy: Number(corrPages),
          reason: corrReason.trim(),
        }),
      });
      if (resp.status === 401) {
        onAuthExpired();
        return;
      }
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Correction failed');
      setCorrectingEntry(null);
      showNotice(`Correction saved with full audit trail (${json.entry?.entry_code}).`);
      await loadOverview();
      onRefreshMainDashboard?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Correction failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const openVerifyPaymentModal = (entry: AccountingEntry) => {
    setVerifyingEntry(entry);
    setVerPayment(entry.payment_mode === 'INTERNAL_TEST' ? 'INTERNAL_TEST' : entry.payment_mode === 'UPI_QR' ? 'UPI_QR' : entry.payment_mode === 'UNPAID' ? 'UNPAID' : 'CASH');
    setVerCashConfirmed(entry.payment_verification_status === 'CASH_CONFIRMED');
    setVerUpiVerified(entry.payment_verification_status === 'UPI_VERIFIED');
    setVerRefNote('');
  };

  const handleVerifyPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyingEntry) return;
    setBusyMsg('Recording payment verification...');
    setErrorMsg(null);
    try {
      const resp = await fetch(`/api/admin/accounting/entries/${verifyingEntry.id}/verify-payment`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          payment_mode: verPayment,
          cash_confirmed: verPayment === 'CASH' && verCashConfirmed,
          upi_verified: verPayment === 'UPI_QR' && verUpiVerified,
          reference_note: verRefNote.trim(),
        }),
      });
      if (resp.status === 401) {
        onAuthExpired();
        return;
      }
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Payment verification failed');
      setVerifyingEntry(null);
      showNotice(`Payment verification updated for ${verifyingEntry.entry_code}.`);
      await loadOverview();
      onRefreshMainDashboard?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Payment verification failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const openExternalJobModal = (job: UniversalSpoolerJob) => {
    setEditingExternalJob(job);
    setExtPayment(job.payment_mode);
    setExtCashConfirmed(job.payment_verification_status === 'CASH_CONFIRMED');
    setExtUpiVerified(job.payment_verification_status === 'UPI_VERIFIED');
    const defaultPaise = job.recorded_amount_paise > 0 ? job.recorded_amount_paise : job.estimated_amount_paise;
    setExtAmount((defaultPaise / 100).toFixed(2));
    setExtCategory(job.classification_category);
    setExtNotes(job.notes || '');
  };

  const handleSaveExternalJob = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingExternalJob) return;
    setBusyMsg('Updating monitored external print job...');
    setErrorMsg(null);
    try {
      const resp = await fetch(`/api/admin/accounting/external-jobs/${editingExternalJob.id}/update`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          payment_mode: extPayment,
          cash_confirmed: extPayment === 'CASH' && extCashConfirmed,
          upi_verified: extPayment === 'UPI_QR' && extUpiVerified,
          recorded_amount_rupees: extPayment === 'UNPAID' || extPayment === 'INTERNAL_TEST' ? 0 : Number(extAmount),
          classification_category: extCategory,
          notes: extNotes.trim(),
        }),
      });
      if (resp.status === 401) {
        onAuthExpired();
        return;
      }
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || 'Failed to update external job');
      setEditingExternalJob(null);
      showNotice(`Updated ${editingExternalJob.monitor_code} (${extPayment} • ₹${Number(extAmount || 0).toFixed(2)}).`);
      await loadOverview();
      onRefreshMainDashboard?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'External job update failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const summary = data?.summary;
  const brother = data?.by_printer.brother;
  const epson = data?.by_printer.epson;
  const verif = data?.verification_breakdown;
  const universal = data?.universal_monitor;

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-[#1E3A8A] text-white rounded-xl p-4 sm:p-5 border-b-4 border-[#FF6B00] shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-orange-300 font-semibold">
              <IndianRupee className="w-4 h-4" />
              AVIRAJ GYAN SETU • Complete Printing & Photocopy Accounting
            </div>
            <h2 className="text-xl sm:text-2xl font-bold mt-1">
              Printing & Photocopy Accounting / प्रिंटिंग व फोटोकॉपी हिसाब-किताब
            </h2>
            <p className="text-xs sm:text-sm text-blue-100 mt-1">
              Brother DCP-B7640DWB + Epson EcoTank L8050 • Duplicate-proof ledger • Daily, Monthly & FY (Apr–Mar) Reports
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleExport('xlsx', subTab === 'DAILY' ? 'DAILY' : subTab === 'MONTHLY' ? 'MONTHLY' : subTab === 'YEARLY' ? 'YEARLY' : 'ALL')}
              className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold px-3 py-2 rounded-lg transition cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4" /> Excel (.xlsx)
            </button>
            <button
              type="button"
              onClick={() => handleExport('csv', subTab === 'DAILY' ? 'DAILY' : subTab === 'MONTHLY' ? 'MONTHLY' : subTab === 'YEARLY' ? 'YEARLY' : 'ALL')}
              className="inline-flex items-center gap-1.5 bg-white/15 hover:bg-white/25 text-white text-xs font-semibold px-3 py-2 rounded-lg border border-white/20 transition cursor-pointer"
            >
              <Download className="w-4 h-4" /> CSV
            </button>
            <button
              type="button"
              onClick={() => handleExport('pdf', subTab === 'DAILY' ? 'DAILY' : subTab === 'MONTHLY' ? 'MONTHLY' : subTab === 'YEARLY' ? 'YEARLY' : 'ALL')}
              className="inline-flex items-center gap-1.5 bg-[#FF6B00] hover:bg-[#e55f00] text-white text-xs font-semibold px-3 py-2 rounded-lg transition cursor-pointer"
            >
              <FileText className="w-4 h-4" /> PDF Report
            </button>
            <button
              type="button"
              onClick={loadOverview}
              className="inline-flex items-center gap-1.5 bg-white text-[#1E3A8A] hover:bg-blue-50 text-xs font-semibold px-3 py-2 rounded-lg transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
        </div>
      </div>

      {/* Feedback Alerts */}
      {errorMsg && (
        <div className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-lg text-sm flex items-center justify-between gap-3">
          <span className="flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 shrink-0" /> {errorMsg}
          </span>
          <button type="button" onClick={() => setErrorMsg(null)} className="text-red-500 hover:text-red-700 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {successMsg && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-lg text-sm flex items-center justify-between gap-3">
          <span className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-4 h-4 shrink-0" /> {successMsg}
          </span>
          <button type="button" onClick={() => setSuccessMsg(null)} className="text-emerald-600 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {busyMsg && (
        <div className="bg-blue-50 border border-blue-200 text-[#1E3A8A] px-4 py-2.5 rounded-lg text-xs font-semibold">
          {busyMsg}
        </div>
      )}

      {/* Sub-Navigation Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-1.5 flex flex-wrap gap-1.5 shadow-xs">
        {(
          [
            { id: 'SUMMARY', label: 'Summary & Photocopy / सारांश', icon: BarChart3 },
            {
              id: 'MONITOR',
              label: `All Apps Monitor / सभी सॉफ्टवेयर${universal?.channel_breakdown.external_windows_apps.jobs ? ` (${universal.channel_breakdown.external_windows_apps.jobs})` : ''}`,
              icon: Monitor,
            },
            { id: 'DAILY', label: 'Daily Report / दैनिक', icon: Calendar },
            { id: 'MONTHLY', label: 'Monthly Report / मासिक', icon: Layers },
            { id: 'YEARLY', label: 'Yearly & FY / वार्षिक', icon: BookOpen },
            { id: 'LEDGER', label: 'All Transactions / रजिस्टर', icon: FileText },
            { id: 'RATES', label: 'Rates & Pricing / दरें', icon: SlidersHorizontal },
          ] as Array<{ id: SubTab; label: string; icon: React.ComponentType<{ className?: string }> }>
        ).map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs sm:text-sm font-semibold transition cursor-pointer ${
                active
                  ? 'bg-[#1E3A8A] text-white shadow-xs'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Icon className="w-4 h-4" /> {t.label}
            </button>
          );
        })}
      </div>

      {/* Global Filter Bar (Applies to Summary, Monitor, Daily List, Ledger & Exports) */}
      {(subTab === 'SUMMARY' || subTab === 'MONITOR' || subTab === 'LEDGER' || subTab === 'DAILY') && (
        <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-3 shadow-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            {DATE_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPreset(p.id)}
                className={`px-2.5 py-1.5 rounded-md text-xs font-semibold border transition cursor-pointer ${
                  preset === p.id
                    ? 'bg-[#FF6B00] text-white border-[#FF6B00]'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {p.en} / {p.hi}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            {preset === 'CUSTOM' && (
              <>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">From Date / से</label>
                  <input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">To Date / तक</label>
                  <input
                    type="date"
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Printer / प्रिंटर</label>
              <select
                value={printerFilter}
                onChange={(e) => setPrinterFilter(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs bg-white"
              >
                <option value="ALL">All Printers / सभी प्रिंटर</option>
                <option value="BROTHER_A4">Brother DCP-B7640DWB (A4 & Copy)</option>
                <option value="EPSON_L8050">Epson L8050 (PVC & Photos)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Category / सेवा प्रकार</label>
              <select
                value={serviceFilter}
                onChange={(e) => setServiceFilter(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs bg-white"
              >
                <option value="ALL">All 6 Categories / सभी श्रेणियाँ</option>
                {(Object.keys(SERVICE_META) as AccountingServiceType[]).map((st) => (
                  <option key={st} value={st}>
                    {SERVICE_META[st].en}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Payment / भुगतान</label>
              <select
                value={paymentFilter}
                onChange={(e) => setPaymentFilter(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs bg-white"
              >
                <option value="ALL">All Modes / सभी</option>
                <option value="CASH">Cash / नकद</option>
                <option value="UPI_QR">UPI QR</option>
                <option value="UNPAID">Unpaid / बकाया</option>
              </select>
            </div>

            <div className={preset === 'CUSTOM' ? 'sm:col-span-2 lg:col-span-2' : 'lg:col-span-2'}>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Search / खोजें</label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Order ID, Entry ID, Printer, Notes..."
                  className="w-full border border-slate-300 rounded-lg pl-8 pr-3 py-1.5 text-xs"
                />
              </div>
            </div>
          </div>
          {data && (
            <div className="text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
              <span>
                Active Period: <strong className="text-slate-700">{data.filters.date_from}</strong> to{' '}
                <strong className="text-slate-700">{data.filters.date_to}</strong> ({data.transactions.length} records)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowCounterModal(true)}
                  className="text-[#1E3A8A] hover:underline font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Gauge className="w-3.5 h-3.5" /> Record Machine Odometer
                </button>
                <span className="text-slate-300">|</span>
                <button
                  type="button"
                  onClick={() => setShowManualModal(true)}
                  className="text-[#FF6B00] hover:underline font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <PlusCircle className="w-3.5 h-3.5" /> Walk-in Photo / Colour Entry
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 1: SUMMARY & QUICK MANUAL PHOTOCOPY ENTRY                     */}
      {/* ================================================================= */}
      {subTab === 'SUMMARY' && summary && brother && epson && verif && (
        <div className="space-y-5">
          {/* Output Volume KPI Counters */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { label: 'Successful Print Jobs', hi: 'सफल प्रिंट जॉब्स', val: summary.successful_print_jobs, sub: `Total incl. non-failed: ${summary.total_print_jobs}`, accent: 'border-l-emerald-600' },
              { label: 'Total Printed Pages', hi: 'कुल प्रिंट पेज', val: summary.total_printed_pages, accent: 'border-l-[#1E3A8A]' },
              { label: 'Total A4 Sheets', hi: 'कुल A4 शीट', val: summary.total_a4_sheets, accent: 'border-l-blue-500' },
              { label: 'Photocopy Pages / Sht', hi: 'फोटोकॉपी पेज / शीट', val: `${summary.total_photocopy_pages} / ${summary.total_photocopy_sheets}`, accent: 'border-l-[#FF6B00]' },
              { label: 'Passport / 4×6 Sheets', hi: 'पासपोर्ट / 4×6 शीट', val: `${summary.total_passport_photos} / ${summary.total_photo_4x6_sheets}`, accent: 'border-l-teal-600' },
              { label: 'Confirmed PVC Cards', hi: 'कुल PVC कार्ड', val: summary.total_pvc_cards, accent: 'border-l-indigo-600' },
            ].map((k) => (
              <div
                key={k.label}
                className={`bg-white border border-slate-200 border-l-4 ${k.accent} rounded-lg p-3 shadow-xs`}
              >
                <div className="text-[11px] font-semibold text-slate-600">{k.label}</div>
                <div className="text-[10px] text-slate-400">{k.hi}</div>
                <div className="text-lg sm:text-xl font-bold text-slate-900 mt-1 tabular-nums">{k.val}</div>
                {k.sub && <div className="text-[10px] text-slate-500 mt-0.5 truncate">{k.sub}</div>}
              </div>
            ))}
          </div>

          {/* Audited Job Status & Payment Verification Metrics (9 Required Separate Counters) */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            {[
              {
                label: 'Total Pending Jobs',
                hi: 'लंबित प्रिंट जॉब्स',
                val: summary.total_pending_jobs,
                sub: 'Queued / Dispatched / Spooler',
                accent: 'border-l-amber-500 bg-amber-50/30',
              },
              {
                label: 'Pending Physical Confirm',
                hi: 'भौतिक पुष्टि लंबित',
                val: summary.pending_physical_confirmation_jobs,
                sub: 'PVC / Spooler not confirmed',
                accent: 'border-l-orange-500 bg-orange-50/30',
              },
              {
                label: 'Failed Jobs',
                hi: 'विफल जॉब्स',
                val: summary.total_failed_print_jobs,
                sub: 'Excluded from revenue',
                accent: 'border-l-red-500 bg-red-50/30',
              },
              {
                label: 'Cancelled Jobs',
                hi: 'रद्द जॉब्स',
                val: summary.total_cancelled_print_jobs,
                sub: 'Excluded from revenue',
                accent: 'border-l-slate-500 bg-slate-50/60',
              },
              {
                label: 'Completed Revenue',
                hi: 'पुष्ट प्रिंटिंग आय',
                val: formatRupees(summary.total_revenue_paise),
                sub: 'Confirmed jobs only',
                accent: 'border-l-emerald-700 bg-emerald-50/40',
              },
              {
                label: 'Verified Cash Collection',
                hi: 'सत्यापित नकद संग्रह',
                val: formatRupees(summary.verified_cash_collection_paise),
                sub: 'Admin cash confirmed',
                accent: 'border-l-emerald-600',
              },
              {
                label: 'Verified UPI Collection',
                hi: 'सत्यापित UPI संग्रह',
                val: formatRupees(summary.verified_upi_collection_paise),
                sub: 'Bank credit verified',
                accent: 'border-l-blue-600',
              },
              {
                label: 'Outstanding Unpaid',
                hi: 'बकाया राशि (Unpaid)',
                val: formatRupees(summary.unpaid_paise),
                sub: 'Not counted as collected',
                accent: 'border-l-rose-500',
              },
              {
                label: 'Pending Payment Verify',
                hi: 'भुगतान सत्यापन लंबित',
                val: formatRupees(summary.pending_payment_verification_paise),
                sub: `${summary.pending_payment_verification_count} entries / orders`,
                accent: 'border-l-amber-600',
              },
              {
                label: 'Legacy Review Flagged',
                hi: 'समीक्षा हेतु पुराने रिकॉर्ड',
                val: summary.legacy_review_count,
                sub: summary.legacy_review_count > 0 ? formatRupees(summary.legacy_review_paise) : 'None flagged',
                accent: summary.legacy_review_count > 0 ? 'border-l-purple-600 bg-purple-50/30' : 'border-l-slate-300',
              },
            ].map((k) => (
              <div
                key={k.label}
                className={`bg-white border border-slate-200 border-l-4 ${k.accent} rounded-lg p-3 shadow-xs`}
              >
                <div className="text-[11px] font-semibold text-slate-600">{k.label}</div>
                <div className="text-[10px] text-slate-400">{k.hi}</div>
                <div className="text-lg sm:text-xl font-bold text-slate-900 mt-1 tabular-nums">{k.val}</div>
                {k.sub && <div className="text-[10px] text-slate-600 mt-0.5 truncate">{k.sub}</div>}
              </div>
            ))}
          </div>

          {(summary.legacy_review_count > 0 || summary.advance_verified_payment_paise > 0) && (
            <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
                <span>
                  {summary.legacy_review_count > 0 && (
                    <>
                      <strong>{summary.legacy_review_count} legacy records ({formatRupees(summary.legacy_review_paise)})</strong> require Admin payment verification review and are excluded from Verified Cash/UPI totals.{' '}
                    </>
                  )}
                  {summary.advance_verified_payment_paise > 0 && (
                    <>
                      Advance verified payments for pending/unconfirmed jobs: <strong>{formatRupees(summary.advance_verified_payment_paise)}</strong>.
                    </>
                  )}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSubTab('LEDGER')}
                className="font-bold text-[#1E3A8A] hover:underline cursor-pointer"
              >
                Review in Ledger →
              </button>
            </div>
          )}

          {/* Channel Separation Strip: AVIRAJ QR & Counter vs External Windows Software */}
          {universal && (
            <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1">
                <div className="bg-blue-50/70 border border-blue-200 rounded-lg px-3 py-2 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-bold text-[#1E3A8A]">AVIRAJ QR & Counter Jobs</div>
                    <div className="text-[11px] text-slate-600">
                      {universal.channel_breakdown.aviraj_qr_and_counter.jobs} jobs •{' '}
                      {universal.channel_breakdown.aviraj_qr_and_counter.printed_pages} pages •{' '}
                      {universal.channel_breakdown.aviraj_qr_and_counter.actual_sheets} sheets
                    </div>
                  </div>
                  <div className="text-sm font-bold text-[#1E3A8A] tabular-nums">
                    {formatRupees(universal.channel_breakdown.aviraj_qr_and_counter.revenue_paise)}
                  </div>
                </div>
                <div className="bg-orange-50/70 border border-orange-200 rounded-lg px-3 py-2 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-bold text-[#FF6B00]">External Windows Software (Chrome, Word, PDF, Photo...)</div>
                    <div className="text-[11px] text-slate-600">
                      {universal.channel_breakdown.external_windows_apps.jobs} jobs •{' '}
                      {universal.channel_breakdown.external_windows_apps.printed_pages} pages •{' '}
                      {universal.channel_breakdown.external_windows_apps.actual_sheets} sheets
                      {(universal.channel_breakdown.external_windows_apps.failed_jobs > 0 ||
                        universal.channel_breakdown.external_windows_apps.cancelled_jobs > 0) && (
                        <span className="text-red-600 font-semibold">
                          {' '}• {universal.channel_breakdown.external_windows_apps.failed_jobs} failed /{' '}
                          {universal.channel_breakdown.external_windows_apps.cancelled_jobs} cancelled
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-sm font-bold text-[#FF6B00] tabular-nums">
                      {formatRupees(universal.channel_breakdown.external_windows_apps.collected_revenue_paise)}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      Est. {formatRupees(universal.channel_breakdown.external_windows_apps.estimated_revenue_paise)}
                    </div>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSubTab('MONITOR')}
                className="shrink-0 bg-[#1E3A8A] hover:bg-[#162d6d] text-white text-xs font-semibold px-3.5 py-2 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Monitor className="w-4 h-4" /> Open All Apps Monitor
              </button>
            </div>
          )}

          {/* Quick Manual Photocopy Entry + Printer Breakdown Side-by-Side */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Quick Manual Photocopy Entry (Brother Machine) */}
            <form
              onSubmit={handleSavePhotocopy}
              className="lg:col-span-6 bg-white border-2 border-[#FF6B00]/40 rounded-xl p-4 sm:p-5 shadow-xs space-y-4"
            >
              <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <h3 className="text-base font-bold text-[#1E3A8A] flex items-center gap-2">
                    <Copy className="w-5 h-5 text-[#FF6B00]" />
                    Quick Manual Photocopy Entry / फोटोकॉपी एंट्री
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    For direct standalone copies made on <strong>{brother.printer_name}</strong>
                  </p>
                </div>
                <span className="text-[11px] font-semibold bg-orange-50 text-[#FF6B00] border border-orange-200 px-2 py-0.5 rounded">
                  Brother Counter
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Single-Side Pages / सिंगल पेज
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={5000}
                    value={pcSinglePages}
                    onChange={(e) => setPcSinglePages(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-semibold tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Double-Side Pages / डबल पेज
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={5000}
                    value={pcDoublePages}
                    onChange={(e) => setPcDoublePages(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-semibold tabular-nums"
                  />
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Sets (Copies) / सेट संख्या
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    value={pcSets}
                    onChange={(e) => setPcSets(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-semibold tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Single Rate (₹/pg)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.5"
                    value={pcSingleRate}
                    onChange={(e) => setPcSingleRate(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Double Rate (₹/pg)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.5"
                    value={pcDoubleRate}
                    onChange={(e) => setPcDoubleRate(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm tabular-nums"
                  />
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Payment / भुगतान
                  </label>
                  <div className="grid grid-cols-3 gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setPcPaymentMode('CASH');
                        setPcUpiVerified(false);
                      }}
                      className={`py-2 rounded-lg text-[11px] font-bold border cursor-pointer ${
                        pcPaymentMode === 'CASH'
                          ? 'bg-[#1E3A8A] text-white border-[#1E3A8A]'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      CASH
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPcPaymentMode('UPI_QR');
                        setPcCashConfirmed(false);
                      }}
                      className={`py-2 rounded-lg text-[11px] font-bold border cursor-pointer ${
                        pcPaymentMode === 'UPI_QR'
                          ? 'bg-[#1E3A8A] text-white border-[#1E3A8A]'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      UPI
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPcPaymentMode('UNPAID');
                        setPcCashConfirmed(false);
                        setPcUpiVerified(false);
                      }}
                      className={`py-2 rounded-lg text-[11px] font-bold border cursor-pointer ${
                        pcPaymentMode === 'UNPAID'
                          ? 'bg-rose-600 text-white border-rose-600'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      UNPAID
                    </button>
                  </div>
                </div>
              </div>

              {pcPaymentMode === 'CASH' && (
                <label className="flex items-start gap-2 text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pcCashConfirmed}
                    onChange={(e) => setPcCashConfirmed(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    <strong>Cash received confirmed</strong> — count in Verified Cash Collection. Leave unchecked to keep as Pending Payment Verification.
                  </span>
                </label>
              )}
              {pcPaymentMode === 'UPI_QR' && (
                <label className="flex items-start gap-2 text-xs text-blue-900 bg-blue-50 border border-blue-200 rounded-lg p-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pcUpiVerified}
                    onChange={(e) => setPcUpiVerified(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    <strong>UPI bank credit verified</strong> (do NOT verify from screenshot alone). Leave unchecked to keep as Pending Payment Verification.
                  </span>
                </label>
              )}

              {/* Live Calculation Preview */}
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 grid grid-cols-3 gap-2 text-center">
                <div>
                  <div className="text-[11px] text-slate-500">Printed Pages</div>
                  <div className="text-base font-bold text-slate-900 tabular-nums">{pcCalc.totalPages}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Physical A4 Sheets</div>
                  <div className="text-base font-bold text-[#1E3A8A] tabular-nums">{pcCalc.totalSheets}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Total Amount</div>
                  <div className="text-base font-bold text-[#FF6B00] tabular-nums">
                    ₹{pcCalc.totalRupees.toFixed(2)}
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <input
                  type="text"
                  value={pcNotes}
                  onChange={(e) => setPcNotes(e.target.value)}
                  placeholder="Optional remark (e.g. Marksheet 5 sets, Registry copy)..."
                  className="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-xs"
                />
                <label className="flex items-start gap-2 text-xs text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pcHardwareReconciled}
                    onChange={(e) => setPcHardwareReconciled(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    Reconcile with Brother machine copy counter (prevents double-counting when SNMP/EWS hardware counter is active)
                  </span>
                </label>
              </div>

              <button
                type="submit"
                disabled={pcSaving}
                className="w-full bg-[#FF6B00] hover:bg-[#e55f00] disabled:opacity-60 text-white font-bold py-2.5 px-4 rounded-lg text-sm flex items-center justify-center gap-2 shadow-xs transition cursor-pointer"
              >
                <Save className="w-4 h-4" />
                {pcSaving ? 'Saving...' : 'SAVE PHOTOCOPY ENTRY / फोटोकॉपी सेव करें'}
              </button>
            </form>

            {/* Right Column: Dual Printer Breakdown + Verification Integrity */}
            <div className="lg:col-span-6 space-y-4">
              {/* Separate Counts: Brother vs Epson */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#1E3A8A] uppercase flex items-center gap-1.5">
                      <Printer className="w-4 h-4" /> Brother A4 & Copy
                    </span>
                    <span className="text-[10px] font-semibold bg-blue-50 text-[#1E3A8A] px-2 py-0.5 rounded">
                      {brother.total_jobs} jobs
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5 truncate">{brother.printer_name}</div>
                  <div className="mt-3 space-y-1.5 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-600">Printed Pages / A4 Sheets:</span>
                      <strong className="tabular-nums">
                        {brother.printed_pages} / {brother.a4_sheets}
                      </strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Photocopy Pages / Sheets:</span>
                      <strong className="tabular-nums">
                        {brother.photocopy_pages} / {brother.photocopy_sheets}
                      </strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Failed Jobs:</span>
                      <strong className="text-red-600 tabular-nums">{brother.failed_jobs}</strong>
                    </div>
                    <div className="flex justify-between pt-1.5 border-t border-slate-100 text-sm">
                      <span className="font-semibold text-slate-700">Revenue:</span>
                      <strong className="text-[#1E3A8A] tabular-nums">{formatRupees(brother.revenue_paise)}</strong>
                    </div>
                    <div className="text-[11px] text-slate-500 flex justify-between">
                      <span>Cash: {formatRupees(brother.cash_paise)}</span>
                      <span>UPI: {formatRupees(brother.upi_paise)}</span>
                    </div>
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#FF6B00] uppercase flex items-center gap-1.5">
                      <CreditCard className="w-4 h-4" /> Epson L8050 PVC & Photo
                    </span>
                    <span className="text-[10px] font-semibold bg-orange-50 text-[#FF6B00] px-2 py-0.5 rounded">
                      {epson.total_jobs} jobs
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5 truncate">{epson.printer_name}</div>
                  <div className="mt-3 space-y-1.5 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-600">PVC ID Cards:</span>
                      <strong className="tabular-nums">{epson.pvc_cards}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Passport Photos / 4×6 Sheets:</span>
                      <strong className="tabular-nums">
                        {epson.passport_photos} / {epson.photo_4x6_sheets}
                      </strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Other Photos / Failed:</span>
                      <strong className="tabular-nums">
                        {epson.other_photos} / <span className="text-red-600">{epson.failed_jobs}</span>
                      </strong>
                    </div>
                    <div className="flex justify-between pt-1.5 border-t border-slate-100 text-sm">
                      <span className="font-semibold text-slate-700">Revenue:</span>
                      <strong className="text-[#FF6B00] tabular-nums">{formatRupees(epson.revenue_paise)}</strong>
                    </div>
                    <div className="text-[11px] text-slate-500 flex justify-between">
                      <span>Cash: {formatRupees(epson.cash_paise)}</span>
                      <span>UPI: {formatRupees(epson.upi_paise)}</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Honest 4-Level Hardware Verification & Spooler Separation */}
              <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-slate-800 uppercase flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-[#1E3A8A]" />
                    Honest Verification Integrity (Spooler vs Hardware vs Manual)
                  </h4>
                  <button
                    type="button"
                    onClick={() => setShowCounterModal(true)}
                    className="text-[11px] font-semibold text-[#1E3A8A] hover:underline cursor-pointer"
                  >
                    + Add Odometer
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                  <div className="bg-slate-50 border border-slate-200 rounded-lg p-2">
                    <div className="text-[10px] text-slate-500">Jobs Submitted</div>
                    <div className="text-base font-bold text-slate-900 tabular-nums">{verif.jobs_submitted}</div>
                  </div>
                  <div className="bg-blue-50/70 border border-blue-200 rounded-lg p-2">
                    <div className="text-[10px] text-[#1E3A8A]">Pages Spooled</div>
                    <div className="text-base font-bold text-[#1E3A8A] tabular-nums">{verif.pages_spooled}</div>
                  </div>
                  <div className="bg-emerald-50/70 border border-emerald-200 rounded-lg p-2">
                    <div className="text-[10px] text-emerald-800">Hardware Reported</div>
                    <div className="text-base font-bold text-emerald-800 tabular-nums">
                      {verif.printer_reported_pages !== null ? verif.printer_reported_pages : 'N/A'}
                    </div>
                  </div>
                  <div className="bg-orange-50/70 border border-orange-200 rounded-lg p-2">
                    <div className="text-[10px] text-[#FF6B00]">Confirmed Photocopies</div>
                    <div className="text-base font-bold text-[#FF6B00] tabular-nums">
                      {verif.confirmed_manual_photocopies}
                    </div>
                  </div>
                </div>

                <div className="text-[11px] text-slate-600 space-y-1 bg-slate-50 rounded-lg p-2.5 border border-slate-100">
                  <div>
                    <strong>Brother Counter Status:</strong>{' '}
                    {data.hardware_telemetry.brother.latest ? (
                      data.hardware_telemetry.brother.latest.hardware_verified ? (
                        <span className="text-emerald-700 font-semibold">
                          Hardware Verified ({data.hardware_telemetry.brother.latest.source_method}) — Odometer:{' '}
                          {data.hardware_telemetry.brother.latest.total_page_counter}
                          {data.hardware_telemetry.brother.latest.copy_page_counter !== null
                            ? ` | Copy Odometer: ${data.hardware_telemetry.brother.latest.copy_page_counter}`
                            : ''}
                        </span>
                      ) : (
                        <span className="text-amber-700">
                          Spooler Only (Not hardware-verified) — {data.hardware_telemetry.brother.latest.diagnostic_note}
                        </span>
                      )
                    ) : (
                      <span className="text-slate-500">No SNMP/Web odometer reading received yet. Use Manual Photocopy Entry or record machine odometer.</span>
                    )}
                  </div>
                  <div>
                    <strong>Epson L8050 Status:</strong>{' '}
                    {data.hardware_telemetry.epson.latest ? (
                      data.hardware_telemetry.epson.latest.hardware_verified ? (
                        <span className="text-emerald-700 font-semibold">
                          Hardware Verified ({data.hardware_telemetry.epson.latest.source_method}) — Odometer:{' '}
                          {data.hardware_telemetry.epson.latest.total_page_counter}
                        </span>
                      ) : (
                        <span className="text-amber-700">
                          Spooler Tracked — {data.hardware_telemetry.epson.latest.diagnostic_note}
                        </span>
                      )
                    ) : (
                      <span className="text-slate-500">Tracked via Windows Spooler & Admin physical card confirmation.</span>
                    )}
                  </div>
                  {verif.unreconciled_hardware_copy_delta !== null && verif.unreconciled_hardware_copy_delta > 0 && (
                    <div className="text-amber-800 font-semibold">
                      Note: Brother hardware copy delta shows {verif.printer_reported_copies} copies vs{' '}
                      {verif.confirmed_manual_photocopies} manual entries ({verif.unreconciled_hardware_copy_delta} unreconciled).
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Strict 6-Category Breakdown Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#1E3A8A]">
                6-Category Accounting Breakdown (Never Mixed) / श्रेणी-वार विवरण
              </h3>
              <button
                type="button"
                onClick={() => setShowManualModal(true)}
                className="text-xs font-semibold text-[#FF6B00] hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <PlusCircle className="w-3.5 h-3.5" /> Add Other Photo / Walk-in Entry
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[11px] border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-2.5">Service Category / सेवा</th>
                    <th className="px-3 py-2.5 text-right">Jobs</th>
                    <th className="px-3 py-2.5 text-right">Printed Pages</th>
                    <th className="px-3 py-2.5 text-right">Physical Sheets</th>
                    <th className="px-3 py-2.5 text-right">Photos / PVC</th>
                    <th className="px-3 py-2.5 text-right">Cash</th>
                    <th className="px-3 py-2.5 text-right">UPI</th>
                    <th className="px-4 py-2.5 text-right">Total Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.category_breakdown.map((c) => (
                    <tr key={c.service_type} className="hover:bg-slate-50/80">
                      <td className="px-4 py-2.5">
                        <span className={`inline-block px-2 py-0.5 rounded border text-[11px] font-semibold ${SERVICE_META[c.service_type].badgeClass}`}>
                          {c.label_en}
                        </span>
                        <div className="text-[10px] text-slate-400 mt-0.5">{c.label_hi}</div>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-semibold">{c.jobs}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{c.printed_pages}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{c.actual_sheets}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate-600">
                        {c.service_type === 'PVC_CARD'
                          ? `${c.pvc_cards} cards`
                          : c.service_type === 'PASSPORT_PHOTO'
                            ? `${c.passport_photos} (${c.photo_4x6_sheets} sht)`
                            : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{formatRupees(c.cash_paise)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{formatRupees(c.upi_paise)}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums font-bold text-slate-900">
                        {formatRupees(c.revenue_paise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 1B: UNIVERSAL WINDOWS PRINT MONITOR (ALL SOFTWARE)            */}
      {/* ================================================================= */}
      {subTab === 'MONITOR' && universal && (
        <div className="space-y-5">
          {/* Monitor Health & Passive Read-Only Guarantee Banner */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs space-y-3">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[#1E3A8A] flex items-center gap-2">
                  <Monitor className="w-5 h-5 text-[#FF6B00]" />
                  Universal Windows Print Monitor (All Software) / सभी विंडोज़ सॉफ्टवेयर प्रिंट मॉनिटर
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Passively records every print job sent to <strong>{brother?.printer_name || 'Brother DCP-B7640DWB'}</strong> or{' '}
                  <strong>{epson?.printer_name || 'EPSON L8050 Series'}</strong> from Chrome, Edge, Word, PDF Reader, Photoshop, e-Mitra, CSC, PAN/Aadhaar portals & any Windows app.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span
                  className={`px-2.5 py-1 rounded-md font-semibold border ${
                    universal.agent_monitor_status.online && universal.agent_monitor_status.spooler_monitor_active
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}
                >
                  Spooler Monitor:{' '}
                  {universal.agent_monitor_status.online && universal.agent_monitor_status.spooler_monitor_active
                    ? 'ACTIVE'
                    : 'WAITING FOR AGENT'}
                </span>
                <span
                  className={`px-2.5 py-1 rounded-md font-semibold border ${
                    universal.agent_monitor_status.running_as_service
                      ? 'bg-blue-50 text-[#1E3A8A] border-blue-200'
                      : 'bg-slate-100 text-slate-700 border-slate-300'
                  }`}
                >
                  Mode: {universal.agent_monitor_status.running_as_service ? 'Windows Service' : 'Console / Standby'}
                </span>
                <span
                  className={`px-2.5 py-1 rounded-md font-semibold border ${
                    universal.agent_monitor_status.event_log_monitor_active
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-slate-100 text-slate-600 border-slate-300'
                  }`}
                >
                  Event Log (307/308): {universal.agent_monitor_status.event_log_monitor_active ? 'ON' : 'STANDBY'}
                </span>
              </div>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-[11px] text-slate-600 flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong>Passive & Honest Guarantee:</strong> Never pauses, redirects, or captures document file contents. Raw 12-digit Aadhaar & 10-char PAN numbers in spooler titles are masked automatically. Status{' '}
                <span className="font-mono font-semibold text-slate-800">SPOOLER_DELIVERED</span> means Windows delivered the job to the printer port (not physical paper confirmation).
              </span>
              {universal.agent_monitor_status.hostname && (
                <span className="font-mono text-slate-500">
                  PC: {universal.agent_monitor_status.hostname} (v{universal.agent_monitor_status.agent_version || '—'})
                </span>
              )}
            </div>
          </div>

          {/* Channel Separation Cards: AVIRAJ QR vs External Windows Software */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white border-l-4 border-l-[#1E3A8A] border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-bold text-[#1E3A8A]">AVIRAJ QR & Counter Studio</h4>
                <span className="text-[11px] font-semibold bg-blue-50 text-[#1E3A8A] px-2 py-0.5 rounded">
                  Internal AVIRAJ Channel
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 mt-3 text-center">
                <div className="bg-slate-50 rounded-lg p-2">
                  <div className="text-[10px] text-slate-500">Jobs</div>
                  <div className="text-lg font-bold text-slate-900 tabular-nums">
                    {universal.channel_breakdown.aviraj_qr_and_counter.jobs}
                  </div>
                </div>
                <div className="bg-slate-50 rounded-lg p-2">
                  <div className="text-[10px] text-slate-500">Pages / Sheets</div>
                  <div className="text-lg font-bold text-[#1E3A8A] tabular-nums">
                    {universal.channel_breakdown.aviraj_qr_and_counter.printed_pages} /{' '}
                    {universal.channel_breakdown.aviraj_qr_and_counter.actual_sheets}
                  </div>
                </div>
                <div className="bg-emerald-50 rounded-lg p-2">
                  <div className="text-[10px] text-emerald-700">Collected</div>
                  <div className="text-lg font-bold text-emerald-800 tabular-nums">
                    {formatRupees(universal.channel_breakdown.aviraj_qr_and_counter.revenue_paise)}
                  </div>
                </div>
              </div>
              <div className="text-[11px] text-slate-500 mt-2">
                Failed: <strong className="text-red-600">{universal.channel_breakdown.aviraj_qr_and_counter.failed_jobs}</strong> •
                Cancelled: <strong>{universal.channel_breakdown.aviraj_qr_and_counter.cancelled_jobs}</strong> •
                Never double-counted with Windows Spooler monitor.
              </div>
            </div>

            <div className="bg-white border-l-4 border-l-[#FF6B00] border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-bold text-[#FF6B00]">External Windows Applications</h4>
                <span className="text-[11px] font-semibold bg-orange-50 text-[#FF6B00] px-2 py-0.5 rounded">
                  All Other Software
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 mt-3 text-center">
                <div className="bg-slate-50 rounded-lg p-2">
                  <div className="text-[10px] text-slate-500">External Jobs</div>
                  <div className="text-lg font-bold text-slate-900 tabular-nums">
                    {universal.channel_breakdown.external_windows_apps.jobs}
                  </div>
                </div>
                <div className="bg-slate-50 rounded-lg p-2">
                  <div className="text-[10px] text-slate-500">Pages / Sheets</div>
                  <div className="text-lg font-bold text-[#FF6B00] tabular-nums">
                    {universal.channel_breakdown.external_windows_apps.printed_pages} /{' '}
                    {universal.channel_breakdown.external_windows_apps.actual_sheets}
                  </div>
                </div>
                <div className="bg-emerald-50 rounded-lg p-2">
                  <div className="text-[10px] text-emerald-700">Collected / Est.</div>
                  <div className="text-sm font-bold text-emerald-800 tabular-nums">
                    {formatRupees(universal.channel_breakdown.external_windows_apps.collected_revenue_paise)}
                  </div>
                  <div className="text-[10px] text-slate-500 tabular-nums">
                    Est: {formatRupees(universal.channel_breakdown.external_windows_apps.estimated_revenue_paise)}
                  </div>
                </div>
              </div>
              <div className="text-[11px] text-slate-500 mt-2">
                Spooler Delivered: <strong className="text-emerald-700">{universal.channel_breakdown.external_windows_apps.delivered_jobs}</strong> •
                Failed: <strong className="text-red-600">{universal.channel_breakdown.external_windows_apps.failed_jobs}</strong> •
                Cancelled: <strong className="text-amber-700">{universal.channel_breakdown.external_windows_apps.cancelled_jobs}</strong>
              </div>
            </div>
          </div>

          {/* Application-Wise Totals + 7-Category Classification Side-by-Side */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Application-Wise Breakdown */}
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <h4 className="text-sm font-bold text-[#1E3A8A]">
                  Application-Wise Print Totals / सॉफ्टवेयर-वार कुल प्रिंट
                </h4>
                <span className="text-[11px] text-slate-500">{universal.by_application.length} apps</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2">Application / Channel</th>
                      <th className="px-2.5 py-2 text-right">Jobs</th>
                      <th className="px-2.5 py-2 text-right">Fail/Can</th>
                      <th className="px-2.5 py-2 text-right">Brother / Epson</th>
                      <th className="px-2.5 py-2 text-right">Pages</th>
                      <th className="px-2.5 py-2 text-right">Sheets</th>
                      <th className="px-3 py-2 text-right">Collected</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {universal.by_application.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-6 text-center text-slate-400">
                          No print jobs recorded in this date range yet.
                        </td>
                      </tr>
                    ) : (
                      universal.by_application.map((app) => (
                        <tr key={`${app.origin_channel}-${app.source_app}`} className="hover:bg-slate-50">
                          <td className="px-3 py-2">
                            <div className="font-semibold text-slate-900">{app.source_app}</div>
                            <span
                              className={`inline-block text-[9px] font-bold px-1.5 py-0.5 rounded mt-0.5 ${
                                app.origin_channel === 'EXTERNAL_APP'
                                  ? 'bg-orange-50 text-[#FF6B00]'
                                  : 'bg-blue-50 text-[#1E3A8A]'
                              }`}
                            >
                              {app.origin_channel === 'EXTERNAL_APP'
                                ? 'EXTERNAL WINDOWS APP'
                                : app.origin_channel === 'AVIRAJ_QR_ORDER'
                                  ? 'AVIRAJ QR ORDER'
                                  : 'AVIRAJ COUNTER'}
                            </span>
                          </td>
                          <td className="px-2.5 py-2 text-right tabular-nums font-semibold">{app.jobs}</td>
                          <td className="px-2.5 py-2 text-right tabular-nums">
                            <span className={app.failed_jobs > 0 ? 'text-red-600 font-bold' : 'text-slate-400'}>
                              {app.failed_jobs}
                            </span>
                            {' / '}
                            <span className={app.cancelled_jobs > 0 ? 'text-amber-700 font-bold' : 'text-slate-400'}>
                              {app.cancelled_jobs}
                            </span>
                          </td>
                          <td className="px-2.5 py-2 text-right tabular-nums text-slate-600">
                            {app.brother_jobs} / {app.epson_jobs}
                          </td>
                          <td className="px-2.5 py-2 text-right tabular-nums font-semibold">{app.printed_pages}</td>
                          <td className="px-2.5 py-2 text-right tabular-nums text-[#1E3A8A] font-semibold">{app.actual_sheets}</td>
                          <td className="px-3 py-2 text-right tabular-nums font-bold">{formatRupees(app.revenue_paise)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 7-Category Conservative Classification */}
            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200">
                <h4 className="text-sm font-bold text-[#1E3A8A]">
                  Automatic Classification (7 Categories)
                </h4>
                <p className="text-[11px] text-slate-500">
                  Conservative rules — falls back honestly to Unknown Print when spooler metadata is unavailable.
                </p>
              </div>
              <div className="divide-y divide-slate-100">
                {universal.by_classification.map((c) => {
                  const meta = UNIVERSAL_CATEGORY_OPTIONS.find((o) => o.id === c.category);
                  return (
                    <div key={c.category} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                      <div>
                        <span className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold ${meta?.badgeClass || ''}`}>
                          {c.label_en}
                        </span>
                        <span className="text-[10px] text-slate-400 ml-1.5">{c.label_hi}</span>
                      </div>
                      <div className="text-right tabular-nums">
                        <span className="font-bold text-slate-900">{c.jobs} jobs</span>
                        <span className="text-slate-500"> • {c.printed_pages} pgs ({c.actual_sheets} sht)</span>
                        {c.failed_or_cancelled > 0 && (
                          <span className="text-red-600 font-semibold"> • {c.failed_or_cancelled} err/can</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Monitored External Print Jobs Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-bold text-[#1E3A8A]">
                  Monitored External Software Print Jobs ({universal.monitored_jobs.length})
                </h4>
                <p className="text-[11px] text-slate-500">
                  Click Update on any job to record Cash / UPI collection or refine category.
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setMonitorFeedFilter('ALL')}
                  className={`px-2.5 py-1 rounded text-xs font-semibold border cursor-pointer ${
                    monitorFeedFilter === 'ALL'
                      ? 'bg-[#1E3A8A] text-white border-[#1E3A8A]'
                      : 'bg-white text-slate-700 border-slate-300'
                  }`}
                >
                  All External ({universal.monitored_jobs.length})
                </button>
                <button
                  type="button"
                  onClick={() => setMonitorFeedFilter('FAILED_CANCELLED')}
                  className={`px-2.5 py-1 rounded text-xs font-semibold border cursor-pointer ${
                    monitorFeedFilter === 'FAILED_CANCELLED'
                      ? 'bg-red-600 text-white border-red-600'
                      : 'bg-white text-red-700 border-red-200'
                  }`}
                >
                  Failed & Cancelled Only ({universal.failed_and_cancelled_jobs.length})
                </button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2.5">Date / Win Job</th>
                    <th className="px-3 py-2.5">Application & Title (Masked)</th>
                    <th className="px-3 py-2.5">Printer</th>
                    <th className="px-2.5 py-2.5">Category</th>
                    <th className="px-2.5 py-2.5 text-right">Pgs × Cop (Sht)</th>
                    <th className="px-2.5 py-2.5">Paper / Mode</th>
                    <th className="px-2.5 py-2.5">Spooler Status</th>
                    <th className="px-3 py-2.5 text-right">Collection</th>
                    <th className="px-2.5 py-2.5 text-center">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(() => {
                    const list =
                      monitorFeedFilter === 'FAILED_CANCELLED'
                        ? universal.failed_and_cancelled_jobs
                        : universal.monitored_jobs;
                    if (list.length === 0) {
                      return (
                        <tr>
                          <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                            {monitorFeedFilter === 'FAILED_CANCELLED'
                              ? 'No failed or cancelled external print jobs in this period.'
                              : 'No external Windows software print jobs captured in this period yet. Ensure AVIRAJ Print Agent v2.2+ is running on the Windows PC.'}
                          </td>
                        </tr>
                      );
                    }
                    return list.map((job) => {
                      const catMeta = UNIVERSAL_CATEGORY_OPTIONS.find((o) => o.id === job.classification_category);
                      return (
                        <tr key={job.id} className="hover:bg-slate-50/80">
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="font-semibold text-slate-900">{job.entry_date}</div>
                            <div className="text-[10px] font-mono text-slate-500">
                              #{job.windows_job_id} • {job.monitor_code}
                            </div>
                          </td>
                          <td className="px-3 py-2 max-w-[240px]">
                            <div className="font-semibold text-slate-900">{job.source_app}</div>
                            <div
                              className="text-[11px] text-slate-500 truncate"
                              title={job.document_title_sanitized || 'No title reported by Windows Spooler'}
                            >
                              {job.document_title_sanitized || '(No document title in spooler)'}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-[11px] text-slate-700 max-w-[140px] truncate" title={job.printer_name}>
                            {job.printer_name}
                          </td>
                          <td className="px-2.5 py-2">
                            <span
                              className={`inline-block px-1.5 py-0.5 rounded border text-[10px] font-semibold ${catMeta?.badgeClass || ''}`}
                              title={job.classification_reason}
                            >
                              {catMeta?.en || job.classification_category}
                            </span>
                          </td>
                          <td className="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">
                            <span className="font-semibold">{job.pages_per_copy} × {job.copies}</span>
                            <div className="text-[10px] text-[#1E3A8A] font-semibold">
                              {job.actual_sheets_used} sht ({job.total_pages} pg)
                            </div>
                          </td>
                          <td className="px-2.5 py-2 text-[11px] whitespace-nowrap">
                            <div>{job.paper_size}</div>
                            <div className="text-[10px] text-slate-500">
                              {job.color_mode} • {job.duplex_mode}
                            </div>
                          </td>
                          <td className="px-2.5 py-2">
                            <div
                              className={`text-[10px] font-bold ${
                                job.job_status === 'FAILED'
                                  ? 'text-red-600'
                                  : job.job_status === 'CANCELLED'
                                    ? 'text-slate-600'
                                    : job.job_status === 'SPOOLER_DELIVERED'
                                      ? 'text-blue-700'
                                      : 'text-amber-700'
                              }`}
                            >
                              {job.job_status}
                            </div>
                            <div className="text-[9px] text-slate-500">
                              {job.job_status === 'SPOOLER_DELIVERED' ? 'Spooler only (Not confirmed) • ' : ''}
                              {job.verification_level} ({job.capture_source})
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <div className="font-bold text-slate-900 tabular-nums">
                              {formatRupees(job.recorded_amount_paise)}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {job.payment_mode} • Est {formatRupees(job.estimated_amount_paise)}
                            </div>
                            {job.payment_verification_status && (
                              <div
                                className={`text-[9px] font-bold mt-0.5 ${
                                  job.payment_verification_status === 'CASH_CONFIRMED' || job.payment_verification_status === 'UPI_VERIFIED'
                                    ? 'text-emerald-700'
                                    : job.payment_verification_status === 'UNPAID'
                                      ? 'text-rose-600'
                                      : 'text-amber-700'
                                }`}
                              >
                                {job.payment_verification_status}
                              </div>
                            )}
                          </td>
                          <td className="px-2.5 py-2 text-center">
                            <button
                              type="button"
                              onClick={() => openExternalJobModal(job)}
                              title="Record Cash / UPI payment or refine category"
                              className="px-2 py-1 rounded bg-blue-50 hover:bg-blue-100 text-[#1E3A8A] text-[11px] font-semibold cursor-pointer"
                            >
                              Update
                            </button>
                          </td>
                        </tr>
                      );
                    });
                  })()}
                </tbody>
              </table>
            </div>
          </div>

          {/* Windows Background Service Installation Quick Guide */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-xs text-slate-700 space-y-2">
            <h4 className="font-bold text-[#1E3A8A]">
              Windows 10 Background Service Auto-Start Setup (Office PC)
            </h4>
            <ol className="list-decimal list-inside space-y-1">
              <li>
                Open the <code className="bg-white border border-slate-200 px-1.5 py-0.5 rounded font-mono">print-agent</code> folder on your Windows 10 office PC and confirm <code className="bg-white border border-slate-200 px-1.5 py-0.5 rounded font-mono">.env</code> has <code className="font-mono">SPOOLER_MONITOR_ENABLED=true</code>.
              </li>
              <li>
                Right-click <code className="bg-white border border-slate-200 px-1.5 py-0.5 rounded font-mono">install_windows_service.bat</code> and choose <strong>Run as administrator</strong>. This enables the read-only PrintService Operational Event Log, registers <code className="font-mono">AVIRAJPrintAgent</code> to start automatically with Windows, and enables crash auto-recovery.
              </li>
              <li>
                If you prefer Windows Task Scheduler instead of a Python Windows Service, run <code className="bg-white border border-slate-200 px-1.5 py-0.5 rounded font-mono">install_startup_task.bat</code> as Administrator.
              </li>
            </ol>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: DAILY ACCOUNTING                                           */}
      {/* ================================================================= */}
      {subTab === 'DAILY' && data && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Select Day / तारीख चुनें
                </label>
                <input
                  type="date"
                  value={dailyDate}
                  onChange={(e) => setDailyDate(e.target.value)}
                  className="border border-slate-300 rounded-lg px-3 py-1.5 text-sm font-semibold"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setCntDate(dailyDate);
                  setShowCounterModal(true);
                }}
                className="mt-4 sm:mt-5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 text-[#1E3A8A] text-xs font-semibold hover:bg-blue-100 cursor-pointer"
              >
                <Gauge className="w-4 h-4" /> Record Opening/Closing Counter
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => handleExport('xlsx', 'DAILY')}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 cursor-pointer"
              >
                Download Daily Excel
              </button>
              <button
                type="button"
                onClick={() => handleExport('csv', 'DAILY')}
                className="px-3 py-1.5 rounded-lg bg-slate-700 text-white text-xs font-semibold hover:bg-slate-800 cursor-pointer"
              >
                Download Daily CSV
              </button>
              <button
                type="button"
                onClick={() => handleExport('pdf', 'DAILY')}
                className="px-3 py-1.5 rounded-lg bg-[#FF6B00] text-white text-xs font-semibold hover:bg-[#e55f00] cursor-pointer"
              >
                Download Daily PDF
              </button>
            </div>
          </div>

          {/* Selected Day Summary Grid */}
          {(() => {
            const d = data.daily_report.selected_day;
            return (
              <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <h3 className="text-sm font-bold text-[#1E3A8A]">
                    Daily Closing Sheet — {d.date}
                  </h3>
                  <span className="text-xs font-semibold text-emerald-700">
                    Total Revenue: {formatRupees(d.total_revenue_paise)}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
                  <div className="bg-slate-50 rounded-lg p-3 border border-slate-200">
                    <div className="text-[11px] text-slate-500">Brother Open / Close</div>
                    <div className="text-sm font-bold text-slate-900 mt-1 tabular-nums">
                      {d.brother_opening_counter !== null ? d.brother_opening_counter : 'N/A'} →{' '}
                      {d.brother_closing_counter !== null ? d.brother_closing_counter : 'N/A'}
                    </div>
                  </div>
                  <div className="bg-slate-50 rounded-lg p-3 border border-slate-200">
                    <div className="text-[11px] text-slate-500">Epson Open / Close</div>
                    <div className="text-sm font-bold text-slate-900 mt-1 tabular-nums">
                      {d.epson_opening_counter !== null ? d.epson_opening_counter : 'N/A'} →{' '}
                      {d.epson_closing_counter !== null ? d.epson_closing_counter : 'N/A'}
                    </div>
                  </div>
                  <div className="bg-slate-50 rounded-lg p-3 border border-slate-200">
                    <div className="text-[11px] text-slate-500">Print Jobs / Pages</div>
                    <div className="text-sm font-bold text-[#1E3A8A] mt-1 tabular-nums">
                      {d.total_print_jobs} / {d.total_printed_pages}
                    </div>
                  </div>
                  <div className="bg-slate-50 rounded-lg p-3 border border-slate-200">
                    <div className="text-[11px] text-slate-500">Photocopy Pgs / Shts</div>
                    <div className="text-sm font-bold text-[#FF6B00] mt-1 tabular-nums">
                      {d.total_photocopy_pages} / {d.total_photocopy_sheets}
                    </div>
                  </div>
                  <div className="bg-slate-50 rounded-lg p-3 border border-slate-200">
                    <div className="text-[11px] text-slate-500">Passport Shts / PVC</div>
                    <div className="text-sm font-bold text-indigo-700 mt-1 tabular-nums">
                      {d.total_passport_photo_sheets} / {d.total_pvc_cards}
                    </div>
                  </div>
                  <div className="bg-emerald-50 rounded-lg p-3 border border-emerald-200">
                    <div className="text-[11px] text-emerald-800">Cash / UPI</div>
                    <div className="text-xs font-bold text-emerald-900 mt-1 tabular-nums">
                      {formatRupees(d.cash_collection_paise)} / {formatRupees(d.upi_collection_paise)}
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Day-wise Ledger Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 text-sm font-bold text-[#1E3A8A]">
              Day-Wise Accounting Register ({data.filters.date_from} to {data.filters.date_to})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[11px] border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2.5">Date</th>
                    <th className="px-3 py-2.5 text-right">Brother Counter</th>
                    <th className="px-3 py-2.5 text-right">Jobs</th>
                    <th className="px-3 py-2.5 text-right">Printed Pgs</th>
                    <th className="px-3 py-2.5 text-right">Copy Pgs/Sht</th>
                    <th className="px-3 py-2.5 text-right">Passport Sht</th>
                    <th className="px-3 py-2.5 text-right">PVC</th>
                    <th className="px-3 py-2.5 text-right">Cash</th>
                    <th className="px-3 py-2.5 text-right">UPI</th>
                    <th className="px-3 py-2.5 text-right">Total Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.daily_report.rows.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="px-4 py-6 text-center text-slate-400">
                        No accounting entries found in selected date range.
                      </td>
                    </tr>
                  ) : (
                    data.daily_report.rows.map((r) => (
                      <tr key={r.date} className="hover:bg-slate-50">
                        <td className="px-3 py-2.5 font-semibold text-slate-900">{r.date}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-slate-600">
                          {r.brother_opening_counter !== null
                            ? `${r.brother_opening_counter}→${r.brother_closing_counter}`
                            : 'N/A'}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{r.total_print_jobs}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{r.total_printed_pages}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          {r.total_photocopy_pages} / {r.total_photocopy_sheets}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{r.total_passport_photo_sheets}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{r.total_pvc_cards}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{formatRupees(r.cash_collection_paise)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{formatRupees(r.upi_collection_paise)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums font-bold text-[#1E3A8A]">
                          {formatRupees(r.total_revenue_paise)}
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

      {/* ================================================================= */}
      {/* TAB 3: MONTHLY ACCOUNTING + BAR CHART                             */}
      {/* ================================================================= */}
      {subTab === 'MONTHLY' && data && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Month / महीना</label>
                <select
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(Number(e.target.value))}
                  className="border border-slate-300 rounded-lg px-3 py-1.5 text-sm bg-white font-semibold"
                >
                  {MONTHS_LIST.map((m) => (
                    <option key={m.num} value={m.num}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Year / वर्ष</label>
                <select
                  value={selectedYear}
                  onChange={(e) => setSelectedYear(Number(e.target.value))}
                  className="border border-slate-300 rounded-lg px-3 py-1.5 text-sm bg-white font-semibold"
                >
                  {[currentYear - 2, currentYear - 1, currentYear, currentYear + 1].map((yr) => (
                    <option key={yr} value={yr}>
                      {yr}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => handleExport('xlsx', 'MONTHLY')}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold cursor-pointer"
              >
                Monthly Excel
              </button>
              <button
                type="button"
                onClick={() => handleExport('csv', 'MONTHLY')}
                className="px-3 py-1.5 rounded-lg bg-slate-700 text-white text-xs font-semibold cursor-pointer"
              >
                Monthly CSV
              </button>
              <button
                type="button"
                onClick={() => handleExport('pdf', 'MONTHLY')}
                className="px-3 py-1.5 rounded-lg bg-[#FF6B00] text-white text-xs font-semibold cursor-pointer"
              >
                Monthly PDF
              </button>
            </div>
          </div>

          {/* Monthly KPIs */}
          {(() => {
            const ms = data.monthly_report.summary;
            const maxRev = Math.max(100, ...data.monthly_report.daily_series.map((d) => d.revenue_paise));
            return (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                  {[
                    { label: 'Total A4 Pages / Sheets', val: `${ms.total_a4_pages} / ${ms.total_a4_sheets}` },
                    { label: 'Photocopy Pages / Sheets', val: `${ms.total_photocopy_pages} / ${ms.total_photocopy_sheets}` },
                    { label: 'Passport 4×6 Sheets', val: `${ms.total_passport_photo_sheets} (${ms.total_passport_photos} photos)` },
                    { label: 'PVC Cards Printed', val: String(ms.total_pvc_cards) },
                    { label: 'Monthly Revenue', val: formatRupees(ms.total_revenue_paise) },
                    { label: 'Total Cash', val: formatRupees(ms.cash_paise) },
                    { label: 'Total UPI', val: formatRupees(ms.upi_paise) },
                    { label: 'Brother Usage', val: `${ms.brother_pages} pgs (${formatRupees(ms.brother_revenue_paise)})` },
                    { label: 'Epson Usage', val: `${ms.epson_pvc_cards} PVC, ${ms.epson_passport_sheets} 4×6 (${formatRupees(ms.epson_revenue_paise)})` },
                  ].map((c) => (
                    <div key={c.label} className="bg-white border border-slate-200 rounded-lg p-3 shadow-xs">
                      <div className="text-[11px] text-slate-500 font-semibold">{c.label}</div>
                      <div className="text-base font-bold text-slate-900 mt-1 tabular-nums">{c.val}</div>
                    </div>
                  ))}
                </div>

                {/* Responsive SVG Monthly Revenue Chart */}
                <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="text-sm font-bold text-[#1E3A8A]">
                      Daily Revenue Trend — {data.monthly_report.label}
                    </h4>
                    <div className="flex items-center gap-3 text-[11px]">
                      <span className="inline-flex items-center gap-1">
                        <span className="w-3 h-3 rounded-xs bg-[#1E3A8A] inline-block" /> Cash
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="w-3 h-3 rounded-xs bg-[#FF6B00] inline-block" /> UPI
                      </span>
                    </div>
                  </div>
                  <div className="w-full overflow-x-auto">
                    <svg viewBox="0 0 760 200" className="w-full min-w-[540px] h-52">
                      <line x1="36" y1="168" x2="748" y2="168" stroke="#CBD5E1" strokeWidth="1" />
                      {data.monthly_report.daily_series.map((pt, idx) => {
                        const barW = 16;
                        const gap = 6.5;
                        const x = 42 + idx * (barW + gap);
                        const cashH = Math.round((pt.cash_paise / maxRev) * 140);
                        const upiH = Math.round((pt.upi_paise / maxRev) * 140);
                        const totalH = cashH + upiH;
                        return (
                          <g key={pt.date}>
                            <title>
                              {`${pt.date}: Total ${formatRupees(pt.revenue_paise)} (Cash ${formatRupees(pt.cash_paise)}, UPI ${formatRupees(pt.upi_paise)}) | ${pt.printed_pages} pages`}
                            </title>
                            {totalH > 0 ? (
                              <>
                                <rect x={x} y={168 - cashH} width={barW} height={cashH} fill="#1E3A8A" rx="2" />
                                <rect x={x} y={168 - cashH - upiH} width={barW} height={upiH} fill="#FF6B00" rx="2" />
                              </>
                            ) : (
                              <rect x={x} y={165} width={barW} height={3} fill="#E2E8F0" rx="1" />
                            )}
                            <text x={x + barW / 2} y="184" textAnchor="middle" fontSize="9" fill="#64748B">
                              {pt.day}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                </div>
              </>
            );
          })()}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 4: YEARLY ACCOUNTING (FINANCIAL YEAR Apr-Mar & CALENDAR YEAR) */}
      {/* ================================================================= */}
      {subTab === 'YEARLY' && data && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="inline-flex rounded-lg border border-slate-300 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setYearMode('FY')}
                  className={`px-3 py-1.5 text-xs font-bold cursor-pointer ${
                    yearMode === 'FY' ? 'bg-[#1E3A8A] text-white' : 'bg-white text-slate-700'
                  }`}
                >
                  Financial Year (Apr–Mar)
                </button>
                <button
                  type="button"
                  onClick={() => setYearMode('CALENDAR')}
                  className={`px-3 py-1.5 text-xs font-bold cursor-pointer ${
                    yearMode === 'CALENDAR' ? 'bg-[#1E3A8A] text-white' : 'bg-white text-slate-700'
                  }`}
                >
                  Calendar Year (Jan–Dec)
                </button>
              </div>

              {yearMode === 'FY' ? (
                <select
                  value={fyStartYear}
                  onChange={(e) => setFyStartYear(Number(e.target.value))}
                  className="border border-slate-300 rounded-lg px-3 py-1.5 text-sm font-semibold bg-white"
                >
                  {[defaultFyStart - 2, defaultFyStart - 1, defaultFyStart, defaultFyStart + 1].map((fy) => (
                    <option key={fy} value={fy}>
                      FY {fy}-{String(fy + 1).slice(-2)} (Apr {fy} – Mar {fy + 1})
                    </option>
                  ))}
                </select>
              ) : (
                <select
                  value={selectedYear}
                  onChange={(e) => setSelectedYear(Number(e.target.value))}
                  className="border border-slate-300 rounded-lg px-3 py-1.5 text-sm font-semibold bg-white"
                >
                  {[currentYear - 2, currentYear - 1, currentYear, currentYear + 1].map((yr) => (
                    <option key={yr} value={yr}>
                      Calendar Year {yr}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => handleExport('xlsx', 'YEARLY')}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold cursor-pointer"
              >
                Yearly Excel
              </button>
              <button
                type="button"
                onClick={() => handleExport('csv', 'YEARLY')}
                className="px-3 py-1.5 rounded-lg bg-slate-700 text-white text-xs font-semibold cursor-pointer"
              >
                Yearly CSV
              </button>
              <button
                type="button"
                onClick={() => handleExport('pdf', 'YEARLY')}
                className="px-3 py-1.5 rounded-lg bg-[#FF6B00] text-white text-xs font-semibold cursor-pointer"
              >
                Yearly PDF
              </button>
            </div>
          </div>

          {(() => {
            const ys = data.yearly_report.summary;
            const maxMonthRev = Math.max(100, ...data.yearly_report.months.map((m) => m.revenue_paise));
            return (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="bg-white border border-slate-200 rounded-lg p-3.5 shadow-xs">
                    <div className="text-[11px] text-slate-500 font-semibold">Annual Print Pages</div>
                    <div className="text-xl font-bold text-[#1E3A8A] mt-1 tabular-nums">{ys.total_annual_print_pages}</div>
                    <div className="text-[10px] text-slate-500">A4 Sheets: {ys.total_annual_a4_sheets}</div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg p-3.5 shadow-xs">
                    <div className="text-[11px] text-slate-500 font-semibold">Annual Photocopy Pages</div>
                    <div className="text-xl font-bold text-[#FF6B00] mt-1 tabular-nums">{ys.total_annual_photocopy_pages}</div>
                    <div className="text-[10px] text-slate-500">Copy Sheets: {ys.total_annual_photocopy_sheets}</div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg p-3.5 shadow-xs">
                    <div className="text-[11px] text-slate-500 font-semibold">Photo Copies & PVC Cards</div>
                    <div className="text-xl font-bold text-indigo-700 mt-1 tabular-nums">
                      {ys.total_photo_copies} / {ys.total_pvc_cards}
                    </div>
                    <div className="text-[10px] text-slate-500">4×6 Sheets: {ys.total_photo_4x6_sheets}</div>
                  </div>
                  <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3.5 shadow-xs">
                    <div className="text-[11px] text-emerald-800 font-semibold">Annual Revenue</div>
                    <div className="text-xl font-bold text-emerald-900 mt-1 tabular-nums">
                      {formatRupees(ys.total_revenue_paise)}
                    </div>
                    <div className="text-[10px] text-emerald-700">
                      Cash {formatRupees(ys.cash_paise)} • UPI {formatRupees(ys.upi_paise)}
                    </div>
                  </div>
                </div>

                {/* 12-Month Comparison Bar Chart (Brother vs Epson) */}
                <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <h4 className="text-sm font-bold text-[#1E3A8A]">
                      Monthly Comparison — {data.yearly_report.label}
                    </h4>
                    <div className="flex items-center gap-3 text-[11px]">
                      <span className="inline-flex items-center gap-1">
                        <span className="w-3 h-3 rounded-xs bg-[#1E3A8A] inline-block" /> Brother ({formatRupees(ys.brother_revenue_paise)})
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="w-3 h-3 rounded-xs bg-[#FF6B00] inline-block" /> Epson ({formatRupees(ys.epson_revenue_paise)})
                      </span>
                    </div>
                  </div>
                  <div className="w-full overflow-x-auto">
                    <svg viewBox="0 0 760 210" className="w-full min-w-[540px] h-52">
                      <line x1="36" y1="172" x2="748" y2="172" stroke="#CBD5E1" strokeWidth="1" />
                      {data.yearly_report.months.map((m, idx) => {
                        const x = 44 + idx * 58;
                        const bH = Math.round((m.brother_revenue_paise / maxMonthRev) * 145);
                        const eH = Math.round((m.epson_revenue_paise / maxMonthRev) * 145);
                        return (
                          <g key={m.ym}>
                            <title>
                              {`${m.label}: Total ${formatRupees(m.revenue_paise)} | Brother ${formatRupees(m.brother_revenue_paise)} (${m.brother_pages} pgs) | Epson ${formatRupees(m.epson_revenue_paise)} (${m.pvc_cards} PVC, ${m.photo_4x6_sheets} 4x6)`}
                            </title>
                            <rect x={x} y={172 - bH} width="18" height={Math.max(bH, 2)} fill={bH > 0 ? '#1E3A8A' : '#E2E8F0'} rx="2" />
                            <rect x={x + 20} y={172 - eH} width="18" height={Math.max(eH, 2)} fill={eH > 0 ? '#FF6B00' : '#E2E8F0'} rx="2" />
                            <text x={x + 19} y="190" textAnchor="middle" fontSize="9.5" fill="#475569" fontWeight="600">
                              {m.label}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                </div>

                {/* 12-Month Comparison Table */}
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 text-slate-600 uppercase text-[11px] border-b border-slate-200">
                        <tr>
                          <th className="px-3 py-2.5">Month</th>
                          <th className="px-3 py-2.5 text-right">A4 Pages/Sht</th>
                          <th className="px-3 py-2.5 text-right">Copy Pgs/Sht</th>
                          <th className="px-3 py-2.5 text-right">Photos</th>
                          <th className="px-3 py-2.5 text-right">PVC</th>
                          <th className="px-3 py-2.5 text-right">Brother Rev</th>
                          <th className="px-3 py-2.5 text-right">Epson Rev</th>
                          <th className="px-3 py-2.5 text-right">Cash</th>
                          <th className="px-3 py-2.5 text-right">UPI</th>
                          <th className="px-3 py-2.5 text-right">Total Revenue</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {data.yearly_report.months.map((m) => (
                          <tr key={m.ym} className="hover:bg-slate-50">
                            <td className="px-3 py-2 font-semibold text-slate-900">{m.label}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{m.a4_pages} / {m.a4_sheets}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{m.photocopy_pages} / {m.photocopy_sheets}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{m.passport_photos + m.other_photos}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{m.pvc_cards}</td>
                            <td className="px-3 py-2 text-right tabular-nums text-[#1E3A8A]">{formatRupees(m.brother_revenue_paise)}</td>
                            <td className="px-3 py-2 text-right tabular-nums text-[#FF6B00]">{formatRupees(m.epson_revenue_paise)}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{formatRupees(m.cash_paise)}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{formatRupees(m.upi_paise)}</td>
                            <td className="px-3 py-2 text-right tabular-nums font-bold">{formatRupees(m.revenue_paise)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            );
          })()}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 5: ALL TRANSACTIONS LEDGER (11 Required Fields + Correction)  */}
      {/* ================================================================= */}
      {subTab === 'LEDGER' && data && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#1E3A8A]">
              Complete Accounting Ledger ({data.transactions.length} immutable records)
            </h3>
            <span className="text-[11px] text-slate-500">
              Historical rows are never auto-deleted • Corrections require audit reason
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2.5">Date / Time</th>
                  <th className="px-3 py-2.5">Order / Job ID</th>
                  <th className="px-3 py-2.5">Service Type</th>
                  <th className="px-3 py-2.5">Printer</th>
                  <th className="px-2.5 py-2.5 text-right">Copies</th>
                  <th className="px-2.5 py-2.5 text-right">Pgs/Copy</th>
                  <th className="px-2.5 py-2.5 text-right">Total Pgs</th>
                  <th className="px-2.5 py-2.5 text-right">Sheets</th>
                  <th className="px-2.5 py-2.5">Paper</th>
                  <th className="px-2.5 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Amount / Pay</th>
                  <th className="px-2.5 py-2.5 text-center">Audit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.transactions.length === 0 ? (
                  <tr>
                    <td colSpan={12} className="px-4 py-8 text-center text-slate-400">
                      No transactions match the active filters.
                    </td>
                  </tr>
                ) : (
                  data.transactions.slice(0, 300).map((tx) => {
                    const isExternal = tx.origin_channel === 'EXTERNAL_APP';
                    const matchedExtJob = isExternal && tx.external_job_id
                      ? universal?.monitored_jobs.find((j) => j.id === tx.external_job_id) || null
                      : null;
                    return (
                    <tr key={`${tx.origin_channel || 'INT'}-${tx.id}`} className="hover:bg-slate-50/80">
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="font-semibold text-slate-900">{tx.entry_date}</div>
                        <div className="text-[10px] text-slate-400">{tx.created_at.slice(11, 16)} UTC</div>
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-semibold text-slate-800 text-[11px]">
                            {tx.source_ref_id || tx.entry_code}
                          </span>
                          <span
                            className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${
                              isExternal ? 'bg-orange-50 text-[#FF6B00]' : 'bg-blue-50 text-[#1E3A8A]'
                            }`}
                          >
                            {isExternal ? 'EXTERNAL' : 'AVIRAJ'}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-500 truncate max-w-[180px]" title={tx.notes || ''}>
                          {tx.source_app ? `${tx.source_app} • ` : ''}{tx.notes || tx.entry_code}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <span className={`inline-block px-1.5 py-0.5 rounded border text-[10px] font-semibold ${SERVICE_META[tx.service_type].badgeClass}`}>
                          {SERVICE_META[tx.service_type].en}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-[11px] text-slate-700 max-w-[140px] truncate" title={tx.printer_name}>
                        {tx.printer_name}
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums">{tx.copies}</td>
                      <td className="px-2.5 py-2 text-right tabular-nums">{tx.pages_per_copy}</td>
                      <td className="px-2.5 py-2 text-right tabular-nums font-semibold">{tx.total_printed_pages}</td>
                      <td className="px-2.5 py-2 text-right tabular-nums font-semibold text-[#1E3A8A]">
                        {tx.actual_sheets_used}
                      </td>
                      <td className="px-2.5 py-2 text-[11px] whitespace-nowrap">
                        {tx.paper_size}
                        {tx.duplex_mode === 'DUPLEX' && (
                          <span className="ml-1 text-[9px] font-bold text-[#FF6B00]">2-SIDE</span>
                        )}
                      </td>
                      <td className="px-2.5 py-2">
                        <div
                          className={`text-[10px] font-bold ${
                            tx.print_status === 'FAILED'
                              ? 'text-red-600'
                              : tx.print_status === 'CANCELLED'
                                ? 'text-slate-600'
                                : tx.print_status === 'COMPLETED'
                                  ? 'text-emerald-700'
                                  : tx.print_status === 'SPOOLER_DELIVERED'
                                    ? 'text-blue-700'
                                    : 'text-amber-700'
                          }`}
                        >
                          {tx.print_status}
                        </div>
                        <div className="text-[9px] text-slate-500">
                          {tx.physical_confirmed
                            ? 'Physically Confirmed'
                            : tx.source_type === 'PVC_STUDIO' || tx.print_status === 'SPOOLER_DELIVERED'
                              ? 'Pending Physical Confirm'
                              : tx.verification_level}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        <div className="font-bold text-slate-900 tabular-nums">{formatRupees(tx.amount_paise)}</div>
                        <div className="text-[10px] font-semibold text-slate-500">
                          {tx.payment_mode === 'UPI_QR' ? 'UPI QR' : tx.payment_mode}
                        </div>
                        {tx.payment_verification_status && (
                          <div
                            className={`text-[9px] font-bold mt-0.5 inline-block px-1.5 py-0.5 rounded border ${
                              tx.payment_verification_status === 'CASH_CONFIRMED' ||
                              tx.payment_verification_status === 'UPI_VERIFIED'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : tx.payment_verification_status === 'UNPAID'
                                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                                  : tx.payment_verification_status === 'LEGACY_REVIEW'
                                    ? 'bg-purple-50 text-purple-700 border-purple-200'
                                    : tx.payment_verification_status === 'INTERNAL_TEST'
                                      ? 'bg-slate-100 text-slate-600 border-slate-200'
                                      : 'bg-amber-50 text-amber-800 border-amber-200'
                            }`}
                          >
                            {tx.payment_verification_status}
                          </div>
                        )}
                      </td>
                      <td className="px-2.5 py-2 text-center whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {tx.payment_verification_status !== 'CASH_CONFIRMED' &&
                            tx.payment_verification_status !== 'UPI_VERIFIED' &&
                            tx.payment_mode !== 'INTERNAL_TEST' && (
                              <button
                                type="button"
                                onClick={() => openVerifyPaymentModal(tx)}
                                title="Verify Cash received or UPI bank credit"
                                className="p-1.5 rounded hover:bg-emerald-50 text-emerald-700 cursor-pointer"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          <button
                            type="button"
                            onClick={() => {
                              if (isExternal && matchedExtJob) {
                                openExternalJobModal(matchedExtJob);
                              } else if (!isExternal) {
                                openCorrectionModal(tx);
                              }
                            }}
                            title={isExternal ? 'Update external job payment/category' : 'Audit-logged correction'}
                            className="p-1.5 rounded hover:bg-blue-50 text-[#1E3A8A] cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 6: PRICING & SERVICE RATES (NEVER ALTERS HISTORICAL RECORDS)  */}
      {/* ================================================================= */}
      {subTab === 'RATES' && (
        <form onSubmit={handleSaveRates} className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-4 max-w-3xl">
          <div className="border-b border-slate-100 pb-3">
            <h3 className="text-base font-bold text-[#1E3A8A]">
              Service Rate Card / प्रिंटिंग व फोटोकॉपी दरें
            </h3>
            <p className="text-xs text-slate-600 mt-1">
              Set separate rates for all 7 counter services. Updating these rates applies only to future jobs and{' '}
              <strong className="text-slate-900">NEVER changes historical transactions</strong>.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {[
              { key: 'a4_bw_rupees', label: 'A4 Black & White Printing (₹ / page)', hi: 'A4 ब्लैक एंड व्हाइट प्रिंट' },
              { key: 'a4_color_rupees', label: 'A4 Colour Printing (₹ / page)', hi: 'A4 कलर प्रिंट' },
              { key: 'photocopy_single_rupees', label: 'Photocopy – Single Side (₹ / page)', hi: 'फोटोकॉपी सिंगल साइड' },
              { key: 'photocopy_double_rupees', label: 'Photocopy – Double Side (₹ / page)', hi: 'फोटोकॉपी डबल साइड' },
              { key: 'passport_sheet_rupees', label: 'Passport Photo 4×6 Sheet (₹ / sheet)', hi: 'पासपोर्ट फोटो 4×6 शीट' },
              { key: 'pvc_card_rupees', label: 'PVC ID Card Printing (₹ / card)', hi: 'PVC आईडी कार्ड प्रिंट' },
              { key: 'other_photo_rupees', label: 'Other Photo Printing (₹ / photo)', hi: 'अन्य फोटो प्रिंट' },
            ].map((item) => (
              <div key={item.key}>
                <label className="block text-xs font-semibold text-slate-700">{item.label}</label>
                <div className="text-[11px] text-slate-400 mb-1">{item.hi}</div>
                <div className="relative">
                  <span className="absolute left-3 top-2 text-sm text-slate-500 font-semibold">₹</span>
                  <input
                    type="number"
                    min={0}
                    max={2000}
                    step="0.5"
                    value={rateForm[item.key as keyof typeof rateForm]}
                    onChange={(e) => setRateForm((prev) => ({ ...prev, [item.key]: e.target.value }))}
                    className="w-full border border-slate-300 rounded-lg pl-7 pr-3 py-2 text-sm font-semibold tabular-nums"
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="pt-2 flex items-center justify-between gap-3">
            <span className="text-xs text-slate-500">
              Last updated by {data?.rates.updated_by_admin || 'SYSTEM'} ({data?.rates.updated_at?.slice(0, 16) || '—'})
            </span>
            <button
              type="submit"
              className="bg-[#1E3A8A] hover:bg-[#162d6d] text-white text-sm font-bold px-5 py-2.5 rounded-lg inline-flex items-center gap-2 cursor-pointer"
            >
              <Save className="w-4 h-4" /> Save All Rates / दरें सेव करें
            </button>
          </div>
        </form>
      )}

      {/* ================================================================= */}
      {/* MODAL: WALK-IN OTHER PHOTO / COLOUR MANUAL ENTRY                  */}
      {/* ================================================================= */}
      {showManualModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveManualService}
            className="bg-white rounded-xl max-w-md w-full p-5 shadow-xl space-y-3 border border-slate-200"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <h4 className="font-bold text-[#1E3A8A]">Walk-in Photo / Counter Entry</h4>
              <button type="button" onClick={() => setShowManualModal(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Service Category</label>
                <select
                  value={manService}
                  onChange={(e) => {
                    const st = e.target.value as AccountingServiceType;
                    setManService(st);
                    if (st === 'PVC_CARD' || st === 'PASSPORT_PHOTO' || st === 'OTHER_PHOTO') {
                      setManPrinter('EPSON_L8050');
                      setManColor('COLOR');
                      setManPaperSize(st === 'PVC_CARD' ? 'CR80 86x54mm' : '4x6');
                    } else {
                      setManPrinter('BROTHER_A4');
                      setManPaperSize('A4');
                    }
                  }}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs bg-white"
                >
                  <option value="OTHER_PHOTO">Other Photo Printing</option>
                  <option value="CUSTOMER_DOC_PRINT">Customer Document Print (Walk-in / Colour)</option>
                  <option value="PASSPORT_PHOTO">Passport Photo Sheet (Walk-in)</option>
                  <option value="PVC_CARD">PVC ID Card (Walk-in)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Printer</label>
                <select
                  value={manPrinter}
                  onChange={(e) => setManPrinter(e.target.value as 'BROTHER_A4' | 'EPSON_L8050')}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs bg-white"
                >
                  <option value="EPSON_L8050">Epson L8050</option>
                  <option value="BROTHER_A4">Brother DCP-B7640DWB</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Paper Size</label>
                <input
                  type="text"
                  value={manPaperSize}
                  onChange={(e) => setManPaperSize(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Pages / Copy</label>
                <input
                  type="number"
                  min={1}
                  value={manPages}
                  onChange={(e) => setManPages(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Copies / Qty</label>
                <input
                  type="number"
                  min={1}
                  value={manCopies}
                  onChange={(e) => setManCopies(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Rate (₹)</label>
                <input
                  type="number"
                  min={0}
                  step="0.5"
                  value={manRate}
                  onChange={(e) => setManRate(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Payment Mode</label>
                <select
                  value={manPayment}
                  onChange={(e) => {
                    const next = e.target.value as 'CASH' | 'UPI_QR' | 'UNPAID';
                    setManPayment(next);
                    setManCashConfirmed(false);
                    setManUpiVerified(false);
                  }}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs bg-white"
                >
                  <option value="CASH">Cash / नकद</option>
                  <option value="UPI_QR">UPI QR</option>
                  <option value="UNPAID">Unpaid / बकाया</option>
                </select>
              </div>
              {manPayment === 'CASH' && (
                <label className="col-span-2 flex items-start gap-2 text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg p-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={manCashConfirmed}
                    onChange={(e) => setManCashConfirmed(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>Cash received confirmed (adds to Verified Cash Collection)</span>
                </label>
              )}
              {manPayment === 'UPI_QR' && (
                <label className="col-span-2 flex items-start gap-2 text-xs text-blue-900 bg-blue-50 border border-blue-200 rounded-lg p-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={manUpiVerified}
                    onChange={(e) => setManUpiVerified(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>UPI bank credit verified (screenshot alone does not verify payment)</span>
                </label>
              )}
              <div className="col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Notes</label>
                <input
                  type="text"
                  value={manNotes}
                  onChange={(e) => setManNotes(e.target.value)}
                  placeholder="e.g. 5x7 Family Photo Glossy"
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowManualModal(false)} className="px-3 py-2 text-xs font-semibold text-slate-600 cursor-pointer">
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#FF6B00] text-white text-xs font-bold cursor-pointer">
                Save Entry
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL: RECORD MACHINE ODOMETER READING (OPENING / CLOSING)        */}
      {/* ================================================================= */}
      {showCounterModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveHardwareCounter}
            className="bg-white rounded-xl max-w-md w-full p-5 shadow-xl space-y-3 border border-slate-200"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <h4 className="font-bold text-[#1E3A8A]">Record Physical Printer Odometer</h4>
              <button type="button" onClick={() => setShowCounterModal(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Record the exact page counter shown on the printer LCD / status sheet (morning opening & evening closing) when USB-only mode does not provide SNMP counters.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Printer</label>
                <select
                  value={cntRole}
                  onChange={(e) => setCntRole(e.target.value as 'BROTHER_A4' | 'EPSON_L8050')}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs bg-white"
                >
                  <option value="BROTHER_A4">Brother DCP-B7640DWB</option>
                  <option value="EPSON_L8050">Epson L8050</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Date</label>
                <input
                  type="date"
                  value={cntDate}
                  onChange={(e) => setCntDate(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Total Page Counter *</label>
                <input
                  type="number"
                  min={0}
                  required
                  value={cntTotal}
                  onChange={(e) => setCntTotal(e.target.value)}
                  placeholder="e.g. 14250"
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-semibold"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Copy Counter (Optional)</label>
                <input
                  type="number"
                  min={0}
                  value={cntCopy}
                  onChange={(e) => setCntCopy(e.target.value)}
                  placeholder="e.g. 3820"
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Remark</label>
                <input
                  type="text"
                  value={cntNote}
                  onChange={(e) => setCntNote(e.target.value)}
                  placeholder="e.g. Morning opening reading / Evening closing"
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowCounterModal(false)} className="px-3 py-2 text-xs font-semibold text-slate-600 cursor-pointer">
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#1E3A8A] text-white text-xs font-bold cursor-pointer">
                Save Odometer Reading
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL: AUDIT-LOGGED MANUAL CORRECTION                             */}
      {/* ================================================================= */}
      {correctingEntry && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveCorrection}
            className="bg-white rounded-xl max-w-md w-full p-5 shadow-xl space-y-3 border border-slate-200"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <h4 className="font-bold text-[#1E3A8A]">Audit-Logged Correction — {correctingEntry.entry_code}</h4>
              <button type="button" onClick={() => setCorrectingEntry(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Before/after values and your Admin ID are permanently recorded in the audit log. Historical records are never deleted.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Amount (₹)</label>
                <input
                  type="number"
                  min={0}
                  step="0.5"
                  value={corrAmount}
                  onChange={(e) => setCorrAmount(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-semibold"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Payment Mode</label>
                <select
                  value={corrPayment}
                  onChange={(e) => {
                    setCorrPayment(e.target.value as 'CASH' | 'UPI_QR' | 'UNPAID');
                    setCorrCashConfirmed(false);
                    setCorrUpiVerified(false);
                  }}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs bg-white"
                >
                  <option value="CASH">Cash / नकद</option>
                  <option value="UPI_QR">UPI QR</option>
                  <option value="UNPAID">Unpaid</option>
                </select>
              </div>
              {corrPayment === 'CASH' && (
                <label className="col-span-2 flex items-start gap-2 text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg p-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={corrCashConfirmed}
                    onChange={(e) => setCorrCashConfirmed(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>Cash received confirmed (Verified Cash Collection)</span>
                </label>
              )}
              {corrPayment === 'UPI_QR' && (
                <label className="col-span-2 flex items-start gap-2 text-xs text-blue-900 bg-blue-50 border border-blue-200 rounded-lg p-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={corrUpiVerified}
                    onChange={(e) => setCorrUpiVerified(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>UPI bank credit verified (Verified UPI Collection)</span>
                </label>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Copies</label>
                <input
                  type="number"
                  min={1}
                  value={corrCopies}
                  onChange={(e) => setCorrCopies(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Pages / Copy</label>
                <input
                  type="number"
                  min={1}
                  value={corrPages}
                  onChange={(e) => setCorrPages(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Correction Reason (Mandatory) *</label>
                <input
                  type="text"
                  required
                  value={corrReason}
                  onChange={(e) => setCorrReason(e.target.value)}
                  placeholder="e.g. Customer paid via UPI instead of Cash"
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setCorrectingEntry(null)} className="px-3 py-2 text-xs font-semibold text-slate-600 cursor-pointer">
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#1E3A8A] text-white text-xs font-bold cursor-pointer">
                Save Audited Correction
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL: UPDATE MONITORED EXTERNAL WINDOWS PRINT JOB                */}
      {/* ================================================================= */}
      {editingExternalJob && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveExternalJob}
            className="bg-white rounded-xl max-w-md w-full p-5 shadow-xl space-y-3 border border-slate-200"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <h4 className="font-bold text-[#1E3A8A]">
                Update External Print Job — {editingExternalJob.monitor_code}
              </h4>
              <button type="button" onClick={() => setEditingExternalJob(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs space-y-1">
              <div><strong>Application:</strong> {editingExternalJob.source_app}</div>
              <div className="truncate"><strong>Title:</strong> {editingExternalJob.document_title_sanitized || '(Unavailable)'}</div>
              <div>
                <strong>Printer:</strong> {editingExternalJob.printer_name} • {editingExternalJob.pages_per_copy}p × {editingExternalJob.copies}c ({editingExternalJob.actual_sheets_used} sheets)
              </div>
              <div>
                <strong>Estimated Rate:</strong> {formatRupees(editingExternalJob.estimated_amount_paise)}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Payment Mode</label>
                <select
                  value={extPayment}
                  onChange={(e) => {
                    setExtPayment(e.target.value as 'CASH' | 'UPI_QR' | 'UNPAID' | 'INTERNAL_TEST');
                    setExtCashConfirmed(false);
                    setExtUpiVerified(false);
                  }}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs bg-white"
                >
                  <option value="CASH">Cash / नकद</option>
                  <option value="UPI_QR">UPI QR</option>
                  <option value="UNPAID">Unpaid / बकाया</option>
                  <option value="INTERNAL_TEST">Internal / Office Test (₹0)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Collected Amount (₹)</label>
                <input
                  type="number"
                  min={0}
                  step="0.5"
                  disabled={extPayment === 'UNPAID' || extPayment === 'INTERNAL_TEST'}
                  value={extPayment === 'UNPAID' || extPayment === 'INTERNAL_TEST' ? '0' : extAmount}
                  onChange={(e) => setExtAmount(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-semibold disabled:bg-slate-100"
                />
              </div>
              {extPayment === 'CASH' && (
                <label className="col-span-2 flex items-start gap-2 text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg p-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={extCashConfirmed}
                    onChange={(e) => setExtCashConfirmed(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>Cash received confirmed (adds to Verified Cash Collection)</span>
                </label>
              )}
              {extPayment === 'UPI_QR' && (
                <label className="col-span-2 flex items-start gap-2 text-xs text-blue-900 bg-blue-50 border border-blue-200 rounded-lg p-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={extUpiVerified}
                    onChange={(e) => setExtUpiVerified(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>UPI bank credit verified (screenshot alone does not verify payment)</span>
                </label>
              )}
              <div className="col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Print Accounting Category</label>
                <select
                  value={extCategory}
                  onChange={(e) => setExtCategory(e.target.value as UniversalPrintCategory)}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs bg-white"
                >
                  {UNIVERSAL_CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.en} / {opt.hi}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Notes (Optional)</label>
                <input
                  type="text"
                  value={extNotes}
                  onChange={(e) => setExtNotes(e.target.value)}
                  placeholder="e.g. Customer paid cash at desk"
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditingExternalJob(null)} className="px-3 py-2 text-xs font-semibold text-slate-600 cursor-pointer">
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#FF6B00] text-white text-xs font-bold cursor-pointer">
                Save Update
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL: EXPLICIT PAYMENT VERIFICATION (CASH / UPI CREDIT)          */}
      {/* ================================================================= */}
      {verifyingEntry && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleVerifyPayment}
            className="bg-white rounded-xl max-w-md w-full p-5 shadow-xl space-y-3 border border-slate-200"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <h4 className="font-bold text-[#1E3A8A]">
                Verify Payment — {verifyingEntry.entry_code}
              </h4>
              <button type="button" onClick={() => setVerifyingEntry(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs space-y-1">
              <div><strong>Amount:</strong> {formatRupees(verifyingEntry.amount_paise)}</div>
              <div><strong>Current Status:</strong> {verifyingEntry.payment_verification_status || 'LEGACY_REVIEW'}</div>
              <div><strong>Print Status:</strong> {verifyingEntry.print_status}</div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Payment Mode</label>
              <select
                value={verPayment}
                onChange={(e) => {
                  setVerPayment(e.target.value as 'CASH' | 'UPI_QR' | 'UNPAID' | 'INTERNAL_TEST');
                  setVerCashConfirmed(false);
                  setVerUpiVerified(false);
                }}
                className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs bg-white"
              >
                <option value="CASH">Cash / नकद</option>
                <option value="UPI_QR">UPI QR</option>
                <option value="UNPAID">Unpaid / बकाया</option>
                <option value="INTERNAL_TEST">Internal Test (₹0)</option>
              </select>
            </div>
            {verPayment === 'CASH' && (
              <label className="flex items-start gap-2 text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={verCashConfirmed}
                  onChange={(e) => setVerCashConfirmed(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  <strong>I confirm cash has been physically received</strong> at the counter.
                </span>
              </label>
            )}
            {verPayment === 'UPI_QR' && (
              <label className="flex items-start gap-2 text-xs text-blue-900 bg-blue-50 border border-blue-200 rounded-lg p-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={verUpiVerified}
                  onChange={(e) => setVerUpiVerified(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  <strong>I confirm actual UPI / bank credit received</strong> (not screenshot alone).
                </span>
              </label>
            )}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">UTR / Reference Note (Optional)</label>
              <input
                type="text"
                value={verRefNote}
                onChange={(e) => setVerRefNote(e.target.value)}
                placeholder="e.g. UTR 432198765432 or Cash drawer confirmed"
                className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setVerifyingEntry(null)} className="px-3 py-2 text-xs font-semibold text-slate-600 cursor-pointer">
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer">
                Save Verification
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
