import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowDownToLine,
  ArrowLeftRight,
  Check,
  FileText,
  FlipHorizontal2,
  Lock,
  Printer,
  RotateCcw,
  RotateCw,
  Save,
  Sparkles,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { VisualCropStage } from './VisualCropStage';
import { apiRequest, formatRupees } from '../lib/api';
import {
  autoDetectFarmerFrontAndBack,
  computeConservativeAutoEnhance,
  DEFAULT_FULL_QUAD,
  exportFarmerCardJpg300Dpi,
  generateEpsonTrayCardPdfBytes,
  generateFarmerA4SheetPdf,
  generateFarmerBothJpgZip,
  generateSingleCardPdfBytes,
  loadFarmerSourcePages,
  renderExtractedFarmerCardToCanvas,
  type FarmerCardSide,
  type FarmerCardSideEdit,
  type FarmerSourcePage,
} from '../lib/farmerIdExtractorEngine';
import {
  getCardDimensions,
  triggerBlobDownload,
  type IdCardOrientation,
} from '../lib/idCardEngine';
import { NEUTRAL_CARD_ADJUSTMENTS, quadToBoundingCrop, cropRectToQuad } from '../lib/pvcImageProcessing';
import type { ActiveCustomerOrderSession } from '../types';

interface FarmerIdPdfExtractorProps {
  isAdmin?: boolean;
  adminToken?: string;
  epsonPrinterName?: string;
  brotherPrinterName?: string;
  agentOnline?: boolean;
  epsonOnline?: boolean;
  brotherOnline?: boolean;
  trayVerified?: boolean;
  pricePerSheetPaise?: number;
  onOrderCreated?: (session: ActiveCustomerOrderSession) => void;
  onRefreshDashboard?: () => void;
}

const STEPS = [
  'Upload PDF',
  'Auto Detect',
  'Auto Crop',
  'Auto Enhance',
  'Preview',
  'Download / Print',
];

const INITIAL_SIDE_EDIT: FarmerCardSideEdit = {
  pageNumber: 1,
  quad: { ...DEFAULT_FULL_QUAD },
  rotationDeg: 0,
  zoom: 1,
  adjustments: { ...NEUTRAL_CARD_ADJUSTMENTS },
  confidence: 0,
  uncertain: false,
  cropReason: '',
};

