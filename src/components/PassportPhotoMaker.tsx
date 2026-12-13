import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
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
  buildPassportCropFromFace,
  calculatePassportSheetLayout,
  compositePhotoWithBackground,
  computeLocalBackgroundAlphaMask,
  detectFaceOnImageElement,
  generatePassportSheetPdfBytes,
  PAPER_SIZE_PRESETS,
  PaperOrientation,
  PaperSizePreset,
  PASSPORT_SIZE_PRESETS,
  PassportSizePreset,
  renderPassportSheetCanvas,
  resolvePassportOutputDpi,
} from '../lib/passportPhotoEngine';
import { VisualCropStage } from './VisualCropStage';

type StudioView = 'CROP' | 'SINGLE_PREVIEW' | 'SHEET_PREVIEW';
type BrushTool = 'NONE' | 'ERASE_BG' | 'RESTORE_FG';

interface PassportExportBundle {
  singleJpg: { blobUrl: string; width: number; height: number; sizeBytes: number; filename: string };
  singlePng: { blobUrl: string; width: number; height: number; sizeBytes: number; filename: string };
  sheetJpg: { blobUrl: string; width: number; height: number; sizeBytes: number; filename: string };
  sheetPdf: { blobUrl: string; sizeBytes: number; filename: string };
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

export const PassportPhotoMaker: React.FC = () => {
  // Photo source & transform state (100% browser-local)
  const sourceImgRef = useRef<HTMLImageElement | null>(null);
  const [fileName, setFileName] = useState('');
  const [surface, setSurface] = useState<RenderedPreviewSurface | null>(null);
  const [rotation, setRotation] = useState<RotationDegrees>(0);
  const [fineAngle, setFineAngle] = useState<number>(0);
  const [crop, setCrop] = useState<NormalizedCropRect>({ x: 0.15, y: 0.08, width: 0.7, height: 0.84 });
  const [faceDetectNote, setFaceDetectNote] = useState('');

  // Photo physical size presets
  const [sizePreset, setSizePreset] = useState<PassportSizePreset>('INDIAN_PASSPORT');
  const [customWidthMm, setCustomWidthMm] = useState<number>(35);
  const [customHeightMm, setCustomHeightMm] = useState<number>(45);

  const photoWidthMm = sizePreset === 'CUSTOM' ? Math.max(15, Math.min(100, customWidthMm || 35)) : PASSPORT_SIZE_PRESETS[sizePreset].widthMm;
  const photoHeightMm = sizePreset === 'CUSTOM' ? Math.max(15, Math.min(120, customHeightMm || 45)) : PASSPORT_SIZE_PRESETS[sizePreset].heightMm;
  const photoAspectRatio = photoWidthMm / photoHeightMm;

  // Background removal & manual edge refinement state
  const [bgRemoved, setBgRemoved] = useState(false);
  const [bgPreset, setBgPreset] = useState<BackgroundColorPreset>('WHITE');
  const [customBgHex, setCustomBgHex] = useState('#FFFFFF');
  const [bgSensitivity, setBgSensitivity] = useState<number>(44);
  const [brushTool, setBrushTool] = useState<BrushTool>('NONE');
  const [brushSize, setBrushSize] = useState<number>(22);
  const [maskVersion, setMaskVersion] = useState<number>(0);

  // Working cropped photo canvas & editable alpha mask (kept at clean preview resolution ~ 700px tall)
  const croppedBaseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const alphaMaskRef = useRef<Uint8ClampedArray | null>(null);
  const undoMaskStackRef = useRef<Uint8ClampedArray[]>([]);
  const brushCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isPaintingRef = useRef(false);

  // Paper & print sheet settings
  const [paperPreset, setPaperPreset] = useState<PaperSizePreset>('PHOTO_4X6');
  const [orientation, setOrientation] = useState<PaperOrientation>('LANDSCAPE');
  const [prefer600Dpi, setPrefer600Dpi] = useState(false);
  const [drawCutGuides, setDrawCutGuides] = useState(true);

  // Views & generated assets
  const [activeView, setActiveView] = useState<StudioView>('CROP');
  const [singlePreviewUrl, setSinglePreviewUrl] = useState('');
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

  // Live physical layout calculation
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

  // Source DPI capability check
  const dpiInfo = useMemo(() => {
    const img = sourceImgRef.current;
    if (!img) {
      return { dpi: 300 as const, supports600Dpi: false, sourceEffectiveDpi: 0 };
    }
    const rotW = rotation === 90 || rotation === 270 ? img.naturalHeight : img.naturalWidth;
    const rotH = rotation === 90 || rotation === 270 ? img.naturalWidth : img.naturalHeight;
    return resolvePassportOutputDpi(
      Math.round(crop.width * rotW),
      Math.round(crop.height * rotH),
      photoWidthMm,
      photoHeightMm,
      prefer600Dpi,
    );
  }, [crop.height, crop.width, photoHeightMm, photoWidthMm, prefer600Dpi, rotation, surface]);

  const clearExports = useCallback(() => {
    setExportBundle((prev) => {
      if (prev) {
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
    if (croppedBaseCanvasRef.current) {
      croppedBaseCanvasRef.current.width = 0;
      croppedBaseCanvasRef.current.height = 0;
      croppedBaseCanvasRef.current = null;
    }
    alphaMaskRef.current = null;
    undoMaskStackRef.current = [];

    trackedUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    trackedUrlsRef.current.clear();

    setFileName('');
    setSurface(null);
    setRotation(0);
    setFineAngle(0);
    setBgRemoved(false);
    setBrushTool('NONE');
    setActiveView('CROP');
    setSinglePreviewUrl('');
    setSheetPreviewUrl('');
    setExportBundle(null);
    setFaceDetectNote('');
    setErrorMsg('');
    setStatusNote('');
    setBusyText('');
  }, []);

  // Automatic memory purge on unmount / Admin exit
  useEffect(() => {
    return () => {
      sourceImgRef.current = null;
      if (croppedBaseCanvasRef.current) {
        croppedBaseCanvasRef.current.width = 0;
        croppedBaseCanvasRef.current.height = 0;
        croppedBaseCanvasRef.current = null;
      }
      alphaMaskRef.current = null;
      undoMaskStackRef.current = [];
      trackedUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
      trackedUrlsRef.current.clear();
    };
  }, []);

  // Build cropped working canvas from current surface + crop coordinates
  const rebuildCroppedBaseCanvas = useCallback(async () => {
    if (!surface) return null;
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('SURFACE_DECODE_FAILED'));
      el.src = surface.blobUrl;
    });

    const sx = Math.max(0, Math.round(crop.x * img.naturalWidth));
    const sy = Math.max(0, Math.round(crop.y * img.naturalHeight));
    const sw = Math.max(1, Math.min(img.naturalWidth - sx, Math.round(crop.width * img.naturalWidth)));
    const sh = Math.max(1, Math.min(img.naturalHeight - sy, Math.round(crop.height * img.naturalHeight)));

    // Work at exact output-proportional crisp canvas (e.g. ~826 x 1063 for 35x45 @ 600 DPI cap, or 520px wide for fast live brush)
    const workH = 720;
    const workW = Math.max(120, Math.round(workH * photoAspectRatio));

    const canvas = document.createElement('canvas');
    canvas.width = workW;
    canvas.height = workH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, workW, workH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // Strict aspect-preserving draw (crop is locked to photoAspectRatio so zero stretching!)
    const scale = Math.min(workW / sw, workH / sh);
    const dw = Math.round(sw * scale);
    const dh = Math.round(sh * scale);
    ctx.drawImage(img, sx, sy, sw, sh, Math.round((workW - dw) / 2), Math.round((workH - dh) / 2), dw, dh);

    if (croppedBaseCanvasRef.current) {
      croppedBaseCanvasRef.current.width = 0;
      croppedBaseCanvasRef.current.height = 0;
    }
    croppedBaseCanvasRef.current = canvas;
    return canvas;
  }, [crop, photoAspectRatio, surface]);

  // Refresh live single photo preview (composited with background if removed)
  const refreshLiveCompositePreview = useCallback(async () => {
    const base = croppedBaseCanvasRef.current;
    if (!base) return;

    const composited = compositePhotoWithBackground(base, bgRemoved ? alphaMaskRef.current : null, activeBgHex);
    // Also paint directly onto interactive brush canvas when visible
    if (brushCanvasRef.current) {
      brushCanvasRef.current.width = composited.width;
      brushCanvasRef.current.height = composited.height;
      const bCtx = brushCanvasRef.current.getContext('2d');
      if (bCtx) bCtx.drawImage(composited, 0, 0);
    }

    const blob = await canvasToBlob(composited, 'image/jpeg', 0.94);
    composited.width = 0;
    composited.height = 0;
    const url = trackUrl(URL.createObjectURL(blob));
    setSinglePreviewUrl((prev) => {
      if (prev) revokeUrl(prev);
      return url;
    });
  }, [activeBgHex, bgRemoved]);

  // Whenever surface or crop changes, rebuild working canvas and recompute mask if BG removal is active
  useEffect(() => {
    let cancelled = false;
    if (!surface) return;
    rebuildCroppedBaseCanvas()
      .then((base) => {
        if (cancelled || !base) return;
        if (bgRemoved) {
          const ctx = base.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            const imgData = ctx.getImageData(0, 0, base.width, base.height);
            alphaMaskRef.current = computeLocalBackgroundAlphaMask(imgData.data, base.width, base.height, {
              sensitivity: bgSensitivity,
              featherEdges: true,
            });
            undoMaskStackRef.current = [];
          }
        }
        return refreshLiveCompositePreview();
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [bgRemoved, bgSensitivity, rebuildCroppedBaseCanvas, refreshLiveCompositePreview, surface]);

  // Refresh composite when background color or brush edits change
  useEffect(() => {
    if (!croppedBaseCanvasRef.current) return;
    void refreshLiveCompositePreview();
  }, [activeBgHex, maskVersion, activeView, refreshLiveCompositePreview]);

  const runAutoFacePosition = useCallback(
    async (img: HTMLImageElement, surfW: number, surfH: number, wMm: number, hMm: number) => {
      const face = await detectFaceOnImageElement(img);
      const autoCrop = buildPassportCropFromFace(face, surfW, surfH, wMm, hMm);
      setCrop(autoCrop);
      setFaceDetectNote(
        face.method === 'NATIVE_FACE_DETECTOR'
          ? 'Face auto-centered using local browser FaceDetector.'
          : face.method === 'LOCAL_SKIN_CLUSTER'
            ? 'Face auto-centered locally (head & headroom aligned).'
            : 'Centered default passport frame applied — fine-tune with Manual Crop if needed.',
      );
    },
    [],
  );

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
      setBusyText('Loading photo & detecting face position locally...');
      const loaded = await loadHtmlImageFromFile(file);
      trackUrl(loaded.objectUrl);
      sourceImgRef.current = loaded.image;
      setFileName(file.name);

      const surf = await renderImageForPreview(loaded.image, 0, 0);
      trackUrl(surf.blobUrl);
      setSurface(surf);
      setRotation(0);
      setFineAngle(0);

      await runAutoFacePosition(loaded.image, surf.width, surf.height, photoWidthMm, photoHeightMm);
      setActiveView('SINGLE_PREVIEW');
      setStatusNote('Photo loaded locally & auto-framed. Click Remove Background or adjust Manual Crop.');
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

  const handleAutoFaceClick = async () => {
    if (!sourceImgRef.current || !surface) return;
    clearExports();
    setBusyText('Centering face & headroom locally...');
    try {
      await runAutoFacePosition(sourceImgRef.current, surface.width, surface.height, photoWidthMm, photoHeightMm);
      setStatusNote('Auto face position applied — original face proportions preserved with zero stretching.');
    } finally {
      setBusyText('');
    }
  };

  const handleSizePresetChange = (nextPreset: PassportSizePreset) => {
    clearExports();
    setSizePreset(nextPreset);
    const nextW = nextPreset === 'CUSTOM' ? customWidthMm : PASSPORT_SIZE_PRESETS[nextPreset].widthMm;
    const nextH = nextPreset === 'CUSTOM' ? customHeightMm : PASSPORT_SIZE_PRESETS[nextPreset].heightMm;
    if (sourceImgRef.current && surface) {
      void runAutoFacePosition(sourceImgRef.current, surface.width, surface.height, nextW, nextH);
    }
    // Helpful smart orientation: for 30x40 on 4x6, Portrait fits exact 3x3 = 9 copies!
    if (nextPreset === 'ID_PHOTO' && paperPreset === 'PHOTO_4X6') {
      setOrientation('PORTRAIT');
    }
  };

  const handleRemoveBackgroundClick = () => {
    if (!croppedBaseCanvasRef.current) return;
    clearExports();
    setBgRemoved(true);
    const base = croppedBaseCanvasRef.current;
    const ctx = base.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      const imgData = ctx.getImageData(0, 0, base.width, base.height);
      alphaMaskRef.current = computeLocalBackgroundAlphaMask(imgData.data, base.width, base.height, {
        sensitivity: bgSensitivity,
        featherEdges: true,
      });
      undoMaskStackRef.current = [];
      setMaskVersion((v) => v + 1);
      setActiveView('SINGLE_PREVIEW');
      setStatusNote(
        'Background removed locally (face features untouched). Use Sensitivity or Erase/Restore brush to refine hair/shoulder edges.',
      );
    }
  };

  // Interactive Brush Painting on Alpha Mask
  const paintAtPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (brushTool === 'NONE' || !bgRemoved || !alphaMaskRef.current || !brushCanvasRef.current) return;
    const canvas = brushCanvasRef.current;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const px = Math.round(((e.clientX - rect.left) / rect.width) * canvas.width);
    const py = Math.round(((e.clientY - rect.top) / rect.height) * canvas.height);
    const radius = Math.max(4, Math.round((brushSize / rect.width) * canvas.width));
    const rSq = radius * radius;
    const mask = alphaMaskRef.current;
    const targetAlpha = brushTool === 'ERASE_BG' ? 0 : 255;

    const minX = Math.max(0, px - radius);
    const maxX = Math.min(canvas.width - 1, px + radius);
    const minY = Math.max(0, py - radius);
    const maxY = Math.min(canvas.height - 1, py + radius);

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const dx = x - px;
        const dy = y - py;
        if (dx * dx + dy * dy <= rSq) {
          mask[y * canvas.width + x] = targetAlpha;
        }
      }
    }
    setMaskVersion((v) => v + 1);
  };

  const handleBrushPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (brushTool === 'NONE' || !bgRemoved || !alphaMaskRef.current) return;
    e.preventDefault();
    clearExports();
    // Save snapshot for Undo (up to 10 steps)
    undoMaskStackRef.current = [...undoMaskStackRef.current.slice(-9), alphaMaskRef.current.slice()];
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
    alphaMaskRef.current = prev;
    setMaskVersion((v) => v + 1);
  };

  // High-resolution Single + Sheet JPG + PNG + Print-Ready PDF generation
  const handleGenerateSheet = async () => {
    if (!sourceImgRef.current || !surface) {
      setErrorMsg('Please upload a photo first.');
      return;
    }

    setBusyText('Generating print-ready passport photos & sheet locally...');
    setErrorMsg('');
    clearExports();

    try {
      const dpi = dpiInfo.dpi;
      const singlePxW = Math.round((photoWidthMm / 25.4) * dpi);
      const singlePxH = Math.round((photoHeightMm / 25.4) * dpi);

      // 1. Render full-resolution rotated source image
      const img = sourceImgRef.current;
      const rotW = rotation === 90 || rotation === 270 ? img.naturalHeight : img.naturalWidth;
      const rotH = rotation === 90 || rotation === 270 ? img.naturalWidth : img.naturalHeight;

      const rotCanvas = document.createElement('canvas');
      rotCanvas.width = rotW;
      rotCanvas.height = rotH;
      const rCtx = rotCanvas.getContext('2d');
      if (!rCtx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
      rCtx.fillStyle = '#FFFFFF';
      rCtx.fillRect(0, 0, rotW, rotH);
      rCtx.imageSmoothingEnabled = true;
      rCtx.imageSmoothingQuality = 'high';
      rCtx.save();
      rCtx.translate(rotW / 2, rotH / 2);
      rCtx.rotate(((rotation + fineAngle) * Math.PI) / 180);
      if (rotation === 90 || rotation === 270) {
        rCtx.drawImage(img, -rotH / 2, -rotW / 2, rotH, rotW);
      } else {
        rCtx.drawImage(img, -rotW / 2, -rotH / 2, rotW, rotH);
      }
      rCtx.restore();

      // 2. Crop exact passport frame at target DPI
      const sx = Math.max(0, Math.round(crop.x * rotW));
      const sy = Math.max(0, Math.round(crop.y * rotH));
      const sw = Math.max(1, Math.min(rotW - sx, Math.round(crop.width * rotW)));
      const sh = Math.max(1, Math.min(rotH - sy, Math.round(crop.height * rotH)));

      const hiResCrop = document.createElement('canvas');
      hiResCrop.width = singlePxW;
      hiResCrop.height = singlePxH;
      const hCtx = hiResCrop.getContext('2d', { willReadFrequently: true });
      if (!hCtx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
      hCtx.fillStyle = '#FFFFFF';
      hCtx.fillRect(0, 0, singlePxW, singlePxH);
      hCtx.imageSmoothingEnabled = true;
      hCtx.imageSmoothingQuality = 'high';

      const fitScale = Math.min(singlePxW / sw, singlePxH / sh);
      const dw = Math.round(sw * fitScale);
      const dh = Math.round(sh * fitScale);
      hCtx.drawImage(rotCanvas, sx, sy, sw, sh, Math.round((singlePxW - dw) / 2), Math.round((singlePxH - dh) / 2), dw, dh);
      rotCanvas.width = 0;
      rotCanvas.height = 0;

      // 3. Apply scaled alpha mask if background removal was enabled (preserving all manual brush edits!)
      let finalSingleCanvas = hiResCrop;
      if (bgRemoved && alphaMaskRef.current && croppedBaseCanvasRef.current) {
        const mw = croppedBaseCanvasRef.current.width;
        const mh = croppedBaseCanvasRef.current.height;
        const maskCanvas = document.createElement('canvas');
        maskCanvas.width = mw;
        maskCanvas.height = mh;
        const mCtx = maskCanvas.getContext('2d');
        if (mCtx) {
          const mImg = mCtx.createImageData(mw, mh);
          for (let p = 0; p < mw * mh; p++) {
            const v = alphaMaskRef.current[p];
            mImg.data[p * 4] = v;
            mImg.data[p * 4 + 1] = v;
            mImg.data[p * 4 + 2] = v;
            mImg.data[p * 4 + 3] = 255;
          }
          mCtx.putImageData(mImg, 0, 0);

          const scaledMaskCanvas = document.createElement('canvas');
          scaledMaskCanvas.width = singlePxW;
          scaledMaskCanvas.height = singlePxH;
          const smCtx = scaledMaskCanvas.getContext('2d', { willReadFrequently: true });
          if (smCtx) {
            smCtx.imageSmoothingEnabled = true;
            smCtx.drawImage(maskCanvas, 0, 0, singlePxW, singlePxH);
            const smData = smCtx.getImageData(0, 0, singlePxW, singlePxH).data;
            const scaledMask = new Uint8ClampedArray(singlePxW * singlePxH);
            for (let p = 0; p < scaledMask.length; p++) scaledMask[p] = smData[p * 4];
            finalSingleCanvas = compositePhotoWithBackground(hiResCrop, scaledMask, activeBgHex);
            hiResCrop.width = 0;
            hiResCrop.height = 0;
          }
          scaledMaskCanvas.width = 0;
          scaledMaskCanvas.height = 0;
        }
        maskCanvas.width = 0;
        maskCanvas.height = 0;
      }

      // 4. Build exact-mm print sheet canvas
      const sheetCanvas = renderPassportSheetCanvas(finalSingleCanvas, layoutPlan, dpi, drawCutGuides);

      const [singleJpgBlob, singlePngBlob, sheetJpgBlob] = await Promise.all([
        canvasToBlob(finalSingleCanvas, 'image/jpeg', HIGH_QUALITY_JPEG),
        canvasToBlob(finalSingleCanvas, 'image/png'),
        canvasToBlob(sheetCanvas, 'image/jpeg', HIGH_QUALITY_JPEG),
      ]);

      const sheetW = sheetCanvas.width;
      const sheetH = sheetCanvas.height;
      finalSingleCanvas.width = 0;
      finalSingleCanvas.height = 0;
      sheetCanvas.width = 0;
      sheetCanvas.height = 0;

      // 5. Build exact physical-scale Print-Ready PDF via pdf-lib
      const sheetJpgBytes = new Uint8Array(await sheetJpgBlob.arrayBuffer());
      const pdfBytes = await generatePassportSheetPdfBytes(
        sheetJpgBytes,
        layoutPlan.paperWidthMm,
        layoutPlan.paperHeightMm,
      );
      const pdfBlob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });

      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const singleJpgUrl = trackUrl(URL.createObjectURL(singleJpgBlob));
      const singlePngUrl = trackUrl(URL.createObjectURL(singlePngBlob));
      const sheetJpgUrl = trackUrl(URL.createObjectURL(sheetJpgBlob));
      const sheetPdfUrl = trackUrl(URL.createObjectURL(pdfBlob));

      setSheetPreviewUrl(sheetJpgUrl);
      setExportBundle({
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
        },
        dpi,
        copyCount: layoutPlan.copyCount,
        cols: layoutPlan.cols,
        rows: layoutPlan.rows,
      });

      setActiveView('SHEET_PREVIEW');
      setStatusNote(
        `Print sheet ready: ${layoutPlan.copyCount} exact-size copies (${layoutPlan.cols}×${layoutPlan.rows}) at ${dpi} DPI · 97% JPEG · Zero watermark.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to generate passport sheet');
    } finally {
      setBusyText('');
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
            Admin-Only Local Photo Studio · Auto Face Framing · 100% Browser-Side
          </p>
          <h2 className="text-lg sm:text-xl font-extrabold text-royalblue tracking-tight">
            Passport Photo Maker &amp; 9-Copy Print Studio / पासपोर्ट फ़ोटो मेकर
          </h2>
          <p className="text-xs sm:text-sm text-slate-600">
            एक फ़ोटो अपलोड करें — ऑटो फ़ेस पोज़िशन, बैकग्राउंड रिमूवल (सफ़ेद/हल्का नीला/ग्रे), और 300/600 DPI प्रिंट शीट JPG व PDF तुरंत तैयार करें।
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
            100% Browser-Local · Zero upload to external AI services · Original facial identity &amp; skin tone preserved · Auto memory cleanup on exit.
          </span>
        </div>
        <span className="font-mono tabular-nums text-slate-500">
          {photoWidthMm}×{photoHeightMm} mm · {layoutPlan.copyCount} copies ({layoutPlan.cols}×{layoutPlan.rows}) · {dpiInfo.dpi} DPI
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
              JPG, JPEG, PNG समर्थित · मोबाइल कैमरा या कंप्यूटर से सीधे अपलोड करें · 35×45 mm भारतीय पासपोर्ट व 30×40 mm आईडी फ़ोटो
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
          {/* Top Action Bar */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-lg text-xs font-semibold">
              <button
                type="button"
                onClick={() => setActiveView('SINGLE_PREVIEW')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md whitespace-nowrap cursor-pointer ${
                  activeView === 'SINGLE_PREVIEW' ? 'bg-royalblue text-white shadow-xs' : 'text-slate-700 hover:text-royalblue'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                Preview Single Photo
              </button>

              <button
                type="button"
                onClick={() => setActiveView('CROP')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md whitespace-nowrap cursor-pointer ${
                  activeView === 'CROP' ? 'bg-saffron text-white shadow-xs' : 'text-slate-700 hover:text-saffron'
                }`}
              >
                <Crop className="w-3.5 h-3.5" />
                Manual Crop
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!exportBundle) void handleGenerateSheet();
                  else setActiveView('SHEET_PREVIEW');
                }}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md whitespace-nowrap cursor-pointer ${
                  activeView === 'SHEET_PREVIEW' ? 'bg-white text-royalblue shadow-xs' : 'text-slate-700 hover:text-royalblue'
                }`}
              >
                <Grid3X3 className="w-3.5 h-3.5" />
                Preview 4×6 Sheet
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={Boolean(busyText)}
                onClick={() => void handleAutoFaceClick()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-royalblue bg-white border border-royalblue/40 hover:bg-blue-50 rounded-lg cursor-pointer"
              >
                <ScanFace className="w-3.5 h-3.5" />
                Auto Face Position
              </button>

              <button
                type="button"
                disabled={Boolean(busyText)}
                onClick={handleRemoveBackgroundClick}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-royalblue hover:bg-royalblue-dark rounded-lg cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Remove Background
              </button>

              <button
                type="button"
                disabled={Boolean(busyText)}
                onClick={() => void handleGenerateSheet()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-bold text-white bg-saffron hover:bg-saffron-dark disabled:opacity-50 rounded-lg cursor-pointer"
              >
                {busyText ? <Loader2 className="w-4 h-4 animate-spin" /> : <Grid3X3 className="w-4 h-4" />}
                Generate 9 Photos
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left 8 Columns: Main Visual Workspace */}
            <div className="lg:col-span-8 space-y-5">
              {/* VIEW 1: MANUAL CROP & ROTATE */}
              {activeView === 'CROP' && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                    <div>
                      <h3 className="text-sm sm:text-base font-bold text-royalblue">
                        Manual Crop, Zoom &amp; Rotate ({photoWidthMm} × {photoHeightMm} mm Locked Ratio)
                      </h3>
                      <p className="text-xs text-slate-500">
                        {faceDetectNote || 'Drag corners to zoom in/out while preserving exact passport proportions.'}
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
                          className="w-24 accent-royalblue"
                        />
                        <span className="font-mono tabular-nums w-9">{fineAngle.toFixed(1)}°</span>
                      </label>
                    </div>
                  </div>

                  <VisualCropStage
                    imageUrl={surface.blobUrl}
                    surfaceWidth={surface.width}
                    surfaceHeight={surface.height}
                    crop={crop}
                    onChange={(next) => {
                      clearExports();
                      setCrop(next);
                    }}
                    lockPvcRatio={true}
                    targetAspectRatio={photoAspectRatio}
                    sideLabel={`${photoWidthMm}×${photoHeightMm} mm`}
                    accentColor="royalblue"
                  />
                </div>
              )}

              {/* VIEW 2: SINGLE PHOTO PREVIEW + MANUAL EDGE REFINEMENT BRUSH */}
              {activeView === 'SINGLE_PREVIEW' && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                    <div>
                      <h3 className="text-sm sm:text-base font-bold text-royalblue">
                        Single Passport Photo Preview &amp; Edge Refinement
                      </h3>
                      <p className="text-xs text-slate-500">
                        File: <span className="font-mono">{fileName}</span> · {photoWidthMm} × {photoHeightMm} mm · {bgRemoved ? `Background: ${activeBgHex}` : 'Original Background'}
                      </p>
                    </div>

                    {bgRemoved && (
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <button
                          type="button"
                          onClick={() => setBrushTool(brushTool === 'ERASE_BG' ? 'NONE' : 'ERASE_BG')}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md font-semibold border cursor-pointer ${
                            brushTool === 'ERASE_BG'
                              ? 'bg-saffron text-white border-saffron'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          <Eraser className="w-3.5 h-3.5" />
                          Erase BG
                        </button>
                        <button
                          type="button"
                          onClick={() => setBrushTool(brushTool === 'RESTORE_FG' ? 'NONE' : 'RESTORE_FG')}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md font-semibold border cursor-pointer ${
                            brushTool === 'RESTORE_FG'
                              ? 'bg-royalblue text-white border-royalblue'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          <Paintbrush className="w-3.5 h-3.5" />
                          Restore Person
                        </button>
                        <button
                          type="button"
                          onClick={handleUndoBrush}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md font-medium border border-slate-300 hover:bg-slate-50 cursor-pointer"
                        >
                          <Undo2 className="w-3.5 h-3.5" />
                          Undo
                        </button>
                      </div>
                    )}
                  </div>

                  {bgRemoved && (
                    <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs">
                      <label className="inline-flex items-center gap-2 font-medium text-slate-700">
                        <span>BG Edge Sensitivity:</span>
                        <input
                          type="range"
                          min={18}
                          max={80}
                          value={bgSensitivity}
                          onChange={(e) => {
                            clearExports();
                            setBgSensitivity(Number(e.target.value));
                          }}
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
                            max={48}
                            value={brushSize}
                            onChange={(e) => setBrushSize(Number(e.target.value))}
                            className="w-24 accent-saffron"
                          />
                          <span className="font-mono tabular-nums">{brushSize}px</span>
                        </label>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          clearExports();
                          setBgRemoved(false);
                          setBrushTool('NONE');
                        }}
                        className="text-slate-600 hover:text-red-700 font-semibold cursor-pointer"
                      >
                        Restore Original BG
                      </button>
                    </div>
                  )}

                  <div className="bg-slate-100 border border-slate-200 rounded-xl p-6 flex flex-col items-center justify-center gap-3">
                    {bgRemoved && brushTool !== 'NONE' ? (
                      <canvas
                        ref={brushCanvasRef}
                        onPointerDown={handleBrushPointerDown}
                        onPointerMove={handleBrushPointerMove}
                        onPointerUp={handleBrushPointerUp}
                        onPointerCancel={handleBrushPointerUp}
                        className="max-h-[420px] w-auto border border-slate-300 bg-white shadow-xs rounded touch-none cursor-crosshair"
                      />
                    ) : singlePreviewUrl ? (
                      <img
                        src={singlePreviewUrl}
                        alt="Single Passport Photo Preview"
                        className="max-h-[420px] w-auto border border-slate-300 bg-white shadow-xs rounded"
                      />
                    ) : (
                      <Loader2 className="w-6 h-6 animate-spin text-royalblue" />
                    )}

                    <p className="text-[11px] text-slate-500">
                      {brushTool === 'ERASE_BG'
                        ? 'Brush active: Paint over leftover background spots to erase them cleanly.'
                        : brushTool === 'RESTORE_FG'
                          ? 'Brush active: Paint over hair or shirt edges to restore original pixels.'
                          : 'Original facial details & skin tone preserved · Zero beauty filters · Exact physical aspect ratio.'}
                    </p>
                  </div>
                </div>
              )}

              {/* VIEW 3: 9-PHOTO / 4x6 SHEET PREVIEW & DOWNLOADS */}
              {activeView === 'SHEET_PREVIEW' && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                    <div>
                      <h3 className="text-base font-bold text-royalblue">
                        Print Sheet Preview ({layoutPlan.copyCount} Copies · {layoutPlan.cols} × {layoutPlan.rows} Grid)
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

                      {/* Exact File Dimensions & Print Spec Grid */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                        <div className="border border-slate-200 rounded-lg p-3">
                          <p className="text-slate-500">Photo Size</p>
                          <p className="font-mono font-bold text-royalblue tabular-nums">
                            {photoWidthMm} × {photoHeightMm} mm
                          </p>
                        </div>
                        <div className="border border-slate-200 rounded-lg p-3">
                          <p className="text-slate-500">Copies &amp; Paper</p>
                          <p className="font-mono font-bold text-royalblue tabular-nums">
                            {exportBundle.copyCount} ({exportBundle.cols}×{exportBundle.rows}) · {PAPER_SIZE_PRESETS[paperPreset].label.split(' ')[0]}
                          </p>
                        </div>
                        <div className="border border-slate-200 rounded-lg p-3">
                          <p className="text-slate-500">Sheet Output</p>
                          <p className="font-mono font-bold text-royalblue tabular-nums">
                            {exportBundle.sheetJpg.width} × {exportBundle.sheetJpg.height} px
                          </p>
                          <p className="font-mono text-slate-500 tabular-nums">
                            {exportBundle.dpi} DPI · {formatBytes(exportBundle.sheetJpg.sizeBytes)}
                          </p>
                        </div>
                        <div className="border border-slate-200 rounded-lg p-3">
                          <p className="text-slate-500">Single Photo</p>
                          <p className="font-mono font-bold text-royalblue tabular-nums">
                            {exportBundle.singleJpg.width} × {exportBundle.singleJpg.height} px
                          </p>
                          <p className="font-mono text-slate-500 tabular-nums">
                            {formatBytes(exportBundle.singleJpg.sizeBytes)}
                          </p>
                        </div>
                      </div>

                      {/* All Required Download & Print Buttons */}
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => triggerDownload(exportBundle.sheetJpg.blobUrl, exportBundle.sheetJpg.filename)}
                          className="inline-flex items-center gap-2 bg-royalblue hover:bg-royalblue-dark text-white text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg cursor-pointer"
                        >
                          <Download className="w-4 h-4" />
                          Download JPG ({exportBundle.copyCount}-Copy Sheet)
                        </button>

                        <button
                          type="button"
                          onClick={() => triggerDownload(exportBundle.sheetPdf.blobUrl, exportBundle.sheetPdf.filename)}
                          className="inline-flex items-center gap-2 bg-saffron hover:bg-saffron-dark text-white text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg cursor-pointer"
                        >
                          <Download className="w-4 h-4" />
                          Download PDF (Print-Ready)
                        </button>

                        <button
                          type="button"
                          onClick={() => window.print()}
                          className="inline-flex items-center gap-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-bold px-4 py-2.5 rounded-lg cursor-pointer"
                        >
                          <Printer className="w-4 h-4" />
                          Print
                        </button>

                        <button
                          type="button"
                          onClick={() => triggerDownload(exportBundle.singleJpg.blobUrl, exportBundle.singleJpg.filename)}
                          className="inline-flex items-center gap-1.5 bg-white border border-slate-300 text-slate-800 hover:bg-slate-50 text-xs font-semibold px-3.5 py-2.5 rounded-lg cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Single JPG
                        </button>

                        <button
                          type="button"
                          onClick={() => triggerDownload(exportBundle.singlePng.blobUrl, exportBundle.singlePng.filename)}
                          className="inline-flex items-center gap-1.5 bg-white border border-slate-300 text-slate-800 hover:bg-slate-50 text-xs font-semibold px-3.5 py-2.5 rounded-lg cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Single PNG
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="text-center py-10 space-y-3">
                      <p className="text-sm text-slate-600">Click Generate 9 Photos to build the high-resolution print sheet.</p>
                      <button
                        type="button"
                        onClick={() => void handleGenerateSheet()}
                        className="inline-flex items-center gap-2 bg-saffron hover:bg-saffron-dark text-white text-sm font-bold px-5 py-2.5 rounded-lg cursor-pointer"
                      >
                        <Grid3X3 className="w-4 h-4" />
                        Generate 9 Photos
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Right 4 Columns: Photo Size, Background & Sheet Controls */}
            <div className="lg:col-span-4 space-y-4">
              {/* Photo Size Settings */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
                <h3 className="text-sm font-bold text-royalblue border-b border-slate-200 pb-2">
                  1. Photo Size Preset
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
                          setCustomHeightMm(Number(e.target.value));
                        }}
                        className="w-full border border-slate-300 rounded px-2.5 py-1.5 font-mono"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Change Background Controls */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
                <h3 className="text-sm font-bold text-royalblue border-b border-slate-200 pb-2 flex items-center gap-1.5">
                  <Palette className="w-4 h-4 text-saffron" />
                  2. Change Background
                </h3>
                <div className="grid grid-cols-2 gap-2">
                  {(['WHITE', 'LIGHT_BLUE', 'LIGHT_GREY'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => {
                        clearExports();
                        setBgPreset(k);
                        if (!bgRemoved) handleRemoveBackgroundClick();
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
                        if (!bgRemoved) handleRemoveBackgroundClick();
                      }}
                      className="w-5 h-5 border-0 p-0 bg-transparent cursor-pointer"
                    />
                    <span>Custom</span>
                  </label>
                </div>
              </div>

              {/* Print Sheet Paper & DPI Controls */}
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

                  {/* Transparent Physical Fit Callout */}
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
