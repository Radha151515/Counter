import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  CheckCircle2,
  Columns2,
  Crop,
  Download,
  Eraser,
  Eye,
  Grid3X3,
  Loader2,
  Paintbrush,
  Palette,
  Printer,
  RotateCcw,
  RotateCw,
  ScanFace,
  ShieldCheck,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  detectLocalFileType,
  formatBytes,
  HIGH_QUALITY_JPEG,
  loadHtmlImageFromFile,
  NormalizedCropRect,
  RenderedPreviewSurface,
  renderImageForPreview,
  RotationDegrees,
} from '../lib/aadhaarPvcEngine';
import {
  BACKGROUND_PRESET_HEX,
  BackgroundColorPreset,
  buildFullSafePassportCrop,
  buildPassportCropFromFace,
  calculatePassportSheetLayout,
  compositePhotoWithBackground,
  computeLocalBackgroundAlphaMask,
  DetectedFaceBox,
  detectFaceOnImageElement,
  generatePassportSheetPdfBytes,
  PAPER_SIZE_PRESETS,
  PaperOrientation,
  PaperSizePreset,
  PASSPORT_SIZE_PRESETS,
  PassportSizePreset,
  renderPassportSheetCanvas,
  resolvePassportOutputDpi,
  scaleAlphaMaskToCanvasSize,
} from '../lib/passportPhotoEngine';
import { VisualCropStage } from './VisualCropStage';
import { apiRequest } from '../lib/api';

type StudioStep = 'STEP1_BG' | 'STEP2_CROP' | 'STEP3_SHEET';
type BrushTool = 'NONE' | 'RESTORE_FG' | 'ERASE_BG';

export interface PassportPhotoMakerProps {
  adminToken?: string;
  epsonPrinterName?: string;
  agentOnline?: boolean;
  epsonOnline?: boolean;
  onRefreshDashboard?: () => void;
}

interface PassportExportBundle {
  fullPersonJpg: { blobUrl: string; width: number; height: number; sizeBytes: number; filename: string };
  singleJpg: { blobUrl: string; width: number; height: number; sizeBytes: number; filename: string };
  singlePng: { blobUrl: string; width: number; height: number; sizeBytes: number; filename: string };
  sheetJpg: { blobUrl: string; width: number; height: number; sizeBytes: number; filename: string };
  sheetPdf: { blobUrl: string; sizeBytes: number; filename: string; pdfBytes: Uint8Array };
  dpi: 300 | 600;
  copyCount: number;
  cols: number;
  rows: number;
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('CANVAS_EXPORT_FAILED'))),
      mime,
      quality,
    );
  });
}