export const FarmerIdPdfExtractor: React.FC<FarmerIdPdfExtractorProps> = ({
  isAdmin = false,
  adminToken = '',
  epsonPrinterName = 'EPSON L8050 Series',
  brotherPrinterName = 'Brother DCP-B7640DWB',
  agentOnline = false,
  epsonOnline = false,
  brotherOnline = false,
  trayVerified = false,
  pricePerSheetPaise = 1000,
  onOrderCreated,
  onRefreshDashboard,
}) => {
  const [originalFile, setOriginalFile] = useState<File | null>(null);
  const [sourceType, setSourceType] = useState<'pdf' | 'jpeg' | 'png'>('pdf');
  const [pages, setPages] = useState<FarmerSourcePage[]>([]);
  const [totalPdfPages, setTotalPdfPages] = useState(0);
  const [passwordNeeded, setPasswordNeeded] = useState(false);
  const [pdfPassword, setPdfPassword] = useState('');

  const [frontEdit, setFrontEdit] = useState<FarmerCardSideEdit>({ ...INITIAL_SIDE_EDIT });
  const [backEdit, setBackEdit] = useState<FarmerCardSideEdit>({ ...INITIAL_SIDE_EDIT });
  const [activeSide, setActiveSide] = useState<FarmerCardSide>('FRONT');
  const [orientation, setOrientation] = useState<IdCardOrientation>('LANDSCAPE');
  const [jpegQuality, setJpegQuality] = useState(98);
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [detectionSummary, setDetectionSummary] = useState('');
  const [currentStep, setCurrentStep] = useState(0);

  // Separate optional upload for Back image if only 1 card uploaded
  const [extraBackPage, setExtraBackPage] = useState<FarmerSourcePage | null>(null);

  // Private save session token (strictly in React memory for customers)
  const [customerSaveToken, setCustomerSaveToken] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerMobile, setCustomerMobile] = useState('');

  // Print preview & Epson L8050 manual flip modal
  const [epsonModalOpen, setEpsonModalOpen] = useState(false);
  const [frontPreviewUrl, setFrontPreviewUrl] = useState('');
  const [backPreviewUrl, setBackPreviewUrl] = useState('');
  const [traySafetyChecked, setTraySafetyChecked] = useState(trayVerified);
  const [manualFlipConfirmed, setManualFlipConfirmed] = useState(false);
  const [printQuality, setPrintQuality] = useState<'STANDARD' | 'HIGH' | 'BEST_PHOTO'>('HIGH');
  const [paymentMode, setPaymentMode] = useState<'CASH' | 'UPI_QR' | 'UNPAID'>('CASH');
  const [frontJobCode, setFrontJobCode] = useState('');

  // Busy & alerts
  const [busyMsg, setBusyMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const frontOutCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const backOutCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const dims = useMemo(() => getCardDimensions(orientation), [orientation]);

  useEffect(() => {
    setTraySafetyChecked(trayVerified);
  }, [trayVerified]);

  const getPageForSide = (side: FarmerCardSide, pageNumber: number): FarmerSourcePage | null => {
    if (side === 'BACK' && extraBackPage && pageNumber === -1) return extraBackPage;
    return pages.find((p) => p.pageNumber === pageNumber) || pages[0] || null;
  };

  const activeEdit = activeSide === 'FRONT' ? frontEdit : backEdit;
  const setActiveEdit = (updater: (prev: FarmerCardSideEdit) => FarmerCardSideEdit) => {
    if (activeSide === 'FRONT') setFrontEdit(updater);
    else setBackEdit(updater);
  };
  const activeSourcePage = getPageForSide(activeSide, activeEdit.pageNumber);

  // Render live Front & Back CR80 output canvases
  useEffect(() => {
    const fPage = getPageForSide('FRONT', frontEdit.pageNumber);
    if (fPage && frontOutCanvasRef.current) {
      const effectiveEdit = compareOriginal
        ? { ...frontEdit, adjustments: { ...NEUTRAL_CARD_ADJUSTMENTS } }
        : frontEdit;
      void renderExtractedFarmerCardToCanvas(fPage.previewDataUrl, effectiveEdit, orientation, frontOutCanvasRef.current);
    }
  }, [pages, extraBackPage, frontEdit, orientation, compareOriginal]);

  useEffect(() => {
    const bPage = getPageForSide('BACK', backEdit.pageNumber);
    if (bPage && backOutCanvasRef.current) {
      const effectiveEdit = compareOriginal
        ? { ...backEdit, adjustments: { ...NEUTRAL_CARD_ADJUSTMENTS } }
        : backEdit;
      void renderExtractedFarmerCardToCanvas(bPage.previewDataUrl, effectiveEdit, orientation, backOutCanvasRef.current);
    }
  }, [pages, extraBackPage, backEdit, orientation, compareOriginal]);

  // One-click pipeline: Upload -> Auto Detect -> Auto Crop -> Auto Enhance -> Preview
  const processFile = async (file: File, password?: string) => {
    setErrorMsg('');
    setStatusMsg('');
    setPasswordNeeded(false);
    setBusyMsg('Loading original file locally...');
    setCurrentStep(1);
    setFrontJobCode('');
    setManualFlipConfirmed(false);
    setExtraBackPage(null);

    try {
      const loaded = await loadFarmerSourcePages(file, password);
      setOriginalFile(file);
      setSourceType(loaded.sourceType);
      setPages(loaded.pages);
      setTotalPdfPages(loaded.numPages);

      setBusyMsg('Detecting Front & Back card boundaries...');
      setCurrentStep(2);
      const detected = autoDetectFarmerFrontAndBack(loaded.pages, loaded.sourceType);
      setFrontEdit(detected.front);
      setBackEdit(detected.back);
      setDetectionSummary(detected.summary);

      // Conservative color-preserving auto-enhance
      setBusyMsg('Applying gentle color-preserving enhancement...');
      setCurrentStep(3);
      const fPage = loaded.pages.find((p) => p.pageNumber === detected.front.pageNumber) || loaded.pages[0];
      const bPage = loaded.pages.find((p) => p.pageNumber === detected.back.pageNumber) || loaded.pages[0];

      const [fAdj, bAdj] = await Promise.all([
        fPage ? computeConservativeAutoEnhance(fPage.previewDataUrl, detected.front.quad).catch(() => NEUTRAL_CARD_ADJUSTMENTS) : NEUTRAL_CARD_ADJUSTMENTS,
        bPage ? computeConservativeAutoEnhance(bPage.previewDataUrl, detected.back.quad).catch(() => NEUTRAL_CARD_ADJUSTMENTS) : NEUTRAL_CARD_ADJUSTMENTS,
      ]);

      setFrontEdit((prev) => ({ ...prev, adjustments: fAdj }));
      setBackEdit((prev) => ({ ...prev, adjustments: bAdj }));
      setActiveSide('FRONT');
      setCurrentStep(4);

      if (detected.front.uncertain || detected.back.uncertain) {
        setStatusMsg('Detection finished with low confidence on at least one side — please verify the 4 crop corners before downloading or printing.');
      } else {
        setStatusMsg('Auto-detected, cropped & enhanced both Farmer ID sides cleanly. Review previews before downloading or printing.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to process file.';
      if (msg === 'PDF_PASSWORD_REQUIRED' || msg === 'PDF_PASSWORD_INCORRECT') {
        setOriginalFile(file);
        setPasswordNeeded(true);
        setErrorMsg(
          msg === 'PDF_PASSWORD_INCORRECT'
            ? 'Incorrect PDF password. Try again (password stays strictly in your browser).'
            : 'This PDF is password protected. Enter the password locally to extract cards.',
        );
      } else {
        setErrorMsg(msg);
      }
      setCurrentStep(0);
    } finally {
      setBusyMsg('');
    }
  };

  const handleUploadExtraBack = async (file: File | undefined) => {
    if (!file) return;
    setErrorMsg('');
    setBusyMsg('Loading separate Back image...');
    try {
      const loaded = await loadFarmerSourcePages(file);
      if (loaded.pages[0]) {
        const extra = { ...loaded.pages[0], pageNumber: -1 };
        setExtraBackPage(extra);
        const det = autoDetectFarmerFrontAndBack([loaded.pages[0]], loaded.sourceType);
        const adj = await computeConservativeAutoEnhance(extra.previewDataUrl, det.front.quad).catch(() => NEUTRAL_CARD_ADJUSTMENTS);
        setBackEdit({ ...det.front, pageNumber: -1, adjustments: adj });
        setActiveSide('BACK');
        setStatusMsg('Separate Back side loaded and framed.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load Back image.');
    } finally {
      setBusyMsg('');
    }
  };

  const handleSwapFrontBack = () => {
    const prevF = frontEdit;
    const prevB = backEdit;
    setFrontEdit(prevB);
    setBackEdit(prevF);
    setStatusMsg('Swapped Front and Back assignments.');
  };

  const handleResetAndRebuild = async () => {
    if (!originalFile) return;
    await processFile(originalFile, pdfPassword || undefined);
  };

  const handleAutoEnhanceActive = async () => {
    if (!activeSourcePage) return;
    setBusyMsg(`Enhancing ${activeSide} side...`);
    try {
      const adj = await computeConservativeAutoEnhance(activeSourcePage.previewDataUrl, activeEdit.quad);
      setActiveEdit((p) => ({ ...p, adjustments: adj }));
      setCompareOriginal(false);
      setStatusMsg(`Applied conservative auto-enhancement to ${activeSide} side (original colors preserved).`);
    } catch {
      setErrorMsg('Auto-enhance failed.');
    } finally {
      setBusyMsg('');
    }
  };

  const exportPairJpgs = async () => {
    const fPage = getPageForSide('FRONT', frontEdit.pageNumber);
    const bPage = getPageForSide('BACK', backEdit.pageNumber);
    if (!fPage || !bPage) throw new Error('Upload a Farmer ID PDF or image first.');
    const [frontJpg, backJpg] = await Promise.all([
      exportFarmerCardJpg300Dpi(fPage.previewDataUrl, frontEdit, orientation, jpegQuality),
      exportFarmerCardJpg300Dpi(bPage.previewDataUrl, backEdit, orientation, jpegQuality),
    ]);
    return { frontJpg, backJpg };
  };

  const handleDownloadFrontJpg = async () => {
    const fPage = getPageForSide('FRONT', frontEdit.pageNumber);
    if (!fPage) return;
    setBusyMsg('Exporting Front JPG (300 DPI)...');
    setErrorMsg('');
    try {
      const bytes = await exportFarmerCardJpg300Dpi(fPage.previewDataUrl, frontEdit, orientation, jpegQuality);
      triggerBlobDownload(bytes, 'image/jpeg', `farmer_id_FRONT_${dims.widthMm}x${dims.heightMm}mm_300DPI.jpg`);
      setCurrentStep(5);
      setStatusMsg(`Front JPG downloaded (${dims.widthPx}×${dims.heightPx} px · 300 DPI · ${jpegQuality}%).`);
    } catch {
      setErrorMsg('Front JPG export failed.');
    } finally {
      setBusyMsg('');
    }
  };

  const handleDownloadBackJpg = async () => {
    const bPage = getPageForSide('BACK', backEdit.pageNumber);
    if (!bPage) return;
    setBusyMsg('Exporting Back JPG (300 DPI)...');
    setErrorMsg('');
    try {
      const bytes = await exportFarmerCardJpg300Dpi(bPage.previewDataUrl, backEdit, orientation, jpegQuality);
      triggerBlobDownload(bytes, 'image/jpeg', `farmer_id_BACK_${dims.widthMm}x${dims.heightMm}mm_300DPI.jpg`);
      setCurrentStep(5);
      setStatusMsg(`Back JPG downloaded (${dims.widthPx}×${dims.heightPx} px · 300 DPI · ${jpegQuality}%).`);
    } catch {
      setErrorMsg('Back JPG export failed.');
    } finally {
      setBusyMsg('');
    }
  };

  const handleDownloadBothZip = async () => {
    setBusyMsg('Packaging Front & Back JPG (ZIP)...');
    setErrorMsg('');
    try {
      const { frontJpg, backJpg } = await exportPairJpgs();
      const zip = await generateFarmerBothJpgZip(frontJpg, backJpg, 'farmer_id');
      triggerBlobDownload(zip, 'application/zip', 'farmer_id_FRONT_BACK_300DPI.zip');
      setCurrentStep(5);
      setStatusMsg('Both Front & Back 300 DPI JPGs downloaded in ZIP.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'ZIP download failed.');
    } finally {
      setBusyMsg('');
    }
  };

  const handleDownloadCr80Pdf = async () => {
    setBusyMsg('Building Print-Ready CR80 PDF...');
    setErrorMsg('');
    try {
      const { frontJpg, backJpg } = await exportPairJpgs();
      const pdfBytes = await generateSingleCardPdfBytes(frontJpg, backJpg, orientation);
      triggerBlobDownload(pdfBytes, 'application/pdf', `farmer_id_CR80_${dims.widthMm}x${dims.heightMm}mm.pdf`);
      setCurrentStep(5);
      setStatusMsg(`Print-Ready CR80 PDF downloaded (${dims.widthMm}×${dims.heightMm} mm · 2 pages: Front & Back).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'PDF generation failed.');
    } finally {
      setBusyMsg('');
    }
  };

  const handleDownloadA4Pdf = async () => {
    setBusyMsg('Building A4 Front & Back PDF...');
    setErrorMsg('');
    try {
      const { frontJpg, backJpg } = await exportPairJpgs();
      const pdfBytes = await generateFarmerA4SheetPdf(frontJpg, backJpg, orientation);
      triggerBlobDownload(pdfBytes, 'application/pdf', 'farmer_id_A4_PRINT_READY.pdf');
      setCurrentStep(5);
      setStatusMsg('A4 Print-Ready PDF downloaded (Front & Back at exact CR80 scale on A4).');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'A4 PDF generation failed.');
    } finally {
      setBusyMsg('');
    }
  };

  const handleSavePrivately = async () => {
    setBusyMsg('Saving privately to counter storage...');
    setErrorMsg('');
    try {
      const { frontJpg, backJpg } = await exportPairJpgs();
      const pdfBytes = await generateSingleCardPdfBytes(frontJpg, backJpg, orientation);
      const form = new FormData();
      form.append('category', 'FARMER_ID');
      form.append('orientation', orientation);
      form.append('is_sample', 'true'); // Extracted copy preserved cleanly without claiming govt verification
      form.append('auth_attested', 'true');
      form.append('holder_label', 'Farmer ID Extraction');
      form.append('organization_label', 'Farmer Registry Extract');
      form.append('front_jpg', new Blob([frontJpg as BlobPart], { type: 'image/jpeg' }), 'front.jpg');
      form.append('back_jpg', new Blob([backJpg as BlobPart], { type: 'image/jpeg' }), 'back.jpg');
      form.append('card_pdf', new Blob([pdfBytes as BlobPart], { type: 'application/pdf' }), 'card.pdf');

      const headers: Record<string, string> = {};
      if (!isAdmin && customerSaveToken) headers['x-idcard-token'] = customerSaveToken;
      const res = await apiRequest<{ record: { card_code: string }; customer_token?: string }>(
        '/api/id-cards/save',
        { method: 'POST', body: form, headers },
        isAdmin && adminToken ? { adminToken } : undefined,
      );
      if (res.customer_token) setCustomerSaveToken(res.customer_token);
      setStatusMsg(`Saved privately as ${res.record.card_code} (isolated session, no public exposure).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Private save failed.');
    } finally {
      setBusyMsg('');
    }
  };

  // Brother DCP-B7640DWB A4 Print Integration (existing payment/approval flow preserved!)
  const handleSendA4ToBrother = async () => {
    setBusyMsg('Preparing A4 PDF for Brother DCP-B7640DWB...');
    setErrorMsg('');
    try {
      const { frontJpg, backJpg } = await exportPairJpgs();
      const a4Pdf = await generateFarmerA4SheetPdf(frontJpg, backJpg, orientation);
      const pdfFile = new File([a4Pdf as BlobPart], 'farmer_id_a4.pdf', { type: 'application/pdf' });

      if (isAdmin && adminToken) {
        const form = new FormData();
        form.append('scanner_pdf', pdfFile);
        form.append('paper_size', 'A4');
        form.append('printer_name', brotherPrinterName);
        form.append('copies', '1');
        form.append('print_mode', 'SIMPLEX');
        form.append('payment_mode', paymentMode);
        form.append('idempotency_key', `frm-a4-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
        const res = await apiRequest<{ message: string }>('/api/admin/scanner-print/dispatch', { method: 'POST', body: form }, { adminToken });
        setStatusMsg(res.message);
        onRefreshDashboard?.();
      } else {
        const form = new FormData();
        form.append('copies', '1');
        form.append('print_mode', 'SIMPLEX');
        if (customerName.trim()) form.append('customer_name', customerName.trim());
        if (customerMobile.trim()) form.append('customer_mobile', customerMobile.trim());
        form.append('doc_0', pdfFile);
        form.append(
          'manifest',
          JSON.stringify([
            {
              kind: 'SINGLE',
              docCategory: 'GENERAL',
              displayName: 'Farmer ID (A4 Front & Back)',
              fileField: 'doc_0',
            },
          ]),
        );
        const res = await apiRequest<{
          customer_token: string;
          order: ActiveCustomerOrderSession['order'];
          items: ActiveCustomerOrderSession['items'];
        }>('/api/counter/orders', { method: 'POST', body: form });
        setStatusMsg(
          `Order ${res.order.order_code} created (${formatRupees(res.order.total_amount_paise)}). Complete payment & wait for Admin approval — nothing prints automatically.`,
        );
        onOrderCreated?.({ token: res.customer_token, order: res.order, items: res.items });
      }
      setCurrentStep(5);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to submit A4 print order.');
    } finally {
      setBusyMsg('');
    }
  };

  // Epson L8050 PVC Print Preview & Dispatch
  const handleOpenEpsonModal = async () => {
    const fPage = getPageForSide('FRONT', frontEdit.pageNumber);
    const bPage = getPageForSide('BACK', backEdit.pageNumber);
    if (!fPage || !bPage) return;
    setBusyMsg('Preparing Epson L8050 PVC preview...');
    try {
      const fc = document.createElement('canvas');
      const bc = document.createElement('canvas');
      await Promise.all([
        renderExtractedFarmerCardToCanvas(fPage.previewDataUrl, frontEdit, orientation, fc),
        renderExtractedFarmerCardToCanvas(bPage.previewDataUrl, backEdit, orientation, bc),
      ]);
      setFrontPreviewUrl(fc.toDataURL('image/jpeg', 0.94));
      setBackPreviewUrl(bc.toDataURL('image/jpeg', 0.94));
      fc.width = 0; fc.height = 0; bc.width = 0; bc.height = 0;
      setEpsonModalOpen(true);
    } catch {
      setErrorMsg('Failed to prepare Epson L8050 preview.');
    } finally {
      setBusyMsg('');
    }
  };

  const handleDispatchEpsonPvc = async (side: FarmerCardSide) => {
    if (!isAdmin || !adminToken) return;
    if (!traySafetyChecked) {
      setErrorMsg('Confirm Epson L8050 ID Card Tray & white coated PVC card (0.76 mm) are loaded.');
      return;
    }
    if (side === 'BACK' && !manualFlipConfirmed) {
      setErrorMsg('Wait for Front ink to dry, flip the PVC card left-to-right, and tick the manual flip confirmation box.');
      return;
    }
    setBusyMsg(`Queueing ${side} side to Epson L8050 (strict CR80)...`);
    setErrorMsg('');
    try {
      const page = getPageForSide(side, side === 'FRONT' ? frontEdit.pageNumber : backEdit.pageNumber);
      if (!page) throw new Error('Source page missing.');
      const jpg = await exportFarmerCardJpg300Dpi(
        page.previewDataUrl,
        side === 'FRONT' ? frontEdit : backEdit,
        orientation,
        jpegQuality,
      );
      const trayPdf = await generateEpsonTrayCardPdfBytes(jpg, orientation);

      const form = new FormData();
      form.append('card_pdf', new Blob([trayPdf as BlobPart], { type: 'application/pdf' }), `farmer_${side.toLowerCase()}.pdf`);
      form.append('side', side);
      form.append('doc_type', 'FARMER_ID_EXTRACTED');
      form.append('printer_name', epsonPrinterName);
      form.append('print_quality', printQuality);
      form.append('payment_mode', paymentMode);
      form.append('tray_safety_confirmed', 'true');
      form.append('two_pass_mode', side === 'BACK' ? 'true' : 'false');
      form.append('manual_flip_confirmed', side === 'BACK' && manualFlipConfirmed ? 'true' : 'false');
      form.append('idempotency_key', `farmer-${side}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);

      const res = await apiRequest<{ job: { job_code: string; assigned_printer: string } }>(
        '/api/admin/pvc-print/dispatch',
        { method: 'POST', body: form },
        { adminToken },
      );

      if (side === 'FRONT') {
        setFrontJobCode(res.job.job_code);
        setManualFlipConfirmed(false);
        setStatusMsg(`Front PVC card queued (${res.job.job_code}) to ${res.job.assigned_printer} at strict CR80 86×54 mm.`);
      } else {
        setStatusMsg(`Back PVC card queued (${res.job.job_code}) to ${res.job.assigned_printer} at strict CR80 86×54 mm.`);
      }
      setCurrentStep(5);
      onRefreshDashboard?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `Epson L8050 ${side} dispatch failed.`);
    } finally {
      setBusyMsg('');
    }
  };

  const cropRatio = orientation === 'LANDSCAPE' ? 86 / 54 : 54 / 86;

  return (
    <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-5 space-y-5">
      {/* Header & Authenticity Notice */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-royalblue">
            Farmer ID PDF Auto Card Extractor
          </h1>
          <p className="text-xs text-slate-600 mt-1 tabular-nums">
            Rajasthan Farmer Registry PDF / JPG / PNG · Front &amp; Back Auto-Detection · CR80 {dims.widthMm} × {dims.heightMm} mm · 300 DPI · Local Private Processing
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex p-1 bg-slate-100 rounded-lg text-xs font-semibold">
            <button
              type="button"
              onClick={() => setOrientation('LANDSCAPE')}
              className={`px-3 py-1.5 rounded-md cursor-pointer whitespace-nowrap ${
                orientation === 'LANDSCAPE' ? 'bg-white text-royalblue shadow-xs' : 'text-slate-600'
              }`}
            >
              Landscape 86×54
            </button>
            <button
              type="button"
              onClick={() => setOrientation('PORTRAIT')}
              className={`px-3 py-1.5 rounded-md cursor-pointer whitespace-nowrap ${
                orientation === 'PORTRAIT' ? 'bg-white text-royalblue shadow-xs' : 'text-slate-600'
              }`}
            >
              Portrait 54×86
            </button>
          </div>
          {originalFile && (
            <button
              type="button"
              onClick={() => void handleResetAndRebuild()}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg text-xs font-semibold text-slate-800 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset &amp; Rebuild
            </button>
          )}
        </div>
      </div>

      {/* One-Click Workflow Progress */}
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 px-1">
        {STEPS.map((label, idx) => (
          <React.Fragment key={label}>
            <span className={idx <= currentStep ? 'text-royalblue font-bold' : ''}>
              {idx + 1}. {label}
            </span>
            {idx < STEPS.length - 1 && <span aria-hidden="true">→</span>}
          </React.Fragment>
        ))}
      </div>

      {/* Authenticity & Privacy Reminder */}
      <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5 flex items-start gap-2.5 text-xs text-amber-950">
        <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
        <p>
          Extracts and crops existing user-supplied official cards strictly inside your browser without altering details, photos, numbers, or QR codes. Never generates fake government-issued IDs and never claims independent verification. Files are never sent to external AI services.
        </p>
      </div>

      {errorMsg && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-4 py-2.5 rounded-lg text-xs font-medium flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg('')} className="cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
      )}
      {statusMsg && (
        <div role="status" className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-4 py-2.5 rounded-lg text-xs font-medium flex items-center justify-between gap-2">
          <span>{statusMsg}</span>
          <button type="button" onClick={() => setStatusMsg('')} className="cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
      )}
      {busyMsg && (
        <div className="bg-blue-50 border border-blue-200 text-royalblue px-4 py-2.5 rounded-lg text-xs font-semibold">
          {busyMsg}
        </div>
      )}

      {/* Password prompt for encrypted PDFs */}
      {passwordNeeded && originalFile && (
        <div className="bg-white border border-amber-300 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center gap-3">
          <input
            type="password"
            value={pdfPassword}
            onChange={(e) => setPdfPassword(e.target.value)}
            placeholder="Enter PDF password locally"
            className="flex-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
          />
          <button
            type="button"
            onClick={() => void processFile(originalFile, pdfPassword)}
            className="px-4 py-2 bg-royalblue text-white rounded-lg text-xs font-semibold cursor-pointer"
          >
            Unlock &amp; Extract
          </button>
        </div>
      )}

      {/* Upload Dropzone */}
      {pages.length === 0 ? (
        <label
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f) void processFile(f);
          }}
          className="block bg-white border-2 border-dashed border-slate-300 hover:border-saffron rounded-xl p-10 text-center cursor-pointer transition-colors"
        >
          <Upload className="w-8 h-8 text-royalblue mx-auto mb-3" />
          <p className="text-base font-bold text-slate-900">
            Upload Rajasthan Farmer Registry PDF or Card Image
          </p>
          <p className="text-xs text-slate-500 mt-1">
            Supports scanned &amp; digital PDFs (single or multi-page), JPG, JPEG, and PNG · Original file stays untouched
          </p>
          <span className="inline-flex items-center gap-2 mt-4 px-5 py-2.5 bg-saffron hover:bg-saffron-dark text-white text-xs font-bold rounded-lg">
            Select File to Auto-Extract
          </span>
          <input
            type="file"
            accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void processFile(f);
              e.target.value = '';
            }}
          />
        </label>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* LEFT / CENTER: Interactive 4-Corner Manual Crop & Adjustments */}
          <section className="xl:col-span-7 bg-white border border-slate-200 rounded-xl p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex p-1 bg-slate-100 rounded-lg text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setActiveSide('FRONT')}
                  className={`px-3.5 py-1.5 rounded-md cursor-pointer ${activeSide === 'FRONT' ? 'bg-white text-royalblue shadow-xs' : 'text-slate-600'}`}
                >
                  Front Crop {frontEdit.confidence > 0 ? `(${frontEdit.confidence}%)` : ''}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveSide('BACK')}
                  className={`px-3.5 py-1.5 rounded-md cursor-pointer ${activeSide === 'BACK' ? 'bg-white text-royalblue shadow-xs' : 'text-slate-600'}`}
                >
                  Back Crop {backEdit.confidence > 0 ? `(${backEdit.confidence}%)` : ''}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={handleSwapFrontBack}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-200 rounded-lg hover:bg-slate-50 font-semibold text-slate-700 cursor-pointer"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  Swap Front / Back
                </button>
                <label className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-200 rounded-lg hover:bg-slate-50 font-semibold text-slate-700 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  New File
                  <input
                    type="file"
                    accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void processFile(f);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            </div>

            {detectionSummary && (
              <p className="text-xs text-slate-600">
                {detectionSummary}
                {totalPdfPages > 1 ? ` · PDF has ${totalPdfPages} pages` : ''}
                {sourceType !== 'pdf' ? ' · Single image input' : ''}
              </p>
            )}

            {/* Low-confidence manual crop warning */}
            {activeEdit.uncertain && (
              <div className="bg-amber-50 border border-amber-300 rounded-lg px-3 py-2 flex items-start gap-2 text-xs text-amber-950">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <span>{activeEdit.cropReason || 'Uncertain boundary — drag the 4 corner handles to frame the card accurately.'}</span>
              </div>
            )}

            {/* Page selector for multi-page PDFs + separate back upload */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {pages.length > 1 && (
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500 font-medium">Source page for {activeSide}:</span>
                  {pages.map((pg) => (
                    <button
                      key={pg.pageNumber}
                      type="button"
                      onClick={() => setActiveEdit((p) => ({ ...p, pageNumber: pg.pageNumber }))}
                      className={`px-2.5 py-1 rounded border font-mono cursor-pointer ${
                        activeEdit.pageNumber === pg.pageNumber
                          ? 'bg-royalblue text-white border-royalblue'
                          : 'bg-white text-slate-700 border-slate-200'
                      }`}
                    >
                      P{pg.pageNumber}
                    </button>
                  ))}
                </div>
              )}
              <label className="ml-auto text-royalblue font-semibold hover:underline cursor-pointer">
                + Upload Separate Back Image
                <input
                  type="file"
                  accept="image/jpeg,image/png,.jpg,.jpeg,.png"
                  className="hidden"
                  onChange={(e) => {
                    void handleUploadExtraBack(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>

            {/* 4-Corner Visual Crop Stage */}
            {activeSourcePage && (
              <VisualCropStage
                imageUrl={activeSourcePage.previewDataUrl}
                surfaceWidth={activeSourcePage.width}
                surfaceHeight={activeSourcePage.height}
                crop={quadToBoundingCrop(activeEdit.quad)}
                onChange={(rect) => setActiveEdit((p) => ({ ...p, quad: cropRectToQuad(rect), uncertain: false }))}
                quad={activeEdit.quad}
                onQuadChange={(q) => setActiveEdit((p) => ({ ...p, quad: q, uncertain: false }))}
                cropMode="QUAD"
                zoom={activeEdit.zoom}
                lockPvcRatio={false}
                targetAspectRatio={cropRatio}
                sideLabel={`FARMER ID — ${activeSide}`}
                accentColor={activeSide === 'FRONT' ? 'royalblue' : 'saffron'}
                lowConfidenceWarning={activeEdit.uncertain}
              />
            )}

            {/* Manual Rotate, Zoom, Enhance Controls */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100 text-xs">
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setActiveEdit((p) => ({ ...p, rotationDeg: (p.rotationDeg + 270) % 360 }))}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-200 rounded-lg hover:bg-slate-50 font-semibold cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Left 90°
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveEdit((p) => ({ ...p, rotationDeg: (p.rotationDeg + 90) % 360 }))}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-200 rounded-lg hover:bg-slate-50 font-semibold cursor-pointer"
                  >
                    <RotateCw className="w-3.5 h-3.5" /> Right 90°
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveEdit((p) => ({ ...p, zoom: Math.max(0.5, Number((p.zoom - 0.15).toFixed(2))) }))}
                    className="p-1.5 border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                    title="Zoom out"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <span className="font-mono tabular-nums text-[11px] w-10 text-center">{Math.round(activeEdit.zoom * 100)}%</span>
                  <button
                    type="button"
                    onClick={() => setActiveEdit((p) => ({ ...p, zoom: Math.min(2.5, Number((p.zoom + 0.15).toFixed(2))) }))}
                    className="p-1.5 border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                    title="Zoom in"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleAutoEnhanceActive()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-royalblue text-white font-semibold rounded-lg cursor-pointer hover:bg-royalblue-dark"
                  >
                    <Sparkles className="w-3.5 h-3.5" /> Auto Enhance {activeSide}
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveEdit((p) => ({ ...p, adjustments: { ...NEUTRAL_CARD_ADJUSTMENTS } }))}
                    className="px-3 py-1.5 border border-slate-200 rounded-lg hover:bg-slate-50 font-medium cursor-pointer"
                  >
                    Reset Tone
                  </button>
                  <label className="inline-flex items-center gap-1.5 text-slate-700 font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={compareOriginal}
                      onChange={(e) => setCompareOriginal(e.target.checked)}
                      className="w-3.5 h-3.5 accent-royalblue"
                    />
                    Compare Original
                  </label>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="flex items-center gap-2">
                  <span className="w-20 text-slate-600">Brightness</span>
                  <input
                    type="range"
                    min={-30}
                    max={30}
                    value={activeEdit.adjustments.brightness}
                    onChange={(e) =>
                      setActiveEdit((p) => ({
                        ...p,
                        adjustments: { ...p.adjustments, brightness: Number(e.target.value) },
                      }))
                    }
                    className="flex-1 accent-royalblue"
                  />
                  <span className="w-8 text-right font-mono tabular-nums">{activeEdit.adjustments.brightness}</span>
                </label>
                <label className="flex items-center gap-2">
                  <span className="w-20 text-slate-600">Contrast</span>
                  <input
                    type="range"
                    min={-30}
                    max={35}
                    value={activeEdit.adjustments.contrast}
                    onChange={(e) =>
                      setActiveEdit((p) => ({
                        ...p,
                        adjustments: { ...p.adjustments, contrast: Number(e.target.value) },
                      }))
                    }
                    className="flex-1 accent-royalblue"
                  />
                  <span className="w-8 text-right font-mono tabular-nums">{activeEdit.adjustments.contrast}</span>
                </label>
                <label className="flex items-center gap-2">
                  <span className="w-20 text-slate-600">Sharpness</span>
                  <input
                    type="range"
                    min={0}
                    max={60}
                    value={activeEdit.adjustments.sharpness}
                    onChange={(e) =>
                      setActiveEdit((p) => ({
                        ...p,
                        adjustments: { ...p.adjustments, sharpness: Number(e.target.value) },
                      }))
                    }
                    className="flex-1 accent-royalblue"
                  />
                  <span className="w-8 text-right font-mono tabular-nums">{activeEdit.adjustments.sharpness}</span>
                </label>
              </div>
            </div>
          </section>

          {/* RIGHT: CR80 Output Previews, Downloads, Save & Print */}
          <section className="xl:col-span-5 space-y-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-royalblue">Extracted CR80 Output Preview</h2>
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  {dims.widthMm} × {dims.heightMm} mm · {dims.widthPx}×{dims.heightPx} px
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <div className="bg-slate-100 rounded-lg p-2 border border-slate-200 flex items-center justify-center">
                    <canvas
                      ref={frontOutCanvasRef}
                      style={{ aspectRatio: orientation === 'LANDSCAPE' ? '86 / 54' : '54 / 86' }}
                      className="w-full h-auto rounded shadow-xs block"
                    />
                  </div>
                  <p className="text-[11px] font-semibold text-center text-slate-700">FRONT (300 DPI)</p>
                </div>
                <div className="space-y-1">
                  <div className="bg-slate-100 rounded-lg p-2 border border-slate-200 flex items-center justify-center">
                    <canvas
                      ref={backOutCanvasRef}
                      style={{ aspectRatio: orientation === 'LANDSCAPE' ? '86 / 54' : '54 / 86' }}
                      className="w-full h-auto rounded shadow-xs block"
                    />
                  </div>
                  <p className="text-[11px] font-semibold text-center text-slate-700">BACK (300 DPI)</p>
                </div>
              </div>
              <p className="text-[11px] text-slate-500">
                Status: Ready for Download — NOT Printed Yet. Original aspect ratio preserved without stretching or altering card details.
              </p>
            </div>

            {/* Downloads */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <h2 className="text-sm font-bold text-royalblue">Download Output</h2>
                <label className="inline-flex items-center gap-1.5 text-slate-600 font-medium">
                  JPEG Quality
                  <select
                    value={jpegQuality}
                    onChange={(e) => setJpegQuality(Number(e.target.value))}
                    className="px-2 py-1 border border-slate-200 rounded bg-white font-mono"
                  >
                    <option value={95}>95%</option>
                    <option value={98}>98%</option>
                    <option value={100}>100%</option>
                  </select>
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => void handleDownloadFrontJpg()}
                  className="inline-flex items-center justify-center gap-1.5 py-2 px-3 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg font-semibold text-slate-900 cursor-pointer"
                >
                  <ArrowDownToLine className="w-3.5 h-3.5" /> FRONT JPG
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadBackJpg()}
                  className="inline-flex items-center justify-center gap-1.5 py-2 px-3 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg font-semibold text-slate-900 cursor-pointer"
                >
                  <ArrowDownToLine className="w-3.5 h-3.5" /> BACK JPG
                </button>
              </div>
              <button
                type="button"
                onClick={() => void handleDownloadBothZip()}
                className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5" /> Download Both JPG (ZIP)
              </button>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => void handleDownloadCr80Pdf()}
                  className="inline-flex items-center justify-center gap-1.5 py-2 px-3 bg-royalblue hover:bg-royalblue-dark text-white rounded-lg font-semibold cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" /> CR80 Print PDF
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadA4Pdf()}
                  className="inline-flex items-center justify-center gap-1.5 py-2 px-3 bg-white hover:bg-slate-50 border border-royalblue/30 text-royalblue rounded-lg font-semibold cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" /> A4 Sheet PDF
                </button>
              </div>
              <button
                type="button"
                onClick={() => void handleSavePrivately()}
                className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 rounded-lg text-xs font-semibold cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" /> Save Privately (Isolated Storage)
              </button>
            </div>

            {/* Dual Printer Actions */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 text-xs">
              <h2 className="text-sm font-bold text-royalblue">Print Output (No Auto-Print)</h2>
              {!isAdmin && (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Customer Name (optional)"
                    className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
                  />
                  <input
                    type="tel"
                    value={customerMobile}
                    onChange={(e) => setCustomerMobile(e.target.value)}
                    placeholder="Mobile (optional)"
                    className="px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              )}
              <div className="grid grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={() => void handleOpenEpsonModal()}
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-saffron hover:bg-saffron-dark text-white rounded-lg font-bold cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  Print PVC Card · Epson L8050 (86×54 mm)
                </button>
                <button
                  type="button"
                  onClick={() => void handleSendA4ToBrother()}
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-royalblue hover:bg-royalblue-dark text-white rounded-lg font-semibold cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  {isAdmin
                    ? `Print A4 Sheet · ${brotherPrinterName}`
                    : `Submit A4 Print Order (${formatRupees(pricePerSheetPaise)}/sheet)`}
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                PVC jobs enforce strict CR80 (86×54 mm) sizing and never fall back to A4 or Letter. Customer orders require payment verification &amp; Admin approval.
              </p>
            </div>
          </section>
        </div>
      )}

      {/* EPSON L8050 MANUAL TWO-PASS PVC PRINT MODAL */}
      {epsonModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-3xl w-full max-h-[92vh] overflow-y-auto p-5 space-y-4">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-lg font-extrabold text-royalblue">
                  Farmer ID — Epson L8050 PVC Print Preview
                </h2>
                <p className="text-xs text-slate-600 mt-0.5 tabular-nums">
                  {epsonPrinterName} · Strict CR80 86 × 54 mm · 300 DPI · 100% Scale · No A4/Letter Fallback
                </p>
              </div>
              <button type="button" onClick={() => setEpsonModalOpen(false)} className="p-1.5 text-slate-500 hover:text-slate-900 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            {orientation === 'PORTRAIT' && (
              <div className="bg-blue-50 border border-blue-200 text-royalblue text-xs px-3.5 py-2.5 rounded-lg">
                Portrait output is automatically rotated 90° clockwise onto an exact 86 × 54 mm Landscape tray sheet for Epson L8050 with zero clipping or stretching.
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <p className="text-xs font-bold text-slate-800">Pass 1 — Front Side</p>
                <div className="bg-slate-100 rounded-lg p-3 border border-slate-200 flex items-center justify-center">
                  {frontPreviewUrl && <img src={frontPreviewUrl} alt="Farmer ID Front preview" className="max-h-52 w-auto rounded" />}
                </div>
              </div>
              <div className="space-y-1">
                <p className="text-xs font-bold text-slate-800">Pass 2 — Back Side</p>
                <div className="bg-slate-100 rounded-lg p-3 border border-slate-200 flex items-center justify-center">
                  {backPreviewUrl && <img src={backPreviewUrl} alt="Farmer ID Back preview" className="max-h-52 w-auto rounded" />}
                </div>
              </div>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-1.5 text-xs text-slate-700">
              <p className="font-bold text-slate-900 inline-flex items-center gap-1.5">
                <FlipHorizontal2 className="w-4 h-4 text-saffron" />
                Manual Front / Back Flipping Instructions (Epson L8050 Tray)
              </p>
              <ol className="list-decimal list-inside space-y-1">
                <li>Load a white coated PVC card (0.76 mm) flat into the Epson L8050 ID Card Tray.</li>
                <li>Print <strong>Front Side</strong> at <strong>Card 54×86 mm · Landscape · 100% Scale</strong>.</li>
                <li>Allow ~15–20 seconds for drying before touching the surface.</li>
                <li>Flip the card left-to-right keeping the same top edge oriented toward the printer feed arrows.</li>
                <li>Confirm the flip checkbox and print <strong>Back Side</strong>.</li>
              </ol>
            </div>

            {isAdmin && adminToken ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <span className="text-slate-600">
                    Agent: <strong className={agentOnline ? 'text-emerald-700' : 'text-amber-700'}>{agentOnline ? 'Online' : 'Offline (Queues)'}</strong> · Epson:{' '}
                    <strong className={epsonOnline ? 'text-emerald-700' : 'text-amber-700'}>{epsonOnline ? 'Online' : 'Not detected'}</strong> · Brother:{' '}
                    <strong className={brotherOnline ? 'text-emerald-700' : 'text-amber-700'}>{brotherOnline ? 'Online' : 'Not detected'}</strong>
                  </span>
                  <select
                    value={printQuality}
                    onChange={(e) => setPrintQuality(e.target.value as 'STANDARD' | 'HIGH' | 'BEST_PHOTO')}
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="STANDARD">Standard</option>
                    <option value="HIGH">High Quality</option>
                    <option value="BEST_PHOTO">Best Photo</option>
                  </select>
                  <select
                    value={paymentMode}
                    onChange={(e) => setPaymentMode(e.target.value as 'CASH' | 'UPI_QR' | 'UNPAID')}
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="CASH">Cash</option>
                    <option value="UPI_QR">UPI QR</option>
                    <option value="UNPAID">Unpaid</option>
                  </select>
                </div>

                <label className="flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                  <input type="checkbox" checked={traySafetyChecked} onChange={(e) => setTraySafetyChecked(e.target.checked)} className="w-4 h-4 accent-royalblue" />
                  I confirm Epson L8050 ID Card Tray &amp; white coated PVC card (0.76 mm) are loaded.
                </label>
                <label className="flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                  <input type="checkbox" checked={manualFlipConfirmed} onChange={(e) => setManualFlipConfirmed(e.target.checked)} className="w-4 h-4 accent-saffron" />
                  Before printing Back: Front ink is dry and card is manually flipped left-to-right.
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => void handleDispatchEpsonPvc('FRONT')}
                    className="inline-flex items-center justify-center gap-2 py-2.5 bg-royalblue hover:bg-royalblue-dark text-white rounded-lg text-xs font-bold cursor-pointer"
                  >
                    <Printer className="w-4 h-4" /> Print Front Side
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDispatchEpsonPvc('BACK')}
                    className="inline-flex items-center justify-center gap-2 py-2.5 bg-saffron hover:bg-saffron-dark text-white rounded-lg text-xs font-bold cursor-pointer"
                  >
                    <Check className="w-4 h-4" /> Print Back Side (After Flip)
                  </button>
                </div>
                {frontJobCode && (
                  <p className="text-[11px] text-emerald-800 font-medium">
                    Front pass queued: <span className="font-mono">{frontJobCode}</span>. Flip the card before printing Back.
                  </p>
                )}
              </div>
            ) : (
              <div className="bg-amber-50 border border-amber-200 text-amber-950 text-xs px-4 py-3 rounded-lg">
                PVC printing on Epson L8050 requires Admin approval at AVIRAJ Counter. Download the CR80 PDF or submit an A4 Print Order for counter verification.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
