import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Crop,
  Download,
  Eye,
  FileImage,
  FileText,
  KeyRound,
  Layers,
  Link2,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Printer,
  Redo2,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ScanLine,
  Scissors,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  autoAnalyzeAndAdjustCardSurface,
  autoDetectCardBoundaryOnSurface,
  buildDefaultCropForSurface,
  CardAdjustmentSettings,
  detectLocalFileType,
  EPSON_L8050_PRESET,
  formatBytes,
  generateHighQualityPvcJpgs,
  loadHtmlImageFromFile,
  LocalPdfDocument,
  NEUTRAL_CARD_ADJUSTMENTS,
  NormalizedCropRect,
  openLocalPdfDocument,
  PerspectiveQuad,
  PVC_DOCUMENT_LABELS,
  PVC_HEIGHT_MM,
  PVC_WIDTH_MM,
  PvcDocumentType,
  PvcExportBundle,
  PvcPrinterPresetId,
  removeExtraBorderInsideCrop,
  renderCropPreviewThumbnail,
  RenderedPreviewSurface,
  renderImageForPreview,
  renderPdfPageForPreview,
  RotationDegrees,
} from '../lib/aadhaarPvcEngine';
import { cropRectToQuad, hasSignificantAdjustments, quadToBoundingCrop } from '../lib/pvcImageProcessing';
import {
  applyNormalizedCropToTarget,
  ASPECT_PRESET_META,
  AspectPresetId,
  autoDetectSkewAngleFromUrl,
  clampFineAngle,
  cloneQuad,
  computeLowResWarning,
  createHistoryStack,
  fitCropToAspectRatio,
  getAspectPresetRatio,
  pushHistory,
  stepRedo,
  stepUndo,
} from '../lib/documentCropEngine';
import type { PvcPrinterSettings, PvcPrintJobRecord } from '../types';
import { apiRequest } from '../lib/api';
import { CropStageMode, VisualCropStage } from './VisualCropStage';

export interface StudioImportedDocument {
  id: number;
  docType: PvcDocumentType;
  file?: File;
  sourceNote?: string;
}

interface AadhaarPvcStudioProps {
  adminToken: string;
  pvcSettings?: PvcPrinterSettings;
  agentOnline?: boolean;
  pvcPrinterOnline?: boolean;
  pvcPrinterStatusText?: string;
  importedDocument?: StudioImportedDocument | null;
  onConsumeImport?: () => void;
  onRefreshDashboard?: () => void;
}

type SourceMode = 'NONE' | 'PDF' | 'IMAGES';
type StudioStep = 'CROP_FRONT' | 'CROP_BACK' | 'PREVIEW_FINAL';
type PreviewFocus = 'BOTH' | 'FRONT' | 'BACK';

interface LoadedImageHandle {
  image: HTMLImageElement;
  sourceUrl: string;
  fileName: string;
}