function renderRotatedFullCanvas(
  img: HTMLImageElement,
  rotation: RotationDegrees,
  fineAngle: number,
  maxDim?: number,
): HTMLCanvasElement {
  const rotW = rotation === 90 || rotation === 270 ? img.naturalHeight : img.naturalWidth;
  const rotH = rotation === 90 || rotation === 270 ? img.naturalWidth : img.naturalHeight;
  const scale = maxDim && Math.max(rotW, rotH) > maxDim ? maxDim / Math.max(rotW, rotH) : 1;
  const w = Math.max(1, Math.round(rotW * scale));
  const h = Math.max(1, Math.round(rotH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate(((rotation + fineAngle) * Math.PI) / 180);
  if (rotation === 90 || rotation === 270) {
    ctx.drawImage(img, -h / 2, -w / 2, h, w);
  } else {
    ctx.drawImage(img, -w / 2, -h / 2, w, h);
  }
  ctx.restore();
  return canvas;
}

export const PassportPhotoMaker: React.FC<PassportPhotoMakerProps> = ({
  adminToken,
  epsonPrinterName = 'EPSON L8050 Series',
  agentOnline = false,
  epsonOnline = false,
  onRefreshDashboard,
}) => {
  const [dispatchingEpson, setDispatchingEpson] = useState(false);
  // Original full photo state (100% browser-local, exact dimensions preserved)
  const sourceImgRef = useRef<HTMLImageElement | null>(null);
  const detectedFaceRef = useRef<DetectedFaceBox | null>(null);
  const [fileName, setFileName] = useState('');
  const [origDims, setOrigDims] = useState<{ width: number; height: number } | null>(null);
  const [surface, setSurface] = useState<RenderedPreviewSurface | null>(null);
  const [rotation, setRotation] = useState<RotationDegrees>(0);
  const [fineAngle, setFineAngle] = useState<number>(0);

  // STEP 1: Independent Full-Person Background Replacement (NEVER crops or zooms!)
  const [bgRemoved, setBgRemoved] = useState(false);
  const [bgPreset, setBgPreset] = useState<BackgroundColorPreset>('WHITE');
  const [customBgHex, setCustomBgHex] = useState('#FFFFFF');
  const [bgSensitivity, setBgSensitivity] = useState<number>(42);
  const [brushTool, setBrushTool] = useState<BrushTool>('NONE');
  const [brushSize, setBrushSize] = useState<number>(24);
  const [maskVersion, setMaskVersion] = useState<number>(0);
  const [compareBeforeAfter, setCompareBeforeAfter] = useState(false);
  const [compareSplitPercent, setCompareSplitPercent] = useState<number>(50);

  // Full uncropped working canvas & full-canvas editable alpha mask
  const fullWorkCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fullAlphaMaskRef = useRef<Uint8ClampedArray | null>(null);
  const undoMaskStackRef = useRef<Uint8ClampedArray[]>([]);
  const brushCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isPaintingRef = useRef(false);

  // STEP 2: Independent Passport Framing & Crop (Admin-controlled & explicitly approved)
  const [sizePreset, setSizePreset] = useState<PassportSizePreset>('INDIAN_PASSPORT');
  const [customWidthMm, setCustomWidthMm] = useState<number>(35);
  const [customHeightMm, setCustomHeightMm] = useState<number>(45);
  const [crop, setCrop] = useState<NormalizedCropRect>({ x: 0, y: 0, width: 1, height: 1 });
  const [cropApproved, setCropApproved] = useState(false);
  const [framingNote, setFramingNote] = useState('');

  const photoWidthMm =
    sizePreset === 'CUSTOM' ? Math.max(15, Math.min(100, customWidthMm || 35)) : PASSPORT_SIZE_PRESETS[sizePreset].widthMm;
  const photoHeightMm =
    sizePreset === 'CUSTOM' ? Math.max(15, Math.min(120, customHeightMm || 45)) : PASSPORT_SIZE_PRESETS[sizePreset].heightMm;
  const photoAspectRatio = photoWidthMm / photoHeightMm;

  // STEP 3: Print Sheet Settings
  const [paperPreset, setPaperPreset] = useState<PaperSizePreset>('PHOTO_4X6');
  const [orientation, setOrientation] = useState<PaperOrientation>('LANDSCAPE');
  const [prefer600Dpi, setPrefer600Dpi] = useState(false);
  const [drawCutGuides, setDrawCutGuides] = useState(true);

  // Active Step & Three Previews (1: Original, 2: BG Removed Full Person, 3: Passport Crop)
  const [activeStep, setActiveStep] = useState<StudioStep>('STEP1_BG');
  const [fullBgPreviewUrl, setFullBgPreviewUrl] = useState('');
  const [passportCropPreviewUrl, setPassportCropPreviewUrl] = useState('');
  const [sheetPreviewUrl, setSheetPreviewUrl] = useState('');
  const [exportBundle, setExportBundle] = useState<PassportExportBundle | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [busyText, setBusyText] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [statusNote, setStatusNote] = useState('');

  const trackedUrlsRef = useRef<Set<string>>(new Set());

  const trackUrl = (url: string) => {
    if (url) trackedUrlsRef.current.add(url);
    return url;
  };

  const revokeUrl = (url: string | null | undefined) => {
    if (!url) return;
    URL.revokeObjectURL(url);
    trackedUrlsRef.current.delete(url);
  };

  const activeBgHex = bgPreset === 'CUSTOM' ? customBgHex : BACKGROUND_PRESET_HEX[bgPreset].hex;

  const currentRotatedDims = useMemo(() => {
    if (!origDims) return null;
    return rotation === 90 || rotation === 270
      ? { width: origDims.height, height: origDims.width }
      : { width: origDims.width, height: origDims.height };
  }, [origDims, rotation]);

  const requiresTighterPassportCrop = useMemo(() => {
    if (!surface) return false;
    const srcRatio = surface.width / Math.max(1, surface.height);
    return Math.abs(srcRatio - photoAspectRatio) > 0.03 || crop.width < 0.99 || crop.height < 0.99;
  }, [crop.height, crop.width, photoAspectRatio, surface]);

  const layoutPlan = useMemo(
    () =>
      calculatePassportSheetLayout({
        photoWidthMm,
        photoHeightMm,
        paperPreset,
        orientation,
        requestedCopies: 9,
      }),
    [orientation, paperPreset, photoHeightMm, photoWidthMm],
  );

  const dpiInfo = useMemo(() => {
    if (!currentRotatedDims) {
      return { dpi: 300 as const, supports600Dpi: false, sourceEffectiveDpi: 0 };
    }
    return resolvePassportOutputDpi(
      Math.round(crop.width * currentRotatedDims.width),
      Math.round(crop.height * currentRotatedDims.height),
      photoWidthMm,
      photoHeightMm,
      prefer600Dpi,
    );
  }, [crop.height, crop.width, currentRotatedDims, photoHeightMm, photoWidthMm, prefer600Dpi]);

  const clearExports = useCallback(() => {
    setExportBundle((prev) => {
      if (prev) {
        revokeUrl(prev.fullPersonJpg.blobUrl);
        revokeUrl(prev.singleJpg.blobUrl);
        revokeUrl(prev.singlePng.blobUrl);
        revokeUrl(prev.sheetJpg.blobUrl);
        revokeUrl(prev.sheetPdf.blobUrl);
      }
      return null;
    });
  }, []);

  const purgeAllMemory = useCallback(() => {
    sourceImgRef.current = null;
    detectedFaceRef.current = null;
    if (fullWorkCanvasRef.current) {
      fullWorkCanvasRef.current.width = 0;
      fullWorkCanvasRef.current.height = 0;
      fullWorkCanvasRef.current = null;
    }
    fullAlphaMaskRef.current = null;
    undoMaskStackRef.current = [];

    trackedUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    trackedUrlsRef.current.clear();

    setFileName('');
    setOrigDims(null);
    setSurface(null);
    setRotation(0);
    setFineAngle(0);
    setBgRemoved(false);
    setBrushTool('NONE');
    setCompareBeforeAfter(false);
    setCrop({ x: 0, y: 0, width: 1, height: 1 });
    setCropApproved(false);
    setFramingNote('');
    setActiveStep('STEP1_BG');
    setFullBgPreviewUrl('');
    setPassportCropPreviewUrl('');
    setSheetPreviewUrl('');
    setExportBundle(null);
    setErrorMsg('');
    setStatusNote('');
    setBusyText('');
  }, []);

  useEffect(() => {
    return () => {
      sourceImgRef.current = null;
      if (fullWorkCanvasRef.current) {
        fullWorkCanvasRef.current.width = 0;
        fullWorkCanvasRef.current.height = 0;
        fullWorkCanvasRef.current = null;
      }
      fullAlphaMaskRef.current = null;
      undoMaskStackRef.current = [];
      trackedUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
      trackedUrlsRef.current.clear();
    };
  }, []);

  // Build FULL uncropped working canvas matching exact original aspect ratio (NO cropping!)
  const rebuildFullWorkingCanvas = useCallback(async () => {
    const img = sourceImgRef.current;
    if (!img) return null;

    const fullCanvas = renderRotatedFullCanvas(img, rotation, fineAngle, 1080);
    if (fullWorkCanvasRef.current) {
      fullWorkCanvasRef.current.width = 0;
      fullWorkCanvasRef.current.height = 0;
    }
    fullWorkCanvasRef.current = fullCanvas;
    return fullCanvas;
  }, [fineAngle, rotation]);

  // Render BOTH Preview #2 (Full Person BG-Replaced — exact uncropped aspect ratio)
  // AND Preview #3 (Final Passport Size Crop sliced from Preview #2)
  const refreshAllPreviews = useCallback(async () => {
    const fullBase = fullWorkCanvasRef.current;
    if (!fullBase) return;

    // Preview #2: Full uncropped photo with background replaced (if bgRemoved)
    const fullComposited = compositePhotoWithBackground(
      fullBase,
      bgRemoved ? fullAlphaMaskRef.current : null,
      activeBgHex,
    );

    // Sync interactive brush canvas directly onto FULL uncropped photo!
    if (brushCanvasRef.current) {
      brushCanvasRef.current.width = fullComposited.width;
      brushCanvasRef.current.height = fullComposited.height;
      const bCtx = brushCanvasRef.current.getContext('2d');
      if (bCtx) bCtx.drawImage(fullComposited, 0, 0);
    }

    const fullBlob = await canvasToBlob(fullComposited, 'image/jpeg', 0.95);
    const fullUrl = trackUrl(URL.createObjectURL(fullBlob));
    setFullBgPreviewUrl((prev) => {
      if (prev) revokeUrl(prev);
      return fullUrl;
    });

    // Preview #3: Passport Size Crop preview sliced strictly from fullComposited using Step 2 crop rect
    const sx = Math.max(0, Math.round(crop.x * fullComposited.width));
    const sy = Math.max(0, Math.round(crop.y * fullComposited.height));
    const sw = Math.max(1, Math.min(fullComposited.width - sx, Math.round(crop.width * fullComposited.width)));
    const sh = Math.max(1, Math.min(fullComposited.height - sy, Math.round(crop.height * fullComposited.height)));

    const prevH = 540;
    const prevW = Math.max(120, Math.round(prevH * photoAspectRatio));
    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = prevW;
    cropCanvas.height = prevH;
    const cCtx = cropCanvas.getContext('2d');
    if (cCtx) {
      cCtx.fillStyle = bgRemoved ? activeBgHex : '#FFFFFF';
      cCtx.fillRect(0, 0, prevW, prevH);
      cCtx.imageSmoothingEnabled = true;
      cCtx.imageSmoothingQuality = 'high';
      const scale = Math.min(prevW / sw, prevH / sh);
      const dw = Math.round(sw * scale);
      const dh = Math.round(sh * scale);
      cCtx.drawImage(
        fullComposited,
        sx,
        sy,
        sw,
        sh,
        Math.round((prevW - dw) / 2),
        Math.round((prevH - dh) / 2),
        dw,
        dh,
      );
      const cropBlob = await canvasToBlob(cropCanvas, 'image/jpeg', 0.95);
      const cropUrl = trackUrl(URL.createObjectURL(cropBlob));
      setPassportCropPreviewUrl((prev) => {
        if (prev) revokeUrl(prev);
        return cropUrl;
      });
    }

    cropCanvas.width = 0;
    cropCanvas.height = 0;
    fullComposited.width = 0;
    fullComposited.height = 0;
  }, [activeBgHex, bgRemoved, crop, photoAspectRatio]);

  // Recompute full-person alpha mask ONLY when original photo/rotation or BG sensitivity changes (NEVER on crop changes!)
  const recomputeFullPersonMask = useCallback(
    (baseCanvas: HTMLCanvasElement, sensitivityValue: number) => {
      const ctx = baseCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      const imgData = ctx.getImageData(0, 0, baseCanvas.width, baseCanvas.height);
      fullAlphaMaskRef.current = computeLocalBackgroundAlphaMask(imgData.data, baseCanvas.width, baseCanvas.height, {
        sensitivity: sensitivityValue,
        featherEdges: true,
        faceBox: rotation === 0 && Math.abs(fineAngle) < 0.5 ? detectedFaceRef.current : null,
      });
      undoMaskStackRef.current = [];
    },
    [fineAngle, rotation],
  );

  // Rebuild full working canvas when surface (upload/rotation/tilt) changes
  useEffect(() => {
    let cancelled = false;
    if (!surface) return;
    rebuildFullWorkingCanvas()
      .then((base) => {
        if (cancelled || !base) return;
        if (bgRemoved) {
          recomputeFullPersonMask(base, bgSensitivity);
        }
        return refreshAllPreviews();
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
    // Intentionally scoped to surface/rotation/tilt changes — crop edits NEVER re-run segmentation!
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surface]);

  // Refresh previews whenever BG color, brush strokes, Step 2 crop, or view changes (instant, zero re-segmentation)
  useEffect(() => {
    if (!fullWorkCanvasRef.current) return;
    void refreshAllPreviews();
  }, [activeBgHex, bgRemoved, crop, maskVersion, activeStep, photoAspectRatio, refreshAllPreviews]);

  // Recompute mask when sensitivity slider is explicitly adjusted while BG removal is active
  const handleSensitivityChange = (nextVal: number) => {
    clearExports();
    setBgSensitivity(nextVal);
    if (bgRemoved && fullWorkCanvasRef.current) {
      recomputeFullPersonMask(fullWorkCanvasRef.current, nextVal);
      setMaskVersion((v) => v + 1);
    }
  };

  const handlePhotoUpload = async (file: File | null) => {
    if (!file) return;
    setErrorMsg('');
    setStatusNote('');
    clearExports();
    try {
      const kind = await detectLocalFileType(file);
      if (kind === 'pdf') {
        setErrorMsg('Please upload a JPG, JPEG, or PNG portrait photo (not PDF).');
        return;
      }
      if (file.size > 20 * 1024 * 1024) {
        setErrorMsg('Image exceeds 20 MB browser processing limit.');
        return;
      }

      purgeAllMemory();
      setBusyText('Loading full original photo locally (preserving exact dimensions)...');
      const loaded = await loadHtmlImageFromFile(file);
      trackUrl(loaded.objectUrl);
      sourceImgRef.current = loaded.image;
      setFileName(file.name);
      setOrigDims({ width: loaded.image.naturalWidth, height: loaded.image.naturalHeight });

      // Detect face strictly to protect head/hair/torso during full-person segmentation (NOT to auto-crop!)
      const face = await detectFaceOnImageElement(loaded.image);
      detectedFaceRef.current = face;

      const surf = await renderImageForPreview(loaded.image, 0, 0);
      trackUrl(surf.blobUrl);
      setSurface(surf);
      setRotation(0);
      setFineAngle(0);

      // Step 2 starts with a SAFE full-frame crop (maximum full person visible, zero auto-zoom!)
      const safeCrop = buildFullSafePassportCrop(surf.width, surf.height, photoWidthMm, photoHeightMm);
      setCrop(safeCrop);
      setCropApproved(false);
      setFramingNote('Full-frame default loaded. Background removal will NOT crop or zoom the person.');

      // Open Step 1 (Background Replacement on FULL original photo)
      setActiveStep('STEP1_BG');
      setStatusNote(
        `Original photo loaded (${loaded.image.naturalWidth} × ${loaded.image.naturalHeight} px). Step 1: Change background while preserving the complete person — Step 2: Adjust passport crop separately.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load photo');
    } finally {
      setBusyText('');
    }
  };

  const handleRotate = async (delta: 90 | -90) => {
    if (!sourceImgRef.current) return;
    clearExports();
    const next = ((((rotation + delta) % 360) + 360) % 360) as RotationDegrees;
    setRotation(next);
    const surf = await renderImageForPreview(sourceImgRef.current, next, fineAngle);
    trackUrl(surf.blobUrl);
    setSurface((prev) => {
      if (prev) revokeUrl(prev.blobUrl);
      return surf;
    });
    setCrop(buildFullSafePassportCrop(surf.width, surf.height, photoWidthMm, photoHeightMm));
    setCropApproved(false);
  };

  const handleFineAngleChange = async (nextAngle: number) => {
    if (!sourceImgRef.current) return;
    clearExports();
    setFineAngle(nextAngle);
    const surf = await renderImageForPreview(sourceImgRef.current, rotation, nextAngle);
    trackUrl(surf.blobUrl);
    setSurface((prev) => {
      if (prev) revokeUrl(prev.blobUrl);
      return surf;
    });
  };

  // STEP 1: Background-Only Replacement (exact full canvas preserved, zero auto-crop!)
  const handleRemoveBackgroundClick = (presetOverride?: BackgroundColorPreset) => {
    if (!fullWorkCanvasRef.current) return;
    clearExports();
    if (presetOverride) setBgPreset(presetOverride);
    setBgRemoved(true);
    recomputeFullPersonMask(fullWorkCanvasRef.current, bgSensitivity);
    setMaskVersion((v) => v + 1);
    setStatusNote(
      `Background replaced on full original canvas (${currentRotatedDims?.width ?? 0} × ${currentRotatedDims?.height ?? 0} px) — full head, hair, shoulders, arms & clothing preserved. Use Restore Person / Remove BG brush for any fine touch-ups.`,
    );
  };

  const handleRestoreOriginalBg = () => {
    clearExports();
    setBgRemoved(false);
    setBrushTool('NONE');
    setCompareBeforeAfter(false);
    setStatusNote('Original background restored. Full original photo preserved.');
  };

  // Interactive Restore Person / Remove Background Brush on FULL uncropped photo!
  const paintAtPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (brushTool === 'NONE' || !bgRemoved || !fullAlphaMaskRef.current || !brushCanvasRef.current) return;
    const canvas = brushCanvasRef.current;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const px = Math.round(((e.clientX - rect.left) / rect.width) * canvas.width);
    const py = Math.round(((e.clientY - rect.top) / rect.height) * canvas.height);
    const radius = Math.max(4, Math.round((brushSize / rect.width) * canvas.width));
    const rSq = radius * radius;
    const mask = fullAlphaMaskRef.current;
    const targetAlpha = brushTool === 'ERASE_BG' ? 0 : 255;

    const minX = Math.max(0, px - radius);
    const maxX = Math.min(canvas.width - 1, px + radius);
    const minY = Math.max(0, py - radius);
    const maxY = Math.min(canvas.height - 1, py + radius);

    // Soft-edged circular brush for clean hair/shoulder touch-ups
    const innerRSq = (radius * 0.72) ** 2;
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const dx = x - px;
        const dy = y - py;
        const d2 = dx * dx + dy * dy;
        if (d2 <= rSq) {
          const idx = y * canvas.width + x;
          if (d2 <= innerRSq) {
            mask[idx] = targetAlpha;
          } else {
            const t = (Math.sqrt(d2) - radius * 0.72) / Math.max(1, radius * 0.28);
            const blend = Math.max(0, Math.min(1, 1 - t));
            mask[idx] = Math.round(mask[idx] * (1 - blend) + targetAlpha * blend);
          }
        }
      }
    }
    setMaskVersion((v) => v + 1);
  };

  const handleBrushPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (brushTool === 'NONE' || !bgRemoved || !fullAlphaMaskRef.current) return;
    e.preventDefault();
    clearExports();
    undoMaskStackRef.current = [...undoMaskStackRef.current.slice(-11), fullAlphaMaskRef.current.slice()];
    isPaintingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    paintAtPointer(e);
  };

  const handleBrushPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isPaintingRef.current) return;
    e.preventDefault();
    paintAtPointer(e);
  };

  const handleBrushPointerUp = () => {
    isPaintingRef.current = false;
  };

  const handleUndoBrush = () => {
    const prev = undoMaskStackRef.current.pop();
    if (!prev) return;
    clearExports();
    fullAlphaMaskRef.current = prev;
    setMaskVersion((v) => v + 1);
  };

  // STEP 2: Explicit Passport Framing Helpers (Zoom, Move, Head Position, Top & Side Margins, Reset)
  const clampPassportCrop = useCallback(
    (next: NormalizedCropRect): NormalizedCropRect => {
      if (!surface) return next;
      const surfaceRatio = surface.width / Math.max(1, surface.height);
      const maxFit = buildFullSafePassportCrop(surface.width, surface.height, photoWidthMm, photoHeightMm);
      const minW = Math.min(maxFit.width, 0.2);

      let w = Math.max(minW, Math.min(maxFit.width, next.width));
      let h = (w * surfaceRatio) / photoAspectRatio;
      if (h > 1) {
        h = 1;
        w = (h * photoAspectRatio) / surfaceRatio;
      }
      if (w > 1) {
        w = 1;
        h = (w * surfaceRatio) / photoAspectRatio;
      }
      const x = Math.max(0, Math.min(1 - w, next.x));
      const y = Math.max(0, Math.min(1 - h, next.y));
      return { x, y, width: w, height: h };
    },
    [photoAspectRatio, photoHeightMm, photoWidthMm, surface],
  );

  const maxSafeCrop = useMemo(() => {
    if (!surface) return { x: 0, y: 0, width: 1, height: 1 };
    return buildFullSafePassportCrop(surface.width, surface.height, photoWidthMm, photoHeightMm);
  }, [photoHeightMm, photoWidthMm, surface]);

  const currentZoomPercent = useMemo(() => {
    if (crop.width <= 0) return 100;
    return Math.max(100, Math.min(280, Math.round((maxSafeCrop.width / crop.width) * 100)));
  }, [crop.width, maxSafeCrop.width]);

  const setZoomPercent = (zoomPct: number) => {
    clearExports();
    setCropApproved(false);
    const clampedZoom = Math.max(100, Math.min(260, zoomPct));
    const nextW = maxSafeCrop.width / (clampedZoom / 100);
    const surfaceRatio = (surface?.width || 1) / Math.max(1, surface?.height || 1);
    const nextH = (nextW * surfaceRatio) / photoAspectRatio;
    const cx = crop.x + crop.width / 2;
    const cy = crop.y + crop.height / 2;
    setCrop(
      clampPassportCrop({
        x: cx - nextW / 2,
        y: cy - nextH / 2,
        width: nextW,
        height: nextH,
      }),
    );
  };

  const nudgeCrop = (dx: number, dy: number) => {
    clearExports();
    setCropApproved(false);
    setCrop(
      clampPassportCrop({
        ...crop,
        x: crop.x + dx,
        y: crop.y + dy,
      }),
    );
  };

  const handleTopMarginChange = (topPct: number) => {
    clearExports();
    setCropApproved(false);
    const maxY = Math.max(0, 1 - crop.height);
    const nextY = Math.max(0, Math.min(maxY, topPct / 100));
    setCrop(clampPassportCrop({ ...crop, y: nextY }));
  };

  const handleSideMarginChange = (sideMarginPct: number) => {
    clearExports();
    setCropApproved(false);
    const marginFrac = Math.max(0, Math.min(0.32, sideMarginPct / 100));
    const desiredW = Math.min(maxSafeCrop.width, Math.max(0.24, 1 - marginFrac * 2));
    const surfaceRatio = (surface?.width || 1) / Math.max(1, surface?.height || 1);
    const desiredH = (desiredW * surfaceRatio) / photoAspectRatio;
    const cx = crop.x + crop.width / 2;
    setCrop(
      clampPassportCrop({
        x: cx - desiredW / 2,
        y: crop.y,
        width: desiredW,
        height: desiredH,
      }),
    );
  };

  const handleResetFraming = () => {
    if (!surface) return;
    clearExports();
    setCrop(buildFullSafePassportCrop(surface.width, surface.height, photoWidthMm, photoHeightMm));
    setCropApproved(false);
    setFramingNote('Framing reset to maximum full-person view (zero zoom).');
  };

  const handleSuggestHeadFraming = async () => {
    if (!sourceImgRef.current || !surface) return;
    clearExports();
    setBusyText('Suggesting generous head & shoulder framing...');
    try {
      const face = detectedFaceRef.current || (await detectFaceOnImageElement(sourceImgRef.current));
      detectedFaceRef.current = face;
      const suggested = buildPassportCropFromFace(face, surface.width, surface.height, photoWidthMm, photoHeightMm);
      setCrop(suggested);
      setCropApproved(false);
      setFramingNote('Suggested head & shoulder framing applied — inspect Preview #3 and adjust handles before approving.');
    } finally {
      setBusyText('');
    }
  };

  const handleSizePresetChange = (nextPreset: PassportSizePreset) => {
    clearExports();
    setSizePreset(nextPreset);
    setCropApproved(false);
    const nextW = nextPreset === 'CUSTOM' ? customWidthMm : PASSPORT_SIZE_PRESETS[nextPreset].widthMm;
    const nextH = nextPreset === 'CUSTOM' ? customHeightMm : PASSPORT_SIZE_PRESETS[nextPreset].heightMm;
    if (surface) {
      setCrop(buildFullSafePassportCrop(surface.width, surface.height, nextW, nextH));
    }
    if (nextPreset === 'ID_PHOTO' && paperPreset === 'PHOTO_4X6') {
      setOrientation('PORTRAIT');
    }
  };

  // Build EXACT full-resolution background-replaced canvas (EXACT origW x origH, ZERO cropping!)
  const buildFullResBgReplacedCanvas = (): HTMLCanvasElement => {
    const img = sourceImgRef.current;
    if (!img) throw new Error('NO_SOURCE_IMAGE');
    const fullOrigCanvas = renderRotatedFullCanvas(img, rotation, fineAngle);
    if (!bgRemoved || !fullAlphaMaskRef.current || !fullWorkCanvasRef.current) {
      return fullOrigCanvas;
    }

    const scaledMask = scaleAlphaMaskToCanvasSize(
      fullAlphaMaskRef.current,
      fullWorkCanvasRef.current.width,
      fullWorkCanvasRef.current.height,
      fullOrigCanvas.width,
      fullOrigCanvas.height,
    );
    const composited = compositePhotoWithBackground(fullOrigCanvas, scaledMask, activeBgHex);
    fullOrigCanvas.width = 0;
    fullOrigCanvas.height = 0;
    return composited;
  };

  // Direct Step 1 Export: Download Full-Person Background-Replaced JPG (exact original dimensions, ZERO crop!)
  const handleDownloadFullPersonJpg = async () => {
    if (!sourceImgRef.current) return;
    setBusyText('Exporting full-resolution background-replaced JPG (full person preserved)...');
    setErrorMsg('');
    try {
      const fullCanvas = buildFullResBgReplacedCanvas();
      const w = fullCanvas.width;
      const h = fullCanvas.height;
      const blob = await canvasToBlob(fullCanvas, 'image/jpeg', HIGH_QUALITY_JPEG);
      fullCanvas.width = 0;
      fullCanvas.height = 0;
      const url = URL.createObjectURL(blob);
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const a = document.createElement('a');
      a.href = url;
      a.download = `full-person-bg-replaced-${w}x${h}-${stamp}.jpg`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      setStatusNote(
        `Downloaded Full-Person JPG at exact original canvas size (${w} × ${h} px · 97% JPEG · Complete person preserved).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to export full-person JPG');
    } finally {
      setBusyText('');
    }
  };

  // High-resolution Step 1 (Full Person) + Step 2 (Approved Passport Crop) + Step 3 (9-Copy Print Sheet) Export
  const handleGenerateSheet = async (approveNow = false) => {
    if (!sourceImgRef.current || !surface) {
      setErrorMsg('Please upload a photo first.');
      return;
    }

    if (requiresTighterPassportCrop && !cropApproved && !approveNow) {
      setActiveStep('STEP2_CROP');
      setErrorMsg(
        'Please review Step 2 (Passport Framing & Crop) and click "Approve Passport Crop & Generate Sheet" so no shoulders, arms, or head are cut unintentionally.',
      );
      return;
    }

    if (approveNow) setCropApproved(true);

    setBusyText('Generating full-person JPG, approved passport photo & print sheet locally...');
    setErrorMsg('');
    clearExports();

    try {
      const dpi = dpiInfo.dpi;
      const singlePxW = Math.round((photoWidthMm / 25.4) * dpi);
      const singlePxH = Math.round((photoHeightMm / 25.4) * dpi);

      // 1. FIRST perform Step 1 background replacement at EXACT FULL ORIGINAL RESOLUTION (zero cropping!)
      const fullResBgCanvas = buildFullResBgReplacedCanvas();
      const fullW = fullResBgCanvas.width;
      const fullH = fullResBgCanvas.height;

      // 2. THEN apply Step 2's Admin-approved passport crop coordinates onto the full background-replaced canvas
      const sx = Math.max(0, Math.round(crop.x * fullW));
      const sy = Math.max(0, Math.round(crop.y * fullH));
      const sw = Math.max(1, Math.min(fullW - sx, Math.round(crop.width * fullW)));
      const sh = Math.max(1, Math.min(fullH - sy, Math.round(crop.height * fullH)));

      const finalSingleCanvas = document.createElement('canvas');
      finalSingleCanvas.width = singlePxW;
      finalSingleCanvas.height = singlePxH;
      const sCtx = finalSingleCanvas.getContext('2d');
      if (!sCtx) {
        fullResBgCanvas.width = 0;
        fullResBgCanvas.height = 0;
        throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
      }
      sCtx.fillStyle = bgRemoved ? activeBgHex : '#FFFFFF';
      sCtx.fillRect(0, 0, singlePxW, singlePxH);
      sCtx.imageSmoothingEnabled = true;
      sCtx.imageSmoothingQuality = 'high';

      const fitScale = Math.min(singlePxW / sw, singlePxH / sh);
      const dw = Math.round(sw * fitScale);
      const dh = Math.round(sh * fitScale);
      sCtx.drawImage(
        fullResBgCanvas,
        sx,
        sy,
        sw,
        sh,
        Math.round((singlePxW - dw) / 2),
        Math.round((singlePxH - dh) / 2),
        dw,
        dh,
      );

      // 3. Build exact-mm print sheet canvas
      const sheetCanvas = renderPassportSheetCanvas(finalSingleCanvas, layoutPlan, dpi, drawCutGuides);

      const [fullPersonJpgBlob, singleJpgBlob, singlePngBlob, sheetJpgBlob] = await Promise.all([
        canvasToBlob(fullResBgCanvas, 'image/jpeg', HIGH_QUALITY_JPEG),
        canvasToBlob(finalSingleCanvas, 'image/jpeg', HIGH_QUALITY_JPEG),
        canvasToBlob(finalSingleCanvas, 'image/png'),
        canvasToBlob(sheetCanvas, 'image/jpeg', HIGH_QUALITY_JPEG),
      ]);

      const sheetW = sheetCanvas.width;
      const sheetH = sheetCanvas.height;
      fullResBgCanvas.width = 0;
      fullResBgCanvas.height = 0;
      finalSingleCanvas.width = 0;
      finalSingleCanvas.height = 0;
      sheetCanvas.width = 0;
      sheetCanvas.height = 0;

      // 4. Build exact physical-scale Print-Ready PDF via pdf-lib
      const sheetJpgBytes = new Uint8Array(await sheetJpgBlob.arrayBuffer());
      const pdfBytes = await generatePassportSheetPdfBytes(
        sheetJpgBytes,
        layoutPlan.paperWidthMm,
        layoutPlan.paperHeightMm,
      );
      const pdfBlob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });

      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const fullPersonJpgUrl = trackUrl(URL.createObjectURL(fullPersonJpgBlob));
      const singleJpgUrl = trackUrl(URL.createObjectURL(singleJpgBlob));
      const singlePngUrl = trackUrl(URL.createObjectURL(singlePngBlob));
      const sheetJpgUrl = trackUrl(URL.createObjectURL(sheetJpgBlob));
      const sheetPdfUrl = trackUrl(URL.createObjectURL(pdfBlob));

      setSheetPreviewUrl(sheetJpgUrl);
      setExportBundle({
        fullPersonJpg: {
          blobUrl: fullPersonJpgUrl,
          width: fullW,
          height: fullH,
          sizeBytes: fullPersonJpgBlob.size,
          filename: `full-person-bg-replaced-${fullW}x${fullH}-${stamp}.jpg`,
        },
        singleJpg: {
          blobUrl: singleJpgUrl,
          width: singlePxW,
          height: singlePxH,
          sizeBytes: singleJpgBlob.size,
          filename: `passport-single-${photoWidthMm}x${photoHeightMm}mm-${stamp}.jpg`,
        },
        singlePng: {
          blobUrl: singlePngUrl,
          width: singlePxW,
          height: singlePxH,
          sizeBytes: singlePngBlob.size,
          filename: `passport-single-${photoWidthMm}x${photoHeightMm}mm-${stamp}.png`,
        },
        sheetJpg: {
          blobUrl: sheetJpgUrl,
          width: sheetW,
          height: sheetH,
          sizeBytes: sheetJpgBlob.size,
          filename: `passport-sheet-${layoutPlan.copyCount}copies-${stamp}.jpg`,
        },
        sheetPdf: {
          blobUrl: sheetPdfUrl,
          sizeBytes: pdfBlob.size,
          filename: `passport-sheet-${layoutPlan.copyCount}copies-print-ready-${stamp}.pdf`,
          pdfBytes,
        },
        dpi,
        copyCount: layoutPlan.copyCount,
        cols: layoutPlan.cols,
        rows: layoutPlan.rows,
      });

      setActiveStep('STEP3_SHEET');
      setStatusNote(
        `Ready! Full-Person JPG (${fullW}×${fullH} px) + ${layoutPlan.copyCount} exact-size passport copies (${layoutPlan.cols}×${layoutPlan.rows}) at ${dpi} DPI.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to generate passport sheet');
    } finally {
      setBusyText('');
    }
  };

  const handleDispatchEpsonPassportSheet = async () => {
    if (!adminToken || !exportBundle) return;
    setErrorMsg('');
    setDispatchingEpson(true);
    try {
      const form = new FormData();
      form.append(
        'sheet_pdf',
        new Blob([new Uint8Array(exportBundle.sheetPdf.pdfBytes)], { type: 'application/pdf' }),
        exportBundle.sheetPdf.filename,
      );
      form.append('printer_name', epsonPrinterName);
      form.append('paper_size', paperPreset === 'PHOTO_4X6' ? '4x6 in (100x150mm)' : PAPER_SIZE_PRESETS[paperPreset].label);
      form.append('orientation', orientation);
      form.append('copies', '1');
      form.append('payment_mode', 'UNPAID');
      form.append('title', `Passport ${exportBundle.copyCount}-Copy Sheet (${PAPER_SIZE_PRESETS[paperPreset].label})`);

      const res = await apiRequest<{ message: string }>(
        '/api/admin/passport-print/dispatch',
        { method: 'POST', body: form },
        { adminToken },
      );
      setStatusNote(res.message);
      onRefreshDashboard?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to dispatch passport sheet to Epson L8050');
    } finally {
      setDispatchingEpson(false);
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

  const currentTopMarginPct = Math.round(crop.y * 100);
  const currentSideMarginPct = Math.round(((1 - crop.width) / 2) * 100);

  return (
    <section className="space-y-6">
      {/* Print-only clean sheet container */}
      {sheetPreviewUrl && (
        <div className="hidden print:flex print:items-center print:justify-center print:fixed print:inset-0 print:bg-white print:z-50">
          <img
            src={sheetPreviewUrl}
            alt="Printable Passport Photo Sheet"
            className="max-w-full max-h-full object-contain"
          />
        </div>
      )}

      {/* Header */}
      <div className="print:hidden bg-white border border-slate-200 rounded-xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-semibold text-saffron">
            Admin-Only Local Photo Studio · Full-Person Background Replacement · 100% Browser-Side
          </p>
          <h2 className="text-lg sm:text-xl font-extrabold text-royalblue tracking-tight">
            Passport Photo Maker &amp; 9-Copy Print Studio / पासपोर्ट फ़ोटो मेकर
          </h2>
          <p className="text-xs sm:text-sm text-slate-600">
            Step 1: पूरा व्यक्ति सुरक्षित रखते हुए केवल बैकग्राउंड बदलें (बिना क्रॉप किए) · Step 2: पासपोर्ट फ़्रेम स्वयं एडजस्ट कर अप्रूव करें और 300/600 DPI शीट डाउनलोड करें।
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label className="inline-flex items-center gap-2 bg-royalblue hover:bg-royalblue-dark text-white text-xs sm:text-sm font-semibold px-4 py-2.5 rounded-lg cursor-pointer whitespace-nowrap">
            <Upload className="w-4 h-4" />
            <span>Upload Photo</span>
            <input
              type="file"
              accept=".jpg,.jpeg,.png"
              className="hidden"
              onChange={(e) => {
                void handlePhotoUpload(e.target.files?.[0] || null);
                e.target.value = '';
              }}
            />
          </label>

          <label className="inline-flex items-center gap-1.5 bg-white border border-royalblue text-royalblue hover:bg-blue-50 text-xs sm:text-sm font-semibold px-3.5 py-2.5 rounded-lg cursor-pointer whitespace-nowrap">
            <Camera className="w-4 h-4" />
            <span>Camera</span>
            <input
              type="file"
              accept="image/*"
              capture="user"
              className="hidden"
              onChange={(e) => {
                void handlePhotoUpload(e.target.files?.[0] || null);
                e.target.value = '';
              }}
            />
          </label>

          <button
            type="button"
            disabled={!surface}
            onClick={purgeAllMemory}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-red-700 bg-white border border-slate-300 hover:bg-red-50 disabled:opacity-50 rounded-lg whitespace-nowrap cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
            Reset
          </button>
        </div>
      </div>

      {/* Privacy & Spec Bar */}
      <div className="print:hidden bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
          <span>
            100% Browser-Local · Background replacement preserves full head, hair, shoulders, arms &amp; original canvas · Zero auto-cropping.
          </span>
        </div>
        <span className="font-mono tabular-nums text-slate-500">
          {currentRotatedDims ? `${currentRotatedDims.width}×${currentRotatedDims.height} px` : 'No photo'} · {photoWidthMm}×{photoHeightMm} mm · {dpiInfo.dpi} DPI
        </span>
      </div>

      {errorMsg && (
        <div role="alert" className="print:hidden bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-lg text-sm font-medium">
          {errorMsg}
        </div>
      )}

      {statusNote && !errorMsg && (
        <div role="status" className="print:hidden bg-blue-50/70 border border-blue-200 text-royalblue px-4 py-3 rounded-lg text-sm font-medium">
          {statusNote}
        </div>
      )}

      {/* EMPTY UPLOAD DROPZONE */}
      {!surface && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            void handlePhotoUpload(e.dataTransfer.files?.[0] || null);
          }}
          className={`print:hidden bg-white border-2 border-dashed rounded-xl p-10 text-center space-y-4 transition-colors ${
            dragOver ? 'border-saffron bg-orange-50/30' : 'border-slate-300 hover:border-royalblue'
          }`}
        >
          <ScanFace className="w-10 h-10 text-royalblue mx-auto" />
          <div className="space-y-1">
            <p className="text-base font-bold text-royalblue">
              Drag &amp; Drop Customer Photo Here or Click Upload Photo
            </p>
            <p className="text-xs text-slate-500">
              JPG, JPEG, PNG समर्थित · बैकग्राउंड बदलते समय पूरा व्यक्ति और मूल साइज़ सुरक्षित रहेगा · पासपोर्ट क्रॉप अलग से कंट्रोल करें।
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-3">
            <label className="inline-flex items-center gap-2 bg-royalblue hover:bg-royalblue-dark text-white text-sm font-semibold px-5 py-2.5 rounded-lg cursor-pointer">
              <Upload className="w-4 h-4" />
              Upload Photo
              <input
                type="file"
                accept=".jpg,.jpeg,.png"
                className="hidden"
                onChange={(e) => {
                  void handlePhotoUpload(e.target.files?.[0] || null);
                  e.target.value = '';
                }}
              />
            </label>
            <label className="inline-flex items-center gap-2 bg-saffron hover:bg-saffron-dark text-white text-sm font-semibold px-5 py-2.5 rounded-lg cursor-pointer">
              <Camera className="w-4 h-4" />
              Take Mobile Camera Photo
              <input
                type="file"
                accept="image/*"
                capture="user"
                className="hidden"
                onChange={(e) => {
                  void handlePhotoUpload(e.target.files?.[0] || null);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>
      )}

      {/* ACTIVE STUDIO WORKSPACE */}
      {surface && (
        <div className="print:hidden space-y-6">
          {/* Independent Workflow Step Bar */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-lg text-xs font-semibold">
              <button
                type="button"
                onClick={() => setActiveStep('STEP1_BG')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md whitespace-nowrap cursor-pointer ${
                  activeStep === 'STEP1_BG' ? 'bg-royalblue text-white shadow-xs' : 'text-slate-700 hover:text-royalblue'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                Step 1: Background Only (Full Person)
              </button>

              <button
                type="button"
                onClick={() => setActiveStep('STEP2_CROP')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md whitespace-nowrap cursor-pointer ${
                  activeStep === 'STEP2_CROP' ? 'bg-saffron text-white shadow-xs' : 'text-slate-700 hover:text-saffron'
                }`}
              >
                <Crop className="w-3.5 h-3.5" />
                Step 2: Passport Crop &amp; Framing
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!exportBundle) void handleGenerateSheet();
                  else setActiveStep('STEP3_SHEET');
                }}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md whitespace-nowrap cursor-pointer ${
                  activeStep === 'STEP3_SHEET' ? 'bg-white text-royalblue shadow-xs' : 'text-slate-700 hover:text-royalblue'
                }`}
              >
                <Grid3X3 className="w-3.5 h-3.5" />
                Step 3: Print Sheet &amp; Downloads
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={Boolean(busyText)}
                onClick={() => void handleDownloadFullPersonJpg()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-royalblue bg-white border border-royalblue/40 hover:bg-blue-50 rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Download Full-Person JPG
              </button>

              <button
                type="button"
                disabled={Boolean(busyText)}
                onClick={() => void handleGenerateSheet()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-bold text-white bg-saffron hover:bg-saffron-dark disabled:opacity-50 rounded-lg cursor-pointer whitespace-nowrap"
              >
                {busyText ? <Loader2 className="w-4 h-4 animate-spin" /> : <Grid3X3 className="w-4 h-4" />}
                Generate {layoutPlan.copyCount}-Copy Sheet
              </button>
            </div>
          </div>

          {/* THREE REQUIRED SIDE-BY-SIDE PREVIEWS (ZERO CSS CLIPPING — object-contain ONLY) */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
              <div>
                <h3 className="text-sm font-bold text-royalblue">
                  Live 3-Stage Verification Preview (Original → Full Person BG Replaced → Final Passport Crop)
                </h3>
                <p className="text-xs text-slate-500">
                  Compare all three stages anytime. Stage 2 always keeps exact original canvas dimensions with full head, hair, shoulders &amp; arms intact.
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                Original: {currentRotatedDims?.width ?? 0} × {currentRotatedDims?.height ?? 0} px
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Preview 1: Original Photo */}
              <div className="border border-slate-200 rounded-lg p-3 bg-slate-50/70 flex flex-col gap-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-slate-800">1. Original Photo</span>
                  <span className="font-mono text-[11px] text-slate-500">Full Canvas</span>
                </div>
                <div className="h-56 bg-white border border-slate-200 rounded flex items-center justify-center p-2">
                  <img
                    src={surface.blobUrl}
                    alt="1. Original uncropped photo"
                    referrerPolicy="no-referrer"
                    className="max-w-full max-h-full w-auto h-auto object-contain"
                  />
                </div>
                <p className="text-[11px] text-slate-500">
                  Unmodified source framing · {currentRotatedDims?.width ?? 0} × {currentRotatedDims?.height ?? 0} px
                </p>
              </div>

              {/* Preview 2: Background Removed – Full Person Preserved */}
              <div className="border border-royalblue/30 rounded-lg p-3 bg-blue-50/20 flex flex-col gap-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-royalblue">2. Background Removed – Full Person</span>
                  <span className="font-mono text-[11px] text-royalblue">
                    {bgRemoved ? activeBgHex : 'Original BG'}
                  </span>
                </div>
                <div className="h-56 bg-white border border-slate-200 rounded flex items-center justify-center p-2">
                  {fullBgPreviewUrl ? (
                    <img
                      src={fullBgPreviewUrl}
                      alt="2. Background removed with full person preserved"
                      referrerPolicy="no-referrer"
                      className="max-w-full max-h-full w-auto h-auto object-contain"
                    />
                  ) : (
                    <Loader2 className="w-5 h-5 animate-spin text-royalblue" />
                  )}
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-slate-600">
                    Exact {currentRotatedDims?.width ?? 0} × {currentRotatedDims?.height ?? 0} px · Zero crop
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleDownloadFullPersonJpg()}
                    className="font-semibold text-royalblue hover:underline cursor-pointer"
                  >
                    Download JPG
                  </button>
                </div>
              </div>

              {/* Preview 3: Final Passport Size Crop */}
              <div className="border border-saffron/40 rounded-lg p-3 bg-orange-50/20 flex flex-col gap-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-saffron">3. Final Passport Size Crop</span>
                  <span className="font-mono text-[11px] text-slate-600">
                    {photoWidthMm}×{photoHeightMm} mm
                  </span>
                </div>
                <div className="h-56 bg-white border border-slate-200 rounded flex items-center justify-center p-2">
                  {passportCropPreviewUrl ? (
                    <img
                      src={passportCropPreviewUrl}
                      alt="3. Final passport size crop preview"
                      referrerPolicy="no-referrer"
                      className="max-w-full max-h-full w-auto h-auto object-contain border border-slate-200"
                    />
                  ) : (
                    <Loader2 className="w-5 h-5 animate-spin text-saffron" />
                  )}
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className={cropApproved ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-medium'}>
                    {cropApproved ? 'Crop Approved by Admin' : 'Review & Approve in Step 2'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveStep('STEP2_CROP')}
                    className="font-semibold text-saffron hover:underline cursor-pointer"
                  >
                    Adjust Framing
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left 8 Columns: Active Step Workspace */}
            <div className="lg:col-span-8 space-y-5">
              {/* STEP 1: BACKGROUND-ONLY REPLACEMENT ON FULL ORIGINAL CANVAS */}
              {activeStep === 'STEP1_BG' && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                    <div>
                      <h3 className="text-sm sm:text-base font-bold text-royalblue">
                        Step 1: Background Replacement — Full Original Photo Preserved
                      </h3>
                      <p className="text-xs text-slate-500">
                        File: <span className="font-mono">{fileName}</span> · Canvas: {currentRotatedDims?.width ?? 0} × {currentRotatedDims?.height ?? 0} px · Zero cropping or zooming.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <button
                        type="button"
                        onClick={() => handleRemoveBackgroundClick()}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md font-semibold bg-royalblue hover:bg-royalblue-dark text-white cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        {bgRemoved ? 'Re-Run Full-Person Mask' : 'Remove Background'}
                      </button>

                      {bgRemoved && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setCompareBeforeAfter(false);
                              setBrushTool(brushTool === 'RESTORE_FG' ? 'NONE' : 'RESTORE_FG');
                            }}
                            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md font-semibold border cursor-pointer ${
                              brushTool === 'RESTORE_FG'
                                ? 'bg-royalblue text-white border-royalblue'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                            }`}
                          >
                            <Paintbrush className="w-3.5 h-3.5" />
                            Restore Brush
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setCompareBeforeAfter(false);
                              setBrushTool(brushTool === 'ERASE_BG' ? 'NONE' : 'ERASE_BG');
                            }}
                            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md font-semibold border cursor-pointer ${
                              brushTool === 'ERASE_BG'
                                ? 'bg-saffron text-white border-saffron'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                            }`}
                          >
                            <Eraser className="w-3.5 h-3.5" />
                            Remove BG Brush
                          </button>

                          <button
                            type="button"
                            onClick={handleUndoBrush}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md font-medium border border-slate-300 hover:bg-slate-50 cursor-pointer"
                          >
                            <Undo2 className="w-3.5 h-3.5" />
                            Undo
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setBrushTool('NONE');
                              setCompareBeforeAfter((v) => !v);
                            }}
                            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md font-semibold border cursor-pointer ${
                              compareBeforeAfter
                                ? 'bg-emerald-700 text-white border-emerald-700'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                            }`}
                          >
                            <Columns2 className="w-3.5 h-3.5" />
                            Before / After
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {bgRemoved && (
                    <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs">
                      <label className="inline-flex items-center gap-2 font-medium text-slate-700">
                        <span>Background Sensitivity:</span>
                        <input
                          type="range"
                          min={15}
                          max={80}
                          value={bgSensitivity}
                          onChange={(e) => handleSensitivityChange(Number(e.target.value))}
                          className="w-28 accent-royalblue"
                        />
                        <span className="font-mono tabular-nums">{bgSensitivity}</span>
                      </label>

                      {brushTool !== 'NONE' && (
                        <label className="inline-flex items-center gap-2 font-medium text-slate-700">
                          <span>Brush Size:</span>
                          <input
                            type="range"
                            min={8}
                            max={60}
                            value={brushSize}
                            onChange={(e) => setBrushSize(Number(e.target.value))}
                            className="w-24 accent-saffron"
                          />
                          <span className="font-mono tabular-nums">{brushSize}px</span>
                        </label>
                      )}

                      {compareBeforeAfter && (
                        <label className="inline-flex items-center gap-2 font-medium text-slate-700">
                          <span>Compare Split:</span>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={compareSplitPercent}
                            onChange={(e) => setCompareSplitPercent(Number(e.target.value))}
                            className="w-28 accent-emerald-700"
                          />
                          <span className="font-mono tabular-nums">{compareSplitPercent}%</span>
                        </label>
                      )}

                      <button
                        type="button"
                        onClick={handleRestoreOriginalBg}
                        className="text-slate-700 hover:text-red-700 font-semibold cursor-pointer"
                      >
                        Original Background Restore
                      </button>
                    </div>
                  )}

                  {/* Full-Canvas Interactive Stage (No object-cover, No clipping!) */}
                  <div className="bg-slate-100 border border-slate-200 rounded-xl p-5 flex flex-col items-center justify-center gap-3">
                    {bgRemoved && brushTool !== 'NONE' ? (
                      <canvas
                        ref={brushCanvasRef}
                        onPointerDown={handleBrushPointerDown}
                        onPointerMove={handleBrushPointerMove}
                        onPointerUp={handleBrushPointerUp}
                        onPointerCancel={handleBrushPointerUp}
                        className="max-w-full max-h-[540px] w-auto h-auto border border-slate-300 bg-white shadow-xs rounded touch-none cursor-crosshair"
                      />
                    ) : bgRemoved && compareBeforeAfter && fullBgPreviewUrl ? (
                      <div className="relative inline-block max-w-full select-none">
                        {/* Base layer: Background Removed Full Person */}
                        <img
                          src={fullBgPreviewUrl}
                          alt="After background replacement — full person"
                          referrerPolicy="no-referrer"
                          className="block max-w-full max-h-[540px] w-auto h-auto rounded border border-slate-300 bg-white"
                        />
                        {/* Clipped overlay: Original Photo (Before) */}
                        <img
                          src={surface.blobUrl}
                          alt="Before — original photo"
                          referrerPolicy="no-referrer"
                          style={{ clipPath: `inset(0 ${100 - compareSplitPercent}% 0 0)` }}
                          className="absolute inset-0 w-full h-full object-contain rounded pointer-events-none"
                        />
                        <div
                          style={{ left: `${compareSplitPercent}%` }}
                          className="absolute inset-y-0 w-0.5 bg-saffron pointer-events-none"
                        />
                        <span className="absolute top-2 left-2 bg-slate-900/75 text-white text-[11px] font-semibold px-2 py-0.5 rounded pointer-events-none">
                          Before (Original)
                        </span>
                        <span className="absolute top-2 right-2 bg-royalblue/85 text-white text-[11px] font-semibold px-2 py-0.5 rounded pointer-events-none">
                          After (Full Person)
                        </span>
                      </div>
                    ) : fullBgPreviewUrl ? (
                      <img
                        src={fullBgPreviewUrl}
                        alt="Full person photo preview"
                        referrerPolicy="no-referrer"
                        className="max-w-full max-h-[540px] w-auto h-auto object-contain border border-slate-300 bg-white shadow-xs rounded"
                      />
                    ) : (
                      <Loader2 className="w-6 h-6 animate-spin text-royalblue" />
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3 w-full text-xs text-slate-600 pt-1">
                      <span>
                        {brushTool === 'RESTORE_FG'
                          ? 'Restore Brush active: Paint over any hair strand, shoulder, sleeve, or clothing edge to restore 100% original pixels.'
                          : brushTool === 'ERASE_BG'
                            ? 'Remove Background Brush active: Paint over any leftover wall/background area to replace it cleanly.'
                            : 'Full original person & dimensions preserved. Ready for Step 2 Passport Framing whenever you choose.'}
                      </span>

                      <button
                        type="button"
                        onClick={() => setActiveStep('STEP2_CROP')}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-saffron hover:bg-saffron-dark rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        <Crop className="w-3.5 h-3.5" />
                        Proceed to Step 2: Passport Crop
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* STEP 2: INDEPENDENT PASSPORT FRAMING & CROP (ADMIN CONTROLLED + APPROVAL) */}
              {activeStep === 'STEP2_CROP' && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                    <div>
                      <h3 className="text-sm sm:text-base font-bold text-royalblue">
                        Step 2: Passport Photo Framing &amp; Crop ({photoWidthMm} × {photoHeightMm} mm)
                      </h3>
                      <p className="text-xs text-slate-500">
                        {framingNote || 'Adjust crop handles, zoom, head position, and top/side margins independently without affecting your Step 1 background mask.'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => void handleRotate(-90)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        -90°
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRotate(90)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                        +90°
                      </button>
                      <label className="inline-flex items-center gap-1.5 ml-1">
                        <span>Tilt:</span>
                        <input
                          type="range"
                          min={-10}
                          max={10}
                          step={0.5}
                          value={fineAngle}
                          onChange={(e) => void handleFineAngleChange(Number(e.target.value))}
                          className="w-20 accent-royalblue"
                        />
                        <span className="font-mono tabular-nums w-9">{fineAngle.toFixed(1)}°</span>
                      </label>
                    </div>
                  </div>

                  {/* Tighter Framing Transparency Notice */}
                  {requiresTighterPassportCrop && (
                    <div className="bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5 text-xs text-amber-950 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <span>
                        The selected passport aspect ratio (<strong>{photoWidthMm} × {photoHeightMm} mm</strong>) frames tighter than the full original photo. Drag the frame or adjust Zoom/Margins below so shoulders, arms, and head sit exactly where you want, then click <strong>Approve Passport Crop</strong>.
                      </span>
                    </div>
                  )}

                  {/* Interactive Visual Crop Stage rendered over Step 1 Background-Replaced Full Person */}
                  <VisualCropStage
                    imageUrl={fullBgPreviewUrl || surface.blobUrl}
                    surfaceWidth={surface.width}
                    surfaceHeight={surface.height}
                    crop={crop}
                    onChange={(next) => {
                      clearExports();
                      setCropApproved(false);
                      setCrop(next);
                    }}
                    lockPvcRatio={true}
                    targetAspectRatio={photoAspectRatio}
                    sideLabel={`${photoWidthMm}×${photoHeightMm} mm`}
                    accentColor="royalblue"
                  />

                  {/* Precision Framing Controls: Zoom, Move, Head Position, Top & Side Margins, Reset */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs">
                    {/* Zoom In / Out */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-700">Zoom In / Out</span>
                        <span className="font-mono tabular-nums text-royalblue font-bold">{currentZoomPercent}%</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setZoomPercent(currentZoomPercent - 10)}
                          className="p-1.5 bg-white border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
                          title="Zoom Out"
                        >
                          <ZoomOut className="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="range"
                          min={100}
                          max={240}
                          step={2}
                          value={currentZoomPercent}
                          onChange={(e) => setZoomPercent(Number(e.target.value))}
                          className="flex-1 accent-royalblue"
                        />
                        <button
                          type="button"
                          onClick={() => setZoomPercent(currentZoomPercent + 10)}
                          className="p-1.5 bg-white border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
                          title="Zoom In"
                        >
                          <ZoomIn className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Move Photo Nudges */}
                    <div className="space-y-1.5">
                      <span className="font-semibold text-slate-700 block">Move Photo / Fine Position</span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => nudgeCrop(-0.02, 0)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" /> Left
                        </button>
                        <button
                          type="button"
                          onClick={() => nudgeCrop(0.02, 0)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
                        >
                          Right <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => nudgeCrop(0, -0.02)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
                        >
                          <ArrowUp className="w-3.5 h-3.5" /> Up
                        </button>
                        <button
                          type="button"
                          onClick={() => nudgeCrop(0, 0.02)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
                        >
                          <ArrowDown className="w-3.5 h-3.5" /> Down
                        </button>
                      </div>
                    </div>

                    {/* Top Margin / Head Position */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-700">Top Margin / Head Position</span>
                        <span className="font-mono tabular-nums text-slate-600">{currentTopMarginPct}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(1, Math.round((1 - crop.height) * 100))}
                        value={currentTopMarginPct}
                        disabled={crop.height >= 0.995}
                        onChange={(e) => handleTopMarginChange(Number(e.target.value))}
                        className="w-full accent-saffron disabled:opacity-40"
                      />
                    </div>

                    {/* Side Margins */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-700">Side Margins</span>
                        <span className="font-mono tabular-nums text-slate-600">{currentSideMarginPct}%</span>
                      </div>
                      <input
                        type="range"
                        min={Math.round(((1 - maxSafeCrop.width) / 2) * 100)}
                        max={30}
                        value={currentSideMarginPct}
                        onChange={(e) => handleSideMarginChange(Number(e.target.value))}
                        className="w-full accent-royalblue"
                      />
                    </div>
                  </div>

                  {/* Step 2 Action & Explicit Approval Footer */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleResetFraming}
                        className="px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
                      >
                        Reset Framing
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyText)}
                        onClick={() => void handleSuggestHeadFraming()}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-royalblue bg-white border border-royalblue/40 hover:bg-blue-50 rounded-lg cursor-pointer"
                      >
                        <ScanFace className="w-3.5 h-3.5" />
                        Suggest Head Center
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={Boolean(busyText)}
                      onClick={() => void handleGenerateSheet(true)}
                      className="inline-flex items-center gap-2 px-5 py-2.5 text-xs sm:text-sm font-bold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-lg cursor-pointer"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      Approve Passport Crop &amp; Generate Sheet
                    </button>
                  </div>
                </div>
              )}

              {/* STEP 3: PRINT SHEET PREVIEW & DOWNLOADS */}
              {activeStep === 'STEP3_SHEET' && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                    <div>
                      <h3 className="text-base font-bold text-royalblue">
                        Step 3: Print Sheet &amp; Verified Downloads ({layoutPlan.copyCount} Copies · {layoutPlan.cols} × {layoutPlan.rows} Grid)
                      </h3>
                      <p className="text-xs text-slate-600 mt-0.5">{layoutPlan.fitExplanation}</p>
                    </div>
                  </div>

                  {exportBundle ? (
                    <>
                      <div className="bg-slate-100 border border-slate-200 rounded-xl p-4 flex justify-center">
                        <img
                          src={exportBundle.sheetJpg.blobUrl}
                          alt="Generated Passport Print Sheet"
                          className="max-w-full max-h-[420px] object-contain bg-white border border-slate-300 shadow-xs"
                        />
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                        <div className="border border-slate-200 rounded-lg p-3">
                          <p className="text-slate-500">Full Person JPG</p>
                          <p className="font-mono font-bold text-royalblue tabular-nums">
                            {exportBundle.fullPersonJpg.width} × {exportBundle.fullPersonJpg.height} px
                          </p>
                          <p className="font-mono text-slate-500 tabular-nums">
                            {formatBytes(exportBundle.fullPersonJpg.sizeBytes)} · Uncropped
                          </p>
                        </div>
                        <div className="border border-slate-200 rounded-lg p-3">
                          <p className="text-slate-500">Approved Passport</p>
                          <p className="font-mono font-bold text-royalblue tabular-nums">
                            {exportBundle.singleJpg.width} × {exportBundle.singleJpg.height} px
                          </p>
                          <p className="font-mono text-slate-500 tabular-nums">
                            {photoWidthMm} × {photoHeightMm} mm
                          </p>
                        </div>
                        <div className="border border-slate-200 rounded-lg p-3">
                          <p className="text-slate-500">Print Sheet</p>
                          <p className="font-mono font-bold text-royalblue tabular-nums">
                            {exportBundle.sheetJpg.width} × {exportBundle.sheetJpg.height} px
                          </p>
                          <p className="font-mono text-slate-500 tabular-nums">
                            {exportBundle.dpi} DPI · {formatBytes(exportBundle.sheetJpg.sizeBytes)}
                          </p>
                        </div>
                        <div className="border border-slate-200 rounded-lg p-3">
                          <p className="text-slate-500">Copies &amp; Paper</p>
                          <p className="font-mono font-bold text-royalblue tabular-nums">
                            {exportBundle.copyCount} ({exportBundle.cols}×{exportBundle.rows})
                          </p>
                          <p className="text-slate-500 truncate">
                            {PAPER_SIZE_PRESETS[paperPreset].label.split(' ')[0]} · {orientation}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => triggerDownload(exportBundle.fullPersonJpg.blobUrl, exportBundle.fullPersonJpg.filename)}
                          className="inline-flex items-center gap-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-bold px-4 py-2.5 rounded-lg cursor-pointer"
                        >
                          <Download className="w-4 h-4" />
                          Download Full-Person JPG (Uncropped)
                        </button>

                        <button
                          type="button"
                          onClick={() => triggerDownload(exportBundle.sheetJpg.blobUrl, exportBundle.sheetJpg.filename)}
                          className="inline-flex items-center gap-2 bg-royalblue hover:bg-royalblue-dark text-white text-xs sm:text-sm font-bold px-4 py-2.5 rounded-lg cursor-pointer"
                        >
                          <Download className="w-4 h-4" />
                          Download {exportBundle.copyCount}-Copy Sheet JPG
                        </button>

                        <button
                          type="button"
                          onClick={() => triggerDownload(exportBundle.sheetPdf.blobUrl, exportBundle.sheetPdf.filename)}
                          className="inline-flex items-center gap-2 bg-saffron hover:bg-saffron-dark text-white text-xs sm:text-sm font-bold px-4 py-2.5 rounded-lg cursor-pointer"
                        >
                          <Download className="w-4 h-4" />
                          Download Print-Ready PDF
                        </button>

                        {adminToken && (
                          <button
                            type="button"
                            disabled={dispatchingEpson}
                            onClick={() => void handleDispatchEpsonPassportSheet()}
                            className="inline-flex items-center gap-2 bg-royalblue hover:bg-royalblue-dark disabled:opacity-60 text-white text-xs sm:text-sm font-bold px-4 py-2.5 rounded-lg cursor-pointer"
                            title={
                              agentOnline && epsonOnline
                                ? `Send directly to ${epsonPrinterName}`
                                : `Queue for ${epsonPrinterName} (Agent ${agentOnline ? 'Online' : 'Offline'})`
                            }
                          >
                            {dispatchingEpson ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />}
                            Print on {epsonPrinterName} (Local Agent)
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => window.print()}
                          className="inline-flex items-center gap-1.5 bg-white border border-slate-300 text-slate-800 hover:bg-slate-50 text-xs font-semibold px-3.5 py-2.5 rounded-lg cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          Browser Print
                        </button>

                        <button
                          type="button"
                          onClick={() => triggerDownload(exportBundle.singleJpg.blobUrl, exportBundle.singleJpg.filename)}
                          className="inline-flex items-center gap-1.5 bg-white border border-slate-300 text-slate-800 hover:bg-slate-50 text-xs font-semibold px-3.5 py-2.5 rounded-lg cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Single Passport JPG
                        </button>

                        <button
                          type="button"
                          onClick={() => triggerDownload(exportBundle.singlePng.blobUrl, exportBundle.singlePng.filename)}
                          className="inline-flex items-center gap-1.5 bg-white border border-slate-300 text-slate-800 hover:bg-slate-50 text-xs font-semibold px-3.5 py-2.5 rounded-lg cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Single Passport PNG
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="text-center py-10 space-y-3">
                      <p className="text-sm text-slate-600">
                        Approve your Step 2 passport framing to build the Full-Person JPG, Single Passport JPG/PNG, and Print Sheet.
                      </p>
                      <button
                        type="button"
                        onClick={() => setActiveStep('STEP2_CROP')}
                        className="inline-flex items-center gap-2 bg-saffron hover:bg-saffron-dark text-white text-sm font-bold px-5 py-2.5 rounded-lg cursor-pointer"
                      >
                        <Eye className="w-4 h-4" />
                        Review &amp; Approve Step 2 Framing
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Right 4 Columns: Step 1 Background Color, Step 2 Size Preset, Step 3 Print Sheet Controls */}
            <div className="lg:col-span-4 space-y-4">
              {/* Step 1: Change Background Controls */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
                <h3 className="text-sm font-bold text-royalblue border-b border-slate-200 pb-2 flex items-center gap-1.5">
                  <Palette className="w-4 h-4 text-saffron" />
                  1. Background Replacement (Full Person)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Replaces ONLY background pixels on the full original canvas. Never crops or alters the person.
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {(['WHITE', 'LIGHT_BLUE', 'LIGHT_GREY'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => {
                        clearExports();
                        setBgPreset(k);
                        if (!bgRemoved) handleRemoveBackgroundClick(k);
                      }}
                      className={`flex items-center gap-2 p-2 rounded-lg border text-left cursor-pointer ${
                        bgRemoved && bgPreset === k
                          ? 'border-royalblue bg-blue-50/50 font-bold text-royalblue'
                          : 'border-slate-200 hover:border-slate-300 text-slate-700'
                      }`}
                    >
                      <span
                        className="w-4 h-4 rounded-xs border border-slate-300 shrink-0"
                        style={{ backgroundColor: BACKGROUND_PRESET_HEX[k].hex }}
                      />
                      <span>{BACKGROUND_PRESET_HEX[k].label}</span>
                    </button>
                  ))}

                  <label
                    className={`flex items-center gap-2 p-2 rounded-lg border cursor-pointer ${
                      bgRemoved && bgPreset === 'CUSTOM'
                        ? 'border-royalblue bg-blue-50/50 font-bold text-royalblue'
                        : 'border-slate-200 hover:border-slate-300 text-slate-700'
                    }`}
                  >
                    <input
                      type="color"
                      value={customBgHex}
                      onChange={(e) => {
                        clearExports();
                        setCustomBgHex(e.target.value);
                        setBgPreset('CUSTOM');
                        if (!bgRemoved) handleRemoveBackgroundClick('CUSTOM');
                      }}
                      className="w-5 h-5 border-0 p-0 bg-transparent cursor-pointer"
                    />
                    <span>Custom Colour</span>
                  </label>
                </div>

                <button
                  type="button"
                  disabled={!bgRemoved}
                  onClick={handleRestoreOriginalBg}
                  className="w-full py-2 text-xs font-semibold text-slate-700 bg-slate-50 hover:bg-slate-100 disabled:opacity-45 border border-slate-200 rounded-lg cursor-pointer"
                >
                  Original Background Restore
                </button>
              </div>

              {/* Step 2: Photo Size Settings */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
                <h3 className="text-sm font-bold text-royalblue border-b border-slate-200 pb-2">
                  2. Passport Size Format (Step 2 Crop)
                </h3>
                <div className="space-y-2">
                  {(['INDIAN_PASSPORT', 'ID_PHOTO', 'CUSTOM'] as PassportSizePreset[]).map((p) => (
                    <label
                      key={p}
                      className={`flex items-center justify-between p-2.5 rounded-lg border cursor-pointer ${
                        sizePreset === p ? 'border-royalblue bg-blue-50/40 font-semibold text-royalblue' : 'border-slate-200 text-slate-700'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        <input
                          type="radio"
                          name="passport-size"
                          checked={sizePreset === p}
                          onChange={() => handleSizePresetChange(p)}
                        />
                        {p === 'CUSTOM' ? 'Custom Width × Height (mm)' : PASSPORT_SIZE_PRESETS[p].label}
                      </span>
                    </label>
                  ))}
                </div>

                {sizePreset === 'CUSTOM' && (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">Width (mm)</label>
                      <input
                        type="number"
                        min={15}
                        max={100}
                        value={customWidthMm}
                        onChange={(e) => {
                          clearExports();
                          setCropApproved(false);
                          setCustomWidthMm(Number(e.target.value));
                        }}
                        className="w-full border border-slate-300 rounded px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">Height (mm)</label>
                      <input
                        type="number"
                        min={15}
                        max={120}
                        value={customHeightMm}
                        onChange={(e) => {
                          clearExports();
                          setCropApproved(false);
                          setCustomHeightMm(Number(e.target.value));
                        }}
                        className="w-full border border-slate-300 rounded px-2.5 py-1.5 font-mono"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Step 3: Print Sheet Paper & DPI Controls */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
                <h3 className="text-sm font-bold text-royalblue border-b border-slate-200 pb-2">
                  3. Print Sheet &amp; Resolution
                </h3>

                <div className="space-y-2.5">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Paper Size</label>
                    <select
                      value={paperPreset}
                      onChange={(e) => {
                        clearExports();
                        setPaperPreset(e.target.value as PaperSizePreset);
                      }}
                      className="w-full border border-slate-300 rounded-lg px-2.5 py-2 bg-white font-medium"
                    >
                      {(Object.keys(PAPER_SIZE_PRESETS) as PaperSizePreset[]).map((k) => (
                        <option key={k} value={k}>
                          {PAPER_SIZE_PRESETS[k].label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Orientation</label>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(['LANDSCAPE', 'PORTRAIT'] as PaperOrientation[]).map((ori) => (
                        <button
                          key={ori}
                          type="button"
                          onClick={() => {
                            clearExports();
                            setOrientation(ori);
                          }}
                          className={`py-1.5 rounded-md border font-semibold cursor-pointer ${
                            orientation === ori
                              ? 'bg-royalblue text-white border-royalblue'
                              : 'bg-white text-slate-700 border-slate-300'
                          }`}
                        >
                          {ori === 'LANDSCAPE' ? 'Landscape' : 'Portrait'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div
                    className={`p-3 rounded-lg border text-[11px] leading-relaxed ${
                      layoutPlan.fitsNine
                        ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                        : 'bg-amber-50 border-amber-200 text-amber-950'
                    }`}
                  >
                    <p className="font-bold">
                      Sheet Layout: {layoutPlan.copyCount} exact copies ({layoutPlan.cols} × {layoutPlan.rows})
                    </p>
                    <p className="mt-0.5">{layoutPlan.fitExplanation}</p>
                    {!layoutPlan.fitsNine && paperPreset === 'PHOTO_4X6' && (
                      <button
                        type="button"
                        onClick={() => {
                          clearExports();
                          setPaperPreset('PHOTO_5X7');
                          setOrientation('PORTRAIT');
                        }}
                        className="mt-1.5 text-royalblue font-bold underline cursor-pointer"
                      >
                        Switch to 5×7 inch Portrait for 9 exact copies (3×3)
                      </button>
                    )}
                  </div>

                  <label className="flex items-start gap-2 pt-1 cursor-pointer text-slate-700">
                    <input
                      type="checkbox"
                      checked={prefer600Dpi && dpiInfo.supports600Dpi}
                      disabled={!dpiInfo.supports600Dpi}
                      onChange={(e) => {
                        clearExports();
                        setPrefer600Dpi(e.target.checked);
                      }}
                      className="mt-0.5"
                    />
                    <span>
                      Export at 600 DPI{' '}
                      <span className="text-slate-500 font-mono">
                        ({dpiInfo.supports600Dpi
                          ? `Supported — source ~${dpiInfo.sourceEffectiveDpi} DPI`
                          : `300 DPI active — source ~${dpiInfo.sourceEffectiveDpi} DPI`})
                      </span>
                    </span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer text-slate-700">
                    <input
                      type="checkbox"
                      checked={drawCutGuides}
                      onChange={(e) => {
                        clearExports();
                        setDrawCutGuides(e.target.checked);
                      }}
                    />
                    <span>Include subtle photo cutting border</span>
                  </label>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
