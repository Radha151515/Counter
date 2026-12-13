import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Loader2,
  Printer,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { AdminDashboardData, DirectPrintJobRecord } from '../types';
import { apiRequest, formatStatusLabel, getStatusColorClass } from '../lib/api';

interface QrUploadDiagnosticResult {
  ok: boolean;
  qr_target_url: string;
  https_mobile_ready: boolean;
  warning: string | null;
  detected_mime: string;
  calculated_a4_sheets: number;
  calculated_amount_paise: number;
  generated_pdf_bytes: number;
  storage_roundtrip_ok: boolean;
  auto_print_blocked_verified: boolean;
  elapsed_ms: number;
}

interface PrinterDiagnosticsPanelProps {
  adminToken: string;
  dashboard: AdminDashboardData;
  onRefreshDashboard: () => Promise<void>;
  onOpenEpsonPreview: () => void;
  onDispatchEpsonTest: () => Promise<void>;
  epsonBusy: boolean;
}

export const PrinterDiagnosticsPanel: React.FC<PrinterDiagnosticsPanelProps> = ({
  adminToken,
  dashboard,
  onRefreshDashboard,
  onOpenEpsonPreview,
  onDispatchEpsonTest,
  epsonBusy,
}) => {
  const { settings, agent, diagnostics, direct_print_jobs } = dashboard;
  const installedDetails = agent.installed_printers_detail || [];
  const installedNames = agent.installed_printers || [];

  const [brotherForm, setBrotherForm] = useState({
    selected_printer_name: settings.selected_printer_name || 'Brother DCP-B7640DWB',
    printer_connection_mode: settings.printer_connection_mode || 'WIFI',
    default_print_mode: settings.default_print_mode || 'SIMPLEX',
    brother_paper_size: settings.brother_paper_size || 'A4',
    brother_orientation: settings.brother_orientation || 'PORTRAIT',
    brother_print_quality: settings.brother_print_quality || 'STANDARD_BW',
    public_counter_url: settings.public_counter_url || '',
  });

  const [epsonForm, setEpsonForm] = useState({
    pvc_printer_preset:
      settings.pvc_printer_preset === 'STANDARD_PVC_600DPI' ? 'STANDARD_PVC_600DPI' : 'EPSON_L8050_PVC',
    pvc_printer_name: settings.pvc_printer_name || 'EPSON L8050 Series',
    pvc_print_quality: settings.pvc_print_quality || 'HIGH',
    pvc_default_side_mode: settings.pvc_default_side_mode || 'BOTH_MANUAL_DUPLEX',
    pvc_manual_duplex_confirm: settings.pvc_manual_duplex_confirm !== false,
    pvc_tray_verified: Boolean(settings.pvc_tray_verified),
    pvc_preferred_default: settings.pvc_preferred_default !== false,
    epson_passport_paper_size: settings.epson_passport_paper_size || '4x6 in (100x150mm)',
    epson_passport_quality: settings.epson_passport_quality || 'HIGH',
  });

  useEffect(() => {
    setBrotherForm({
      selected_printer_name: settings.selected_printer_name || 'Brother DCP-B7640DWB',
      printer_connection_mode: settings.printer_connection_mode || 'WIFI',
      default_print_mode: settings.default_print_mode || 'SIMPLEX',
      brother_paper_size: settings.brother_paper_size || 'A4',
      brother_orientation: settings.brother_orientation || 'PORTRAIT',
      brother_print_quality: settings.brother_print_quality || 'STANDARD_BW',
      public_counter_url: settings.public_counter_url || '',
    });
    setEpsonForm({
      pvc_printer_preset:
        settings.pvc_printer_preset === 'STANDARD_PVC_600DPI' ? 'STANDARD_PVC_600DPI' : 'EPSON_L8050_PVC',
      pvc_printer_name: settings.pvc_printer_name || 'EPSON L8050 Series',
      pvc_print_quality: settings.pvc_print_quality || 'HIGH',
      pvc_default_side_mode: settings.pvc_default_side_mode || 'BOTH_MANUAL_DUPLEX',
      pvc_manual_duplex_confirm: settings.pvc_manual_duplex_confirm !== false,
      pvc_tray_verified: Boolean(settings.pvc_tray_verified),
      pvc_preferred_default: settings.pvc_preferred_default !== false,
      epson_passport_paper_size: settings.epson_passport_paper_size || '4x6 in (100x150mm)',
      epson_passport_quality: settings.epson_passport_quality || 'HIGH',
    });
  }, [settings]);

  const [busyKey, setBusyKey] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [qrDiagResult, setQrDiagResult] = useState<QrUploadDiagnosticResult | null>(null);

  const effectiveQrBase = (brotherForm.public_counter_url || '').trim().replace(/\/+$/, '') ||
    (typeof window !== 'undefined' ? window.location.origin.replace(/\/+$/, '') : '');
  const isQrHttps = /^https:\/\//i.test(effectiveQrBase);
  const isQrLocal = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?/i.test(effectiveQrBase);

  const saveBrotherAndQrSettings = async (override?: Partial<typeof brotherForm>) => {
    const merged = { ...brotherForm, ...override };
    setErrorMsg('');
    setSuccessMsg('');
    setBusyKey('SAVE_BROTHER');
    try {
      await apiRequest(
        '/api/admin/settings',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            selected_printer_name: merged.selected_printer_name,
            printer_connection_mode: merged.printer_connection_mode,
            default_print_mode: merged.default_print_mode,
            brother_paper_size: merged.brother_paper_size,
            brother_orientation: merged.brother_orientation,
            brother_print_quality: merged.brother_print_quality,
            public_counter_url: merged.public_counter_url,
          }),
        },
        { adminToken },
      );
      setSuccessMsg(`Saved A4 printer mapping (${merged.selected_printer_name}) and Counter QR URL.`);
      await onRefreshDashboard();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save Brother printer settings');
    } finally {
      setBusyKey('');
    }
  };

  const saveEpsonSettings = async (override?: Partial<typeof epsonForm>) => {
    const merged = { ...epsonForm, ...override };
    setErrorMsg('');
    setSuccessMsg('');
    setBusyKey('SAVE_EPSON');
    try {
      await apiRequest(
        '/api/admin/pvc-settings',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pvc_printer_preset: merged.pvc_printer_preset,
            pvc_printer_name: merged.pvc_printer_name,
            pvc_card_width_mm: 86,
            pvc_card_height_mm: 54,
            pvc_orientation: 'LANDSCAPE',
            pvc_print_quality: merged.pvc_print_quality,
            pvc_default_side_mode: merged.pvc_default_side_mode,
            pvc_manual_duplex_confirm: merged.pvc_manual_duplex_confirm,
            pvc_tray_verified: merged.pvc_tray_verified,
            pvc_preferred_default: merged.pvc_preferred_default,
          }),
        },
        { adminToken },
      );
      await apiRequest(
        '/api/admin/settings',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            epson_passport_paper_size: merged.epson_passport_paper_size,
            epson_passport_quality: merged.epson_passport_quality,
          }),
        },
        { adminToken },
      );
      setSuccessMsg(`Saved Epson L8050 PVC & 4×6 Photo mapping (${merged.pvc_printer_name}).`);
      await onRefreshDashboard();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save Epson L8050 settings');
    } finally {
      setBusyKey('');
    }
  };

  const handleTestBrotherA4 = async () => {
    setErrorMsg('');
    setSuccessMsg('');
    setBusyKey('TEST_BROTHER');
    try {
      const res = await apiRequest<{ job: DirectPrintJobRecord; message: string }>(
        '/api/admin/printers/test-brother-a4',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ printer_name: brotherForm.selected_printer_name }),
        },
        { adminToken },
      );
      setSuccessMsg(res.message);
      await onRefreshDashboard();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to queue Brother A4 test print');
    } finally {
      setBusyKey('');
    }
  };

  const handleTestQrUpload = async () => {
    setErrorMsg('');
    setSuccessMsg('');
    setBusyKey('TEST_QR');
    try {
      const res = await apiRequest<QrUploadDiagnosticResult>(
        '/api/admin/diagnostics/test-qr-upload',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) },
        { adminToken },
      );
      setQrDiagResult(res);
      setSuccessMsg(
        res.https_mobile_ready
          ? `QR Upload Diagnostic PASSED in ${res.elapsed_ms}ms — Mobile HTTPS ready, PDF parser & A4 sheet counter verified, auto-print blocked.`
          : `QR Upload Pipeline PASSED in ${res.elapsed_ms}ms with URL warning — configure a public HTTPS domain for Android/iPhone camera scanning.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'QR Upload diagnostic failed');
    } finally {
      setBusyKey('');
    }
  };

  const handleDirectJobAction = async (job: DirectPrintJobRecord, action: 'retry' | 'cancel') => {
    setErrorMsg('');
    setSuccessMsg('');
    setBusyKey(`DIRECT_${job.id}`);
    try {
      await apiRequest(
        `/api/admin/direct-print/${job.id}/${action}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) },
        { adminToken },
      );
      setSuccessMsg(
        action === 'retry' ? `Re-queued direct print job ${job.job_code}.` : `Cancelled direct print job ${job.job_code}.`,
      );
      await onRefreshDashboard();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `Failed to ${action} job`);
    } finally {
      setBusyKey('');
    }
  };

  return (
    <div className="space-y-6">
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

      {/* 1. DIAGNOSTIC OVERVIEW STRIP */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {/* Local Print Agent Status */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Windows Local Print Agent</span>
            <span className={`text-xs font-bold ${agent.online ? 'text-emerald-700' : 'text-red-700'}`}>
              {agent.online ? 'ONLINE' : 'OFFLINE'}
            </span>
          </div>
          <p className="text-sm font-mono font-bold text-royalblue truncate">
            {agent.hostname || agent.agent_id || 'No Windows PC Connected'}
          </p>
          <p className="text-[11px] text-slate-600">
            {agent.online
              ? `v${agent.agent_version || '1.0'} · ${installedNames.length} Windows printer(s) detected`
              : 'Outbound polling only · Start print-agent\\start_agent.bat on Windows 10 PC'}
          </p>
          <p className="text-[11px] text-slate-500 font-mono tabular-nums">
            {agent.last_seen_at ? `Last seen: ${new Date(agent.last_seen_at).toLocaleTimeString('en-IN')}` : 'Never connected'}
          </p>
        </div>

        {/* Brother DCP-B7640DWB Status */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Brother A4 Document Printer</span>
            <span
              className={`text-xs font-bold ${
                agent.online && agent.printer_online && diagnostics.brother_mapped_detected
                  ? 'text-emerald-700'
                  : 'text-red-700'
              }`}
            >
              {!agent.online
                ? 'AGENT OFFLINE'
                : !diagnostics.brother_mapped_detected
                  ? 'NOT DETECTED'
                  : agent.printer_online
                    ? 'ONLINE'
                    : 'OFFLINE'}
            </span>
          </div>
          <p className="text-sm font-mono font-bold text-royalblue truncate" title={settings.selected_printer_name}>
            {settings.selected_printer_name}
          </p>
          <p className="text-[11px] text-slate-600">
            {settings.brother_paper_size || 'A4'} · {settings.brother_orientation || 'PORTRAIT'} ·{' '}
            {settings.default_print_mode}
          </p>
          <p className="text-[11px] text-slate-500 truncate" title={agent.printer_status_text}>
            {agent.online ? agent.printer_status_text : 'Awaiting Windows Print Agent heartbeat'}
          </p>
        </div>

        {/* Epson EcoTank L8050 Status */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Epson L8050 PVC &amp; Photo</span>
            <span
              className={`text-xs font-bold ${
                agent.online && agent.pvc_printer_online && diagnostics.epson_mapped_detected
                  ? 'text-emerald-700'
                  : 'text-red-700'
              }`}
            >
              {!agent.online
                ? 'AGENT OFFLINE'
                : !diagnostics.epson_mapped_detected
                  ? 'NOT DETECTED'
                  : agent.pvc_printer_online
                    ? 'ONLINE'
                    : 'OFFLINE'}
            </span>
          </div>
          <p className="text-sm font-mono font-bold text-royalblue truncate" title={settings.pvc_printer_name}>
            {settings.pvc_printer_name}
          </p>
          <p className="text-[11px] text-slate-600">
            PVC 86×54 mm Landscape (100%) · Photo {settings.epson_passport_paper_size || '4x6 in'}
          </p>
          <p className="text-[11px] text-slate-500 truncate" title={agent.pvc_printer_status_text}>
            {agent.online ? agent.pvc_printer_status_text : 'Awaiting Windows Print Agent heartbeat'}
          </p>
        </div>

        {/* Queue & Last Successful Print */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Queue &amp; QR Upload Health</span>
            <span className={`text-xs font-bold ${isQrHttps && !isQrLocal ? 'text-emerald-700' : 'text-amber-700'}`}>
              {isQrHttps && !isQrLocal ? 'QR HTTPS OK' : 'CHECK QR URL'}
            </span>
          </div>
          <div className="flex items-baseline gap-4 font-mono tabular-nums">
            <span className="text-sm font-bold text-royalblue">Pending: {diagnostics.pending_jobs_count}</span>
            <span className={`text-sm font-bold ${diagnostics.failed_jobs_count > 0 ? 'text-red-700' : 'text-slate-600'}`}>
              Failed: {diagnostics.failed_jobs_count}
            </span>
          </div>
          <p className="text-[11px] text-slate-600 truncate">
            {diagnostics.last_successful_job
              ? `Last OK: ${diagnostics.last_successful_job.job_code} → ${diagnostics.last_successful_job.printer_name}`
              : 'No completed print jobs recorded yet'}
          </p>
          <p className="text-[11px] text-slate-500 font-mono tabular-nums">
            {diagnostics.last_successful_job
              ? new Date(diagnostics.last_successful_job.updated_at).toLocaleString('en-IN')
              : 'Auto-print on QR scan: BLOCKED'}
          </p>
        </div>
      </section>

      {/* 2. ONE-CLICK DIAGNOSTIC ACTIONS */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-royalblue flex items-center gap-2">
              <Wrench className="w-4 h-4 text-saffron" />
              One-Click Printer &amp; QR Diagnostics
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Verify end-to-end Counter QR upload validation, Brother A4 monochrome spooler printing, and Epson L8050 86×54 mm PVC tray alignment.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyKey === 'TEST_QR'}
              onClick={() => void handleTestQrUpload()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-royalblue bg-white border border-royalblue/40 hover:bg-blue-50 disabled:opacity-60 rounded-lg cursor-pointer"
            >
              {busyKey === 'TEST_QR' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <QrCode className="w-3.5 h-3.5" />}
              Test QR Upload
            </button>
            <button
              type="button"
              disabled={busyKey === 'TEST_BROTHER'}
              onClick={() => void handleTestBrotherA4()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-royalblue hover:bg-royalblue-dark disabled:opacity-60 rounded-lg cursor-pointer"
            >
              {busyKey === 'TEST_BROTHER' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
              Test PDF Print (Brother A4)
            </button>
            <button
              type="button"
              disabled={epsonBusy}
              onClick={onOpenEpsonPreview}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 rounded-lg cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
              Preview PVC Card
            </button>
            <button
              type="button"
              disabled={epsonBusy}
              onClick={() => void onDispatchEpsonTest()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-saffron hover:bg-saffron-dark disabled:opacity-60 rounded-lg cursor-pointer"
            >
              {epsonBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
              Test PVC Print (Epson L8050)
            </button>
          </div>
        </div>

        {qrDiagResult && (
          <div className="border border-slate-200 rounded-lg bg-slate-50/70 p-4 text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-royalblue flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                QR Upload End-to-End Check ({qrDiagResult.elapsed_ms} ms)
              </span>
              <span className="font-mono text-slate-600 break-all">{qrDiagResult.qr_target_url}</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1 font-mono tabular-nums">
              <div className="bg-white border border-slate-200 rounded px-2.5 py-1.5">
                <span className="text-slate-500 block font-sans text-[11px]">Mobile HTTPS</span>
                <span className={qrDiagResult.https_mobile_ready ? 'text-emerald-700 font-bold' : 'text-amber-700 font-bold'}>
                  {qrDiagResult.https_mobile_ready ? 'READY' : 'NEEDS HTTPS'}
                </span>
              </div>
              <div className="bg-white border border-slate-200 rounded px-2.5 py-1.5">
                <span className="text-slate-500 block font-sans text-[11px]">A4 Sheet Count</span>
                <span className="text-royalblue font-bold">{qrDiagResult.calculated_a4_sheets} sheet(s)</span>
              </div>
              <div className="bg-white border border-slate-200 rounded px-2.5 py-1.5">
                <span className="text-slate-500 block font-sans text-[11px]">PDF Builder</span>
                <span className="text-emerald-700 font-bold">{qrDiagResult.generated_pdf_bytes} B</span>
              </div>
              <div className="bg-white border border-slate-200 rounded px-2.5 py-1.5">
                <span className="text-slate-500 block font-sans text-[11px]">Private Storage</span>
                <span className="text-emerald-700 font-bold">{qrDiagResult.storage_roundtrip_ok ? 'VERIFIED' : 'FAIL'}</span>
              </div>
              <div className="bg-white border border-slate-200 rounded px-2.5 py-1.5">
                <span className="text-slate-500 block font-sans text-[11px]">Auto-Print Guard</span>
                <span className="text-emerald-700 font-bold">
                  {qrDiagResult.auto_print_blocked_verified ? 'BLOCKED' : 'ERROR'}
                </span>
              </div>
            </div>
            {qrDiagResult.warning && (
              <div className="text-amber-900 bg-amber-50 border border-amber-200 rounded px-3 py-2">
                {qrDiagResult.warning}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 3. DETECTED WINDOWS 10 PRINTERS LIST */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-royalblue">Detected Windows 10 Printers</h2>
            <p className="text-xs text-slate-600">
              Live Windows Spooler inventory reported by the Local Print Agent. Click a button to map the exact Windows printer name without typos.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onRefreshDashboard()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh Printers
          </button>
        </div>

        {installedDetails.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                <tr>
                  <th className="py-2.5 px-4">Exact Windows Printer Name</th>
                  <th className="py-2.5 px-4">Driver &amp; Port</th>
                  <th className="py-2.5 px-4">Windows Status</th>
                  <th className="py-2.5 px-4">Assigned Role</th>
                  <th className="py-2.5 px-4">Quick Map</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {installedDetails.map((p) => {
                  const isBrother = p.name === settings.selected_printer_name;
                  const isEpson = p.name === settings.pvc_printer_name;
                  return (
                    <tr key={p.name} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-mono font-bold text-royalblue">
                        {p.name}
                        {p.is_default && <span className="ml-2 font-sans text-[11px] font-medium text-slate-500">(Windows Default)</span>}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">
                        <div>{p.driver_name || '—'}</div>
                        <div className="font-mono text-[11px] text-slate-500">{p.port_name || '—'}</div>
                      </td>
                      <td className="py-2.5 px-4">
                        <span className={p.online ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                          {p.online ? 'Online' : 'Offline / Attention'}
                        </span>
                        <div className="text-[11px] text-slate-500">{p.status_text}</div>
                      </td>
                      <td className="py-2.5 px-4 font-semibold">
                        {isBrother && <div className="text-royalblue">A4 Document Printer</div>}
                        {isEpson && <div className="text-saffron">PVC &amp; 4×6 Photo Printer</div>}
                        {!isBrother && !isEpson && <span className="text-slate-400 font-normal">Unassigned</span>}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busyKey === 'SAVE_BROTHER'}
                            onClick={() => {
                              setBrotherForm((prev) => ({ ...prev, selected_printer_name: p.name }));
                              void saveBrotherAndQrSettings({ selected_printer_name: p.name });
                            }}
                            className="px-2.5 py-1 text-[11px] font-semibold text-royalblue bg-white border border-royalblue/40 hover:bg-blue-50 rounded cursor-pointer"
                          >
                            Map as Brother A4
                          </button>
                          <button
                            type="button"
                            disabled={busyKey === 'SAVE_EPSON'}
                            onClick={() => {
                              setEpsonForm((prev) => ({ ...prev, pvc_printer_name: p.name }));
                              void saveEpsonSettings({ pvc_printer_name: p.name });
                            }}
                            className="px-2.5 py-1 text-[11px] font-semibold text-saffron bg-white border border-saffron/50 hover:bg-orange-50 rounded cursor-pointer"
                          >
                            Map as Epson PVC
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-5 bg-amber-50/70 text-xs text-amber-950 space-y-2">
            <p className="font-bold flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
              No Windows 10 Printers Reported Yet — Local Print Agent Not Connected
            </p>
            <p className="leading-relaxed">
              This web console runs in the cloud/server environment and never opens inbound ports to your office PC. To detect your exact installed Windows 10 printer names (Epson EcoTank L8050 and Brother DCP-B7640DWB) and enable live direct printing, run{' '}
              <code className="font-mono bg-white px-1.5 py-0.5 rounded border border-amber-200">print-agent\start_agent.bat</code> on your Windows 10 counter PC with{' '}
              <code className="font-mono bg-white px-1.5 py-0.5 rounded border border-amber-200">PRINT_AGENT_TOKEN</code> configured.
            </p>
            <p className="font-mono text-[11px] text-slate-700">
              Currently Saved Mapping → A4: <strong>{settings.selected_printer_name}</strong> · PVC/Photo:{' '}
              <strong>{settings.pvc_printer_name}</strong>
            </p>
          </div>
        )}
      </section>

      {/* 4. DUAL PRINTER MAPPING FORMS */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* BROTHER DCP-B7640DWB CARD */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void saveBrotherAndQrSettings();
          }}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 text-xs"
        >
          <div className="border-b border-slate-200 pb-3 flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-royalblue">Printer 2: Brother DCP-B7640DWB (A4 Document Printer)</h3>
              <p className="text-slate-500 mt-0.5">
                Handles A4 PDFs, customer QR JPG/PNG uploads, government application forms, and multi-page B&amp;W prints.
              </p>
            </div>
            <span className="font-mono text-[11px] font-bold text-royalblue shrink-0">A4 B&amp;W</span>
          </div>

          {agent.online && !diagnostics.brother_mapped_detected && (
            <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg p-3 leading-relaxed">
              <strong>Printer Not Detected:</strong> Configured name{' '}
              <code className="font-mono">{brotherForm.selected_printer_name}</code> was not found in Windows. Jobs will{' '}
              <strong>fail explicitly</strong> rather than printing to the wrong printer. Select a detected printer below.
            </div>
          )}

          <div className="space-y-3">
            {installedNames.length > 0 && (
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Select from Detected Windows Printers</label>
                <select
                  value={installedNames.includes(brotherForm.selected_printer_name) ? brotherForm.selected_printer_name : ''}
                  onChange={(e) => {
                    if (e.target.value) setBrotherForm({ ...brotherForm, selected_printer_name: e.target.value });
                  }}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white font-mono"
                >
                  <option value="">-- Choose detected Windows printer --</option>
                  {installedNames.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Exact Windows Printer Name (Manual Override)</label>
              <input
                type="text"
                required
                value={brotherForm.selected_printer_name}
                onChange={(e) => setBrotherForm({ ...brotherForm, selected_printer_name: e.target.value })}
                placeholder="Brother DCP-B7640DWB"
                className="w-full border border-slate-300 rounded-lg px-3 py-2 font-mono"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Connection</label>
                <select
                  value={brotherForm.printer_connection_mode}
                  onChange={(e) =>
                    setBrotherForm({ ...brotherForm, printer_connection_mode: e.target.value as 'USB' | 'WIFI' })
                  }
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white"
                >
                  <option value="WIFI">Wi-Fi / LAN</option>
                  <option value="USB">USB Cable</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Paper Size</label>
                <select
                  value={brotherForm.brother_paper_size}
                  onChange={(e) => setBrotherForm({ ...brotherForm, brother_paper_size: e.target.value })}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white"
                >
                  <option value="A4">A4 (210 × 297 mm)</option>
                  <option value="LEGAL">Legal (216 × 356 mm)</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Default Orientation</label>
                <select
                  value={brotherForm.brother_orientation}
                  onChange={(e) =>
                    setBrotherForm({ ...brotherForm, brother_orientation: e.target.value as 'PORTRAIT' | 'LANDSCAPE' })
                  }
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white"
                >
                  <option value="PORTRAIT">Portrait</option>
                  <option value="LANDSCAPE">Landscape</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Default Sides</label>
                <select
                  value={brotherForm.default_print_mode}
                  onChange={(e) =>
                    setBrotherForm({ ...brotherForm, default_print_mode: e.target.value as 'SIMPLEX' | 'DUPLEX' })
                  }
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white"
                >
                  <option value="SIMPLEX">Single-Sided (Simplex)</option>
                  <option value="DUPLEX">Double-Sided (Duplex)</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Monochrome Print Quality</label>
              <select
                value={brotherForm.brother_print_quality}
                onChange={(e) =>
                  setBrotherForm({
                    ...brotherForm,
                    brother_print_quality: e.target.value as 'DRAFT_BW' | 'STANDARD_BW' | 'HIGH_BW',
                  })
                }
                className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white"
              >
                <option value="STANDARD_BW">Standard 600 DPI (B&amp;W Fast)</option>
                <option value="HIGH_BW">High 1200 DPI (Forms &amp; Fine Print)</option>
                <option value="DRAFT_BW">Toner Saver / Draft</option>
              </select>
            </div>
          </div>

          <div className="pt-2 flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={busyKey === 'SAVE_BROTHER'}
              className="inline-flex items-center gap-1.5 px-4 py-2 font-semibold text-white bg-royalblue hover:bg-royalblue-dark disabled:opacity-60 rounded-lg cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              Save Brother Mapping
            </button>
            <button
              type="button"
              disabled={busyKey === 'TEST_BROTHER'}
              onClick={() => void handleTestBrotherA4()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 font-semibold text-royalblue bg-white border border-royalblue/40 hover:bg-blue-50 disabled:opacity-60 rounded-lg cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              Send A4 Test Print
            </button>
          </div>
        </form>

        {/* EPSON L8050 CARD */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void saveEpsonSettings();
          }}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 text-xs"
        >
          <div className="border-b border-slate-200 pb-3 flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-royalblue">Printer 1: Epson EcoTank L8050 (PVC Cards &amp; Passport Photos)</h3>
              <p className="text-slate-500 mt-0.5">
                Handles CR80 86×54 mm PVC ID Cards (Aadhaar, PAN, Jan Aadhaar, RC/DL/Farmer ID) and 4×6 Passport Photo sheets.
              </p>
            </div>
            <span className="font-mono text-[11px] font-bold text-saffron shrink-0">86×54 · 4×6</span>
          </div>

          {agent.online && !diagnostics.epson_mapped_detected && (
            <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg p-3 leading-relaxed">
              <strong>Printer Not Detected:</strong> Configured name{' '}
              <code className="font-mono">{epsonForm.pvc_printer_name}</code> was not found in Windows. PVC &amp; 4×6 jobs
              refuse silent fallback to Brother A4. Select your exact Epson L8050 Windows name below.
            </div>
          )}

          <div className="space-y-3">
            {installedNames.length > 0 && (
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Select from Detected Windows Printers</label>
                <select
                  value={installedNames.includes(epsonForm.pvc_printer_name) ? epsonForm.pvc_printer_name : ''}
                  onChange={(e) => {
                    if (e.target.value) setEpsonForm({ ...epsonForm, pvc_printer_name: e.target.value });
                  }}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white font-mono"
                >
                  <option value="">-- Choose detected Windows printer --</option>
                  {installedNames.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Exact Windows Printer Name (Manual Override)</label>
              <input
                type="text"
                required
                value={epsonForm.pvc_printer_name}
                onChange={(e) => setEpsonForm({ ...epsonForm, pvc_printer_name: e.target.value })}
                placeholder="EPSON L8050 Series"
                className="w-full border border-slate-300 rounded-lg px-3 py-2 font-mono"
              />
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-mono text-[11px] text-slate-700">
              PVC Locked Spec: 86 × 54 mm · Landscape · 300 DPI (1016 × 638 px) · 100% Scale · Inkjet PVC 0.76 mm · Epson ID Card Tray
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">PVC Print Quality</label>
                <select
                  value={epsonForm.pvc_print_quality}
                  onChange={(e) =>
                    setEpsonForm({ ...epsonForm, pvc_print_quality: e.target.value as 'STANDARD' | 'HIGH' | 'BEST_PHOTO' })
                  }
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white"
                >
                  <option value="STANDARD">Standard</option>
                  <option value="HIGH">High (Recommended PVC)</option>
                  <option value="BEST_PHOTO">Best Photo</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Passport Sheet Paper</label>
                <select
                  value={epsonForm.epson_passport_paper_size}
                  onChange={(e) => setEpsonForm({ ...epsonForm, epson_passport_paper_size: e.target.value })}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white"
                >
                  <option value="4x6 in (100x150mm)">4 × 6 in (100 × 150 mm Glossy)</option>
                  <option value="5x7 in (127x178mm)">5 × 7 in (127 × 178 mm Glossy)</option>
                </select>
              </div>
            </div>

            <label className="flex items-start gap-2 cursor-pointer text-slate-700">
              <input
                type="checkbox"
                checked={epsonForm.pvc_tray_verified}
                onChange={(e) => setEpsonForm({ ...epsonForm, pvc_tray_verified: e.target.checked })}
                className="mt-0.5"
              />
              <span>Epson-supported ID Card Tray &amp; 54×86 mm driver form verified on Windows 10</span>
            </label>
          </div>

          <div className="pt-2 flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={busyKey === 'SAVE_EPSON'}
              className="inline-flex items-center gap-1.5 px-4 py-2 font-semibold text-white bg-royalblue hover:bg-royalblue-dark disabled:opacity-60 rounded-lg cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              Save Epson Mapping
            </button>
            <button
              type="button"
              disabled={epsonBusy}
              onClick={() => void onDispatchEpsonTest()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 font-semibold text-white bg-saffron hover:bg-saffron-dark disabled:opacity-60 rounded-lg cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              Send PVC Test Print
            </button>
          </div>
        </form>
      </div>

      {/* 5. PERMANENT COUNTER QR PUBLIC URL */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h3 className="text-sm font-bold text-royalblue flex items-center gap-1.5">
              <QrCode className="w-4 h-4 text-saffron" />
              Permanent Counter QR Target URL (Android &amp; iPhone Mobile Scanning)
            </h3>
            <p className="text-slate-600 mt-0.5">
              Pin your live public HTTPS address here so the Desk QR Standee never breaks or points to localhost. Separate from your UPI Payment QR.
            </p>
          </div>
          {typeof window !== 'undefined' && /^https:\/\//i.test(window.location.origin) && (
            <button
              type="button"
              onClick={() => setBrotherForm((prev) => ({ ...prev, public_counter_url: window.location.origin }))}
              className="text-xs font-semibold text-royalblue hover:underline cursor-pointer"
            >
              Use Current HTTPS Origin
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="url"
            value={brotherForm.public_counter_url}
            onChange={(e) => setBrotherForm({ ...brotherForm, public_counter_url: e.target.value })}
            placeholder="https://counter.avirajgyansetu.com"
            className="flex-1 min-w-[260px] border border-slate-300 rounded-lg px-3 py-2 font-mono text-xs"
          />
          <button
            type="button"
            disabled={busyKey === 'SAVE_BROTHER'}
            onClick={() => void saveBrotherAndQrSettings()}
            className="inline-flex items-center gap-1.5 px-4 py-2 font-semibold text-white bg-royalblue hover:bg-royalblue-dark disabled:opacity-60 rounded-lg cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            Save QR URL
          </button>
        </div>
        <p className="text-[11px] text-slate-500 font-mono break-all">
          Active Scan Target: {effectiveQrBase}/?source=counter-qr
        </p>
      </section>

      {/* 6. DIRECT / TEST & PASSPORT PRINT QUEUE */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-royalblue">Brother Test Prints &amp; Epson 4×6 Passport Queue</h3>
            <p className="text-xs text-slate-500">
              Separate spooler tracking (`QUEUED`, `DISPATCHED`, `PRINTING`, `SPOOLER_SUBMITTED`, `COMPLETED`, `FAILED`) — kept isolated from customer revenue orders.
            </p>
          </div>
        </div>
        {direct_print_jobs.length === 0 ? (
          <p className="p-5 text-xs text-slate-500">
            No Brother test prints or Epson 4×6 Passport sheets queued yet. Use the Test Print button above or Passport Photo Maker to dispatch.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                <tr>
                  <th className="py-2.5 px-4">Job Code</th>
                  <th className="py-2.5 px-4">Type &amp; Paper</th>
                  <th className="py-2.5 px-4">Mapped Printer</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Spooler / Diagnostic</th>
                  <th className="py-2.5 px-4">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {direct_print_jobs.map((job) => (
                  <tr key={job.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 font-mono font-bold text-royalblue whitespace-nowrap">
                      {job.job_code}
                      <div className="text-[11px] font-normal text-slate-500">
                        {new Date(job.created_at).toLocaleString('en-IN')}
                      </div>
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-slate-800">
                        {job.job_type === 'BROTHER_TEST_PDF'
                          ? 'Brother A4 Calibration Test PDF'
                          : job.job_type === 'PASSPORT_4X6_SHEET'
                            ? 'Epson 4×6 Passport Photo Sheet'
                            : 'Admin Direct PDF'}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        {job.paper_size} · {job.orientation} · {job.copies}x
                      </div>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-700">{job.assigned_printer}</td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <span className={getStatusColorClass(job.job_status)}>{formatStatusLabel(job.job_status)}</span>
                      {job.spooler_job_id && (
                        <div className="text-[11px] font-mono text-slate-500">Spooler #{job.spooler_job_id}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 max-w-xs break-words">
                      {job.spooler_message || 'Awaiting Windows Local Print Agent'}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        {job.job_status === 'FAILED' && (
                          <button
                            type="button"
                            disabled={busyKey === `DIRECT_${job.id}`}
                            onClick={() => void handleDirectJobAction(job, 'retry')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Retry
                          </button>
                        )}
                        {['QUEUED', 'DISPATCHED', 'FAILED'].includes(job.job_status) && (
                          <button
                            type="button"
                            disabled={busyKey === `DIRECT_${job.id}`}
                            onClick={() => void handleDirectJobAction(job, 'cancel')}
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
      </section>

      {/* 7. FAILED JOBS & DIAGNOSTIC ERRORS */}
      {diagnostics.failed_jobs.length > 0 && (
        <section className="bg-white border border-red-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 bg-red-50 border-b border-red-200 flex items-center gap-2">
            <XCircle className="w-4 h-4 text-red-700" />
            <h3 className="text-sm font-bold text-red-900">
              Failed Print Jobs &amp; Spooler Errors ({diagnostics.failed_jobs.length})
            </h3>
          </div>
          <div className="divide-y divide-red-100 text-xs">
            {diagnostics.failed_jobs.map((fj, idx) => (
              <div key={`${fj.source}-${fj.id}-${idx}`} className="px-5 py-3 flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="font-mono font-bold text-red-800">
                    [{fj.source}] {fj.job_code} → {fj.printer_name}
                  </div>
                  <p className="text-red-700">{fj.error_message}</p>
                </div>
                <span className="font-mono text-[11px] text-slate-500">
                  {new Date(fj.updated_at).toLocaleString('en-IN')}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* SECURITY & ROUTING GUARANTEE NOTE */}
      <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-xs text-slate-600 flex items-start gap-2.5">
        <ShieldCheck className="w-4 h-4 text-royalblue shrink-0 mt-0.5" />
        <p>
          <strong>Strict Dual-Printer Isolation:</strong> Customer QR A4 orders route exclusively to your mapped Brother A4 printer (unless Admin explicitly overrides in Print Preview). PVC 86×54 mm ID cards and 4×6 Passport sheets route exclusively to Epson EcoTank L8050 with silent A4 fallback blocked. Scanning or uploading a document never auto-prints.
        </p>
      </div>
    </div>
  );
};
