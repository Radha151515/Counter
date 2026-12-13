import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  Eye,
  FileImage,
  FileText,
  FolderLock,
  HardDrive,
  History,
  Loader2,
  Printer,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AccountingServiceType,
  AdminDashboardData,
  ImportantDocumentCategory,
  LibraryCategoryOption,
  LibraryDocumentDetailResponse,
  LibraryDocumentListItem,
  LibraryOverviewResponse,
} from '../types';
import { apiRequest } from '../lib/api';

interface ImportantDocumentLibraryProps {
  token: string;
  dashboard: AdminDashboardData | null;
  onAuthExpired: () => void;
  onRefreshDashboard: () => void;
}

type PrintPresetId =
  | 'BROTHER_A4'
  | 'BROTHER_LETTER'
  | 'BROTHER_LEGAL'
  | 'EPSON_PVC_CR80'
  | 'EPSON_PASSPORT_4X6'
  | 'EPSON_OTHER_PHOTO_4X6';

const FALLBACK_CATEGORIES: LibraryCategoryOption[] = [
  { id: 'AADHAAR', en: 'Aadhaar', hi: 'आधार कार्ड' },
  { id: 'PAN', en: 'PAN', hi: 'पैन कार्ड' },
  { id: 'JAN_AADHAAR', en: 'Jan Aadhaar', hi: 'जन आधार' },
  { id: 'GOVT_CERTIFICATES', en: 'Government Certificates', hi: 'सरकारी प्रमाण पत्र' },
  { id: 'GST_UDYAM_FSSAI', en: 'GST / Udyam / FSSAI', hi: 'GST / उद्यम / FSSAI' },
  { id: 'BANKING', en: 'Banking', hi: 'बैंकिंग दस्तावेज़' },
  { id: 'APPLICATIONS_FORMS', en: 'Applications & Forms', hi: 'आवेदन व फॉर्म' },
  { id: 'PERSONAL', en: 'Personal', hi: 'व्यक्तिगत दस्तावेज़' },
  { id: 'OTHER', en: 'Other', hi: 'अन्य' },
];

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function categoryBadgeClass(cat: ImportantDocumentCategory): string {
  switch (cat) {
    case 'AADHAAR':
      return 'bg-orange-50 text-orange-800 border-orange-200';
    case 'PAN':
      return 'bg-blue-50 text-blue-800 border-blue-200';
    case 'JAN_AADHAAR':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'GOVT_CERTIFICATES':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'GST_UDYAM_FSSAI':
      return 'bg-indigo-50 text-indigo-800 border-indigo-200';
    case 'BANKING':
      return 'bg-cyan-50 text-cyan-800 border-cyan-200';
    case 'APPLICATIONS_FORMS':
      return 'bg-purple-50 text-purple-800 border-purple-200';
    case 'PERSONAL':
      return 'bg-rose-50 text-rose-800 border-rose-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

export const ImportantDocumentLibrary: React.FC<ImportantDocumentLibraryProps> = ({
  token,
  dashboard,
  onAuthExpired,
  onRefreshDashboard,
}) => {
  const [data, setData] = useState<LibraryOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  // Filters
  const [searchQ, setSearchQ] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [showAuditLogs, setShowAuditLogs] = useState(false);

  // Upload Modal
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const [uploadDocName, setUploadDocName] = useState('');
  const [uploadCategory, setUploadCategory] = useState<ImportantDocumentCategory>('AADHAAR');
  const [uploadCustomerName, setUploadCustomerName] = useState('');
  const [uploadRefNumber, setUploadRefNumber] = useState('');
  const [uploadDesc, setUploadDesc] = useState('');
  const [uploadBusy, setUploadBusy] = useState(false);

  // Preview & Print Modal
  const [printTarget, setPrintTarget] = useState<LibraryDocumentListItem | null>(null);
  const [printDetail, setPrintDetail] = useState<LibraryDocumentDetailResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewAsset, setPreviewAsset] = useState<{
    url: string;
    mime: string;
    filename: string;
    page_count: number;
    version_number: number;
  } | null>(null);
  const [selectedVersionId, setSelectedVersionId] = useState<number | ''>('');
  const [printPreset, setPrintPreset] = useState<PrintPresetId>('BROTHER_A4');
  const [selectedPrinter, setSelectedPrinter] = useState('');
  const [copies, setCopies] = useState(1);
  const [pagesSpec, setPagesSpec] = useState('ALL');
  const [orientation, setOrientation] = useState<'PORTRAIT' | 'LANDSCAPE'>('PORTRAIT');
  const [printMode, setPrintMode] = useState<'SIMPLEX' | 'DUPLEX'>('SIMPLEX');
  const [colorMode, setColorMode] = useState<'MONOCHROME' | 'COLOR'>('MONOCHROME');
  const [pvcSide, setPvcSide] = useState<'FRONT' | 'BACK'>('FRONT');
  const [paymentMode, setPaymentMode] = useState<'CASH' | 'UPI_QR' | 'UNPAID'>('CASH');
  const [printBusy, setPrintBusy] = useState(false);

  // Versions & Replace Modal
  const [versionsTarget, setVersionsTarget] = useState<LibraryDocumentListItem | null>(null);
  const [versionsDetail, setVersionsDetail] = useState<LibraryDocumentDetailResponse | null>(null);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [replaceFile, setReplaceFile] = useState<File | null>(null);
  const [replaceNote, setReplaceNote] = useState('');
  const [replaceBusy, setReplaceBusy] = useState(false);

  // Edit Metadata Modal
  const [editTarget, setEditTarget] = useState<LibraryDocumentListItem | null>(null);
  const [editName, setEditName] = useState('');
  const [editCategory, setEditCategory] = useState<ImportantDocumentCategory>('OTHER');
  const [editCustomerName, setEditCustomerName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editRefNumber, setEditRefNumber] = useState('');
  const [editClearRef, setEditClearRef] = useState(false);
  const [editBusy, setEditBusy] = useState(false);

  // Explicit Permanent Delete Modal
  const [deleteTarget, setDeleteTarget] = useState<LibraryDocumentListItem | null>(null);
  const [deleteCodeInput, setDeleteCodeInput] = useState('');
  const [deleteConfirmChecked, setDeleteConfirmChecked] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  // Settings & Backup/Restore Modal
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [retentionDays, setRetentionDays] = useState(0);
  const [backupReminderDays, setBackupReminderDays] = useState(30);
  const [maxFileSizeMb, setMaxFileSizeMb] = useState(25);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [backupDownloading, setBackupDownloading] = useState(false);
  const [restoreZipFile, setRestoreZipFile] = useState<File | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);

  const categories = data?.categories || FALLBACK_CATEGORIES;
  const categoryMap = useMemo(() => {
    const m = new Map<string, LibraryCategoryOption>();
    for (const c of categories) m.set(c.id, c);
    return m;
  }, [categories]);

  const brotherDefaultPrinter = dashboard?.settings.selected_printer_name || 'Brother DCP-B7640DWB';
  const epsonDefaultPrinter = dashboard?.settings.pvc_printer_name || 'EPSON L8050 Series';

  const printerOptions = useMemo(() => {
    const set = new Set<string>([brotherDefaultPrinter, epsonDefaultPrinter]);
    for (const p of dashboard?.agent.installed_printers || []) {
      if (p.trim()) set.add(p.trim());
    }
    return Array.from(set);
  }, [brotherDefaultPrinter, epsonDefaultPrinter, dashboard?.agent.installed_printers]);

  const loadLibrary = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const params = new URLSearchParams();
      if (searchQ.trim()) params.set('q', searchQ.trim());
      if (categoryFilter && categoryFilter !== 'ALL') params.set('category', categoryFilter);
      if (dateFrom) params.set('date_from', dateFrom);
      if (dateTo) params.set('date_to', dateTo);

      const res = await apiRequest<LibraryOverviewResponse>(
        `/api/admin/library/documents?${params.toString()}`,
        {},
        { adminToken: token },
      );
      setData(res);
      setRetentionDays(res.stats.settings.retention_policy_days);
      setBackupReminderDays(res.stats.settings.auto_backup_reminder_days);
      setMaxFileSizeMb(res.stats.settings.max_file_size_mb);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load Document Library';
      if (msg.includes('ADMIN_AUTH') || msg.includes('ADMIN_SESSION') || msg.includes('ADMIN_ROLE')) {
        onAuthExpired();
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setLoading(false);
    }
  }, [token, searchQ, categoryFilter, dateFrom, dateTo, onAuthExpired]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadLibrary();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadLibrary]);

  const fetchPreviewAsset = useCallback(
    async (docId: number, versionId?: number) => {
      setPreviewLoading(true);
      try {
        const qs = versionId ? `?version_id=${versionId}&mode=view` : '?mode=view';
        const res = await apiRequest<{
          url: string;
          mime: string;
          filename: string;
          page_count: number;
          version_number: number;
        }>(`/api/admin/library/documents/${docId}/asset-token${qs}`, {}, { adminToken: token });
        setPreviewAsset(res);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load secure document preview');
        setPreviewAsset(null);
      } finally {
        setPreviewLoading(false);
      }
    },
    [token],
  );

  const handleDownloadVersion = async (docId: number, versionId?: number) => {
    setErrorMsg('');
    try {
      const qs = versionId ? `?version_id=${versionId}&mode=download` : '?mode=download';
      const res = await apiRequest<{ url: string; filename: string }>(
        `/api/admin/library/documents/${docId}/asset-token${qs}`,
        {},
        { adminToken: token },
      );
      const a = document.createElement('a');
      a.href = res.url;
      a.download = res.filename || 'document';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Secure download failed');
    }
  };

  const openPrintModal = async (doc: LibraryDocumentListItem, initialVersionId?: number) => {
    setErrorMsg('');
    setSuccessMsg('');
    setPrintTarget(doc);
    setPrintDetail(null);
    setPreviewAsset(null);
    setCopies(1);
    setPagesSpec('ALL');
    setPaymentMode('CASH');
    setPrintMode('SIMPLEX');
    setColorMode('MONOCHROME');
    setPvcSide('FRONT');

    // Sensible default preset by category
    if (doc.category === 'AADHAAR' || doc.category === 'PAN' || doc.category === 'JAN_AADHAAR') {
      setPrintPreset('BROTHER_A4');
      setSelectedPrinter(brotherDefaultPrinter);
      setOrientation('PORTRAIT');
    } else {
      setPrintPreset('BROTHER_A4');
      setSelectedPrinter(brotherDefaultPrinter);
      setOrientation('PORTRAIT');
    }

    try {
      const detail = await apiRequest<LibraryDocumentDetailResponse>(
        `/api/admin/library/documents/${doc.id}`,
        {},
        { adminToken: token },
      );
      setPrintDetail(detail);
      const targetVerId = initialVersionId || detail.document.current_version_id || detail.versions[0]?.id || '';
      setSelectedVersionId(targetVerId);
      if (typeof targetVerId === 'number') {
        await fetchPreviewAsset(doc.id, targetVerId);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load document details');
    }
  };

  const applyPrintPreset = (preset: PrintPresetId) => {
    setPrintPreset(preset);
    if (preset === 'BROTHER_A4' || preset === 'BROTHER_LETTER' || preset === 'BROTHER_LEGAL') {
      setSelectedPrinter(brotherDefaultPrinter);
      setOrientation('PORTRAIT');
      setColorMode('MONOCHROME');
    } else if (preset === 'EPSON_PVC_CR80') {
      setSelectedPrinter(epsonDefaultPrinter);
      setOrientation('LANDSCAPE');
      setColorMode('COLOR');
      setPrintMode('SIMPLEX');
      setCopies(1);
    } else {
      setSelectedPrinter(epsonDefaultPrinter);
      setOrientation('PORTRAIT');
      setColorMode('COLOR');
      setPrintMode('SIMPLEX');
    }
  };

  const handleDispatchPrint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!printTarget) return;
    setPrintBusy(true);
    setErrorMsg('');
    setSuccessMsg('');

    let paperSize: 'A4' | 'LETTER' | 'LEGAL' | '4x6' | 'CR80_86x54mm' = 'A4';
    let serviceType: AccountingServiceType = 'CUSTOMER_DOC_PRINT';
    if (printPreset === 'BROTHER_LETTER') paperSize = 'LETTER';
    else if (printPreset === 'BROTHER_LEGAL') paperSize = 'LEGAL';
    else if (printPreset === 'EPSON_PVC_CR80') {
      paperSize = 'CR80_86x54mm';
      serviceType = 'PVC_CARD';
    } else if (printPreset === 'EPSON_PASSPORT_4X6') {
      paperSize = '4x6';
      serviceType = 'PASSPORT_PHOTO';
    } else if (printPreset === 'EPSON_OTHER_PHOTO_4X6') {
      paperSize = '4x6';
      serviceType = 'OTHER_PHOTO';
    }

    const idempotencyKey = `lib-${printTarget.id}-${selectedVersionId || 0}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    try {
      const res = await apiRequest<{
        ok: boolean;
        job_code: string;
        assigned_printer: string;
        pages_per_copy: number;
        copies: number;
        actual_sheets_used: number;
        accounting_entry_code: string | null;
      }>(
        `/api/admin/library/documents/${printTarget.id}/print`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            version_id: selectedVersionId || undefined,
            copies,
            pages_spec: pagesSpec.trim() || 'ALL',
            printer_name: selectedPrinter,
            paper_size: paperSize,
            orientation,
            print_mode: printMode,
            color_mode: colorMode,
            service_type: serviceType,
            payment_mode: paymentMode,
            pvc_side: pvcSide,
            idempotency_key: idempotencyKey,
          }),
        },
        { adminToken: token },
      );

      setSuccessMsg(
        `Print queued (${res.job_code}) on ${res.assigned_printer} — ${res.pages_per_copy} page(s) × ${res.copies} copy/copies (${res.actual_sheets_used} sheet(s)). Recorded in Accounting${res.accounting_entry_code ? ` (${res.accounting_entry_code})` : ''}.`,
      );
      await loadLibrary();
      const updatedDetail = await apiRequest<LibraryDocumentDetailResponse>(
        `/api/admin/library/documents/${printTarget.id}`,
        {},
        { adminToken: token },
      );
      setPrintDetail(updatedDetail);
      onRefreshDashboard();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to send document to printer');
    } finally {
      setPrintBusy(false);
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uploadFiles.length === 0) {
      setErrorMsg('Please select at least one PDF, JPG, JPEG, or PNG file.');
      return;
    }
    setUploadBusy(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      const form = new FormData();
      for (const f of uploadFiles) {
        form.append('files', f);
      }
      form.append('document_name', uploadDocName.trim());
      form.append('category', uploadCategory);
      form.append('customer_reference_name', uploadCustomerName.trim());
      form.append('reference_number', uploadRefNumber.trim());
      form.append('description', uploadDesc.trim());

      const res = await apiRequest<{ ok: boolean; count: number }>(
        '/api/admin/library/documents',
        { method: 'POST', body: form },
        { adminToken: token },
      );

      setSuccessMsg(`Saved ${res.count} document(s) permanently to private storage.`);
      setUploadOpen(false);
      setUploadFiles([]);
      setUploadDocName('');
      setUploadCustomerName('');
      setUploadRefNumber('');
      setUploadDesc('');
      await loadLibrary();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Document upload failed');
    } finally {
      setUploadBusy(false);
    }
  };

  const openVersionsModal = async (doc: LibraryDocumentListItem) => {
    setVersionsTarget(doc);
    setVersionsDetail(null);
    setReplaceFile(null);
    setReplaceNote('');
    setVersionsLoading(true);
    setErrorMsg('');
    try {
      const detail = await apiRequest<LibraryDocumentDetailResponse>(
        `/api/admin/library/documents/${doc.id}`,
        {},
        { adminToken: token },
      );
      setVersionsDetail(detail);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load version history');
    } finally {
      setVersionsLoading(false);
    }
  };

  const handleUploadReplacement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!versionsTarget || !replaceFile) return;
    setReplaceBusy(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const form = new FormData();
      form.append('file', replaceFile);
      form.append('change_note', replaceNote.trim() || 'Updated document version');

      const res = await apiRequest<{ ok: boolean; current_version_number: number }>(
        `/api/admin/library/documents/${versionsTarget.id}/versions`,
        { method: 'POST', body: form },
        { adminToken: token },
      );

      setSuccessMsg(
        `Saved version v${res.current_version_number} for ${versionsTarget.doc_code}. Previous versions remain preserved in history.`,
      );
      setReplaceFile(null);
      setReplaceNote('');
      const refreshed = await apiRequest<LibraryDocumentDetailResponse>(
        `/api/admin/library/documents/${versionsTarget.id}`,
        {},
        { adminToken: token },
      );
      setVersionsDetail(refreshed);
      await loadLibrary();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Version upload failed');
    } finally {
      setReplaceBusy(false);
    }
  };

  const openEditModal = (doc: LibraryDocumentListItem) => {
    setEditTarget(doc);
    setEditName(doc.document_name);
    setEditCategory(doc.category);
    setEditCustomerName(doc.customer_reference_name);
    setEditDesc(doc.description);
    setEditRefNumber('');
    setEditClearRef(false);
    setErrorMsg('');
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setEditBusy(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      await apiRequest(
        `/api/admin/library/documents/${editTarget.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            document_name: editName.trim(),
            category: editCategory,
            customer_reference_name: editCustomerName.trim(),
            description: editDesc.trim(),
            reference_number: editRefNumber.trim() || undefined,
            clear_reference_number: editClearRef,
          }),
        },
        { adminToken: token },
      );
      setSuccessMsg(`Updated metadata for ${editTarget.doc_code}.`);
      setEditTarget(null);
      await loadLibrary();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setEditBusy(false);
    }
  };

  const handlePermanentDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      await apiRequest(
        `/api/admin/library/documents/${deleteTarget.id}`,
        {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            confirm_doc_code: deleteCodeInput.trim(),
            confirm_phrase: deleteConfirmChecked ? 'DELETE PERMANENTLY' : '',
          }),
        },
        { adminToken: token },
      );
      setSuccessMsg(`Permanently deleted ${deleteTarget.doc_code} and all saved versions.`);
      setDeleteTarget(null);
      setDeleteCodeInput('');
      setDeleteConfirmChecked(false);
      await loadLibrary();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsBusy(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      await apiRequest(
        '/api/admin/library/settings',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            retention_policy_days: retentionDays,
            auto_backup_reminder_days: backupReminderDays,
            max_file_size_mb: maxFileSizeMb,
          }),
        },
        { adminToken: token },
      );
      setSuccessMsg('Library retention & backup settings saved.');
      await loadLibrary();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSettingsBusy(false);
    }
  };

  const handleDownloadBackup = async () => {
    setBackupDownloading(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const resp = await fetch('/api/admin/library/backup', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error(body.error || 'Backup export failed');
      }
      const blob = await resp.blob();
      const cd = resp.headers.get('content-disposition') || '';
      const match = cd.match(/filename="([^"]+)"/);
      const filename = match?.[1] || `AVIRAJ_Document_Library_Backup.zip`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setSuccessMsg(`Downloaded full Document Library backup (${filename}).`);
      await loadLibrary();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Backup download failed');
    } finally {
      setBackupDownloading(false);
    }
  };

  const handleRestoreBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restoreZipFile) return;
    setRestoreBusy(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const form = new FormData();
      form.append('backup_zip', restoreZipFile);
      const res = await apiRequest<{
        ok: boolean;
        documents_restored: number;
        versions_restored: number;
        skipped_existing: number;
      }>('/api/admin/library/restore', { method: 'POST', body: form }, { adminToken: token });
      setSuccessMsg(
        `Backup restored: ${res.documents_restored} document(s) and ${res.versions_restored} version(s) recovered (${res.skipped_existing} existing kept intact).`,
      );
      setRestoreZipFile(null);
      await loadLibrary();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Backup restore failed');
    } finally {
      setRestoreBusy(false);
    }
  };

  const stats = data?.stats;
  const documents = data?.documents || [];

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-lg bg-royalblue text-white flex items-center justify-center shrink-0">
              <FolderLock className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-royalblue tracking-tight">
                Important Document Library · स्थायी दस्तावेज़ लाइब्रेरी
              </h2>
              <p className="text-xs text-slate-600">
                Admin-only permanent private vault. Survives logout, app restart, and computer reboot — print anytime to Brother DCP-B7640DWB or Epson L8050.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setErrorMsg('');
              setUploadOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-saffron hover:bg-saffron-dark rounded-lg transition-colors cursor-pointer"
          >
            <Upload className="w-4 h-4" />
            Upload Documents / अपलोड करें
          </button>

          <button
            type="button"
            onClick={() => void handleDownloadBackup()}
            disabled={backupDownloading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-royalblue bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
          >
            {backupDownloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Archive className="w-3.5 h-3.5" />}
            Backup (.zip)
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg transition-colors cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
            Restore &amp; Settings
          </button>

          <button
            type="button"
            onClick={() => void loadLibrary()}
            disabled={loading}
            className="p-2 text-slate-600 hover:text-royalblue bg-white border border-slate-300 rounded-lg cursor-pointer"
            title="Refresh library"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </section>

      {errorMsg && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-lg text-sm font-medium flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg('')} className="text-red-700 hover:text-red-900 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {successMsg && (
        <div role="status" className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-4 py-3 rounded-lg text-sm font-semibold flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            {successMsg}
          </span>
          <button type="button" onClick={() => setSuccessMsg('')} className="text-emerald-700 hover:text-emerald-900 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Storage & Security KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Saved Documents / कुल दस्तावेज़</p>
          <p className="text-xl font-extrabold font-mono tabular-nums text-royalblue mt-1">
            {stats?.total_documents ?? 0}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Saved Versions / कुल वर्ज़न</p>
          <p className="text-xl font-extrabold font-mono tabular-nums text-royalblue mt-1">
            {stats?.total_versions ?? 0}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500 flex items-center gap-1">
            <HardDrive className="w-3.5 h-3.5 text-slate-400" />
            Private Disk Storage
          </p>
          <p className="text-xl font-extrabold font-mono tabular-nums text-royalblue mt-1">
            {formatBytes(stats?.disk_bytes ?? stats?.tracked_bytes ?? 0)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Library Prints / प्रिंट संख्या</p>
          <p className="text-xl font-extrabold font-mono tabular-nums text-saffron mt-1">
            {stats?.total_library_prints ?? 0}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5 col-span-2 lg:col-span-1">
          <p className="text-xs text-slate-500 flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
            Retention &amp; Last Backup
          </p>
          <p className="text-xs font-bold text-emerald-800 mt-1">
            {stats?.settings.retention_policy_days === 0
              ? 'Permanent (Never Auto-Deleted)'
              : `Policy: ${stats?.settings.retention_policy_days} days (Manual Delete Only)`}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 truncate">
            {stats?.settings.last_backup_at ? `Backup: ${stats.settings.last_backup_at.slice(0, 16)}` : 'No .zip backup exported yet'}
          </p>
        </div>
      </section>

      {/* Search, Category & Date Filters */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-5 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="Search document name, customer/ref name, ref number or last 4..."
              className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
            />
          </div>

          <div className="md:col-span-3">
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter by category"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-royalblue"
            >
              <option value="ALL">All Categories / सभी श्रेणियाँ ({stats?.total_documents ?? 0})</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.en} — {cat.hi} ({stats?.category_counts?.[cat.id] ?? 0})
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              aria-label="Upload date from"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
            />
          </div>

          <div className="md:col-span-2 flex items-center gap-2">
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              aria-label="Upload date to"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
            />
            {(searchQ || categoryFilter !== 'ALL' || dateFrom || dateTo) && (
              <button
                type="button"
                onClick={() => {
                  setSearchQ('');
                  setCategoryFilter('ALL');
                  setDateFrom('');
                  setDateTo('');
                }}
                className="px-2.5 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 rounded-lg shrink-0 cursor-pointer"
                title="Clear filters"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {/* Category Quick Filter Bar */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-100">
          <button
            type="button"
            onClick={() => setCategoryFilter('ALL')}
            className={`px-2.5 py-1 text-xs font-semibold rounded-md border transition-colors cursor-pointer ${
              categoryFilter === 'ALL'
                ? 'bg-royalblue text-white border-royalblue'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            All ({stats?.total_documents ?? 0})
          </button>
          {categories.map((cat) => {
            const count = stats?.category_counts?.[cat.id] ?? 0;
            const active = categoryFilter === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategoryFilter(cat.id)}
                className={`px-2.5 py-1 text-xs font-semibold rounded-md border transition-colors cursor-pointer ${
                  active
                    ? 'bg-royalblue text-white border-royalblue'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {cat.en}
                <span className={`ml-1 font-mono ${active ? 'text-blue-200' : 'text-slate-400'}`}>({count})</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Documents Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading && !data ? (
          <div className="p-12 text-center text-sm text-slate-500 flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-royalblue" />
            Loading private document vault...
          </div>
        ) : documents.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <FolderLock className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-700">
              {searchQ || categoryFilter !== 'ALL' || dateFrom || dateTo
                ? 'No documents match your current search or filters.'
                : 'No important documents saved yet.'}
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Upload Aadhaar, PAN, Jan Aadhaar, Certificates, GST/Udyam/FSSAI, Banking, or Forms once — they stay permanently saved on private disk storage ready to preview and print anytime.
            </p>
            <button
              type="button"
              onClick={() => setUploadOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-royalblue hover:bg-royalblue-dark rounded-lg cursor-pointer"
            >
              <Upload className="w-4 h-4" />
              Upload First Document
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs sm:text-sm border-collapse">
              <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200 text-xs">
                <tr>
                  <th className="px-4 py-3">Document &amp; Category</th>
                  <th className="px-4 py-3">Customer / Reference</th>
                  <th className="px-4 py-3">File &amp; Version</th>
                  <th className="px-4 py-3">Upload Date &amp; Prints</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {documents.map((doc) => {
                  const catInfo = categoryMap.get(doc.category);
                  const isPdf = doc.current_mime === 'application/pdf';
                  return (
                    <tr key={doc.id} className="hover:bg-slate-50/70 align-top">
                      <td className="px-4 py-3.5 max-w-xs">
                        <div className="flex items-start gap-2.5">
                          <div className={`mt-0.5 p-1.5 rounded-lg border shrink-0 ${isPdf ? 'bg-red-50 border-red-200 text-red-700' : 'bg-blue-50 border-blue-200 text-royalblue'}`}>
                            {isPdf ? <FileText className="w-4 h-4" /> : <FileImage className="w-4 h-4" />}
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-bold text-slate-900 break-words">{doc.document_name}</span>
                              <span className="font-mono text-[11px] text-slate-500">{doc.doc_code}</span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                              <span className={`inline-block px-2 py-0.5 text-[11px] font-semibold rounded border ${categoryBadgeClass(doc.category)}`}>
                                {catInfo ? `${catInfo.en} · ${catInfo.hi}` : doc.category}
                              </span>
                            </div>
                            {doc.description && (
                              <p className="text-xs text-slate-500 mt-1 line-clamp-2">{doc.description}</p>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="px-4 py-3.5">
                        <p className="font-semibold text-slate-800">{doc.customer_reference_name || '—'}</p>
                        {doc.reference_number_masked ? (
                          <p className="text-xs font-mono text-slate-600 mt-0.5">
                            Ref: <span className="bg-slate-100 px-1.5 py-0.5 rounded">{doc.reference_number_masked}</span>
                          </p>
                        ) : (
                          <p className="text-xs text-slate-400 mt-0.5">No Ref #</p>
                        )}
                      </td>

                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span className="px-1.5 py-0.5 text-[11px] font-mono font-bold bg-blue-50 text-royalblue rounded border border-blue-200">
                            v{doc.current_version_number}
                          </span>
                          <span className="text-xs font-semibold text-slate-700">
                            {isPdf ? `PDF · ${doc.current_page_count}p` : doc.current_mime.replace('image/', '').toUpperCase()}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 mt-1 font-mono">
                          {formatBytes(doc.current_file_size_bytes)}
                          {doc.version_count > 1 && <span className="ml-1 text-slate-400">({doc.version_count} versions)</span>}
                        </p>
                      </td>

                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <p className="text-xs font-mono text-slate-800">{doc.uploaded_date}</p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Printed: <span className="font-mono font-semibold text-slate-800">{doc.total_prints}</span>×
                        </p>
                      </td>

                      <td className="px-4 py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => void openPrintModal(doc)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold text-white bg-royalblue hover:bg-royalblue-dark rounded-md cursor-pointer"
                            title="Preview & Print anytime"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            Preview &amp; Print
                          </button>
                          <button
                            type="button"
                            onClick={() => void openVersionsModal(doc)}
                            className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                            title="Version history & replace document"
                          >
                            <History className="w-3.5 h-3.5" />
                            Versions
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(doc)}
                            className="p-1.5 text-slate-600 hover:text-royalblue bg-white border border-slate-200 rounded-md cursor-pointer"
                            title="Edit metadata"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDownloadVersion(doc.id)}
                            className="p-1.5 text-slate-600 hover:text-royalblue bg-white border border-slate-200 rounded-md cursor-pointer"
                            title="Secure download"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteTarget(doc);
                              setDeleteCodeInput('');
                              setDeleteConfirmChecked(false);
                            }}
                            className="p-1.5 text-red-600 hover:bg-red-50 bg-white border border-red-200 rounded-md cursor-pointer"
                            title="Permanently delete"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Collapsible Library Security Audit Trail */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAuditLogs((v) => !v)}
          className="w-full px-4 py-3 flex items-center justify-between text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
        >
          <span className="inline-flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-royalblue" />
            Document Library Security Audit Logs ({data?.audit_logs.length ?? 0} recent events — sensitive reference numbers are never logged)
          </span>
          <span className="text-royalblue">{showAuditLogs ? 'Hide' : 'Show Logs'}</span>
        </button>

        {showAuditLogs && (
          <div className="border-t border-slate-200 overflow-x-auto max-h-72 overflow-y-auto">
            {(data?.audit_logs || []).length === 0 ? (
              <p className="p-4 text-xs text-slate-500">No document library audit entries yet.</p>
            ) : (
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2">Timestamp</th>
                    <th className="px-3 py-2">Admin</th>
                    <th className="px-3 py-2">Action</th>
                    <th className="px-3 py-2">Details (Sanitized)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.audit_logs || []).map((log) => (
                    <tr key={log.id}>
                      <td className="px-3 py-2 font-mono whitespace-nowrap text-slate-600">{log.created_at}</td>
                      <td className="px-3 py-2 font-semibold text-slate-800 whitespace-nowrap">{log.actor_identifier}</td>
                      <td className="px-3 py-2 font-mono text-royalblue whitespace-nowrap">{log.action}</td>
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-600 break-all">{log.details_json}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </section>

      {/* ================================================================ */}
      {/* MODAL 1: UPLOAD ONE OR MULTIPLE DOCUMENTS */}
      {/* ================================================================ */}
      {uploadOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-xl w-full shadow-xl border border-slate-200 overflow-hidden my-8">
            <div className="px-5 py-4 bg-royalblue text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Upload className="w-5 h-5" />
                <h3 className="font-bold text-sm">Upload to Important Document Library</h3>
              </div>
              <button type="button" onClick={() => setUploadOpen(false)} className="text-blue-200 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleUploadSubmit} className="p-5 space-y-4 text-sm">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Select File(s) — PDF (multi-page supported), JPG, JPEG, PNG *
                </label>
                <input
                  type="file"
                  multiple
                  required
                  accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                  onChange={(e) => {
                    const list = Array.from(e.target.files || []);
                    setUploadFiles(list);
                    if (list.length === 1 && !uploadDocName) {
                      setUploadDocName(list[0].name.replace(/\.[^.]+$/, ''));
                    }
                  }}
                  className="w-full text-xs border border-slate-300 rounded-lg p-2.5 bg-slate-50 cursor-pointer"
                />
                {uploadFiles.length > 0 && (
                  <div className="mt-2 bg-slate-50 border border-slate-200 rounded-lg p-2.5 space-y-1 max-h-28 overflow-y-auto">
                    {uploadFiles.map((f, idx) => (
                      <div key={`${f.name}-${idx}`} className="flex items-center justify-between text-xs">
                        <span className="truncate font-medium text-slate-800">{f.name}</span>
                        <span className="font-mono text-slate-500 ml-2 shrink-0">{formatBytes(f.size)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="lib-doc-name" className="block font-semibold text-slate-700 mb-1">
                    Document Name {uploadFiles.length > 1 ? '(Optional prefix)' : '*'}
                  </label>
                  <input
                    id="lib-doc-name"
                    type="text"
                    required={uploadFiles.length <= 1}
                    value={uploadDocName}
                    onChange={(e) => setUploadDocName(e.target.value)}
                    placeholder="e.g. Ramesh Sharma Aadhaar Card"
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-royalblue"
                  />
                </div>

                <div>
                  <label htmlFor="lib-category" className="block font-semibold text-slate-700 mb-1">
                    Category / श्रेणी *
                  </label>
                  <select
                    id="lib-category"
                    value={uploadCategory}
                    onChange={(e) => setUploadCategory(e.target.value as ImportantDocumentCategory)}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:border-royalblue"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.en} — {c.hi}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="lib-cust-name" className="block font-semibold text-slate-700 mb-1">
                    Customer / Reference Name
                  </label>
                  <input
                    id="lib-cust-name"
                    type="text"
                    value={uploadCustomerName}
                    onChange={(e) => setUploadCustomerName(e.target.value)}
                    placeholder="e.g. Ramesh Sharma / Self"
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-royalblue"
                  />
                </div>

                <div>
                  <label htmlFor="lib-ref-num" className="block font-semibold text-slate-700 mb-1">
                    Reference Number (Optional)
                  </label>
                  <input
                    id="lib-ref-num"
                    type="text"
                    value={uploadRefNumber}
                    onChange={(e) => setUploadRefNumber(e.target.value)}
                    placeholder="Aadhaar / PAN / GST / Application #"
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:border-royalblue"
                  />
                  <p className="text-[11px] text-emerald-700 mt-0.5">
                    Auto-masked on save (e.g. XXXX-XXXX-1234). Raw ID is never stored or logged.
                  </p>
                </div>
              </div>

              <div>
                <label htmlFor="lib-desc" className="block font-semibold text-slate-700 mb-1">
                  Description / Notes
                </label>
                <textarea
                  id="lib-desc"
                  rows={2}
                  value={uploadDesc}
                  onChange={(e) => setUploadDesc(e.target.value)}
                  placeholder="Optional details for quick lookup later..."
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-royalblue"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setUploadOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={uploadBusy || uploadFiles.length === 0}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-saffron hover:bg-saffron-dark disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {uploadBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                  {uploadBusy ? 'Saving Permanently...' : `Save ${uploadFiles.length || 1} Document(s)`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================================================================ */}
      {/* MODAL 2: SECURE PREVIEW & PRINT ANYTIME */}
      {/* ================================================================ */}
      {printTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-6xl w-full shadow-2xl border border-slate-200 overflow-hidden my-4">
            <div className="px-5 py-3.5 bg-royalblue text-white flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="font-bold text-sm truncate">
                  Preview &amp; Print — {printTarget.document_name} ({printTarget.doc_code})
                </h3>
                <p className="text-xs text-blue-200 truncate">
                  {printTarget.customer_reference_name || 'Office Vault'}
                  {printTarget.reference_number_masked ? ` · Ref: ${printTarget.reference_number_masked}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPrintTarget(null);
                  setPrintDetail(null);
                  setPreviewAsset(null);
                }}
                className="text-blue-200 hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
              {/* Left: Secure Private Preview */}
              <div className="lg:col-span-7 p-4 bg-slate-50 flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <Eye className="w-4 h-4 text-royalblue" />
                    <span className="font-bold text-slate-800">Secure Private Preview</span>
                    {previewAsset && (
                      <span className="font-mono text-slate-500">
                        v{previewAsset.version_number} · {previewAsset.page_count} page(s)
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void handleDownloadVersion(
                        printTarget.id,
                        typeof selectedVersionId === 'number' ? selectedVersionId : undefined,
                      )
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-royalblue bg-white border border-slate-300 hover:bg-blue-50 rounded-md cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download Original
                  </button>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl h-[420px] sm:h-[500px] overflow-hidden flex items-center justify-center">
                  {previewLoading ? (
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <Loader2 className="w-4 h-4 animate-spin text-royalblue" />
                      Loading signed private document preview...
                    </div>
                  ) : !previewAsset ? (
                    <p className="text-xs text-slate-500">Preview unavailable.</p>
                  ) : previewAsset.mime === 'application/pdf' ? (
                    <iframe
                      src={previewAsset.url}
                      title={previewAsset.filename}
                      className="w-full h-full border-0"
                    />
                  ) : (
                    <img
                      src={previewAsset.url}
                      alt={previewAsset.filename}
                      className="max-w-full max-h-full object-contain p-2"
                    />
                  )}
                </div>

                {/* Recent Prints for this document */}
                {printDetail && printDetail.print_history.length > 0 && (
                  <div className="bg-white border border-slate-200 rounded-lg p-3">
                    <p className="text-xs font-bold text-slate-700 mb-2 flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-slate-400" />
                      Recent Print History ({printDetail.print_history.length})
                    </p>
                    <div className="space-y-1 max-h-24 overflow-y-auto text-[11px]">
                      {printDetail.print_history.slice(0, 6).map((h) => (
                        <div key={h.id} className="flex items-center justify-between gap-2 text-slate-600">
                          <span className="font-mono font-semibold text-royalblue">{h.job_code}</span>
                          <span className="truncate">{h.printer_name} ({h.paper_size})</span>
                          <span className="font-mono shrink-0">
                            {h.pages_per_copy}p × {h.copies}
                          </span>
                          <span className="font-mono text-slate-400 shrink-0">{h.created_at.slice(0, 16)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Right: Print Controls */}
              <form onSubmit={handleDispatchPrint} className="lg:col-span-5 p-4 space-y-3.5 text-xs">
                <div className={`px-3 py-2 rounded-lg border flex items-center justify-between ${dashboard?.agent.online ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
                  <span className="font-semibold">
                    Local Print Agent: {dashboard?.agent.online ? 'Online' : 'Offline (Job will queue)'}
                  </span>
                  <span className="font-mono text-[11px]">Auto-Accounting Linked</span>
                </div>

                {/* Version selector */}
                {printDetail && printDetail.versions.length > 0 && (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Saved Version</label>
                    <select
                      value={selectedVersionId}
                      onChange={(e) => {
                        const vId = Number(e.target.value);
                        setSelectedVersionId(vId);
                        void fetchPreviewAsset(printTarget.id, vId);
                      }}
                      className="w-full border border-slate-300 rounded-lg px-2.5 py-2 bg-white focus:outline-none focus:border-royalblue"
                    >
                      {printDetail.versions.map((v) => (
                        <option key={v.id} value={v.id}>
                          v{v.version_number} — {v.original_filename} ({v.page_count}p, {formatBytes(v.file_size_bytes)})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Printer Workflow & Paper Size */}
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Print Mode &amp; Paper Size / पेपर और प्रिंट प्रकार
                  </label>
                  <select
                    value={printPreset}
                    onChange={(e) => applyPrintPreset(e.target.value as PrintPresetId)}
                    className="w-full border border-slate-300 rounded-lg px-2.5 py-2 bg-white font-semibold text-royalblue focus:outline-none focus:border-royalblue"
                  >
                    <option value="BROTHER_A4">A4 Document — Brother DCP-B7640DWB</option>
                    <option value="BROTHER_LETTER">Letter Document — Brother DCP-B7640DWB</option>
                    <option value="BROTHER_LEGAL">Legal Document — Brother DCP-B7640DWB</option>
                    <option value="EPSON_PVC_CR80">PVC / ID Card (86×54mm CR80) — Epson L8050</option>
                    <option value="EPSON_PASSPORT_4X6">Passport 4×6 Photo Sheet — Epson L8050</option>
                    <option value="EPSON_OTHER_PHOTO_4X6">Other 4×6 Photo Print — Epson L8050</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Target Windows Printer</label>
                  <select
                    value={selectedPrinter}
                    onChange={(e) => setSelectedPrinter(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-2.5 py-2 bg-white focus:outline-none focus:border-royalblue"
                  >
                    {printerOptions.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Copies / कॉपी</label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      disabled={printPreset === 'EPSON_PVC_CR80'}
                      value={printPreset === 'EPSON_PVC_CR80' ? 1 : copies}
                      onChange={(e) => setCopies(Math.max(1, Math.min(100, Number(e.target.value) || 1)))}
                      className="w-full border border-slate-300 rounded-lg px-2.5 py-2 font-mono focus:outline-none focus:border-royalblue disabled:bg-slate-100"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Pages ({previewAsset?.page_count ?? printTarget.current_page_count} total)
                    </label>
                    <input
                      type="text"
                      value={pagesSpec}
                      onChange={(e) => setPagesSpec(e.target.value)}
                      placeholder="ALL or e.g. 1-2, 4"
                      className="w-full border border-slate-300 rounded-lg px-2.5 py-2 font-mono focus:outline-none focus:border-royalblue"
                    />
                  </div>
                </div>

                {printPreset === 'EPSON_PVC_CR80' ? (
                  <div className="bg-orange-50 border border-orange-200 rounded-lg p-3 space-y-2">
                    <p className="font-bold text-orange-900">Epson L8050 PVC ID Card Tray Settings (86×54mm, 300 DPI)</p>
                    <div className="flex items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="radio"
                          name="lib_pvc_side"
                          checked={pvcSide === 'FRONT'}
                          onChange={() => setPvcSide('FRONT')}
                        />
                        <span className="font-semibold">Front Side</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="radio"
                          name="lib_pvc_side"
                          checked={pvcSide === 'BACK'}
                          onChange={() => setPvcSide('BACK')}
                        />
                        <span className="font-semibold">Back Side (Flipped Card)</span>
                      </label>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Orientation</label>
                      <select
                        value={orientation}
                        onChange={(e) => setOrientation(e.target.value as 'PORTRAIT' | 'LANDSCAPE')}
                        className="w-full border border-slate-300 rounded-lg px-2 py-2 bg-white"
                      >
                        <option value="PORTRAIT">Portrait</option>
                        <option value="LANDSCAPE">Landscape</option>
                      </select>
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Sides</label>
                      <select
                        value={printMode}
                        disabled={printPreset.startsWith('EPSON_')}
                        onChange={(e) => setPrintMode(e.target.value as 'SIMPLEX' | 'DUPLEX')}
                        className="w-full border border-slate-300 rounded-lg px-2 py-2 bg-white disabled:bg-slate-100"
                      >
                        <option value="SIMPLEX">Single Side</option>
                        <option value="DUPLEX">Both Sides</option>
                      </select>
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Color</label>
                      <select
                        value={colorMode}
                        disabled={printPreset.startsWith('EPSON_')}
                        onChange={(e) => setColorMode(e.target.value as 'MONOCHROME' | 'COLOR')}
                        className="w-full border border-slate-300 rounded-lg px-2 py-2 bg-white disabled:bg-slate-100"
                      >
                        <option value="MONOCHROME">B&amp;W</option>
                        <option value="COLOR">Color</option>
                      </select>
                    </div>
                  </div>
                )}

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Accounting Payment Mode</label>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        ['CASH', 'Cash / नकद'],
                        ['UPI_QR', 'UPI QR'],
                        ['UNPAID', 'Office / Unpaid'],
                      ] as const
                    ).map(([modeKey, label]) => (
                      <button
                        key={modeKey}
                        type="button"
                        onClick={() => setPaymentMode(modeKey)}
                        className={`py-2 px-2 rounded-lg border font-semibold transition-colors cursor-pointer ${
                          paymentMode === modeKey
                            ? 'bg-royalblue text-white border-royalblue'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={printBusy}
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-bold text-white bg-saffron hover:bg-saffron-dark disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                >
                  {printBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />}
                  {printBusy ? 'Sending to Print Agent...' : 'Print Now & Record Accounting'}
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================ */}
      {/* MODAL 3: VERSION HISTORY & DOCUMENT REPLACEMENT */}
      {/* ================================================================ */}
      {versionsTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-2xl w-full shadow-xl border border-slate-200 overflow-hidden my-8">
            <div className="px-5 py-4 bg-royalblue text-white flex items-center justify-between">
              <div className="flex items-center gap-2 min-w-0">
                <History className="w-5 h-5 shrink-0" />
                <h3 className="font-bold text-sm truncate">
                  Version History &amp; Replace — {versionsTarget.document_name} ({versionsTarget.doc_code})
                </h3>
              </div>
              <button type="button" onClick={() => setVersionsTarget(null)} className="text-blue-200 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-5 text-sm">
              {/* Upload New Version Form */}
              <form onSubmit={handleUploadReplacement} className="bg-blue-50/60 border border-blue-200 rounded-xl p-4 space-y-3">
                <p className="text-xs font-bold text-royalblue">
                  Upload Replacement File (Creates v{(versionsDetail?.document.current_version_number || versionsTarget.current_version_number) + 1} while preserving all earlier versions)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="file"
                    required
                    accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                    onChange={(e) => setReplaceFile(e.target.files?.[0] || null)}
                    className="text-xs border border-slate-300 rounded-lg p-2 bg-white cursor-pointer"
                  />
                  <input
                    type="text"
                    value={replaceNote}
                    onChange={(e) => setReplaceNote(e.target.value)}
                    placeholder="Change note (e.g. Updated address / renewed)"
                    className="text-xs border border-slate-300 rounded-lg px-3 py-2 bg-white focus:outline-none focus:border-royalblue"
                  />
                </div>
                <button
                  type="submit"
                  disabled={replaceBusy || !replaceFile}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-royalblue hover:bg-royalblue-dark disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {replaceBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                  {replaceBusy ? 'Saving New Version...' : 'Save New Version'}
                </button>
              </form>

              {/* Version List */}
              {versionsLoading ? (
                <div className="py-6 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-royalblue" />
                  Loading versions...
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {(versionsDetail?.versions || []).map((v) => {
                    const isCurrent = v.id === versionsDetail?.document.current_version_id;
                    return (
                      <div
                        key={v.id}
                        className={`p-3 rounded-lg border flex flex-wrap items-center justify-between gap-2 ${
                          isCurrent ? 'bg-emerald-50/50 border-emerald-200' : 'bg-white border-slate-200'
                        }`}
                      >
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="px-1.5 py-0.5 text-[11px] font-mono font-bold bg-royalblue text-white rounded">
                              v{v.version_number}
                            </span>
                            {isCurrent && (
                              <span className="text-[11px] font-bold text-emerald-700">Current Latest</span>
                            )}
                            <span className="text-xs font-semibold text-slate-800 truncate">{v.original_filename}</span>
                          </div>
                          <p className="text-[11px] text-slate-600">
                            {v.change_note} · {v.page_count}p · {formatBytes(v.file_size_bytes)} · by {v.uploaded_by_admin} · {v.created_at}
                          </p>
                          <p className="text-[10px] font-mono text-slate-400">SHA-256: {v.sha256_checksum.slice(0, 16)}…</p>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              const target = versionsTarget;
                              setVersionsTarget(null);
                              void openPrintModal(target, v.id);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-royalblue bg-blue-50 hover:bg-blue-100 rounded-md cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            Preview / Print
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDownloadVersion(versionsTarget.id, v.id)}
                            className="p-1.5 text-slate-600 hover:text-royalblue bg-white border border-slate-200 rounded-md cursor-pointer"
                            title="Download this version"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================ */}
      {/* MODAL 4: EDIT METADATA */}
      {/* ================================================================ */}
      {editTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-lg w-full shadow-xl border border-slate-200 overflow-hidden my-8">
            <div className="px-5 py-4 bg-royalblue text-white flex items-center justify-between">
              <h3 className="font-bold text-sm">Edit Document Details — {editTarget.doc_code}</h3>
              <button type="button" onClick={() => setEditTarget(null)} className="text-blue-200 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleEditSubmit} className="p-5 space-y-3.5 text-sm">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Document Name *</label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 focus:outline-none focus:border-royalblue"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Category *</label>
                <select
                  value={editCategory}
                  onChange={(e) => setEditCategory(e.target.value as ImportantDocumentCategory)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white focus:outline-none focus:border-royalblue"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.en} — {c.hi}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Customer / Reference Name</label>
                <input
                  type="text"
                  value={editCustomerName}
                  onChange={(e) => setEditCustomerName(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 focus:outline-none focus:border-royalblue"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Update Reference Number (Current: {editTarget.reference_number_masked || 'None'})
                </label>
                <input
                  type="text"
                  disabled={editClearRef}
                  value={editRefNumber}
                  onChange={(e) => setEditRefNumber(e.target.value)}
                  placeholder="Leave blank to keep existing masked reference"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 font-mono text-xs disabled:bg-slate-100"
                />
                {editTarget.reference_number_masked && (
                  <label className="inline-flex items-center gap-1.5 mt-1.5 text-xs text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editClearRef}
                      onChange={(e) => setEditClearRef(e.target.checked)}
                    />
                    Remove existing reference number
                  </label>
                )}
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Description</label>
                <textarea
                  rows={2}
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 focus:outline-none focus:border-royalblue"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editBusy}
                  className="px-4 py-2 text-xs font-bold text-white bg-royalblue hover:bg-royalblue-dark disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {editBusy ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================================================================ */}
      {/* MODAL 5: EXPLICIT PERMANENT DELETE CONFIRMATION */}
      {/* ================================================================ */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-xl border border-red-200 overflow-hidden">
            <div className="px-5 py-4 bg-red-700 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-5 h-5" />
                <h3 className="font-bold text-sm">Confirm Permanent Delete</h3>
              </div>
              <button type="button" onClick={() => setDeleteTarget(null)} className="text-red-200 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handlePermanentDelete} className="p-5 space-y-4 text-sm">
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-900 space-y-1">
                <p className="font-bold">
                  You are permanently deleting "{deleteTarget.document_name}" ({deleteTarget.doc_code}).
                </p>
                <p>
                  This will remove the document and all {deleteTarget.version_count} saved version(s) from private disk storage. Existing Accounting records will remain preserved.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Type exact Document Code <span className="font-mono font-bold text-red-700">{deleteTarget.doc_code}</span> to confirm:
                </label>
                <input
                  type="text"
                  required
                  value={deleteCodeInput}
                  onChange={(e) => setDeleteCodeInput(e.target.value)}
                  placeholder={deleteTarget.doc_code}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 font-mono text-sm focus:outline-none focus:border-red-600"
                />
              </div>

              <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deleteConfirmChecked}
                  onChange={(e) => setDeleteConfirmChecked(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  I understand this permanent deletion cannot be undone unless restored from a downloaded <span className="font-mono">.zip</span> backup.
                </span>
              </label>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    deleteBusy ||
                    !deleteConfirmChecked ||
                    deleteCodeInput.trim().toUpperCase() !== deleteTarget.doc_code.toUpperCase()
                  }
                  className="px-4 py-2 text-xs font-bold text-white bg-red-700 hover:bg-red-800 disabled:opacity-50 rounded-lg cursor-pointer"
                >
                  {deleteBusy ? 'Deleting...' : 'Delete Permanently'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================================================================ */}
      {/* MODAL 6: BACKUP, RESTORE & RETENTION SETTINGS */}
      {/* ================================================================ */}
      {settingsOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-xl w-full shadow-xl border border-slate-200 overflow-hidden my-8">
            <div className="px-5 py-4 bg-royalblue text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Archive className="w-5 h-5" />
                <h3 className="font-bold text-sm">Backup, Recovery &amp; Retention Settings</h3>
              </div>
              <button type="button" onClick={() => setSettingsOpen(false)} className="text-blue-200 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-5 text-sm">
              {/* Backup & Restore */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="font-bold text-slate-900 text-xs">Full Vault Backup (.zip)</h4>
                    <p className="text-[11px] text-slate-600">
                      Downloads all saved documents, every version file, and metadata manifest in one verifiable ZIP archive.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDownloadBackup()}
                    disabled={backupDownloading}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-white bg-royalblue hover:bg-royalblue-dark disabled:opacity-60 rounded-lg cursor-pointer"
                  >
                    {backupDownloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                    Download Backup
                  </button>
                </div>

                <form onSubmit={handleRestoreBackup} className="pt-3 border-t border-slate-200 space-y-2.5">
                  <h4 className="font-bold text-slate-900 text-xs">Restore from Backup (.zip)</h4>
                  <p className="text-[11px] text-slate-600">
                    Safely restores deleted or migrated documents and version files without overwriting existing documents.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="file"
                      required
                      accept=".zip,application/zip"
                      onChange={(e) => setRestoreZipFile(e.target.files?.[0] || null)}
                      className="flex-1 text-xs border border-slate-300 rounded-lg p-2 bg-white cursor-pointer"
                    />
                    <button
                      type="submit"
                      disabled={restoreBusy || !restoreZipFile}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-saffron hover:bg-saffron-dark disabled:opacity-60 rounded-lg cursor-pointer"
                    >
                      {restoreBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                      {restoreBusy ? 'Restoring...' : 'Restore Backup'}
                    </button>
                  </div>
                </form>
              </div>

              {/* Retention Settings */}
              <form onSubmit={handleSaveSettings} className="space-y-3">
                <h4 className="font-bold text-slate-900 text-xs">Retention &amp; Storage Policy</h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Retention Days (0 = Permanent)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={3650}
                      value={retentionDays}
                      onChange={(e) => setRetentionDays(Math.max(0, Number(e.target.value) || 0))}
                      className="w-full border border-slate-300 rounded-lg px-2.5 py-2 font-mono"
                    />
                    <p className="text-[10px] text-slate-500 mt-0.5">Never silently auto-deleted.</p>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Backup Reminder (Days)</label>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={backupReminderDays}
                      onChange={(e) => setBackupReminderDays(Math.max(1, Number(e.target.value) || 30))}
                      className="w-full border border-slate-300 rounded-lg px-2.5 py-2 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Max File Size (MB)</label>
                    <input
                      type="number"
                      min={1}
                      max={25}
                      value={maxFileSizeMb}
                      onChange={(e) => setMaxFileSizeMb(Math.max(1, Math.min(25, Number(e.target.value) || 25)))}
                      className="w-full border border-slate-300 rounded-lg px-2.5 py-2 font-mono"
                    />
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setSettingsOpen(false)}
                    className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    disabled={settingsBusy}
                    className="px-4 py-2 text-xs font-bold text-white bg-royalblue hover:bg-royalblue-dark disabled:opacity-60 rounded-lg cursor-pointer"
                  >
                    {settingsBusy ? 'Saving...' : 'Save Settings'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ImportantDocumentLibrary;