export const AadhaarPvcStudio: React.FC<AadhaarPvcStudioProps> = ({
  adminToken,
  pvcSettings,
  agentOnline = false,
  pvcPrinterOnline = false,
  pvcPrinterStatusText = 'Not Connected',
  importedDocument,
  onConsumeImport,
  onRefreshDashboard,
}) => {
  const [docType, setDocType] = useState<PvcDocumentType>('AADHAAR');
  const [printerPreset, setPrinterPreset] = useState<PvcPrinterPresetId>(
    pvcSettings?.pvc_printer_preset === 'STANDARD_PVC_600DPI' ? 'STANDARD_PVC_600DPI' : 'EPSON_L8050_PVC',
  );
  const [sourceMode, setSourceMode] = useState<SourceMode>('NONE');
  const [activeStep, setActiveStep] = useState<StudioStep>('CROP_FRONT');
  const [previewFocus, setPreviewFocus] = useState<PreviewFocus>('BOTH');
  const [lockPvcRatio, setLockPvcRatio] = useState(true);
  const [safetyMarginMm, setSafetyMarginMm] = useState<number>(0);

  // Local PDF state (never uploaded to any server; unlocked strictly in browser)
  const pdfBytesRef = useRef<Uint8Array | null>(null);
  const pdfDocRef = useRef<LocalPdfDocument | null>(null);
  const [pdfFileName, setPdfFileName] = useState('');
  const [pdfPageCount, setPdfPageCount] = useState(1);
  const [frontPdfPage, setFrontPdfPage] = useState(1);
  const [backPdfPage, setBackPdfPage] = useState(1);
  const [pdfNeedsPassword, setPdfNeedsPassword] = useState(false);
  const [pdfPassword, setPdfPassword] = useState('');
  const [pdfUnlocked, setPdfUnlocked] = useState(false);

  // Local Image state
  const frontImgRef = useRef<LoadedImageHandle | null>(null);
  const backImgRef = useRef<LoadedImageHandle | null>(null);
  const [frontImgName, setFrontImgName] = useState('');
  const [backImgName, setBackImgName] = useState('');

  // Coarse rotation + fine tilt correction
  const [frontRotation, setFrontRotation] = useState<RotationDegrees>(0);
  const [backRotation, setBackRotation] = useState<RotationDegrees>(0);
  const [frontFineAngle, setFrontFineAngle] = useState<number>(0);
  const [backFineAngle, setBackFineAngle] = useState<number>(0);

  // Crop coordinates, perspective quads, adjustments, and detection confidence per side
  const [frontCrop, setFrontCrop] = useState<NormalizedCropRect>({ x: 0.055, y: 0.68, width: 0.43, height: 0.27 });
  const [backCrop, setBackCrop] = useState<NormalizedCropRect>({ x: 0.515, y: 0.68, width: 0.43, height: 0.27 });
  const [frontQuad, setFrontQuad] = useState<PerspectiveQuad | null>(null);
  const [backQuad, setBackQuad] = useState<PerspectiveQuad | null>(null);
  const [frontCropMode, setFrontCropMode] = useState<CropStageMode>('RECT');
  const [backCropMode, setBackCropMode] = useState<CropStageMode>('RECT');
  const [frontAdjustments, setFrontAdjustments] = useState<CardAdjustmentSettings>({ ...NEUTRAL_CARD_ADJUSTMENTS });
  const [backAdjustments, setBackAdjustments] = useState<CardAdjustmentSettings>({ ...NEUTRAL_CARD_ADJUSTMENTS });
  const [frontDetectionInfo, setFrontDetectionInfo] = useState<{
    confidence: 'HIGH' | 'MEDIUM' | 'LOW';
    confidenceScore: number;
    manualCropRequired: boolean;
    reason: string;
  } | null>(null);
  const [backDetectionInfo, setBackDetectionInfo] = useState<{
    confidence: 'HIGH' | 'MEDIUM' | 'LOW';
    confidenceScore: number;
    manualCropRequired: boolean;
    reason: string;
  } | null>(null);
  const [stageZoom, setStageZoom] = useState<number>(1);
  const [showOriginalCompare, setShowOriginalCompare] = useState<boolean>(false);
  const [jpegQualityPercent, setJpegQualityPercent] = useState<95 | 97 | 98 | 100>(97);
  const [includeBackSide, setIncludeBackSide] = useState(true);
  const [sameCropForBoth, setSameCropForBoth] = useState(true);
  const [aspectPreset, setAspectPreset] = useState<AspectPresetId>('PVC_85_6X54');
  const [targetDpi, setTargetDpi] = useState<300 | 600>(300);
  const [isFullScreen, setIsFullScreen] = useState(false);

  // Undo / Redo history per side
  type SideHistoryEntry = {
    crop: NormalizedCropRect;
    quad: PerspectiveQuad | null;
    cropMode: CropStageMode;
    rotation: RotationDegrees;
    fineAngle: number;
    adjustments: CardAdjustmentSettings;
  };
  const [frontHistory, setFrontHistory] = useState(() => createHistoryStack<SideHistoryEntry>(30));
  const [backHistory, setBackHistory] = useState(() => createHistoryStack<SideHistoryEntry>(30));
  const dragSnapshotRef = useRef<SideHistoryEntry | null>(null);

  // Preview surfaces & thumbnails
  const [frontSurface, setFrontSurface] = useState<RenderedPreviewSurface | null>(null);
  const [backSurface, setBackSurface] = useState<RenderedPreviewSurface | null>(null);
  const [frontThumbUrl, setFrontThumbUrl] = useState('');
  const [backThumbUrl, setBackThumbUrl] = useState('');

  // Export bundle (Epson L8050 86x54mm 300 DPI + Epson Photo+ 2-Sided + A4 Sheet)
  const [exportBundle, setExportBundle] = useState<PvcExportBundle | null>(null);

  // Safe Manual Two-Pass Epson L8050 Print State
  const [twoPassOpen, setTwoPassOpen] = useState(false);
  const [sessionGroupId, setSessionGroupId] = useState(() => `sess-${Date.now()}`);
  const [traySafetyChecked, setTraySafetyChecked] = useState(Boolean(pvcSettings?.pvc_tray_verified));
  const [manualFlipChecked, setManualFlipChecked] = useState(false);
  const [frontPrintJob, setFrontPrintJob] = useState<PvcPrintJobRecord | null>(null);
  const [backPrintJob, setBackPrintJob] = useState<PvcPrintJobRecord | null>(null);
  const [printDispatchBusy, setPrintDispatchBusy] = useState(false);

  const [busyText, setBusyText] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [statusNote, setStatusNote] = useState('');

  const trackedUrlsRef = useRef<Set<string>>(new Set());
  const lastConsumedImportIdRef = useRef<number | null>(null);

  const activeCardW = printerPreset === 'EPSON_L8050_PVC' ? EPSON_L8050_PRESET.widthMm : PVC_WIDTH_MM;
  const activeCardH = printerPreset === 'EPSON_L8050_PVC' ? EPSON_L8050_PRESET.heightMm : PVC_HEIGHT_MM;
  const activeAspectRatio =
    aspectPreset === 'ORIGINAL'
      ? (frontSurface ? frontSurface.width / Math.max(1, frontSurface.height) : activeCardW / activeCardH)
      : getAspectPresetRatio(aspectPreset, aspectPreset === 'PHOTO_4X6' || aspectPreset === 'A4' ? 'PORTRAIT' : 'LANDSCAPE') ||
        activeCardW / activeCardH;

  useEffect(() => {
    if (pvcSettings?.pvc_tray_verified) {
      setTraySafetyChecked(true);
    }
  }, [pvcSettings?.pvc_tray_verified]);

  const trackUrl = (url: string) => {
    if (url) trackedUrlsRef.current.add(url);
    return url;
  };

  const revokeUrl = (url: string | null | undefined) => {
    if (!url) return;
    URL.revokeObjectURL(url);
    trackedUrlsRef.current.delete(url);
  };

  const clearExportBundle = useCallback(() => {
    setExportBundle((prev) => {
      if (prev) {
        revokeUrl(prev.combined.blobUrl);
        revokeUrl(prev.front.blobUrl);
        if (prev.back) revokeUrl(prev.back.blobUrl);
        revokeUrl(prev.pdf.blobUrl);
        revokeUrl(prev.frontCardPdf.blobUrl);
        if (prev.backCardPdf) revokeUrl(prev.backCardPdf.blobUrl);
        if (prev.twoSidedCardPdf) revokeUrl(prev.twoSidedCardPdf.blobUrl);
      }
      return null;
    });
    setFrontPrintJob(null);
    setBackPrintJob(null);
    setManualFlipChecked(false);
    setSessionGroupId(`sess-${Date.now()}`);
  }, []);

  const purgeAllMemory = useCallback(() => {
    if (pdfBytesRef.current) {
      pdfBytesRef.current.fill(0);
      pdfBytesRef.current = null;
    }
    if (pdfDocRef.current) {
      void pdfDocRef.current.destroy();
      pdfDocRef.current = null;
    }
    frontImgRef.current = null;
    backImgRef.current = null;

    trackedUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    trackedUrlsRef.current.clear();

    setSourceMode('NONE');
    setActiveStep('CROP_FRONT');
    setPreviewFocus('BOTH');
    setPdfFileName('');
    setPdfPageCount(1);
    setFrontPdfPage(1);
    setBackPdfPage(1);
    setPdfNeedsPassword(false);
    setPdfPassword('');
    setPdfUnlocked(false);
    setFrontImgName('');
    setBackImgName('');
    setFrontRotation(0);
    setBackRotation(0);
    setFrontFineAngle(0);
    setBackFineAngle(0);
    setFrontQuad(null);
    setBackQuad(null);
    setFrontCropMode('RECT');
    setBackCropMode('RECT');
    setFrontAdjustments({ ...NEUTRAL_CARD_ADJUSTMENTS });
    setBackAdjustments({ ...NEUTRAL_CARD_ADJUSTMENTS });
    setFrontDetectionInfo(null);
    setBackDetectionInfo(null);
    setStageZoom(1);
    setShowOriginalCompare(false);
    setIncludeBackSide(true);
    setFrontSurface(null);
    setBackSurface(null);
    setFrontThumbUrl('');
    setBackThumbUrl('');
    setExportBundle(null);
    setFrontPrintJob(null);
    setBackPrintJob(null);
    setTwoPassOpen(false);
    setManualFlipChecked(false);
    setBusyText('');
    setErrorMsg('');
    setStatusNote('');
  }, []);

  useEffect(() => {
    return () => {
      if (pdfBytesRef.current) {
        pdfBytesRef.current.fill(0);
        pdfBytesRef.current = null;
      }
      if (pdfDocRef.current) {
        void pdfDocRef.current.destroy();
        pdfDocRef.current = null;
      }
      frontImgRef.current = null;
      backImgRef.current = null;
      trackedUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      trackedUrlsRef.current.clear();
    };
  }, []);

  // Poll active Epson L8050 print jobs while a pass is in flight so Admin sees real Windows Spooler status
  useEffect(() => {
    const activeIds = [frontPrintJob, backPrintJob]
      .filter((j): j is PvcPrintJobRecord => j !== null && ['QUEUED', 'DISPATCHED', 'PRINTING', 'SPOOLER_SUBMITTED'].includes(j.spooler_status))
      .map((j) => j.id);

    if (activeIds.length === 0 || !adminToken) return;

    const timer = setInterval(async () => {
      try {
        const res = await apiRequest<{ jobs: PvcPrintJobRecord[] }>('/api/admin/pvc-print/jobs', {}, { adminToken });
        setFrontPrintJob((prev) => (prev ? res.jobs.find((j) => j.id === prev.id) || prev : null));
        setBackPrintJob((prev) => (prev ? res.jobs.find((j) => j.id === prev.id) || prev : null));
      } catch {
        // ignore transient polling error
      }
    }, 3000);

    return () => clearInterval(timer);
  }, [adminToken, backPrintJob, frontPrintJob]);

  const runAutoDetectOnSurface = useCallback(
    async (
      side: 'front' | 'back',
      surf: RenderedPreviewSurface,
      mode: SourceMode,
      activeDocType: PvcDocumentType,
      marginMm: number,
      ratioLocked: boolean,
    ) => {
      const preset =
        mode === 'PDF' && activeDocType === 'AADHAAR'
          ? side === 'front'
            ? 'EAADHAAR_FRONT'
            : 'EAADHAAR_BACK'
          : 'FULL';

      const detected = await autoDetectCardBoundaryOnSurface(surf.blobUrl, preset, marginMm, ratioLocked);
      if (side === 'front') {
        setFrontCrop(detected.crop);
        setFrontQuad(null);
        setFrontCropMode('RECT');
        setFrontDetectionInfo({
          confidence: detected.confidence === 'FALLBACK' ? 'LOW' : detected.confidence,
          confidenceScore: detected.confidence === 'HIGH' ? 90 : detected.confidence === 'MEDIUM' ? 72 : 35,
          manualCropRequired: detected.confidence === 'FALLBACK',
          reason: detected.note,
        });
      } else {
        setBackCrop(detected.crop);
        setBackQuad(null);
        setBackCropMode('RECT');
        setBackDetectionInfo({
          confidence: detected.confidence === 'FALLBACK' ? 'LOW' : detected.confidence,
          confidenceScore: detected.confidence === 'HIGH' ? 90 : detected.confidence === 'MEDIUM' ? 72 : 35,
          manualCropRequired: detected.confidence === 'FALLBACK',
          reason: detected.note,
        });
      }
      return detected;
    },
    [],
  );

  const renderSurfaceForSide = useCallback(
    async (
      side: 'front' | 'back',
      mode: SourceMode,
      rotation: RotationDegrees,
      fineAngleDeg: number,
      pageNum: number,
      autoDetectNow: boolean,
      activeDocType: PvcDocumentType = docType,
    ) => {
      let surf: RenderedPreviewSurface | null = null;

      if (mode === 'PDF' && pdfDocRef.current) {
        surf = await renderPdfPageForPreview(pdfDocRef.current, pageNum, rotation, fineAngleDeg);
      } else if (mode === 'IMAGES') {
        const handle = side === 'front' ? frontImgRef.current : backImgRef.current;
        if (!handle) return null;
        surf = await renderImageForPreview(handle.image, rotation, fineAngleDeg);
      }

      if (!surf) return null;
      trackUrl(surf.blobUrl);

      if (side === 'front') {
        setFrontSurface((prev) => {
          if (prev) revokeUrl(prev.blobUrl);
          return surf;
        });
      } else {
        setBackSurface((prev) => {
          if (prev) revokeUrl(prev.blobUrl);
          return surf;
        });
      }

      if (autoDetectNow) {
        await runAutoDetectOnSurface(side, surf, mode, activeDocType, safetyMarginMm, lockPvcRatio);
      }
      return surf;
    },
    [docType, lockPvcRatio, runAutoDetectOnSurface, safetyMarginMm],
  );

  const unlockPdfWithPassword = useCallback(
    async (bytes: Uint8Array, password?: string, activeDocType: PvcDocumentType = docType) => {
      setBusyText('Unlocking PDF & auto-detecting card boundaries locally...');
      setErrorMsg('');
      try {
        const doc = await openLocalPdfDocument(bytes, password);
        if (pdfDocRef.current) {
          void pdfDocRef.current.destroy();
        }
        pdfDocRef.current = doc;
        setPdfPassword('');
        setPdfNeedsPassword(false);
        setPdfUnlocked(true);
        setPdfPageCount(doc.numPages);
        setFrontPdfPage(1);
        const defaultBackPage = doc.numPages >= 2 && activeDocType !== 'AADHAAR' ? 2 : 1;
        setBackPdfPage(defaultBackPage);
        setFrontRotation(0);
        setBackRotation(0);
        setFrontFineAngle(0);
        setBackFineAngle(0);

        await renderSurfaceForSide('front', 'PDF', 0, 0, 1, true, activeDocType);
        await renderSurfaceForSide('back', 'PDF', 0, 0, defaultBackPage, true, activeDocType);
        setActiveStep('CROP_FRONT');
        setStatusNote('PDF unlocked locally & outer borders auto-detected. Review Front & Back before Epson L8050 export/print.');
      } catch (err) {
        const code = err instanceof Error ? err.message : 'PDF_OPEN_FAILED';
        if (code === 'PDF_PASSWORD_REQUIRED') {
          setPdfNeedsPassword(true);
          setPdfUnlocked(false);
          setStatusNote('यह PDF पासवर्ड से सुरक्षित है। कृपया नीचे स्थानीय पासवर्ड दर्ज करें।');
        } else if (code === 'PDF_PASSWORD_INCORRECT') {
          setPdfNeedsPassword(true);
          setPdfUnlocked(false);
          setErrorMsg('गलत PDF पासवर्ड / Incorrect PDF password. Please check and try again.');
        } else {
          setErrorMsg(`Unable to open PDF locally: ${code}`);
        }
      } finally {
        setBusyText('');
      }
    },
    [docType, renderSurfaceForSide],
  );

  const processFileList = useCallback(
    async (files: File[], overrideDocType?: PvcDocumentType) => {
      if (files.length === 0) return;
      const activeDoc = overrideDocType || docType;
      setErrorMsg('');
      setStatusNote('');
      clearExportBundle();

      try {
        const firstType = await detectLocalFileType(files[0]);

        if (firstType === 'pdf') {
          purgeAllMemory();
          const file = files[0];
          if (file.size > 25 * 1024 * 1024) {
            setErrorMsg('PDF file exceeds 25 MB browser processing limit.');
            return;
          }
          const bytes = new Uint8Array(await file.arrayBuffer());
          pdfBytesRef.current = bytes;
          setSourceMode('PDF');
          setPdfFileName(file.name);
          await unlockPdfWithPassword(bytes, undefined, activeDoc);
          return;
        }

        if (sourceMode === 'PDF') {
          purgeAllMemory();
        }
        setSourceMode('IMAGES');

        if (files.length >= 2) {
          await detectLocalFileType(files[1]);
          const frontLoaded = await loadHtmlImageFromFile(files[0]);
          const backLoaded = await loadHtmlImageFromFile(files[1]);
          trackUrl(frontLoaded.objectUrl);
          trackUrl(backLoaded.objectUrl);

          frontImgRef.current = { image: frontLoaded.image, sourceUrl: frontLoaded.objectUrl, fileName: files[0].name };
          backImgRef.current = { image: backLoaded.image, sourceUrl: backLoaded.objectUrl, fileName: files[1].name };
          setFrontImgName(files[0].name);
          setBackImgName(files[1].name);
          setFrontRotation(0);
          setBackRotation(0);
          setFrontFineAngle(0);
          setBackFineAngle(0);
          setIncludeBackSide(true);

          await renderSurfaceForSide('front', 'IMAGES', 0, 0, 1, true, activeDoc);
          await renderSurfaceForSide('back', 'IMAGES', 0, 0, 1, true, activeDoc);
          setActiveStep('CROP_FRONT');
          setStatusNote('Front & Back images loaded locally and card borders auto-detected.');
        } else {
          const loaded = await loadHtmlImageFromFile(files[0]);
          trackUrl(loaded.objectUrl);

          if (!frontImgRef.current) {
            frontImgRef.current = { image: loaded.image, sourceUrl: loaded.objectUrl, fileName: files[0].name };
            setFrontImgName(files[0].name);
            setFrontRotation(0);
            setFrontFineAngle(0);
            await renderSurfaceForSide('front', 'IMAGES', 0, 0, 1, true, activeDoc);
            setActiveStep('CROP_FRONT');
            setStatusNote('Front image loaded & auto-cropped. Upload Back image or toggle Single-Sided mode.');
          } else {
            backImgRef.current = { image: loaded.image, sourceUrl: loaded.objectUrl, fileName: files[0].name };
            setBackImgName(files[0].name);
            setBackRotation(0);
            setBackFineAngle(0);
            setIncludeBackSide(true);
            await renderSurfaceForSide('back', 'IMAGES', 0, 0, 1, true, activeDoc);
            setActiveStep('CROP_BACK');
            setStatusNote('Back image loaded & auto-cropped. Preview Final PVC before Epson L8050 print.');
          }
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unsupported file selected.');
      }
    },
    [clearExportBundle, docType, purgeAllMemory, renderSurfaceForSide, sourceMode, unlockPdfWithPassword],
  );

  useEffect(() => {
    if (!importedDocument || importedDocument.id === lastConsumedImportIdRef.current) return;
    lastConsumedImportIdRef.current = importedDocument.id;
    setDocType(importedDocument.docType);
    if (importedDocument.file) {
      void processFileList([importedDocument.file], importedDocument.docType);
    } else if (importedDocument.sourceNote) {
      setStatusNote(importedDocument.sourceNote);
    }
    onConsumeImport?.();
  }, [importedDocument, onConsumeImport, processFileList]);

  const handleSpecificSideImageUpload = async (side: 'front' | 'back', file: File | null) => {
    if (!file) return;
    setErrorMsg('');
    clearExportBundle();
    try {
      const kind = await detectLocalFileType(file);
      if (kind === 'pdf') {
        setErrorMsg('Please use "Upload Document" to upload a PDF, or select a JPG/PNG image here.');
        return;
      }
      if (sourceMode === 'PDF') {
        purgeAllMemory();
      }
      setSourceMode('IMAGES');
      const loaded = await loadHtmlImageFromFile(file);
      trackUrl(loaded.objectUrl);

      if (side === 'front') {
        frontImgRef.current = { image: loaded.image, sourceUrl: loaded.objectUrl, fileName: file.name };
        setFrontImgName(file.name);
        setFrontRotation(0);
        setFrontFineAngle(0);
        await renderSurfaceForSide('front', 'IMAGES', 0, 0, 1, true);
        setActiveStep('CROP_FRONT');
      } else {
        backImgRef.current = { image: loaded.image, sourceUrl: loaded.objectUrl, fileName: file.name };
        setBackImgName(file.name);
        setBackRotation(0);
        setBackFineAngle(0);
        setIncludeBackSide(true);
        await renderSurfaceForSide('back', 'IMAGES', 0, 0, 1, true);
        setActiveStep('CROP_BACK');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load image');
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pdfBytesRef.current) return;
    if (!pdfPassword) {
      setErrorMsg('कृपया PDF पासवर्ड दर्ज करें / Please enter the PDF password.');
      return;
    }
    await unlockPdfWithPassword(pdfBytesRef.current, pdfPassword);
  };

  const handleRotateSide = async (side: 'front' | 'back', delta: 90 | -90) => {
    clearExportBundle();
    const current = side === 'front' ? frontRotation : backRotation;
    const next = ((((current + delta) % 360) + 360) % 360) as RotationDegrees;
    if (side === 'front') {
      setFrontRotation(next);
      await renderSurfaceForSide('front', sourceMode, next, frontFineAngle, frontPdfPage, false);
    } else {
      setBackRotation(next);
      await renderSurfaceForSide('back', sourceMode, next, backFineAngle, backPdfPage, false);
    }
  };

  const handleFineAngleChange = async (side: 'front' | 'back', nextAngle: number) => {
    clearExportBundle();
    if (side === 'front') {
      setFrontFineAngle(nextAngle);
      await renderSurfaceForSide('front', sourceMode, frontRotation, nextAngle, frontPdfPage, false);
    } else {
      setBackFineAngle(nextAngle);
      await renderSurfaceForSide('back', sourceMode, backRotation, nextAngle, backPdfPage, false);
    }
  };

  const handleAutoDetectSide = async (side: 'front' | 'back') => {
    const surf = side === 'front' ? frontSurface : backSurface;
    if (!surf) return;
    clearExportBundle();
    setBusyText(`Auto-detecting ${side.toUpperCase()} card border...`);
    setErrorMsg('');
    try {
      const result = await runAutoDetectOnSurface(side, surf, sourceMode, docType, safetyMarginMm, lockPvcRatio);
      setStatusNote(`${side === 'front' ? 'Front' : 'Back'}: ${result.note}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Border detection failed');
    } finally {
      setBusyText('');
    }
  };

  const handleRemoveExtraBorder = async (side: 'front' | 'back') => {
    const surf = side === 'front' ? frontSurface : backSurface;
    const crop = side === 'front' ? frontCrop : backCrop;
    if (!surf) return;
    clearExportBundle();
    setBusyText(`Stripping extra outer border on ${side.toUpperCase()}...`);
    setErrorMsg('');
    try {
      const result = await removeExtraBorderInsideCrop(surf.blobUrl, crop, safetyMarginMm, lockPvcRatio);
      if (side === 'front') setFrontCrop(result.crop);
      else setBackCrop(result.crop);
      setStatusNote(`${side === 'front' ? 'Front' : 'Back'} Extra Border Removed: ${result.note}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to trim border');
    } finally {
      setBusyText('');
    }
  };

  // ONE-CLICK AUTO CROP & AUTO ADJUST for BOTH Front and Back sides.
  // Detects card boundaries & perspective tilt, removes outer scan margins,
  // applies conservative deskew & tone balancing, normalizes both sides to identical
  // CR80 landscape dimensions, and requests Manual Crop on any low-confidence side.
  const handleOneClickAutoCropAndAdjust = async () => {
    if (!frontSurface) return;
    clearExportBundle();
    setBusyText('Running Auto Crop, Perspective Alignment & Auto Adjust...');
    setErrorMsg('');
    const messages: string[] = [];
    const lowConfSides: string[] = [];

    const processOneSide = async (side: 'front' | 'back') => {
      const surf = side === 'front' ? frontSurface : backSurface;
      if (!surf) return;
      const preset =
        sourceMode === 'PDF' && docType === 'AADHAAR'
          ? side === 'front'
            ? 'EAADHAAR_FRONT'
            : 'EAADHAAR_BACK'
          : 'FULL';

      const analysis = await autoAnalyzeAndAdjustCardSurface(surf.blobUrl, preset, safetyMarginMm, lockPvcRatio);

      // Update confidence badge / manual crop warning state
      const info = {
        confidence: analysis.confidence,
        confidenceScore: analysis.confidenceScore,
        manualCropRequired: analysis.manualCropRequired,
        reason: analysis.reason,
      };
      if (side === 'front') setFrontDetectionInfo(info);
      else setBackDetectionInfo(info);

      if (analysis.manualCropRequired) {
        lowConfSides.push(side === 'front' ? 'Front' : 'Back');
        // Never apply a risky crop; preserve safe framing and leave adjustments gentle
        if (side === 'front') {
          setFrontQuad(null);
          setFrontCropMode('RECT');
          setFrontAdjustments(analysis.recommendedAdjustments);
        } else {
          setBackQuad(null);
          setBackCropMode('RECT');
          setBackAdjustments(analysis.recommendedAdjustments);
        }
        return;
      }

      // Apply perspective quad if tilted trapezoid detected
      if (analysis.quad && analysis.hasPerspectiveTilt) {
        if (side === 'front') {
          setFrontQuad(analysis.quad);
          setFrontCrop(analysis.crop);
          setFrontCropMode('QUAD');
          setFrontAdjustments(analysis.recommendedAdjustments);
        } else {
          setBackQuad(analysis.quad);
          setBackCrop(analysis.crop);
          setBackCropMode('QUAD');
          setBackAdjustments(analysis.recommendedAdjustments);
        }
        messages.push(`${side === 'front' ? 'Front' : 'Back'}: perspective quad aligned (${analysis.confidenceScore}%)`);
        return;
      }

      // Apply conservative auto-skew only when strongly detected on flat scans
      if (Math.abs(analysis.skewAngleDeg) >= 0.5) {
        const nextAngle = Math.max(-10, Math.min(10, Math.round((-analysis.skewAngleDeg) * 2) / 2));
        const rot = side === 'front' ? frontRotation : backRotation;
        const pageNum = side === 'front' ? frontPdfPage : backPdfPage;
        if (side === 'front') setFrontFineAngle(nextAngle);
        else setBackFineAngle(nextAngle);
        const deskewed = await renderSurfaceForSide(side, sourceMode, rot, nextAngle, pageNum, false);
        if (deskewed) {
          const redetect = await autoAnalyzeAndAdjustCardSurface(deskewed.blobUrl, preset, safetyMarginMm, lockPvcRatio);
          if (!redetect.manualCropRequired) {
            if (side === 'front') {
              setFrontCrop(redetect.crop);
              setFrontQuad(null);
              setFrontCropMode('RECT');
              setFrontAdjustments(redetect.recommendedAdjustments);
            } else {
              setBackCrop(redetect.crop);
              setBackQuad(null);
              setBackCropMode('RECT');
              setBackAdjustments(redetect.recommendedAdjustments);
            }
            messages.push(`${side === 'front' ? 'Front' : 'Back'}: deskewed ${nextAngle.toFixed(1)}° & cropped`);
            return;
          }
        }
      }

      if (side === 'front') {
        setFrontCrop(analysis.crop);
        setFrontQuad(null);
        setFrontCropMode('RECT');
        setFrontAdjustments(analysis.recommendedAdjustments);
      } else {
        setBackCrop(analysis.crop);
        setBackQuad(null);
        setBackCropMode('RECT');
        setBackAdjustments(analysis.recommendedAdjustments);
      }
      messages.push(`${side === 'front' ? 'Front' : 'Back'}: auto-cropped & balanced (${analysis.confidenceScore}%)`);
    };

    try {
      await processOneSide('front');
      if (includeBackSide && backSurface) {
        await processOneSide('back');
      }
      setShowOriginalCompare(false);
      if (lowConfSides.length > 0) {
        setStatusNote(
          `Manual Crop requested for ${lowConfSides.join(' & ')} due to low card-edge confidence. Original card content is safely preserved — adjust crop box or drag 4-corner perspective handles before exporting.${messages.length ? ' ' + messages.join(' · ') : ''}`,
        );
      } else {
        setStatusNote(
          `AUTO CROP & AUTO ADJUST complete: ${messages.join(' · ')}. Originals preserved untouched — review Preview & download 300 DPI JPG/PDF.`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Auto Crop & Adjust failed');
    } finally {
      setBusyText('');
    }
  };

  const handleResetSideCrop = (side: 'front' | 'back') => {
    clearExportBundle();
    if (side === 'front' && frontSurface) {
      setFrontCrop(
        buildDefaultCropForSurface(
          frontSurface.width,
          frontSurface.height,
          sourceMode === 'PDF' && docType === 'AADHAAR' ? 'EAADHAAR_FRONT' : 'FULL_CENTER',
        ),
      );
      setFrontQuad(null);
      setFrontCropMode('RECT');
      setFrontDetectionInfo(null);
      setStatusNote('Front crop reset to default guide.');
    }
    if (side === 'back' && backSurface) {
      setBackCrop(
        buildDefaultCropForSurface(
          backSurface.width,
          backSurface.height,
          sourceMode === 'PDF' && docType === 'AADHAAR' ? 'EAADHAAR_BACK' : 'FULL_CENTER',
        ),
      );
      setBackQuad(null);
      setBackCropMode('RECT');
      setBackDetectionInfo(null);
      setStatusNote('Back crop reset to default guide.');
    }
  };

  const captureSideEntry = (side: 'front' | 'back'): SideHistoryEntry =>
    side === 'front'
      ? {
          crop: { ...frontCrop },
          quad: cloneQuad(frontQuad),
          cropMode: frontCropMode,
          rotation: frontRotation,
          fineAngle: frontFineAngle,
          adjustments: { ...frontAdjustments },
        }
      : {
          crop: { ...backCrop },
          quad: cloneQuad(backQuad),
          cropMode: backCropMode,
          rotation: backRotation,
          fineAngle: backFineAngle,
          adjustments: { ...backAdjustments },
        };

  const pushSideSnapshot = (side: 'front' | 'back', entry?: SideHistoryEntry) => {
    const snap = entry || captureSideEntry(side);
    if (side === 'front') setFrontHistory((h) => pushHistory(h, snap));
    else setBackHistory((h) => pushHistory(h, snap));
  };

  const applySideEntry = async (side: 'front' | 'back', entry: SideHistoryEntry) => {
    clearExportBundle();
    if (side === 'front') {
      setFrontCrop({ ...entry.crop });
      setFrontQuad(cloneQuad(entry.quad));
      setFrontCropMode(entry.cropMode);
      setFrontAdjustments({ ...entry.adjustments });
      if (entry.rotation !== frontRotation || entry.fineAngle !== frontFineAngle) {
        setFrontRotation(entry.rotation);
        setFrontFineAngle(entry.fineAngle);
        await renderSurfaceForSide('front', sourceMode, entry.rotation, entry.fineAngle, frontPdfPage, false);
      }
    } else {
      setBackCrop({ ...entry.crop });
      setBackQuad(cloneQuad(entry.quad));
      setBackCropMode(entry.cropMode);
      setBackAdjustments({ ...entry.adjustments });
      if (entry.rotation !== backRotation || entry.fineAngle !== backFineAngle) {
        setBackRotation(entry.rotation);
        setBackFineAngle(entry.fineAngle);
        await renderSurfaceForSide('back', sourceMode, entry.rotation, entry.fineAngle, backPdfPage, false);
      }
    }
  };

  const handleUndoSide = async (side: 'front' | 'back') => {
    const current = captureSideEntry(side);
    const res = stepUndo(side === 'front' ? frontHistory : backHistory, current);
    if (!res) return;
    if (side === 'front') setFrontHistory(res.stack);
    else setBackHistory(res.stack);
    await applySideEntry(side, res.state);
  };

  const handleRedoSide = async (side: 'front' | 'back') => {
    const current = captureSideEntry(side);
    const res = stepRedo(side === 'front' ? frontHistory : backHistory, current);
    if (!res) return;
    if (side === 'front') setFrontHistory(res.stack);
    else setBackHistory(res.stack);
    await applySideEntry(side, res.state);
  };

  const handleApplyFrontCropToBack = () => {
    if (!backSurface) return;
    clearExportBundle();
    pushSideSnapshot('back');
    const mapped = applyNormalizedCropToTarget(frontCrop, backSurface.width, backSurface.height);
    setBackCrop(mapped);
    setBackQuad(frontCropMode === 'QUAD' ? cloneQuad(frontQuad) : null);
    setBackCropMode(frontCropMode);
    setStatusNote('Applied Front crop proportions to Back side (normalized %). You can still fine-tune Back individually.');
  };

  const handleAutoDeskewSide = async (side: 'front' | 'back') => {
    const surf = side === 'front' ? frontSurface : backSurface;
    if (!surf) return;
    setBusyText(`Auto-straightening ${side.toUpperCase()} side...`);
    try {
      const delta = await autoDetectSkewAngleFromUrl(surf.blobUrl);
      if (Math.abs(delta) < 0.2) {
        setStatusNote(`${side.toUpperCase()} side is already straight.`);
        return;
      }
      pushSideSnapshot(side);
      const current = side === 'front' ? frontFineAngle : backFineAngle;
      const nextAngle = clampFineAngle(current + delta);
      await handleFineAngleChange(side, nextAngle);
      setStatusNote(`${side.toUpperCase()} straightened by ${delta > 0 ? '+' : ''}${delta.toFixed(1)}° (now ${nextAngle.toFixed(1)}°).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Auto-straighten failed');
    } finally {
      setBusyText('');
    }
  };

  const handleSelectAspectPreset = (nextPreset: AspectPresetId) => {
    setAspectPreset(nextPreset);
    const meta = ASPECT_PRESET_META[nextPreset];
    setLockPvcRatio(meta.locked);
    const targetRatio = getAspectPresetRatio(
      nextPreset,
      nextPreset === 'PHOTO_4X6' || nextPreset === 'A4' ? 'PORTRAIT' : 'LANDSCAPE',
    );
    const surf = activeStep === 'CROP_BACK' ? backSurface : frontSurface;
    if (nextPreset !== 'ORIGINAL' && targetRatio && surf) {
      if (activeStep === 'CROP_BACK') {
        pushSideSnapshot('back');
        setBackCrop((prev) => fitCropToAspectRatio(prev, surf.width, surf.height, targetRatio));
      } else {
        pushSideSnapshot('front');
        const nextCrop = fitCropToAspectRatio(frontCrop, surf.width, surf.height, targetRatio);
        setFrontCrop(nextCrop);
        if (sameCropForBoth && includeBackSide && backSurface) {
          setBackCrop(applyNormalizedCropToTarget(nextCrop, backSurface.width, backSurface.height));
        }
      }
    }
  };

  const handleChangePdfPage = async (side: 'front' | 'back', nextPage: number) => {
    clearExportBundle();
    if (side === 'front') {
      setFrontPdfPage(nextPage);
      await renderSurfaceForSide('front', 'PDF', frontRotation, frontFineAngle, nextPage, true);
    } else {
      setBackPdfPage(nextPage);
      await renderSurfaceForSide('back', 'PDF', backRotation, backFineAngle, nextPage, true);
    }
  };

  useEffect(() => {
    let cancelled = false;
    if (frontSurface) {
      renderCropPreviewThumbnail(frontSurface.blobUrl, frontCrop, {
        quad: frontCropMode === 'QUAD' ? frontQuad : null,
        adjustments: frontAdjustments,
        targetAspectRatio: activeAspectRatio,
      })
        .then((url) => {
          if (cancelled) {
            URL.revokeObjectURL(url);
            return;
          }
          trackUrl(url);
          setFrontThumbUrl((prev) => {
            if (prev) revokeUrl(prev);
            return url;
          });
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [frontSurface, frontCrop, frontQuad, frontCropMode, frontAdjustments, activeAspectRatio]);

  useEffect(() => {
    let cancelled = false;
    if (backSurface) {
      renderCropPreviewThumbnail(backSurface.blobUrl, backCrop, {
        quad: backCropMode === 'QUAD' ? backQuad : null,
        adjustments: backAdjustments,
        targetAspectRatio: activeAspectRatio,
      })
        .then((url) => {
          if (cancelled) {
            URL.revokeObjectURL(url);
            return;
          }
          trackUrl(url);
          setBackThumbUrl((prev) => {
            if (prev) revokeUrl(prev);
            return url;
          });
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [backSurface, backCrop, backQuad, backCropMode, backAdjustments, activeAspectRatio]);

  const canExport = Boolean(frontSurface && (!includeBackSide || backSurface));

  const handleGenerateOutputs = async (): Promise<PvcExportBundle | null> => {
    if (!canExport) {
      setErrorMsg('कृपया Front (और Back यदि दो-तरफ़ा कार्ड है) तैयार करें / Please prepare Front & Back sides first.');
      return null;
    }
    setBusyText(
      printerPreset === 'EPSON_L8050_PVC'
        ? 'Generating EPSON L8050 PVC ID Card outputs (86×54 mm · 300 DPI · 1016×638 px)...'
        : 'Generating 600 DPI Border-Free PVC JPG & Print-Ready PDF locally...',
    );
    setErrorMsg('');
    clearExportBundle();

    try {
      const bundle = await generateHighQualityPvcJpgs(
        {
          kind: sourceMode === 'PDF' ? 'PDF' : 'IMAGE',
          pdfDoc: sourceMode === 'PDF' ? pdfDocRef.current || undefined : undefined,
          pageNumber: frontPdfPage,
          image: sourceMode === 'IMAGES' ? frontImgRef.current?.image : undefined,
          rotation: frontRotation,
          fineAngleDeg: frontFineAngle,
          crop: frontCrop,
          quad: frontCropMode === 'QUAD' ? frontQuad : null,
          adjustments: frontAdjustments,
        },
        includeBackSide && backSurface
          ? {
              kind: sourceMode === 'PDF' ? 'PDF' : 'IMAGE',
              pdfDoc: sourceMode === 'PDF' ? pdfDocRef.current || undefined : undefined,
              pageNumber: backPdfPage,
              image: sourceMode === 'IMAGES' ? backImgRef.current?.image : undefined,
              rotation: backRotation,
              fineAngleDeg: backFineAngle,
              crop: backCrop,
              quad: backCropMode === 'QUAD' ? backQuad : null,
              adjustments: backAdjustments,
            }
          : null,
        {
          docType,
          safetyMarginMm,
          printerPreset,
          jpegQuality: jpegQualityPercent / 100,
          targetDpi: printerPreset === 'EPSON_L8050_PVC' ? 300 : targetDpi,
        },
      );

      trackUrl(bundle.combined.blobUrl);
      trackUrl(bundle.front.blobUrl);
      if (bundle.back) trackUrl(bundle.back.blobUrl);
      trackUrl(bundle.pdf.blobUrl);
      trackUrl(bundle.frontCardPdf.blobUrl);
      if (bundle.backCardPdf) trackUrl(bundle.backCardPdf.blobUrl);
      if (bundle.twoSidedCardPdf) trackUrl(bundle.twoSidedCardPdf.blobUrl);

      setExportBundle(bundle);
      setActiveStep('PREVIEW_FINAL');
      setStatusNote(
        `Generated / Ready for Download (NOT Printed Yet): ${bundle.front.width}×${bundle.front.height} px · ${bundle.dpiMetadataEmbedded} DPI metadata embedded · ${bundle.jpegQualityPercent}% JPEG · Originals preserved untouched.`,
      );
      return bundle;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'PVC export generation failed');
      return null;
    } finally {
      setBusyText('');
    }
  };

  // Safe Epson L8050 Local Print Agent Dispatch (Prevents duplicate prints & enforces manual flip for Pass 2)
  const dispatchEpsonSidePrint = async (side: 'FRONT' | 'BACK', twoPassMode: boolean) => {
    setErrorMsg('');
    if (!traySafetyChecked) {
      setErrorMsg(
        'Safety Check Required: Confirm white inkjet-printable coated PVC (0.76 mm) is loaded in the compatible Epson ID Card Tray before printing.',
      );
      return;
    }
    if (twoPassMode && side === 'BACK') {
      if (!frontPrintJob || !frontPrintJob.physical_confirmed) {
        setErrorMsg('Please confirm Front side physical printing first before printing Back side.');
        return;
      }
      if (!manualFlipChecked) {
        setErrorMsg(
          'Manual Flip Confirmation Required: Remove the Epson ID Card Tray, flip the PVC card per Epson instructions, reinsert tray, and check the confirmation box.',
        );
        return;
      }
    }

    let bundle = exportBundle;
    if (!bundle) {
      bundle = await handleGenerateOutputs();
      if (!bundle) return;
    }

    const pdfAsset = side === 'FRONT' ? bundle.frontCardPdf : bundle.backCardPdf;
    if (!pdfAsset) {
      setErrorMsg(`${side} side card PDF is not available.`);
      return;
    }

    // Prevent accidental duplicate click for the same card session & side
    const existingJob = side === 'FRONT' ? frontPrintJob : backPrintJob;
    if (existingJob && existingJob.spooler_status !== 'FAILED' && existingJob.spooler_status !== 'CANCELLED') {
      setErrorMsg(`Duplicate print prevented: ${side} pass (${existingJob.job_code}) is already ${existingJob.spooler_status}.`);
      return;
    }

    setPrintDispatchBusy(true);
    try {
      const form = new FormData();
      form.append('card_pdf', new Blob([new Uint8Array(pdfAsset.bytes)], { type: 'application/pdf' }), pdfAsset.filename);
      form.append('side', side);
      form.append('doc_type', docType);
      form.append('session_group_id', sessionGroupId);
      form.append('idempotency_key', `${sessionGroupId}-${side}-${existingJob?.spooler_status === 'FAILED' ? Date.now() : 'v1'}`);
      form.append('printer_name', pvcSettings?.pvc_printer_name || 'EPSON L8050 Series');
      form.append('print_quality', pvcSettings?.pvc_print_quality || 'HIGH');
      form.append('tray_safety_confirmed', String(traySafetyChecked));
      form.append('two_pass_mode', String(twoPassMode));
      form.append('manual_flip_confirmed', String(manualFlipChecked));
      form.append('payment_mode', 'UNPAID');

      const res = await apiRequest<{ job: PvcPrintJobRecord }>(
        '/api/admin/pvc-print/dispatch',
        { method: 'POST', body: form },
        { adminToken },
      );

      if (side === 'FRONT') setFrontPrintJob(res.job);
      else setBackPrintJob(res.job);

      setStatusNote(
        `Queued ${side} pass (${res.job.job_code}) for ${res.job.assigned_printer} (86×54 mm · 300 DPI · Landscape · 100% scale). Waiting for Windows Local Print Agent...`,
      );
      onRefreshDashboard?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `Failed to queue ${side} print pass`);
    } finally {
      setPrintDispatchBusy(false);
    }
  };

  const confirmPhysicalCompletion = async (side: 'FRONT' | 'BACK') => {
    const job = side === 'FRONT' ? frontPrintJob : backPrintJob;
    if (!job) return;
    setPrintDispatchBusy(true);
    setErrorMsg('');
    try {
      const res = await apiRequest<{ job: PvcPrintJobRecord }>(
        `/api/admin/pvc-print/${job.id}/confirm-physical`,
        { method: 'POST' },
        { adminToken },
      );
      if (side === 'FRONT') {
        setFrontPrintJob(res.job);
        setStatusNote(
          'Front physical output confirmed & temporary PDF deleted. Now remove/flip/reinsert the PVC card in the Epson ID Card Tray to unlock Print Back.',
        );
      } else {
        setBackPrintJob(res.job);
        setStatusNote('Back physical output confirmed & temporary PDF deleted. Two-pass Epson L8050 PVC card complete.');
      }
      onRefreshDashboard?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to confirm physical completion');
    } finally {
      setPrintDispatchBusy(false);
    }
  };

  const triggerDownload = (blobUrl: string, filename: string) => {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const currentSide = activeStep === 'CROP_BACK' ? 'back' : 'front';
  const currentSurface = currentSide === 'front' ? frontSurface : backSurface;
  const currentCrop = currentSide === 'front' ? frontCrop : backCrop;
  const currentQuad = currentSide === 'front' ? frontQuad : backQuad;
  const currentCropMode = currentSide === 'front' ? frontCropMode : backCropMode;
  const currentAdjustments = currentSide === 'front' ? frontAdjustments : backAdjustments;
  const currentDetectionInfo = currentSide === 'front' ? frontDetectionInfo : backDetectionInfo;
  const currentOriginalUrl =
    sourceMode === 'IMAGES'
      ? currentSide === 'front'
        ? frontImgRef.current?.sourceUrl || ''
        : backImgRef.current?.sourceUrl || ''
      : '';
  const currentRotation = currentSide === 'front' ? frontRotation : backRotation;
  const currentFineAngle = currentSide === 'front' ? frontFineAngle : backFineAngle;
  const currentPdfPage = currentSide === 'front' ? frontPdfPage : backPdfPage;

  return (
    <section className="space-y-6">
      {/* Studio Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-semibold text-saffron">
            Admin-Only Universal PVC Card Studio · 100% Local Private Processing · 300 DPI Metadata
          </p>
          <h2 className="text-lg sm:text-xl font-extrabold text-royalblue tracking-tight">
            Universal PVC Card Studio / यूनिवर्सल पीवीसी कार्ड स्टूडियो
          </h2>
          <p className="text-xs sm:text-sm text-slate-600">
            Aadhaar, PAN, Jan Aadhaar, Ayushman, ABHA, Voter ID, RC व DL को {activeCardW} × {activeCardH} mm Landscape में 1-Click Auto Crop, Perspective Alignment व High-Quality 300 DPI JPG/PDF तैयार करें।
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label className="inline-flex items-center gap-2 bg-royalblue hover:bg-royalblue-dark text-white text-xs sm:text-sm font-semibold px-4 py-2.5 rounded-lg cursor-pointer transition-colors whitespace-nowrap">
            <Upload className="w-4 h-4" />
            <span>Upload Document</span>
            <input
              type="file"
              multiple
              accept=".pdf,.jpg,.jpeg,.png"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void processFileList(Array.from(e.target.files));
                e.target.value = '';
              }}
            />
          </label>

          <button
            type="button"
            onClick={purgeAllMemory}
            disabled={sourceMode === 'NONE'}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-red-700 bg-white border border-slate-300 hover:bg-red-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
            Reset
          </button>
        </div>
      </div>

      {/* Dedicated EPSON L8050 Printer Preset & Document Controls Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
              <span>Printer Preset:</span>
              <select
                value={printerPreset}
                onChange={(e) => {
                  clearExportBundle();
                  setPrinterPreset(e.target.value as PvcPrinterPresetId);
                }}
                className="border border-royalblue/50 rounded-lg px-2.5 py-1.5 bg-blue-50/40 font-bold text-royalblue"
              >
                <option value="EPSON_L8050_PVC">
                  EPSON L8050 – PVC ID CARD (86×54 mm · 300 DPI · 1016×638 px · CR80)
                </option>
                <option value="STANDARD_PVC_600DPI">
                  Standard PVC Export (85.6×54 mm · up to 600 DPI)
                </option>
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
              <span>Document:</span>
              <select
                value={docType}
                onChange={(e) => setDocType(e.target.value as PvcDocumentType)}
                className="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white font-semibold text-royalblue"
              >
                {(Object.keys(PVC_DOCUMENT_LABELS) as PvcDocumentType[]).map((k) => (
                  <option key={k} value={k}>
                    {PVC_DOCUMENT_LABELS[k].label} ({PVC_DOCUMENT_LABELS[k].hi})
                  </option>
                ))}
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
              <span>Safety Margin:</span>
              <select
                value={safetyMarginMm}
                onChange={(e) => {
                  clearExportBundle();
                  setSafetyMarginMm(Number(e.target.value));
                }}
                className="border border-slate-300 rounded-md px-2 py-1 bg-white font-mono"
              >
                <option value={0}>0.0 mm (Tight Edge)</option>
                <option value={0.5}>0.5 mm</option>
                <option value={1}>1.0 mm</option>
                <option value={1.5}>1.5 mm</option>
                <option value={2}>2.0 mm</option>
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
              <span>JPG Quality:</span>
              <select
                value={jpegQualityPercent}
                onChange={(e) => {
                  clearExportBundle();
                  setJpegQualityPercent(Number(e.target.value) as 95 | 97 | 98 | 100);
                }}
                className="border border-slate-300 rounded-md px-2 py-1 bg-white font-mono"
              >
                <option value={95}>95% (High)</option>
                <option value={97}>97% (Recommended)</option>
                <option value={98}>98% (Ultra)</option>
                <option value={100}>100% (Max)</option>
              </select>
            </label>

            {printerPreset === 'STANDARD_PVC_600DPI' && (
              <label className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                <span>Output DPI:</span>
                <select
                  value={targetDpi}
                  onChange={(e) => {
                    clearExportBundle();
                    setTargetDpi(Number(e.target.value) as 300 | 600);
                  }}
                  className="border border-royalblue/40 rounded-md px-2 py-1 bg-blue-50/40 font-mono font-bold text-royalblue"
                >
                  <option value={300}>300 DPI (1011×638 px)</option>
                  <option value={600}>600 DPI (2022×1276 px)</option>
                </select>
              </label>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-600">
            <span className={agentOnline && pvcPrinterOnline ? 'text-emerald-700 font-bold' : 'text-amber-700 font-semibold'}>
              Epson L8050 Agent: {agentOnline ? (pvcPrinterOnline ? `Online (${pvcSettings?.pvc_printer_name || 'EPSON L8050'})` : pvcPrinterStatusText) : 'Offline (Export for Epson Photo+ Ready)'}
            </span>
          </div>
        </div>

        {/* Hardware & Media Safety Guardrail */}
        {printerPreset === 'EPSON_L8050_PVC' && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5 flex items-start gap-2 text-amber-950">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              <strong>EPSON L8050 Safety &amp; Tray Rule:</strong> Use <strong>ONLY white inkjet-printable coated PVC cards (0.76 mm)</strong> with the compatible <strong>Epson ID Card Tray</strong>. Never feed ordinary PVC cards through the paper feeder. Card size: <strong>86 × 54 mm Landscape · 300 DPI (1016 × 638 px) · 100% scale</strong>. Epson L8050 does not auto-flip cards — manual flip confirmation is enforced between Front and Back passes.
            </p>
          </div>
        )}
      </div>

      {errorMsg && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-lg text-sm font-medium">
          {errorMsg}
        </div>
      )}

      {statusNote && !errorMsg && (
        <div role="status" className="bg-blue-50/70 border border-blue-200 text-royalblue px-4 py-3 rounded-lg text-sm font-medium">
          {statusNote}
        </div>
      )}

      {/* EMPTY UPLOAD LANDING */}
      {sourceMode === 'NONE' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <label className="bg-white border-2 border-dashed border-slate-300 hover:border-royalblue rounded-xl p-8 text-center flex flex-col items-center justify-center gap-3 cursor-pointer transition-colors">
            <FileText className="w-8 h-8 text-royalblue" />
            <div className="space-y-1">
              <p className="text-sm font-bold text-royalblue">Upload Official PDF (e-Aadhaar, e-PAN, ABHA, RC, DL)</p>
              <p className="text-xs text-slate-500">
                पासवर्ड-सुरक्षित PDF स्थानीय रूप से अनलॉक होगा और कार्ड बॉर्डर स्वतः डिटेक्ट होगा
              </p>
            </div>
            <span className="text-xs font-semibold text-white bg-royalblue px-4 py-2 rounded-lg">
              Select Official PDF
            </span>
            <input
              type="file"
              accept=".pdf"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void processFileList(Array.from(e.target.files));
                e.target.value = '';
              }}
            />
          </label>

          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-2">
              <FileImage className="w-5 h-5 text-saffron" />
              <div>
                <p className="text-sm font-bold text-royalblue">Upload Front &amp; Back Card Images (JPG / PNG)</p>
                <p className="text-xs text-slate-500">
                  स्कैन या फ़ोटो से अतिरिक्त बॉर्डर हटाकर {activeCardW} × {activeCardH} mm EPSON L8050 कार्ड तैयार करें
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="border border-slate-300 hover:border-royalblue rounded-lg p-3.5 cursor-pointer bg-slate-50/70 block">
                <span className="font-semibold text-slate-800 block mb-1.5">Card Front JPG/PNG</span>
                <input
                  type="file"
                  accept=".jpg,.jpeg,.png"
                  className="block w-full text-xs text-slate-600"
                  onChange={(e) => {
                    void handleSpecificSideImageUpload('front', e.target.files?.[0] || null);
                    e.target.value = '';
                  }}
                />
              </label>

              <label className="border border-slate-300 hover:border-saffron rounded-lg p-3.5 cursor-pointer bg-slate-50/70 block">
                <span className="font-semibold text-slate-800 block mb-1.5">Card Back JPG/PNG (Optional)</span>
                <input
                  type="file"
                  accept=".jpg,.jpeg,.png"
                  className="block w-full text-xs text-slate-600"
                  onChange={(e) => {
                    void handleSpecificSideImageUpload('back', e.target.files?.[0] || null);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>

            <label className="inline-flex items-center gap-2 text-xs font-semibold text-saffron hover:underline cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              Or select Front &amp; Back images together
              <input
                type="file"
                multiple
                accept=".jpg,.jpeg,.png"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) void processFileList(Array.from(e.target.files));
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>
      )}

      {/* PASSWORD-PROTECTED PDF UNLOCK PANEL */}
      {sourceMode === 'PDF' && pdfNeedsPassword && !pdfUnlocked && (
        <form
          onSubmit={handlePasswordSubmit}
          className="bg-white border border-slate-200 rounded-xl p-6 max-w-lg mx-auto space-y-4"
        >
          <div className="flex items-start gap-3">
            <div className="p-2.5 bg-blue-50 text-royalblue rounded-lg shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h3 className="text-base font-bold text-royalblue">Enter PDF Password / PDF पासवर्ड दर्ज करें</h3>
              <p className="text-xs text-slate-600">
                File: <span className="font-mono font-medium">{pdfFileName}</span> · e-Aadhaar: पहले 4 अक्षर + जन्म वर्ष (e.g. <span className="font-mono">RAVI1995</span>); e-PAN: <span className="font-mono">DDMMYYYY</span>।
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <label htmlFor="pvc-pdf-pass" className="block text-xs font-semibold text-slate-700">
              Local PDF Password (never saved, sent, or logged)
            </label>
            <input
              id="pvc-pdf-pass"
              type="password"
              autoComplete="off"
              required
              value={pdfPassword}
              onChange={(e) => setPdfPassword(e.target.value)}
              placeholder="Enter PDF password"
              className="w-full border border-slate-300 rounded-lg px-3.5 py-2.5 text-sm font-mono focus:outline-none focus:border-royalblue"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={Boolean(busyText)}
              className="inline-flex items-center gap-2 bg-royalblue hover:bg-royalblue-dark disabled:opacity-60 text-white text-sm font-semibold px-5 py-2.5 rounded-lg cursor-pointer"
            >
              {busyText ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
              Enter PDF Password
            </button>
            <button
              type="button"
              onClick={purgeAllMemory}
              className="px-4 py-2.5 text-sm font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* ACTIVE WORKFLOW */}
      {((sourceMode === 'PDF' && pdfUnlocked) || sourceMode === 'IMAGES') && (
        <div className="space-y-6">
          {/* Primary Stepper & Export Toolbar */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-lg text-xs font-semibold">
              <button
                type="button"
                onClick={() => setActiveStep('CROP_FRONT')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md whitespace-nowrap cursor-pointer ${
                  activeStep === 'CROP_FRONT' ? 'bg-royalblue text-white shadow-xs' : 'text-slate-700 hover:text-royalblue'
                }`}
              >
                <Crop className="w-3.5 h-3.5" />
                Adjust Crop (Front)
              </button>

              {includeBackSide && (
                <button
                  type="button"
                  onClick={() => setActiveStep('CROP_BACK')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md whitespace-nowrap cursor-pointer ${
                    activeStep === 'CROP_BACK' ? 'bg-saffron text-white shadow-xs' : 'text-slate-700 hover:text-saffron'
                  }`}
                >
                  <Crop className="w-3.5 h-3.5" />
                  Adjust Crop (Back)
                </button>
              )}

              <button
                type="button"
                onClick={() => setActiveStep('PREVIEW_FINAL')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md whitespace-nowrap cursor-pointer ${
                  activeStep === 'PREVIEW_FINAL' ? 'bg-white text-royalblue shadow-xs' : 'text-slate-700 hover:text-royalblue'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                Preview &amp; Print PVC
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={!frontSurface || Boolean(busyText)}
                onClick={() => void handleOneClickAutoCropAndAdjust()}
                className="inline-flex items-center gap-1.5 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs sm:text-sm font-bold px-4 py-2.5 rounded-lg whitespace-nowrap cursor-pointer shadow-xs"
              >
                {busyText ? <Loader2 className="w-4 h-4 animate-spin" /> : <ScanLine className="w-4 h-4" />}
                AUTO CROP &amp; AUTO ADJUST
              </button>

              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeBackSide}
                  onChange={(e) => {
                    clearExportBundle();
                    setIncludeBackSide(e.target.checked);
                    if (!e.target.checked && activeStep === 'CROP_BACK') setActiveStep('CROP_FRONT');
                  }}
                />
                Front + Back
              </label>

              {includeBackSide && (
                <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-royalblue bg-blue-50 border border-royalblue/30 px-2.5 py-1.5 rounded-lg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sameCropForBoth}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setSameCropForBoth(next);
                      if (next && backSurface) handleApplyFrontCropToBack();
                    }}
                  />
                  Apply Same Crop to Both Sides
                </label>
              )}

              <button
                type="button"
                disabled={!canExport || Boolean(busyText)}
                onClick={() => void handleGenerateOutputs()}
                className="inline-flex items-center gap-2 bg-saffron hover:bg-saffron-dark disabled:opacity-50 text-white text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg whitespace-nowrap cursor-pointer"
              >
                {busyText ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                {printerPreset === 'EPSON_L8050_PVC'
                  ? 'Generate 300 DPI JPG & PDF'
                  : `Generate ${targetDpi} DPI JPG & PDF`}
              </button>
            </div>
          </div>

          {/* CROP FRONT OR CROP BACK STAGE */}
          {(activeStep === 'CROP_FRONT' || activeStep === 'CROP_BACK') && (
            <div className={isFullScreen ? 'fixed inset-0 z-50 bg-slate-100 p-4 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 gap-4 items-start' : 'grid grid-cols-1 lg:grid-cols-12 gap-6 items-start'}>
              <div className={`${isFullScreen ? 'lg:col-span-9' : 'lg:col-span-8'} bg-white border border-slate-200 rounded-xl p-5 space-y-4`}>
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
                  <div>
                    <h3 className="text-sm sm:text-base font-bold text-royalblue">
                      {currentSide === 'front'
                        ? `${PVC_DOCUMENT_LABELS[docType].label} — FRONT Side`
                        : `${PVC_DOCUMENT_LABELS[docType].label} — BACK Side`}
                    </h3>
                    <p className="text-xs text-slate-500">
                      Auto-Detect और Remove Extra Border से सफ़ेद/काला/डॉटेड बॉर्डर हटाएँ · Target: {activeCardW} × {activeCardH} mm Landscape
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={!currentSurface || Boolean(busyText)}
                      onClick={() => void handleAutoDetectSide(currentSide)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-royalblue hover:bg-royalblue-dark disabled:opacity-50 rounded-md cursor-pointer"
                    >
                      <ScanLine className="w-3.5 h-3.5" />
                      Auto Detect Border
                    </button>

                    <button
                      type="button"
                      disabled={!currentSurface || Boolean(busyText)}
                      onClick={() => void handleRemoveExtraBorder(currentSide)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-saffron hover:bg-saffron-dark disabled:opacity-50 rounded-md cursor-pointer"
                    >
                      <Scissors className="w-3.5 h-3.5" />
                      Remove Extra Border
                    </button>

                    <button
                      type="button"
                      disabled={!currentSurface}
                      onClick={() => handleResetSideCrop(currentSide)}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                    >
                      Reset Crop
                    </button>

                    {includeBackSide && backSurface && (
                      <button
                        type="button"
                        onClick={handleApplyFrontCropToBack}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-royalblue bg-blue-50 border border-royalblue/30 rounded-md hover:bg-blue-100 cursor-pointer"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        Apply to Both
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={(currentSide === 'front' ? frontHistory : backHistory).past.length === 0}
                      onClick={() => void handleUndoSide(currentSide)}
                      className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-md disabled:opacity-40 cursor-pointer"
                      title="Undo"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      disabled={(currentSide === 'front' ? frontHistory : backHistory).future.length === 0}
                      onClick={() => void handleRedoSide(currentSide)}
                      className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-md disabled:opacity-40 cursor-pointer"
                      title="Redo"
                    >
                      <Redo2 className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => setIsFullScreen((v) => !v)}
                      className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                      title={isFullScreen ? 'Exit full screen' : 'Full screen editor'}
                    >
                      {isFullScreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>

                {/* Aspect Ratio Presets & Low-Resolution Warning */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-slate-600">Aspect Preset:</span>
                    {(Object.keys(ASPECT_PRESET_META) as AspectPresetId[]).map((presetId) => (
                      <button
                        key={presetId}
                        type="button"
                        onClick={() => handleSelectAspectPreset(presetId)}
                        className={`px-2 py-1 rounded border font-semibold cursor-pointer ${
                          aspectPreset === presetId
                            ? 'bg-royalblue text-white border-royalblue'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {ASPECT_PRESET_META[presetId].label}
                      </button>
                    ))}
                  </div>
                  {currentSurface && (() => {
                    const lr = computeLowResWarning(
                      currentSurface.width,
                      currentSurface.height,
                      currentCrop,
                      printerPreset === 'EPSON_L8050_PVC' ? 'PVC_EPSON_86X54' : 'PVC_85_6X54',
                      printerPreset === 'EPSON_L8050_PVC' ? 300 : targetDpi,
                      'LANDSCAPE',
                    );
                    if (!lr.isLowRes) {
                      return (
                        <span className="text-[11px] font-mono text-emerald-700 font-semibold">
                          Src ~{lr.effectiveDpi} DPI (Good)
                        </span>
                      );
                    }
                    return (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-300 rounded px-2 py-0.5">
                        <AlertTriangle className="w-3 h-3" />
                        Low Res (~{lr.effectiveDpi} DPI)
                      </span>
                    );
                  })()}
                </div>

                {/* Detection Confidence / Manual Crop Safeguard Alert */}
                {currentDetectionInfo && currentDetectionInfo.manualCropRequired && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 bg-amber-50 border border-amber-300 text-amber-950 rounded-lg px-3.5 py-2.5 text-xs"
                  >
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="font-bold">
                        Manual Crop Requested ({currentSide.toUpperCase()} Side — Low Confidence: {currentDetectionInfo.confidenceScore}%)
                      </p>
                      <p>{currentDetectionInfo.reason}</p>
                    </div>
                  </div>
                )}

                {currentDetectionInfo && !currentDetectionInfo.manualCropRequired && (
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-emerald-50/70 border border-emerald-200 text-emerald-900 rounded-lg px-3.5 py-2 text-xs">
                    <span className="font-semibold">
                      Detection Confidence: {currentDetectionInfo.confidence} ({currentDetectionInfo.confidenceScore}%)
                      {currentCropMode === 'QUAD' ? ' · Perspective Quad Active' : ''}
                    </span>
                    <span className="text-[11px] text-emerald-800">{currentDetectionInfo.reason}</span>
                  </div>
                )}

                {/* Rotation, Mode, Zoom & Fine Tilt */}
                <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex rounded-md border border-slate-300 bg-white overflow-hidden">
                      <button
                        type="button"
                        onClick={() => {
                          clearExportBundle();
                          if (currentSide === 'front') setFrontCropMode('RECT');
                          else setBackCropMode('RECT');
                        }}
                        className={`px-2.5 py-1 font-semibold cursor-pointer ${
                          currentCropMode === 'RECT' ? 'bg-royalblue text-white' : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        Rect Crop
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          clearExportBundle();
                          if (currentSide === 'front') {
                            if (!frontQuad) setFrontQuad(cropRectToQuad(frontCrop));
                            setFrontCropMode('QUAD');
                          } else {
                            if (!backQuad) setBackQuad(cropRectToQuad(backCrop));
                            setBackCropMode('QUAD');
                          }
                        }}
                        className={`px-2.5 py-1 font-semibold cursor-pointer ${
                          currentCropMode === 'QUAD' ? 'bg-royalblue text-white' : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        4-Corner Perspective
                      </button>
                    </div>

                    <label className="inline-flex items-center gap-1.5 font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={lockPvcRatio}
                        disabled={currentCropMode === 'QUAD'}
                        onChange={(e) => setLockPvcRatio(e.target.checked)}
                      />
                      Lock {activeCardW}×{activeCardH} mm
                    </label>

                    <button
                      type="button"
                      disabled={!currentSurface}
                      onClick={() => void handleRotateSide(currentSide, -90)}
                      className="inline-flex items-center gap-1 px-2 py-1 font-medium bg-white border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      -90°
                    </button>
                    <button
                      type="button"
                      disabled={!currentSurface}
                      onClick={() => void handleRotateSide(currentSide, 90)}
                      className="inline-flex items-center gap-1 px-2 py-1 font-medium bg-white border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                    >
                      <RotateCw className="w-3 h-3" />
                      +90°
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <div className="inline-flex items-center gap-1 bg-white border border-slate-300 rounded px-1.5 py-0.5">
                      <button
                        type="button"
                        aria-label="Zoom out"
                        onClick={() => setStageZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))}
                        className="p-0.5 text-slate-600 hover:text-royalblue cursor-pointer"
                      >
                        <ZoomOut className="w-3.5 h-3.5" />
                      </button>
                      <span className="font-mono tabular-nums min-w-[3.2rem] text-center">
                        {Math.round(stageZoom * 100)}%
                      </span>
                      <button
                        type="button"
                        aria-label="Zoom in"
                        onClick={() => setStageZoom((z) => Math.min(3.0, Math.round((z + 0.25) * 100) / 100))}
                        className="p-0.5 text-slate-600 hover:text-royalblue cursor-pointer"
                      >
                        <ZoomIn className="w-3.5 h-3.5" />
                      </button>
                      {stageZoom !== 1 && (
                        <button
                          type="button"
                          onClick={() => setStageZoom(1)}
                          className="ml-1 text-royalblue font-semibold hover:underline cursor-pointer"
                        >
                          Fit
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
                      <label className="text-slate-700 font-medium whitespace-nowrap">
                        Tilt:
                      </label>
                      <input
                        type="range"
                        min={-15}
                        max={15}
                        step={0.1}
                        value={currentFineAngle}
                        disabled={!currentSurface}
                        onChange={(e) => void handleFineAngleChange(currentSide, clampFineAngle(Number(e.target.value)))}
                        className="w-24 accent-royalblue"
                      />
                      <input
                        type="number"
                        min={-15}
                        max={15}
                        step={0.5}
                        value={currentFineAngle}
                        disabled={!currentSurface}
                        onChange={(e) => void handleFineAngleChange(currentSide, clampFineAngle(Number(e.target.value)))}
                        className="w-14 border border-slate-300 rounded px-1 py-0.5 font-mono text-right bg-white"
                        aria-label="Manual fine rotation angle"
                      />
                      <span className="font-mono text-slate-500">°</span>
                      <button
                        type="button"
                        disabled={!currentSurface || Boolean(busyText)}
                        onClick={() => void handleAutoDeskewSide(currentSide)}
                        className="text-saffron font-bold hover:underline cursor-pointer whitespace-nowrap"
                      >
                        Deskew
                      </button>
                      {currentFineAngle !== 0 && (
                        <button
                          type="button"
                          onClick={() => void handleFineAngleChange(currentSide, 0)}
                          className="text-royalblue font-semibold hover:underline cursor-pointer"
                        >
                          0°
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Safe Image Adjustments (Brightness, Contrast, Sharpness) */}
                <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="flex items-center gap-2">
                      <span className="font-medium text-slate-700 w-[4.4rem]">Brightness</span>
                      <input
                        type="range"
                        min={-40}
                        max={40}
                        step={1}
                        value={currentAdjustments.brightness}
                        disabled={!currentSurface}
                        onChange={(e) => {
                          clearExportBundle();
                          const next = { ...currentAdjustments, brightness: Number(e.target.value) };
                          if (currentSide === 'front') setFrontAdjustments(next);
                          else setBackAdjustments(next);
                        }}
                        className="w-24 accent-royalblue"
                      />
                      <span className="font-mono tabular-nums w-7 text-right">{currentAdjustments.brightness}</span>
                    </label>

                    <label className="flex items-center gap-2">
                      <span className="font-medium text-slate-700 w-[3.8rem]">Contrast</span>
                      <input
                        type="range"
                        min={-40}
                        max={40}
                        step={1}
                        value={currentAdjustments.contrast}
                        disabled={!currentSurface}
                        onChange={(e) => {
                          clearExportBundle();
                          const next = { ...currentAdjustments, contrast: Number(e.target.value) };
                          if (currentSide === 'front') setFrontAdjustments(next);
                          else setBackAdjustments(next);
                        }}
                        className="w-24 accent-royalblue"
                      />
                      <span className="font-mono tabular-nums w-7 text-right">{currentAdjustments.contrast}</span>
                    </label>

                    <label className="flex items-center gap-2">
                      <span className="font-medium text-slate-700 w-[4.2rem]">Sharpness</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={2}
                        value={currentAdjustments.sharpness}
                        disabled={!currentSurface}
                        onChange={(e) => {
                          clearExportBundle();
                          const next = { ...currentAdjustments, sharpness: Number(e.target.value) };
                          if (currentSide === 'front') setFrontAdjustments(next);
                          else setBackAdjustments(next);
                        }}
                        className="w-24 accent-royalblue"
                      />
                      <span className="font-mono tabular-nums w-7 text-right">{currentAdjustments.sharpness}</span>
                    </label>
                  </div>

                  <div className="flex items-center gap-2">
                    {currentOriginalUrl && (
                      <button
                        type="button"
                        onClick={() => setShowOriginalCompare((v) => !v)}
                        className={`px-2.5 py-1 rounded border font-semibold cursor-pointer ${
                          showOriginalCompare
                            ? 'bg-slate-800 text-white border-slate-800'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        {showOriginalCompare ? 'Show Crop Stage' : 'View Original'}
                      </button>
                    )}

                    {hasSignificantAdjustments(currentAdjustments) && (
                      <button
                        type="button"
                        onClick={() => {
                          clearExportBundle();
                          if (currentSide === 'front') setFrontAdjustments({ ...NEUTRAL_CARD_ADJUSTMENTS });
                          else setBackAdjustments({ ...NEUTRAL_CARD_ADJUSTMENTS });
                        }}
                        className="text-royalblue font-semibold hover:underline cursor-pointer"
                      >
                        Reset Tone
                      </button>
                    )}
                  </div>
                </div>

                {/* Source Info */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                  {sourceMode === 'PDF' ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span>Source PDF:</span>
                      <span className="font-mono font-medium text-slate-800">{pdfFileName}</span>
                      {pdfPageCount > 1 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <label className="inline-flex items-center gap-1.5">
                            <span>Page:</span>
                            <select
                              value={currentPdfPage}
                              onChange={(e) => void handleChangePdfPage(currentSide, Number(e.target.value))}
                              className="border border-slate-300 rounded px-2 py-0.5 bg-white font-mono"
                            >
                              {Array.from({ length: pdfPageCount }, (_, i) => i + 1).map((n) => (
                                <option key={n} value={n}>
                                  {n} / {pdfPageCount}
                                </option>
                              ))}
                            </select>
                          </label>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">Rotation: {currentRotation}°</span>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <span>
                        {currentSide === 'front' ? 'Front File:' : 'Back File:'}{' '}
                        <strong className="font-mono">
                          {currentSide === 'front' ? frontImgName || 'Not uploaded' : backImgName || 'Not uploaded'}
                        </strong>
                      </span>
                      <label className="text-royalblue font-semibold hover:underline cursor-pointer">
                        Replace {currentSide === 'front' ? 'Front' : 'Back'} Image
                        <input
                          type="file"
                          accept=".jpg,.jpeg,.png"
                          className="hidden"
                          onChange={(e) => {
                            void handleSpecificSideImageUpload(currentSide, e.target.files?.[0] || null);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    </div>
                  )}
                </div>

                {currentSurface ? (
                  showOriginalCompare && currentOriginalUrl ? (
                    <div className="bg-slate-100 border border-slate-300 rounded-xl p-3 space-y-2">
                      <div className="flex items-center justify-between text-xs text-slate-700">
                        <span className="font-semibold">
                          Original Uploaded File (Preserved Untouched):{' '}
                          <span className="font-mono">
                            {currentSide === 'front' ? frontImgName : backImgName}
                          </span>
                        </span>
                        <span className="text-[11px] text-emerald-700 font-semibold">
                          Never overwritten or modified
                        </span>
                      </div>
                      <div className="flex justify-center overflow-auto max-h-[60vh]">
                        <img
                          src={currentOriginalUrl}
                          alt={`Original untouched ${currentSide} upload`}
                          className="max-w-full max-h-[56vh] w-auto h-auto rounded border border-slate-300 bg-white"
                        />
                      </div>
                    </div>
                  ) : (
                    <VisualCropStage
                      imageUrl={currentSurface.blobUrl}
                      surfaceWidth={currentSurface.width}
                      surfaceHeight={currentSurface.height}
                      crop={currentCrop}
                      onDragStart={() => {
                        dragSnapshotRef.current = captureSideEntry(currentSide);
                      }}
                      onDragEnd={() => {
                        if (dragSnapshotRef.current) {
                          pushSideSnapshot(currentSide, dragSnapshotRef.current);
                          dragSnapshotRef.current = null;
                        }
                      }}
                      onChange={(next) => {
                        clearExportBundle();
                        if (currentSide === 'front') {
                          setFrontCrop(next);
                          setFrontQuad(null);
                          if (sameCropForBoth && includeBackSide && backSurface) {
                            setBackCrop(applyNormalizedCropToTarget(next, backSurface.width, backSurface.height));
                            setBackQuad(null);
                          }
                        } else {
                          setBackCrop(next);
                          setBackQuad(null);
                        }
                      }}
                      quad={currentQuad}
                      onQuadChange={(nextQuad) => {
                        clearExportBundle();
                        const bbox = quadToBoundingCrop(nextQuad);
                        if (currentSide === 'front') {
                          setFrontQuad(nextQuad);
                          setFrontCrop(bbox);
                          if (sameCropForBoth && includeBackSide && backSurface) {
                            setBackQuad(cloneQuad(nextQuad));
                            setBackCrop(applyNormalizedCropToTarget(bbox, backSurface.width, backSurface.height));
                            setBackCropMode('QUAD');
                          }
                        } else {
                          setBackQuad(nextQuad);
                          setBackCrop(bbox);
                        }
                      }}
                      cropMode={currentCropMode}
                      zoom={stageZoom}
                      lockPvcRatio={lockPvcRatio}
                      targetAspectRatio={activeAspectRatio}
                      sideLabel={`${currentSide.toUpperCase()} (${activeCardW}×${activeCardH}mm)`}
                      accentColor={currentSide === 'front' ? 'royalblue' : 'saffron'}
                      lowConfidenceWarning={Boolean(currentDetectionInfo?.manualCropRequired)}
                      maxHeightVh={isFullScreen ? 72 : 66}
                    />
                  )
                ) : (
                  <div className="border-2 border-dashed border-slate-300 rounded-xl p-10 text-center space-y-3">
                    <p className="text-sm font-medium text-slate-700">
                      {currentSide === 'front'
                        ? 'Upload Front JPG/PNG image to crop'
                        : 'Upload Back JPG/PNG image to crop (or uncheck Front + Back Card for single-sided)'}
                    </p>
                    <label className="inline-flex items-center gap-2 bg-royalblue text-white text-xs font-semibold px-4 py-2 rounded-lg cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      Select {currentSide === 'front' ? 'Front' : 'Back'} Image
                      <input
                        type="file"
                        accept=".jpg,.jpeg,.png"
                        className="hidden"
                        onChange={(e) => {
                          void handleSpecificSideImageUpload(currentSide, e.target.files?.[0] || null);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {includeBackSide ? (
                    <button
                      type="button"
                      onClick={() => setActiveStep(currentSide === 'front' ? 'CROP_BACK' : 'CROP_FRONT')}
                      className="px-4 py-2 text-xs font-semibold text-royalblue border border-royalblue/40 hover:bg-blue-50 rounded-lg cursor-pointer"
                    >
                      {currentSide === 'front' ? 'Next: Adjust Back Side →' : '← Back to Adjust Front Side'}
                    </button>
                  ) : (
                    <span className="text-xs text-slate-500">Single-sided PVC mode active</span>
                  )}

                  <button
                    type="button"
                    disabled={!canExport}
                    onClick={() => setActiveStep('PREVIEW_FINAL')}
                    className="px-4 py-2 text-xs font-semibold text-white bg-royalblue hover:bg-royalblue-dark disabled:opacity-50 rounded-lg cursor-pointer"
                  >
                    Preview Final PVC
                  </button>
                </div>
              </div>

              {/* Right col: Live 1:1 Previews */}
              <div className={`${isFullScreen ? 'lg:col-span-3' : 'lg:col-span-4'} bg-white border border-slate-200 rounded-xl p-5 space-y-4`}>
                <div>
                  <h3 className="text-sm font-bold text-royalblue">Live 1:1 Final Output Preview</h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {activeCardW} × {activeCardH} mm Landscape · {printerPreset === 'EPSON_L8050_PVC' ? '300 DPI (1016×638 px)' : 'up to 600 DPI'}
                  </p>
                </div>

                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-700">Front Output</span>
                      <button
                        type="button"
                        onClick={() => setActiveStep('CROP_FRONT')}
                        className="text-royalblue hover:underline cursor-pointer"
                      >
                        Adjust Crop
                      </button>
                    </div>
                    <div className="aspect-[86/54] bg-white border border-slate-300 rounded-md overflow-hidden flex items-center justify-center">
                      {frontThumbUrl ? (
                        <img src={frontThumbUrl} alt="Cropped Front Preview" className="w-full h-full object-cover" />
                      ) : (
                        <span className="text-xs text-slate-400">Front not loaded</span>
                      )}
                    </div>
                  </div>

                  {includeBackSide && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-700">Back Output</span>
                        <button
                          type="button"
                          onClick={() => setActiveStep('CROP_BACK')}
                          className="text-saffron hover:underline cursor-pointer"
                        >
                          Adjust Crop
                        </button>
                      </div>
                      <div className="aspect-[86/54] bg-white border border-slate-300 rounded-md overflow-hidden flex items-center justify-center">
                        {backThumbUrl ? (
                          <img src={backThumbUrl} alt="Cropped Back Preview" className="w-full h-full object-cover" />
                        ) : (
                          <span className="text-xs text-slate-400">Back not loaded</span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* PREVIEW FINAL PVC + EPSON L8050 MANUAL TWO-PASS PRINT & DOWNLOADS */}
          {activeStep === 'PREVIEW_FINAL' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
                  <div>
                    <h3 className="text-base font-bold text-royalblue">
                      FINAL PRINT PREVIEW – CONFIRM PRINT ({activeCardW} × {activeCardH} mm Landscape)
                    </h3>
                    <p className="text-xs text-slate-500">
                      जांच लें कि फ़ोटो, QR कोड, नाम और पता साफ़ हैं और कोई अतिरिक्त बॉर्डर या स्ट्रेचिंग नहीं है।
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setPreviewFocus('FRONT')}
                      className={`px-3 py-1.5 rounded-lg font-semibold border cursor-pointer ${
                        previewFocus === 'FRONT' ? 'bg-royalblue text-white border-royalblue' : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      Preview Front
                    </button>
                    {includeBackSide && (
                      <button
                        type="button"
                        onClick={() => setPreviewFocus('BACK')}
                        className={`px-3 py-1.5 rounded-lg font-semibold border cursor-pointer ${
                          previewFocus === 'BACK' ? 'bg-saffron text-white border-saffron' : 'bg-white text-slate-700 border-slate-300'
                        }`}
                      >
                        Preview Back
                      </button>
                    )}
                    {includeBackSide && (
                      <button
                        type="button"
                        onClick={() => setPreviewFocus('BOTH')}
                        className={`px-3 py-1.5 rounded-lg font-semibold border cursor-pointer ${
                          previewFocus === 'BOTH' ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-700 border-slate-300'
                        }`}
                      >
                        Both Sides
                      </button>
                    )}
                  </div>
                </div>

                {/* Focused or Side-by-Side Preview */}
                <div
                  className={`grid grid-cols-1 ${
                    previewFocus === 'BOTH' && includeBackSide ? 'md:grid-cols-2' : ''
                  } gap-6 bg-slate-50 border border-slate-200 rounded-xl p-5`}
                >
                  {(previewFocus === 'BOTH' || previewFocus === 'FRONT') && (
                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-royalblue">
                        FRONT SIDE ({activeCardW} × {activeCardH} mm · Landscape · 100% Scale)
                      </p>
                      <div className="aspect-[86/54] bg-white border border-slate-300 rounded-md overflow-hidden flex items-center justify-center max-w-lg">
                        {frontThumbUrl ? (
                          <img src={frontThumbUrl} alt="PVC Front Preview" className="w-full h-full object-contain" />
                        ) : (
                          <span className="text-xs text-slate-400">Front missing</span>
                        )}
                      </div>
                    </div>
                  )}

                  {includeBackSide && (previewFocus === 'BOTH' || previewFocus === 'BACK') && (
                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-saffron">
                        BACK SIDE ({activeCardW} × {activeCardH} mm · Landscape · 100% Scale)
                      </p>
                      <div className="aspect-[86/54] bg-white border border-slate-300 rounded-md overflow-hidden flex items-center justify-center max-w-lg">
                        {backThumbUrl ? (
                          <img src={backThumbUrl} alt="PVC Back Preview" className="w-full h-full object-contain" />
                        ) : (
                          <span className="text-xs text-slate-400">Back missing</span>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* EPSON L8050 Direct Print Action Bar */}
                <div className="border border-blue-200 bg-blue-50/40 rounded-xl p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h4 className="text-sm font-bold text-royalblue flex items-center gap-2">
                        <Printer className="w-4 h-4 text-saffron" />
                        EPSON L8050 – PVC ID CARD Direct Print Actions
                      </h4>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Target: <strong className="font-mono">{pvcSettings?.pvc_printer_name || 'EPSON L8050 Series'}</strong> · 86 × 54 mm · Landscape · 300 DPI (1016 × 638 px) · Scale 100% · Manual Duplex Only
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!canExport || printDispatchBusy}
                        onClick={() => void dispatchEpsonSidePrint('FRONT', false)}
                        className="inline-flex items-center gap-1.5 bg-royalblue hover:bg-royalblue-dark disabled:opacity-50 text-white text-xs font-bold px-4 py-2 rounded-lg cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        Print Front
                      </button>

                      {includeBackSide && (
                        <button
                          type="button"
                          disabled={!canExport || printDispatchBusy}
                          onClick={() => void dispatchEpsonSidePrint('BACK', false)}
                          className="inline-flex items-center gap-1.5 bg-white border border-royalblue text-royalblue hover:bg-blue-50 disabled:opacity-50 text-xs font-bold px-4 py-2 rounded-lg cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          Print Back
                        </button>
                      )}

                      {includeBackSide && (
                        <button
                          type="button"
                          disabled={!canExport || printDispatchBusy}
                          onClick={() => {
                            setTwoPassOpen(true);
                            if (!exportBundle) void handleGenerateOutputs();
                          }}
                          className="inline-flex items-center gap-1.5 bg-saffron hover:bg-saffron-dark disabled:opacity-50 text-white text-xs font-bold px-4 py-2 rounded-lg cursor-pointer"
                        >
                          <Layers className="w-3.5 h-3.5" />
                          Print Both Sides (Safe Two-Pass)
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Tray Safety Confirmation Checkbox */}
                  <label className="flex items-start gap-2 text-xs text-slate-800 bg-white border border-slate-200 rounded-lg p-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={traySafetyChecked}
                      onChange={(e) => setTraySafetyChecked(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      <strong>PVC Tray Safety Confirmed:</strong> White inkjet-printable coated PVC card (0.76 mm) is properly seated in the compatible Epson L8050 ID Card Tray (NOT the standard paper feeder).
                    </span>
                  </label>

                  {/* SAFE MANUAL TWO-PASS DUPLEX WORKFLOW PANEL */}
                  {(twoPassOpen || frontPrintJob || backPrintJob) && (
                    <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
                      <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
                        <h5 className="text-xs sm:text-sm font-bold text-royalblue">
                          Safe Manual Two-Pass Workflow (Epson L8050 Does NOT Auto-Flip PVC Cards)
                        </h5>
                        <button
                          type="button"
                          onClick={() => {
                            setFrontPrintJob(null);
                            setBackPrintJob(null);
                            setManualFlipChecked(false);
                            setSessionGroupId(`sess-${Date.now()}`);
                          }}
                          className="text-xs font-semibold text-slate-600 hover:text-royalblue inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RefreshCw className="w-3 h-3" />
                          New Card Pass
                        </button>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                        {/* PASS 1: FRONT */}
                        <div className="border border-slate-200 rounded-lg p-4 space-y-3">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-royalblue">PASS 1 — PRINT FRONT SIDE</span>
                            {frontPrintJob && (
                              <span className="font-mono font-bold text-[11px] text-slate-700">
                                {frontPrintJob.job_code}
                              </span>
                            )}
                          </div>

                          {!frontPrintJob ? (
                            <button
                              type="button"
                              disabled={printDispatchBusy || !traySafetyChecked}
                              onClick={() => void dispatchEpsonSidePrint('FRONT', true)}
                              className="w-full bg-royalblue hover:bg-royalblue-dark disabled:opacity-50 text-white font-bold py-2.5 rounded-lg cursor-pointer"
                            >
                              {printDispatchBusy ? 'Queueing Pass 1...' : 'Step 1: Print Front Side'}
                            </button>
                          ) : (
                            <div className="space-y-2.5">
                              <div className="bg-slate-50 border border-slate-200 rounded p-2.5 space-y-1 font-mono text-[11px]">
                                <div>
                                  Spooler Status:{' '}
                                  <strong className={frontPrintJob.spooler_status === 'FAILED' ? 'text-red-700' : 'text-royalblue'}>
                                    {frontPrintJob.spooler_status}
                                  </strong>
                                </div>
                                {frontPrintJob.spooler_message && (
                                  <div className="text-slate-600 font-sans">{frontPrintJob.spooler_message}</div>
                                )}
                                <div>
                                  Physical Output:{' '}
                                  <strong className={frontPrintJob.physical_confirmed ? 'text-emerald-700' : 'text-amber-700'}>
                                    {frontPrintJob.physical_confirmed ? 'CONFIRMED BY ADMIN' : 'AWAITING ADMIN CHECK'}
                                  </strong>
                                </div>
                              </div>

                              {frontPrintJob.spooler_status === 'FAILED' ? (
                                <button
                                  type="button"
                                  disabled={printDispatchBusy}
                                  onClick={() => void dispatchEpsonSidePrint('FRONT', true)}
                                  className="w-full bg-amber-600 hover:bg-amber-700 text-white font-bold py-2 rounded-lg cursor-pointer"
                                >
                                  Retry Pass 1 (Front)
                                </button>
                              ) : !frontPrintJob.physical_confirmed ? (
                                <button
                                  type="button"
                                  disabled={printDispatchBusy}
                                  onClick={() => void confirmPhysicalCompletion('FRONT')}
                                  className="w-full inline-flex items-center justify-center gap-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-bold py-2 rounded-lg cursor-pointer"
                                >
                                  <CheckCircle2 className="w-4 h-4" />
                                  Confirm Front Physically Printed
                                </button>
                              ) : (
                                <p className="text-emerald-800 font-semibold flex items-center gap-1.5">
                                  <CheckCircle2 className="w-4 h-4" />
                                  Front pass completed &amp; verified. Proceed to manual card flip.
                                </p>
                              )}
                            </div>
                          )}
                        </div>

                        {/* PASS 2: MANUAL FLIP + BACK */}
                        <div className="border border-slate-200 rounded-lg p-4 space-y-3">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-saffron">PASS 2 — FLIP CARD &amp; PRINT BACK</span>
                            {backPrintJob && (
                              <span className="font-mono font-bold text-[11px] text-slate-700">
                                {backPrintJob.job_code}
                              </span>
                            )}
                          </div>

                          <ol className="list-decimal list-inside text-[11px] text-slate-700 space-y-0.5 bg-amber-50/70 border border-amber-200 rounded p-2.5">
                            <li>Wait for the Epson L8050 tray to eject completely &amp; verify ink is dry.</li>
                            <li>Remove PVC card, flip horizontally per Epson ID Card Tray orientation arrow.</li>
                            <li>Reinsert the tray cleanly until aligned with Epson tray marks.</li>
                          </ol>

                          <label className="flex items-start gap-2 text-[11px] text-slate-800 cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={!frontPrintJob?.physical_confirmed}
                              checked={manualFlipChecked}
                              onChange={(e) => setManualFlipChecked(e.target.checked)}
                              className="mt-0.5"
                            />
                            <span>
                              <strong>Manual Flip Confirmed:</strong> I have physically removed, flipped, and reinserted the PVC card into the Epson L8050 ID Card Tray.
                            </span>
                          </label>

                          {!backPrintJob ? (
                            <button
                              type="button"
                              disabled={printDispatchBusy || !frontPrintJob?.physical_confirmed || !manualFlipChecked}
                              onClick={() => void dispatchEpsonSidePrint('BACK', true)}
                              className="w-full bg-saffron hover:bg-saffron-dark disabled:opacity-50 text-white font-bold py-2.5 rounded-lg cursor-pointer"
                            >
                              {printDispatchBusy ? 'Queueing Pass 2...' : 'Step 2: Print Back Side'}
                            </button>
                          ) : (
                            <div className="space-y-2.5">
                              <div className="bg-slate-50 border border-slate-200 rounded p-2.5 space-y-1 font-mono text-[11px]">
                                <div>
                                  Spooler Status:{' '}
                                  <strong className={backPrintJob.spooler_status === 'FAILED' ? 'text-red-700' : 'text-saffron'}>
                                    {backPrintJob.spooler_status}
                                  </strong>
                                </div>
                                {backPrintJob.spooler_message && (
                                  <div className="text-slate-600 font-sans">{backPrintJob.spooler_message}</div>
                                )}
                                <div>
                                  Physical Output:{' '}
                                  <strong className={backPrintJob.physical_confirmed ? 'text-emerald-700' : 'text-amber-700'}>
                                    {backPrintJob.physical_confirmed ? 'CONFIRMED BY ADMIN' : 'AWAITING ADMIN CHECK'}
                                  </strong>
                                </div>
                              </div>

                              {backPrintJob.spooler_status === 'FAILED' ? (
                                <button
                                  type="button"
                                  disabled={printDispatchBusy}
                                  onClick={() => void dispatchEpsonSidePrint('BACK', true)}
                                  className="w-full bg-amber-600 hover:bg-amber-700 text-white font-bold py-2 rounded-lg cursor-pointer"
                                >
                                  Retry Pass 2 (Back)
                                </button>
                              ) : !backPrintJob.physical_confirmed ? (
                                <button
                                  type="button"
                                  disabled={printDispatchBusy}
                                  onClick={() => void confirmPhysicalCompletion('BACK')}
                                  className="w-full inline-flex items-center justify-center gap-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-bold py-2 rounded-lg cursor-pointer"
                                >
                                  <CheckCircle2 className="w-4 h-4" />
                                  Confirm Back Physically Printed
                                </button>
                              ) : (
                                <p className="text-emerald-800 font-semibold flex items-center gap-1.5">
                                  <CheckCircle2 className="w-4 h-4" />
                                  Both sides printed &amp; verified on EPSON L8050!
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {!exportBundle && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={!canExport || Boolean(busyText)}
                      onClick={() => void handleGenerateOutputs()}
                      className="inline-flex items-center gap-2 bg-saffron hover:bg-saffron-dark disabled:opacity-50 text-white text-sm font-bold px-6 py-3 rounded-lg cursor-pointer"
                    >
                      {busyText ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                      Generate Final EPSON L8050 &amp; Photo+ Outputs
                    </button>
                  </div>
                )}
              </div>

              {/* EXPORTED OUTPUT CARD */}
              {exportBundle && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
                    <div>
                      <h3 className="text-base font-bold text-emerald-800">
                        Generated / Ready for Download — NOT Printed Yet
                      </h3>
                      <p className="text-xs text-slate-600 font-mono tabular-nums mt-0.5">
                        {exportBundle.cardWidthMm} × {exportBundle.cardHeightMm} mm Landscape · {exportBundle.front.width} × {exportBundle.front.height} px · {exportBundle.dpiMetadataEmbedded} DPI Metadata Embedded · {exportBundle.jpegQualityPercent}% JPEG · Originals Untouched
                      </p>
                    </div>
                    <span className="text-xs text-slate-500">
                      Separate output files created locally · Download JPG/PDF or dispatch to Epson L8050 above
                    </span>
                  </div>

                  {/* Combined Visual */}
                  <div className="bg-slate-100 border border-slate-200 rounded-xl p-4 flex justify-center">
                    <img
                      src={exportBundle.combined.blobUrl}
                      alt="Final PVC Card Output"
                      className="max-w-full max-h-[320px] object-contain bg-white border border-slate-300 shadow-xs"
                    />
                  </div>

                  {/* Output Specs */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                    <div className="border border-slate-200 rounded-lg p-3 space-y-0.5">
                      <p className="text-slate-500">Front Output ({exportBundle.cardWidthMm}×{exportBundle.cardHeightMm} mm)</p>
                      <p className="font-mono font-bold text-royalblue tabular-nums">
                        {exportBundle.front.width} × {exportBundle.front.height} px
                      </p>
                      <p className="font-mono text-slate-600 tabular-nums">{formatBytes(exportBundle.front.sizeBytes)} JPG</p>
                    </div>
                    <div className="border border-slate-200 rounded-lg p-3 space-y-0.5">
                      <p className="text-slate-500">Back Output ({exportBundle.cardWidthMm}×{exportBundle.cardHeightMm} mm)</p>
                      <p className="font-mono font-bold text-royalblue tabular-nums">
                        {exportBundle.back ? `${exportBundle.back.width} × ${exportBundle.back.height} px` : 'Single-Sided'}
                      </p>
                      <p className="font-mono text-slate-600 tabular-nums">
                        {exportBundle.back ? `${formatBytes(exportBundle.back.sizeBytes)} JPG` : '—'}
                      </p>
                    </div>
                    <div className="border border-slate-200 rounded-lg p-3 space-y-0.5">
                      <p className="text-slate-500">Epson Photo+ Card PDFs</p>
                      <p className="font-mono font-bold text-royalblue tabular-nums">
                        Exact {exportBundle.cardWidthMm} × {exportBundle.cardHeightMm} mm
                      </p>
                      <p className="font-mono text-slate-600 tabular-nums">
                        Front {formatBytes(exportBundle.frontCardPdf.sizeBytes)}
                        {exportBundle.backCardPdf ? ` · Back ${formatBytes(exportBundle.backCardPdf.sizeBytes)}` : ''}
                      </p>
                    </div>
                    <div className="border border-slate-200 rounded-lg p-3 space-y-0.5">
                      <p className="text-slate-500">Combined &amp; A4 Sheet</p>
                      <p className="font-mono font-bold text-royalblue tabular-nums">
                        {exportBundle.combined.width} × {exportBundle.combined.height} px
                      </p>
                      <p className="font-mono text-slate-600 tabular-nums">
                        JPG {formatBytes(exportBundle.combined.sizeBytes)} · A4 {formatBytes(exportBundle.pdf.sizeBytes)}
                      </p>
                    </div>
                  </div>

                  {/* Epson Photo+ & General Downloads */}
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => triggerDownload(exportBundle.front.blobUrl, exportBundle.front.filename)}
                      className="inline-flex items-center gap-1.5 bg-royalblue hover:bg-royalblue-dark text-white text-xs sm:text-sm font-bold px-4 py-2.5 rounded-lg cursor-pointer"
                    >
                      <Download className="w-4 h-4" />
                      Download Front JPG ({exportBundle.front.width}×{exportBundle.front.height})
                    </button>

                    {exportBundle.back && (
                      <button
                        type="button"
                        onClick={() => triggerDownload(exportBundle.back!.blobUrl, exportBundle.back!.filename)}
                        className="inline-flex items-center gap-1.5 bg-saffron hover:bg-saffron-dark text-white text-xs sm:text-sm font-bold px-4 py-2.5 rounded-lg cursor-pointer"
                      >
                        <Download className="w-4 h-4" />
                        Download Back JPG ({exportBundle.back.width}×{exportBundle.back.height})
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => triggerDownload(exportBundle.frontCardPdf.blobUrl, exportBundle.frontCardPdf.filename)}
                      className="inline-flex items-center gap-1.5 bg-white border border-royalblue text-royalblue hover:bg-blue-50 text-xs font-semibold px-3.5 py-2.5 rounded-lg cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Front 86×54mm PDF
                    </button>

                    {exportBundle.backCardPdf && (
                      <button
                        type="button"
                        onClick={() => triggerDownload(exportBundle.backCardPdf!.blobUrl, exportBundle.backCardPdf!.filename)}
                        className="inline-flex items-center gap-1.5 bg-white border border-saffron text-saffron hover:bg-orange-50/40 text-xs font-semibold px-3.5 py-2.5 rounded-lg cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Back 86×54mm PDF
                      </button>
                    )}

                    {exportBundle.twoSidedCardPdf && (
                      <button
                        type="button"
                        onClick={() => triggerDownload(exportBundle.twoSidedCardPdf!.blobUrl, exportBundle.twoSidedCardPdf!.filename)}
                        className="inline-flex items-center gap-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold px-3.5 py-2.5 rounded-lg cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        2-Sided 86×54mm PDF (Photo+)
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => triggerDownload(exportBundle.combined.blobUrl, exportBundle.combined.filename)}
                      className="inline-flex items-center gap-1.5 bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-semibold px-3.5 py-2.5 rounded-lg cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Combined JPG
                    </button>

                    <button
                      type="button"
                      onClick={() => triggerDownload(exportBundle.pdf.blobUrl, exportBundle.pdf.filename)}
                      className="inline-flex items-center gap-1.5 bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-semibold px-3.5 py-2.5 rounded-lg cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      A4 Sheet PDF
                    </button>
                  </div>

                  <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                    100% private local processing: original uploaded files are never modified, uploaded, or sent to any external AI service. Downloading or generating these files does NOT mean the card was printed — use the Epson L8050 print actions above and confirm physical output after printing.
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
