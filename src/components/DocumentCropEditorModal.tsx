import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Columns2,
  Crop,
  Eye,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Redo2,
  RotateCcw,
  RotateCw,
  ScanLine,
  Scissors,
  SlidersHorizontal,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  detectLocalFileType,
  LocalPdfDocument,
  openLocalPdfDocument,
  renderPdfPageForPreview,
} from '../lib/aadhaarPvcEngine';
import {
  applyNormalizedCropToTarget,
  ASPECT_PRESET_META,
  AspectPresetId,
  autoCropWhiteMargins,
  autoDetectSkewAngleFromUrl,
  clampFineAngle,
  cloneQuad,
  cloneSnapshot,
  computeLowResWarning,
  createDefaultSnapshot,
  createHistoryStack,
  CropRect,
  detectDocumentEdgesAuto,
  DOCUMENT_PRESETS,
  DocumentEditSnapshot,
  DocumentPresetType,
  EditHistoryStack,
  exportDocumentToJpegFile,
  fitCropToAspectRatio,
  getAspectPresetRatio,
  getTargetPhysicalSizeMm,
  getTargetPixelDimensions,
  NEUTRAL_CARD_ADJUSTMENTS,
  normalizeQuarterRotation,
  OutputDpi,
  OutputTargetId,
  PageOrientation,
  PerspectiveQuad,
  pushHistory,
  renderDocumentWithEditsToCanvas,
  renderRotatedImageToCanvas,
  stepRedo,
  stepUndo,
} from '../lib/documentCropEngine';
import { cropRectToQuad, hasSignificantAdjustments, quadToBoundingCrop } from '../lib/pvcImageProcessing';
import { VisualCropStage } from './VisualCropStage';

export interface EditedSideResult {
  file: File;
  previewUrl: string;
  width: number;
  height: number;
  dpi: number;
  summary: string;
  snapshot: DocumentEditSnapshot;
  isLowRes: boolean;
}

export interface DocumentCropEditorModalProps {
  mode: 'SINGLE' | 'PAIR';
  title: string;
  initialPreset: DocumentPresetType;
  frontFile: File;
  backFile?: File | null;
  initialFrontSnapshot?: DocumentEditSnapshot | null;
  initialBackSnapshot?: DocumentEditSnapshot | null;
  initialSameCrop?: boolean;
  onCancel: () => void;
  onConfirm: (result: {
    front: EditedSideResult;
    back?: EditedSideResult | null;
    sameCropApplied: boolean;
    preset: DocumentPresetType;
  }) => void;
}

interface SideSurface {
  blobUrl: string;
  width: number;
  height: number;
}

interface LoadedSource {
  kind: 'IMAGE' | 'PDF';
  img?: HTMLImageElement;
  originalUrl: string;
  pdfDoc?: LocalPdfDocument;
  pdfBytes?: Uint8Array;
  numPages: number;
  fileName: string;
}

function buildSummary(snap: DocumentEditSnapshot): string {
  const parts: string[] = [];
  if (snap.rotation !== 0) parts.push(`${snap.rotation}°`);
  if (Math.abs(snap.fineAngleDeg) >= 0.1) parts.push(`Tilt ${snap.fineAngleDeg.toFixed(1)}°`);
  if (snap.cropMode === 'QUAD') parts.push('4-Corner Perspective');
  else if (snap.crop.width < 0.99 || snap.crop.height < 0.99) {
    parts.push(`Cropped ${Math.round(snap.crop.width * 100)}×${Math.round(snap.crop.height * 100)}%`);
  }
  const mm = getTargetPhysicalSizeMm(snap.outputTarget, snap.orientation);
  parts.push(`${mm.widthMm}×${mm.heightMm}mm @ ${snap.outputTarget === 'A4' ? Math.min(300, snap.outputDpi) : snap.outputDpi} DPI`);
  return parts.join(' · ');
}

function canvasToObjectUrl(canvas: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(URL.createObjectURL(b)) : reject(new Error('Preview render failed'))),
      'image/jpeg',
      0.9,
    );
  });
}

function releaseCanvas(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  canvas.width = 0;
  canvas.height = 0;
}

export const DocumentCropEditorModal: React.FC<DocumentCropEditorModalProps> = ({
  mode,
  title,
  initialPreset,
  frontFile,
  backFile,
  initialFrontSnapshot,
  initialBackSnapshot,
  initialSameCrop = true,
  onCancel,
  onConfirm,
}) => {
  const isPair = mode === 'PAIR' && Boolean(backFile);
  const presetMeta = DOCUMENT_PRESETS[initialPreset];

  const [preset, setPreset] = useState<DocumentPresetType>(initialPreset);
  const [activeSide, setActiveSide] = useState<'front' | 'back'>('front');
  const [sameCropForBoth, setSameCropForBoth] = useState<boolean>(isPair ? initialSameCrop : false);
  const [fullScreen, setFullScreen] = useState<boolean>(false);
  const [stageZoom, setStageZoom] = useState<number>(1);
  const [viewMode, setViewMode] = useState<'EDIT' | 'COMPARE' | 'FINAL_PREVIEW'>('EDIT');

  const [frontSnap, setFrontSnap] = useState<DocumentEditSnapshot>(() =>
    initialFrontSnapshot
      ? cloneSnapshot(initialFrontSnapshot)
      : createDefaultSnapshot({
          aspectPreset: presetMeta.defaultAspect,
          outputTarget: presetMeta.defaultOutput,
          orientation: presetMeta.defaultOrientation,
          outputDpi: 300,
          a4MarginMm: presetMeta.defaultOutput === 'A4' ? 8 : 0,
        }),
  );
  const [backSnap, setBackSnap] = useState<DocumentEditSnapshot>(() =>
    initialBackSnapshot
      ? cloneSnapshot(initialBackSnapshot)
      : createDefaultSnapshot({
          aspectPreset: presetMeta.defaultAspect,
          outputTarget: presetMeta.defaultOutput,
          orientation: presetMeta.defaultOrientation,
          outputDpi: 300,
          a4MarginMm: presetMeta.defaultOutput === 'A4' ? 8 : 0,
        }),
  );

  const [frontHistory, setFrontHistory] = useState<EditHistoryStack<DocumentEditSnapshot>>(() => createHistoryStack(30));
  const [backHistory, setBackHistory] = useState<EditHistoryStack<DocumentEditSnapshot>>(() => createHistoryStack(30));
  const dragBaseSnapRef = useRef<DocumentEditSnapshot | null>(null);

  const frontSourceRef = useRef<LoadedSource | null>(null);
  const backSourceRef = useRef<LoadedSource | null>(null);
  const trackedUrlsRef = useRef<Set<string>>(new Set());

  const [frontSurface, setFrontSurface] = useState<SideSurface | null>(null);
  const [backSurface, setBackSurface] = useState<SideSurface | null>(null);
  const [frontPreviewUrl, setFrontPreviewUrl] = useState<string>('');
  const [backPreviewUrl, setBackPreviewUrl] = useState<string>('');
  const [frontOriginalUrl, setFrontOriginalUrl] = useState<string>('');
  const [backOriginalUrl, setBackOriginalUrl] = useState<string>('');
  const [frontNumPages, setFrontNumPages] = useState<number>(1);
  const [backNumPages, setBackNumPages] = useState<number>(1);

  const [pdfPasswordNeeded, setPdfPasswordNeeded] = useState<'front' | 'back' | null>(null);
  const [pdfPasswordInput, setPdfPasswordInput] = useState('');
  const [detectionNote, setDetectionNote] = useState<string>('');
  const [lowConfWarning, setLowConfWarning] = useState<boolean>(false);
  const [busyText, setBusyText] = useState<string>('Loading original document...');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [confirming, setConfirming] = useState<boolean>(false);

  const trackUrl = (url: string) => {
    if (url) trackedUrlsRef.current.add(url);
    return url;
  };

  const revokeUrl = (url: string | null | undefined) => {
    if (!url) return;
    URL.revokeObjectURL(url);
    trackedUrlsRef.current.delete(url);
  };

  // Cleanup all tracked object URLs & PDF handles on unmount
  useEffect(() => {
    return () => {
      if (frontSourceRef.current?.pdfDoc) void frontSourceRef.current.pdfDoc.destroy();
      if (backSourceRef.current?.pdfDoc) void backSourceRef.current.pdfDoc.destroy();
      if (frontSourceRef.current?.pdfBytes) frontSourceRef.current.pdfBytes.fill(0);
      if (backSourceRef.current?.pdfBytes) backSourceRef.current.pdfBytes.fill(0);
      trackedUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
      trackedUrlsRef.current.clear();
    };
  }, []);

  const renderSurface = useCallback(
    async (side: 'front' | 'back', snap: DocumentEditSnapshot): Promise<SideSurface | null> => {
      const src = side === 'front' ? frontSourceRef.current : backSourceRef.current;
      if (!src) return null;

      let surf: SideSurface;
      if (src.kind === 'PDF' && src.pdfDoc) {
        const page = Math.max(1, Math.min(src.numPages, snap.pdfPage));
        const rendered = await renderPdfPageForPreview(src.pdfDoc, page, snap.rotation, snap.fineAngleDeg);
        trackUrl(rendered.blobUrl);
        surf = rendered;
      } else if (src.img) {
        const canvas = renderRotatedImageToCanvas(src.img, snap.rotation, snap.fineAngleDeg, 2600);
        const url = trackUrl(await canvasToObjectUrl(canvas));
        surf = { blobUrl: url, width: canvas.width, height: canvas.height };
        releaseCanvas(canvas);
      } else {
        return null;
      }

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
      return surf;
    },
    [],
  );

  const loadSideFile = useCallback(
    async (side: 'front' | 'back', file: File, snap: DocumentEditSnapshot, password?: string) => {
      const kind = await detectLocalFileType(file);
      if (kind === 'pdf') {
        const bytes = new Uint8Array(await file.arrayBuffer());
        try {
          const pdfDoc = await openLocalPdfDocument(bytes, password);
          const firstPageUrl = '';
          const handle: LoadedSource = {
            kind: 'PDF',
            pdfDoc,
            pdfBytes: bytes,
            numPages: pdfDoc.numPages,
            originalUrl: firstPageUrl,
            fileName: file.name,
          };
          if (side === 'front') {
            frontSourceRef.current = handle;
            setFrontNumPages(pdfDoc.numPages);
          } else {
            backSourceRef.current = handle;
            setBackNumPages(pdfDoc.numPages);
          }
          setPdfPasswordNeeded(null);
          const surf = await renderSurface(side, snap);
          if (surf) {
            if (side === 'front') setFrontOriginalUrl(surf.blobUrl);
            else setBackOriginalUrl(surf.blobUrl);
          }
        } catch (err) {
          const code = err instanceof Error ? err.message : 'PDF_OPEN_FAILED';
          if (code === 'PDF_PASSWORD_REQUIRED' || code === 'PDF_PASSWORD_INCORRECT') {
            const handle: LoadedSource = {
              kind: 'PDF',
              pdfBytes: bytes,
              numPages: 1,
              originalUrl: '',
              fileName: file.name,
            };
            if (side === 'front') frontSourceRef.current = handle;
            else backSourceRef.current = handle;
            setPdfPasswordNeeded(side);
            setErrorMsg(code === 'PDF_PASSWORD_INCORRECT' ? 'Incorrect PDF password. Please try again.' : '');
            return;
          }
          throw err;
        }
      } else {
        const objUrl = trackUrl(URL.createObjectURL(file));
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error(`Unable to read image: ${file.name}`));
          el.src = objUrl;
        });
        const handle: LoadedSource = {
          kind: 'IMAGE',
          img,
          originalUrl: objUrl,
          numPages: 1,
          fileName: file.name,
        };
        if (side === 'front') {
          frontSourceRef.current = handle;
          setFrontOriginalUrl(objUrl);
          setFrontNumPages(1);
        } else {
          backSourceRef.current = handle;
          setBackOriginalUrl(objUrl);
          setBackNumPages(1);
        }
        await renderSurface(side, snap);
      }
    },
    [renderSurface],
  );

  // Initial load of original files (originals are never mutated)
  useEffect(() => {
    let mounted = true;
    (async () => {
      setBusyText('Loading original document(s)...');
      setErrorMsg('');
      try {
        await loadSideFile('front', frontFile, frontSnap);
        if (isPair && backFile) {
          await loadSideFile('back', backFile, backSnap);
        }
      } catch (err) {
        if (mounted) setErrorMsg(err instanceof Error ? err.message : 'Failed to load file.');
      } finally {
        if (mounted) setBusyText('');
      }
    })();
    return () => {
      mounted = false;
    };
    // Run only once on mount for the given files
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live final output preview — uses EXACT SAME renderDocumentWithEditsToCanvas pipeline as final export!
  useEffect(() => {
    let cancelled = false;
    if (!frontSurface) return;
    renderDocumentWithEditsToCanvas(frontSurface.blobUrl, frontSurface.width, frontSurface.height, frontSnap, {
      isPreview: true,
    })
      .then(async (out) => {
        const url = await canvasToObjectUrl(out.canvas);
        releaseCanvas(out.canvas);
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        trackUrl(url);
        setFrontPreviewUrl((prev) => {
          if (prev) revokeUrl(prev);
          return url;
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [frontSurface, frontSnap]);

  useEffect(() => {
    let cancelled = false;
    if (!isPair || !backSurface) return;
    renderDocumentWithEditsToCanvas(backSurface.blobUrl, backSurface.width, backSurface.height, backSnap, {
      isPreview: true,
    })
      .then(async (out) => {
        const url = await canvasToObjectUrl(out.canvas);
        releaseCanvas(out.canvas);
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        trackUrl(url);
        setBackPreviewUrl((prev) => {
          if (prev) revokeUrl(prev);
          return url;
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isPair, backSurface, backSnap]);

  const currentSnap = activeSide === 'front' ? frontSnap : backSnap;
  const currentSurface = activeSide === 'front' ? frontSurface : backSurface;
  const currentOriginalUrl = activeSide === 'front' ? frontOriginalUrl : backOriginalUrl;
  const currentHistory = activeSide === 'front' ? frontHistory : backHistory;
  const currentNumPages = activeSide === 'front' ? frontNumPages : backNumPages;

  const commitChange = (
    side: 'front' | 'back',
    updater: (prev: DocumentEditSnapshot) => DocumentEditSnapshot,
    options?: { skipHistory?: boolean; syncSameCrop?: boolean },
  ) => {
    if (side === 'front') {
      setFrontSnap((prev) => {
        const next = updater(prev);
        if (!options?.skipHistory) {
          setFrontHistory((h) => pushHistory(h, prev, cloneSnapshot));
        }
        if (isPair && (options?.syncSameCrop ?? sameCropForBoth)) {
          setBackSnap((bPrev) => ({
            ...bPrev,
            crop: applyNormalizedCropToTarget(next.crop, backSurface?.width || 1, backSurface?.height || 1),
            aspectPreset: next.aspectPreset,
            outputTarget: next.outputTarget,
            outputDpi: next.outputDpi,
            orientation: next.orientation,
            a4MarginMm: next.a4MarginMm,
          }));
        }
        return next;
      });
    } else {
      setBackSnap((prev) => {
        const next = updater(prev);
        if (!options?.skipHistory) {
          setBackHistory((h) => pushHistory(h, prev, cloneSnapshot));
        }
        return next;
      });
    }
  };

  const handleDragStart = () => {
    dragBaseSnapRef.current = cloneSnapshot(activeSide === 'front' ? frontSnap : backSnap);
  };

  const handleDragEnd = () => {
    const base = dragBaseSnapRef.current;
    dragBaseSnapRef.current = null;
    if (!base) return;
    if (activeSide === 'front') {
      setFrontHistory((h) => pushHistory(h, base, cloneSnapshot));
    } else {
      setBackHistory((h) => pushHistory(h, base, cloneSnapshot));
    }
  };

  const handleCropChange = (nextCrop: CropRect) => {
    if (activeSide === 'front') {
      setFrontSnap((prev) => ({ ...prev, crop: nextCrop, quad: null }));
      if (isPair && sameCropForBoth) {
        setBackSnap((bPrev) => ({
          ...bPrev,
          crop: applyNormalizedCropToTarget(nextCrop, backSurface?.width || 1, backSurface?.height || 1),
          quad: null,
          cropMode: 'RECT',
        }));
      }
    } else {
      setBackSnap((prev) => ({ ...prev, crop: nextCrop, quad: null }));
    }
  };

  const handleQuadChange = (nextQuad: PerspectiveQuad) => {
    const bbox = quadToBoundingCrop(nextQuad);
    if (activeSide === 'front') {
      setFrontSnap((prev) => ({ ...prev, quad: nextQuad, crop: bbox }));
      if (isPair && sameCropForBoth) {
        setBackSnap((bPrev) => ({
          ...bPrev,
          quad: cloneQuad(nextQuad),
          crop: applyNormalizedCropToTarget(bbox, backSurface?.width || 1, backSurface?.height || 1),
          cropMode: 'QUAD',
        }));
      }
    } else {
      setBackSnap((prev) => ({ ...prev, quad: nextQuad, crop: bbox }));
    }
  };

  const handleApplyFrontToBoth = () => {
    if (!isPair) return;
    setBackHistory((h) => pushHistory(h, backSnap, cloneSnapshot));
    setBackSnap((bPrev) => ({
      ...bPrev,
      crop: applyNormalizedCropToTarget(frontSnap.crop, backSurface?.width || 1, backSurface?.height || 1),
      quad: frontSnap.cropMode === 'QUAD' ? cloneQuad(frontSnap.quad) : null,
      cropMode: frontSnap.cropMode,
      aspectPreset: frontSnap.aspectPreset,
      outputTarget: frontSnap.outputTarget,
      outputDpi: frontSnap.outputDpi,
      orientation: frontSnap.orientation,
      a4MarginMm: frontSnap.a4MarginMm,
    }));
    setDetectionNote('Front crop proportions applied to Back side (normalized % coordinates). You can still fine-tune Back individually.');
  };

  const handleUndo = async () => {
    if (activeSide === 'front') {
      const res = stepUndo(frontHistory, frontSnap, cloneSnapshot);
      if (!res) return;
      setFrontHistory(res.stack);
      setFrontSnap(res.state);
      if (res.state.rotation !== frontSnap.rotation || res.state.fineAngleDeg !== frontSnap.fineAngleDeg || res.state.pdfPage !== frontSnap.pdfPage) {
        await renderSurface('front', res.state);
      }
    } else {
      const res = stepUndo(backHistory, backSnap, cloneSnapshot);
      if (!res) return;
      setBackHistory(res.stack);
      setBackSnap(res.state);
      if (res.state.rotation !== backSnap.rotation || res.state.fineAngleDeg !== backSnap.fineAngleDeg || res.state.pdfPage !== backSnap.pdfPage) {
        await renderSurface('back', res.state);
      }
    }
  };

  const handleRedo = async () => {
    if (activeSide === 'front') {
      const res = stepRedo(frontHistory, frontSnap, cloneSnapshot);
      if (!res) return;
      setFrontHistory(res.stack);
      setFrontSnap(res.state);
      if (res.state.rotation !== frontSnap.rotation || res.state.fineAngleDeg !== frontSnap.fineAngleDeg || res.state.pdfPage !== frontSnap.pdfPage) {
        await renderSurface('front', res.state);
      }
    } else {
      const res = stepRedo(backHistory, backSnap, cloneSnapshot);
      if (!res) return;
      setBackHistory(res.stack);
      setBackSnap(res.state);
      if (res.state.rotation !== backSnap.rotation || res.state.fineAngleDeg !== backSnap.fineAngleDeg || res.state.pdfPage !== backSnap.pdfPage) {
        await renderSurface('back', res.state);
      }
    }
  };

  const handleRotate90 = async (delta: -90 | 90) => {
    const nextRot = normalizeQuarterRotation(currentSnap.rotation + delta);
    const nextSnap = { ...currentSnap, rotation: nextRot };
    commitChange(activeSide, () => nextSnap, { syncSameCrop: false });
    setBusyText('Rotating document...');
    try {
      await renderSurface(activeSide, nextSnap);
    } finally {
      setBusyText('');
    }
  };

  const handleFineAngle = async (rawDeg: number) => {
    const safe = clampFineAngle(rawDeg);
    const nextSnap = { ...currentSnap, fineAngleDeg: safe };
    commitChange(activeSide, () => nextSnap, { skipHistory: true, syncSameCrop: false });
    await renderSurface(activeSide, nextSnap);
  };

  const handleAutoDeskew = async () => {
    if (!currentSurface) return;
    setBusyText('Detecting tilt angle...');
    setErrorMsg('');
    try {
      const suggested = await autoDetectSkewAngleFromUrl(currentSurface.blobUrl);
      const nextAngle = clampFineAngle(currentSnap.fineAngleDeg + suggested);
      if (Math.abs(suggested) < 0.2) {
        setDetectionNote('Document is already straight (tilt < 0.2°).');
        return;
      }
      const nextSnap = { ...currentSnap, fineAngleDeg: nextAngle };
      commitChange(activeSide, () => nextSnap, { syncSameCrop: false });
      await renderSurface(activeSide, nextSnap);
      setDetectionNote(`Auto straightened by ${suggested > 0 ? '+' : ''}${suggested.toFixed(1)}° (total fine angle: ${nextAngle.toFixed(1)}°).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Auto deskew failed');
    } finally {
      setBusyText('');
    }
  };

  const handleAutoDetectEdges = async () => {
    if (!currentSurface) return;
    setBusyText('Detecting document edges & corners...');
    setErrorMsg('');
    try {
      const res = await detectDocumentEdgesAuto(currentSurface.blobUrl);
      setLowConfWarning(res.manualCropRequired);
      setDetectionNote(`${res.confidence} confidence (${res.confidenceScore}%): ${res.reason}`);
      if (!res.manualCropRequired) {
        commitChange(activeSide, (prev) => ({
          ...prev,
          crop: res.crop,
          quad: res.hasPerspectiveTilt && res.quad ? res.quad : null,
          cropMode: res.hasPerspectiveTilt && res.quad ? 'QUAD' : 'RECT',
        }));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Edge detection failed');
    } finally {
      setBusyText('');
    }
  };

  const handleAutoCropMargins = async () => {
    if (!currentSurface) return;
    setBusyText('Trimming white margins...');
    setErrorMsg('');
    try {
      const res = await autoCropWhiteMargins(currentSurface.blobUrl);
      if (!res.trimmed) {
        setDetectionNote('No excessive white margins found — full document preserved.');
        return;
      }
      commitChange(activeSide, (prev) => ({
        ...prev,
        crop: res.crop,
        quad: null,
        cropMode: 'RECT',
      }));
      setLowConfWarning(false);
      setDetectionNote('Extra white margins trimmed safely while keeping document borders intact.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Margin crop failed');
    } finally {
      setBusyText('');
    }
  };

  const handleFitToDocument = () => {
    commitChange(activeSide, (prev) => ({
      ...prev,
      crop: { x: 0, y: 0, width: 1, height: 1 },
      quad: null,
      cropMode: 'RECT',
    }));
    setDetectionNote('Fit to full document area.');
  };

  const handleResetCrop = async () => {
    const resetSnap = createDefaultSnapshot({
      aspectPreset: presetMeta.defaultAspect,
      outputTarget: currentSnap.outputTarget,
      outputDpi: currentSnap.outputDpi,
      orientation: currentSnap.orientation,
      a4MarginMm: currentSnap.a4MarginMm,
      pdfPage: currentSnap.pdfPage,
    });
    commitChange(activeSide, () => resetSnap, { syncSameCrop: false });
    setLowConfWarning(false);
    setDetectionNote('Reset crop, rotation, angle, perspective, and tone adjustments to original.');
    await renderSurface(activeSide, resetSnap);
  };

  const handleAspectPreset = (nextPreset: AspectPresetId) => {
    const surf = currentSurface;
    const nextRatio = getAspectPresetRatio(
      nextPreset,
      currentSnap.orientation,
      surf ? surf.width / Math.max(1, surf.height) : 1,
    );
    commitChange(activeSide, (prev) => ({
      ...prev,
      aspectPreset: nextPreset,
      cropMode: 'RECT',
      quad: null,
      crop:
        nextPreset !== 'ORIGINAL' && nextRatio && surf
          ? fitCropToAspectRatio(prev.crop, surf.width, surf.height, nextRatio)
          : prev.crop,
    }));
  };

  const handleDocPresetChange = (nextDoc: DocumentPresetType) => {
    setPreset(nextDoc);
    const meta = DOCUMENT_PRESETS[nextDoc];
    const apply = (prev: DocumentEditSnapshot): DocumentEditSnapshot => ({
      ...prev,
      aspectPreset: meta.defaultAspect,
      outputTarget: meta.defaultOutput,
      orientation: meta.defaultOrientation,
      a4MarginMm: meta.defaultOutput === 'A4' ? 8 : 0,
    });
    setFrontSnap(apply);
    if (isPair) setBackSnap(apply);
  };

  const handlePdfPageChange = async (nextPage: number) => {
    const nextSnap = { ...currentSnap, pdfPage: nextPage };
    commitChange(activeSide, () => nextSnap, { syncSameCrop: false });
    setBusyText(`Rendering PDF page ${nextPage}...`);
    try {
      await renderSurface(activeSide, nextSnap);
    } finally {
      setBusyText('');
    }
  };

  const handleUnlockPdf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pdfPasswordNeeded) return;
    const file = pdfPasswordNeeded === 'front' ? frontFile : backFile;
    if (!file) return;
    setBusyText('Unlocking PDF locally...');
    try {
      await loadSideFile(
        pdfPasswordNeeded,
        file,
        pdfPasswordNeeded === 'front' ? frontSnap : backSnap,
        pdfPasswordInput,
      );
      setPdfPasswordInput('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to unlock PDF');
    } finally {
      setBusyText('');
    }
  };

  const handleConfirmSave = async () => {
    if (!frontSurface) return;
    if (isPair && !backSurface) {
      setErrorMsg('Back side is still loading. Please wait a moment.');
      return;
    }
    setConfirming(true);
    setErrorMsg('');
    try {
      const frontExport = await exportDocumentToJpegFile(
        frontSurface.blobUrl,
        frontSurface.width,
        frontSurface.height,
        frontSnap,
        frontFile.name,
        0.96,
      );
      const frontPreview = trackUrl(URL.createObjectURL(frontExport.file));

      let backResult: EditedSideResult | null = null;
      if (isPair && backFile && backSurface) {
        const backExport = await exportDocumentToJpegFile(
          backSurface.blobUrl,
          backSurface.width,
          backSurface.height,
          backSnap,
          backFile.name,
          0.96,
        );
        const backPrev = trackUrl(URL.createObjectURL(backExport.file));
        backResult = {
          file: backExport.file,
          previewUrl: backPrev,
          width: backExport.width,
          height: backExport.height,
          dpi: backExport.dpiEmbedded,
          summary: buildSummary(backSnap),
          snapshot: cloneSnapshot(backSnap),
          isLowRes: backExport.lowResWarning.isLowRes,
        };
      }

      onConfirm({
        front: {
          file: frontExport.file,
          previewUrl: frontPreview,
          width: frontExport.width,
          height: frontExport.height,
          dpi: frontExport.dpiEmbedded,
          summary: buildSummary(frontSnap),
          snapshot: cloneSnapshot(frontSnap),
          isLowRes: frontExport.lowResWarning.isLowRes,
        },
        back: backResult,
        sameCropApplied: sameCropForBoth,
        preset,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to export cropped document.');
    } finally {
      setConfirming(false);
    }
  };

  const lowRes = currentSurface
    ? computeLowResWarning(
        currentSurface.width,
        currentSurface.height,
        currentSnap.crop,
        currentSnap.outputTarget,
        currentSnap.outputDpi,
        currentSnap.orientation,
      )
    : null;

  const targetMm = getTargetPhysicalSizeMm(currentSnap.outputTarget, currentSnap.orientation);
  const targetPx = getTargetPixelDimensions(
    currentSnap.outputTarget,
    currentSnap.outputDpi,
    currentSnap.orientation,
    currentSurface
      ? {
          width: Math.round(currentSnap.crop.width * currentSurface.width),
          height: Math.round(currentSnap.crop.height * currentSurface.height),
        }
      : undefined,
  );
  const activeRatioMeta = ASPECT_PRESET_META[currentSnap.aspectPreset];
  const stageRatio = getAspectPresetRatio(
    currentSnap.aspectPreset,
    currentSnap.orientation,
    currentSurface ? currentSurface.width / Math.max(1, currentSurface.height) : 1,
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-0 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className={`bg-white flex flex-col overflow-hidden shadow-2xl ${
          fullScreen
            ? 'w-screen h-screen rounded-none'
            : 'w-full h-full sm:h-auto sm:max-h-[95vh] sm:max-w-7xl sm:rounded-2xl border border-slate-200'
        }`}
      >
        {/* Header Bar */}
        <header className="bg-royalblue text-white px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-extrabold tracking-tight truncate">{title}</h2>
            <p className="text-[11px] text-blue-100 truncate">
              Original file preserved safely · क्रॉप, एंगल व पर्सपेक्टिव सेट करके अंतिम प्रीव्यू जांचें
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setFullScreen((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold bg-white/15 hover:bg-white/25 px-2.5 py-1.5 rounded-lg cursor-pointer"
              title={fullScreen ? 'Exit full screen' : 'Full screen mode'}
            >
              {fullScreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{fullScreen ? 'Exit Full Screen' : 'Full Screen'}</span>
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="p-1.5 hover:bg-white/20 rounded-lg cursor-pointer"
              aria-label="Close editor"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </header>

        {/* Top Workflow Tabs & Pair Same-Crop Toggle */}
        <div className="bg-slate-50 border-b border-slate-200 px-4 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            {isPair && (
              <div className="inline-flex rounded-lg border border-slate-300 bg-white overflow-hidden">
                <button
                  type="button"
                  onClick={() => setActiveSide('front')}
                  className={`px-3 py-1.5 font-bold cursor-pointer ${
                    activeSide === 'front' ? 'bg-royalblue text-white' : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  Front / आगे
                </button>
                <button
                  type="button"
                  onClick={() => setActiveSide('back')}
                  className={`px-3 py-1.5 font-bold cursor-pointer ${
                    activeSide === 'back' ? 'bg-saffron text-white' : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  Back / पीछे
                </button>
              </div>
            )}

            {isPair && (
              <>
                <label className="inline-flex items-center gap-1.5 font-semibold text-royalblue bg-blue-50 border border-royalblue/30 rounded-lg px-2.5 py-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sameCropForBoth}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setSameCropForBoth(next);
                      if (next) handleApplyFrontToBoth();
                    }}
                  />
                  <span>Apply Same Crop to Both Sides</span>
                </label>

                <button
                  type="button"
                  onClick={handleApplyFrontToBoth}
                  className="inline-flex items-center gap-1 font-semibold bg-white border border-slate-300 hover:border-royalblue text-royalblue px-2.5 py-1.5 rounded-lg cursor-pointer"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  Apply to Both
                </button>
              </>
            )}

            <select
              aria-label="Document type preset"
              value={preset}
              onChange={(e) => handleDocPresetChange(e.target.value as DocumentPresetType)}
              className="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white font-semibold text-slate-800"
            >
              {(Object.keys(DOCUMENT_PRESETS) as DocumentPresetType[]).map((key) => (
                <option key={key} value={key}>
                  {DOCUMENT_PRESETS[key].label} ({DOCUMENT_PRESETS[key].hi})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setViewMode('EDIT')}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg font-semibold cursor-pointer ${
                viewMode === 'EDIT' ? 'bg-royalblue text-white' : 'bg-white border border-slate-300 text-slate-700'
              }`}
            >
              <Crop className="w-3.5 h-3.5" />
              Edit
            </button>
            <button
              type="button"
              onClick={() => setViewMode('COMPARE')}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg font-semibold cursor-pointer ${
                viewMode === 'COMPARE' ? 'bg-royalblue text-white' : 'bg-white border border-slate-300 text-slate-700'
              }`}
            >
              <Columns2 className="w-3.5 h-3.5" />
              Before / After
            </button>
            <button
              type="button"
              onClick={() => setViewMode('FINAL_PREVIEW')}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg font-semibold cursor-pointer ${
                viewMode === 'FINAL_PREVIEW' ? 'bg-saffron text-white' : 'bg-white border border-slate-300 text-slate-700'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              Final Preview
            </button>
          </div>
        </div>

        {/* Main Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {errorMsg && (
            <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3.5 py-2.5 rounded-lg text-xs font-medium">
              {errorMsg}
            </div>
          )}

          {lowRes?.isLowRes && (
            <div
              role="alert"
              className={`border rounded-lg px-3.5 py-2.5 flex items-start gap-2 text-xs ${
                lowRes.severity === 'CRITICAL'
                  ? 'bg-red-50 border-red-300 text-red-900'
                  : 'bg-amber-50 border-amber-300 text-amber-950'
              }`}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <strong>Low Resolution Warning / कम रिज़ॉल्यूशन चेतावनी:</strong> {lowRes.message}
              </div>
            </div>
          )}

          {detectionNote && (
            <div className="bg-blue-50/70 border border-blue-200 text-royalblue px-3.5 py-2 rounded-lg text-xs font-medium">
              {detectionNote}
            </div>
          )}

          {/* Password unlock prompt if PDF is encrypted */}
          {pdfPasswordNeeded && (
            <form
              onSubmit={handleUnlockPdf}
              className="max-w-md mx-auto bg-slate-50 border border-slate-300 rounded-xl p-5 space-y-3"
            >
              <div className="flex items-center gap-2 text-royalblue font-bold text-sm">
                <Lock className="w-4 h-4" />
                Protected PDF ({pdfPasswordNeeded.toUpperCase()})
              </div>
              <input
                type="password"
                required
                value={pdfPasswordInput}
                onChange={(e) => setPdfPasswordInput(e.target.value)}
                placeholder="Enter PDF password (e.g. RAVI1995)"
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono bg-white"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 bg-royalblue text-white text-xs font-bold px-4 py-2 rounded-lg cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                Unlock Locally
              </button>
            </form>
          )}

          {!pdfPasswordNeeded && (
            <>
              {/* EDIT MODE */}
              {viewMode === 'EDIT' && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                  {/* Left: Stage & Toolbars */}
                  <div className="lg:col-span-8 space-y-3">
                    {/* Quick Action Bar */}
                    <div className="flex flex-wrap items-center gap-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg p-2">
                      <button
                        type="button"
                        disabled={!currentSurface || Boolean(busyText)}
                        onClick={() => void handleAutoDetectEdges()}
                        className="inline-flex items-center gap-1 bg-royalblue hover:bg-royalblue-dark disabled:opacity-50 text-white font-semibold px-2.5 py-1.5 rounded-md cursor-pointer"
                      >
                        <ScanLine className="w-3.5 h-3.5" />
                        Auto Detect
                      </button>
                      <button
                        type="button"
                        disabled={!currentSurface || Boolean(busyText)}
                        onClick={() => void handleAutoCropMargins()}
                        className="inline-flex items-center gap-1 bg-saffron hover:bg-saffron-dark disabled:opacity-50 text-white font-semibold px-2.5 py-1.5 rounded-md cursor-pointer"
                      >
                        <Scissors className="w-3.5 h-3.5" />
                        Auto Crop Margins
                      </button>
                      <button
                        type="button"
                        disabled={!currentSurface}
                        onClick={handleFitToDocument}
                        className="px-2.5 py-1.5 font-semibold bg-white border border-slate-300 rounded-md hover:bg-slate-100 cursor-pointer"
                      >
                        Fit to Doc
                      </button>
                      <button
                        type="button"
                        disabled={!currentSurface}
                        onClick={() => void handleResetCrop()}
                        className="px-2.5 py-1.5 font-semibold bg-white border border-slate-300 text-red-700 rounded-md hover:bg-red-50 cursor-pointer"
                      >
                        Reset Crop
                      </button>

                      <span className="w-px h-5 bg-slate-300 mx-0.5" />

                      <button
                        type="button"
                        disabled={currentHistory.past.length === 0}
                        onClick={() => void handleUndo()}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold bg-white border border-slate-300 rounded-md disabled:opacity-40 cursor-pointer"
                        title="Undo"
                      >
                        <Undo2 className="w-3.5 h-3.5" />
                        Undo
                      </button>
                      <button
                        type="button"
                        disabled={currentHistory.future.length === 0}
                        onClick={() => void handleRedo()}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold bg-white border border-slate-300 rounded-md disabled:opacity-40 cursor-pointer"
                        title="Redo"
                      >
                        <Redo2 className="w-3.5 h-3.5" />
                        Redo
                      </button>

                      <span className="w-px h-5 bg-slate-300 mx-0.5" />

                      <button
                        type="button"
                        disabled={!currentSurface}
                        onClick={() => void handleRotate90(-90)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold bg-white border border-slate-300 rounded-md hover:bg-slate-100 cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        -90°
                      </button>
                      <button
                        type="button"
                        disabled={!currentSurface}
                        onClick={() => void handleRotate90(90)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold bg-white border border-slate-300 rounded-md hover:bg-slate-100 cursor-pointer"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                        +90°
                      </button>

                      <div className="inline-flex rounded-md border border-slate-300 bg-white overflow-hidden ml-auto">
                        <button
                          type="button"
                          onClick={() => commitChange(activeSide, (prev) => ({ ...prev, cropMode: 'RECT' }))}
                          className={`px-2.5 py-1 font-semibold cursor-pointer ${
                            currentSnap.cropMode === 'RECT' ? 'bg-royalblue text-white' : 'text-slate-700'
                          }`}
                        >
                          Rect
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            commitChange(activeSide, (prev) => ({
                              ...prev,
                              cropMode: 'QUAD',
                              quad: prev.quad || cropRectToQuad(prev.crop),
                            }))
                          }
                          className={`px-2.5 py-1 font-semibold cursor-pointer ${
                            currentSnap.cropMode === 'QUAD' ? 'bg-royalblue text-white' : 'text-slate-700'
                          }`}
                        >
                          4-Corner Perspective
                        </button>
                      </div>
                    </div>

                    {/* PDF Page Selector (if multi-page) + Zoom Controls */}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-slate-600">Aspect:</span>
                        {(Object.keys(ASPECT_PRESET_META) as AspectPresetId[]).map((id) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => handleAspectPreset(id)}
                            className={`px-2 py-1 rounded border font-semibold cursor-pointer ${
                              currentSnap.aspectPreset === id
                                ? 'bg-royalblue text-white border-royalblue'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                            }`}
                          >
                            {ASPECT_PRESET_META[id].label}
                          </button>
                        ))}
                      </div>

                      <div className="flex items-center gap-2">
                        {currentNumPages > 1 && (
                          <label className="inline-flex items-center gap-1 bg-amber-50 border border-amber-300 text-amber-950 font-semibold px-2 py-1 rounded">
                            <span>PDF Page:</span>
                            <select
                              value={currentSnap.pdfPage}
                              onChange={(e) => void handlePdfPageChange(Number(e.target.value))}
                              className="bg-white border border-amber-300 rounded px-1.5 py-0.5 font-mono"
                            >
                              {Array.from({ length: currentNumPages }, (_, i) => i + 1).map((p) => (
                                <option key={p} value={p}>
                                  {p} / {currentNumPages}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}

                        <div className="inline-flex items-center gap-1 bg-white border border-slate-300 rounded px-1.5 py-0.5">
                          <button
                            type="button"
                            aria-label="Zoom out"
                            onClick={() => setStageZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))}
                            className="p-0.5 hover:text-royalblue cursor-pointer"
                          >
                            <ZoomOut className="w-3.5 h-3.5" />
                          </button>
                          <span className="font-mono min-w-[3rem] text-center">{Math.round(stageZoom * 100)}%</span>
                          <button
                            type="button"
                            aria-label="Zoom in"
                            onClick={() => setStageZoom((z) => Math.min(3.0, Math.round((z + 0.25) * 100) / 100))}
                            className="p-0.5 hover:text-royalblue cursor-pointer"
                          >
                            <ZoomIn className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setStageZoom(1)}
                            className="ml-1 text-royalblue font-semibold hover:underline cursor-pointer"
                          >
                            Fit
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Interactive Crop Stage */}
                    {currentSurface ? (
                      <VisualCropStage
                        imageUrl={currentSurface.blobUrl}
                        surfaceWidth={currentSurface.width}
                        surfaceHeight={currentSurface.height}
                        crop={currentSnap.crop}
                        onChange={handleCropChange}
                        quad={currentSnap.quad}
                        onQuadChange={handleQuadChange}
                        cropMode={currentSnap.cropMode}
                        zoom={stageZoom}
                        lockPvcRatio={currentSnap.cropMode === 'RECT' && activeRatioMeta.locked}
                        targetAspectRatio={stageRatio}
                        sideLabel={isPair ? `${activeSide.toUpperCase()} (${targetMm.widthMm}×${targetMm.heightMm}mm)` : `${targetMm.widthMm}×${targetMm.heightMm}mm`}
                        accentColor={activeSide === 'front' ? 'royalblue' : 'saffron'}
                        lowConfidenceWarning={lowConfWarning}
                        onDragStart={handleDragStart}
                        onDragEnd={handleDragEnd}
                        maxHeightVh={fullScreen ? 68 : 54}
                      />
                    ) : (
                      <div className="h-64 bg-slate-100 rounded-xl flex items-center justify-center text-sm text-slate-500">
                        <Loader2 className="w-5 h-5 animate-spin mr-2" />
                        {busyText || 'Preparing image...'}
                      </div>
                    )}
                  </div>

                  {/* Right: Angle, Print Output Settings & Live Preview */}
                  <div className="lg:col-span-4 space-y-3 text-xs">
                    {/* Angle & Perspective Box */}
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-royalblue flex items-center gap-1.5">
                          <SlidersHorizontal className="w-3.5 h-3.5" />
                          Angle &amp; Straighten (-15° to +15°)
                        </span>
                        <button
                          type="button"
                          disabled={!currentSurface || Boolean(busyText)}
                          onClick={() => void handleAutoDeskew()}
                          className="text-[11px] font-bold text-saffron hover:underline cursor-pointer"
                        >
                          Auto Straighten
                        </button>
                      </div>

                      <div className="flex items-center gap-2">
                        <input
                          type="range"
                          min={-15}
                          max={15}
                          step={0.1}
                          value={currentSnap.fineAngleDeg}
                          onChange={(e) => void handleFineAngle(Number(e.target.value))}
                          className="flex-1 accent-royalblue"
                          aria-label="Fine rotation angle"
                        />
                        <input
                          type="number"
                          min={-15}
                          max={15}
                          step={0.5}
                          value={currentSnap.fineAngleDeg}
                          onChange={(e) => void handleFineAngle(Number(e.target.value))}
                          className="w-16 border border-slate-300 rounded px-1.5 py-1 font-mono text-right bg-white"
                          aria-label="Manual angle input degrees"
                        />
                        <span className="font-mono text-slate-600">°</span>
                      </div>
                    </div>

                    {/* Tone Adjustments */}
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-slate-800">Brightness / Contrast / Sharpness</span>
                        {hasSignificantAdjustments(currentSnap.adjustments) && (
                          <button
                            type="button"
                            onClick={() =>
                              commitChange(activeSide, (prev) => ({
                                ...prev,
                                adjustments: { ...NEUTRAL_CARD_ADJUSTMENTS },
                              }))
                            }
                            className="text-royalblue font-semibold hover:underline cursor-pointer"
                          >
                            Reset
                          </button>
                        )}
                      </div>
                      <label className="flex items-center gap-2">
                        <span className="w-16 text-slate-600">Brightness</span>
                        <input
                          type="range"
                          min={-40}
                          max={40}
                          value={currentSnap.adjustments.brightness}
                          onChange={(e) =>
                            commitChange(activeSide, (prev) => ({
                              ...prev,
                              adjustments: { ...prev.adjustments, brightness: Number(e.target.value) },
                            }), { skipHistory: true })
                          }
                          className="flex-1 accent-royalblue"
                        />
                        <span className="w-7 text-right font-mono">{currentSnap.adjustments.brightness}</span>
                      </label>
                      <label className="flex items-center gap-2">
                        <span className="w-16 text-slate-600">Contrast</span>
                        <input
                          type="range"
                          min={-40}
                          max={40}
                          value={currentSnap.adjustments.contrast}
                          onChange={(e) =>
                            commitChange(activeSide, (prev) => ({
                              ...prev,
                              adjustments: { ...prev.adjustments, contrast: Number(e.target.value) },
                            }), { skipHistory: true })
                          }
                          className="flex-1 accent-royalblue"
                        />
                        <span className="w-7 text-right font-mono">{currentSnap.adjustments.contrast}</span>
                      </label>
                      <label className="flex items-center gap-2">
                        <span className="w-16 text-slate-600">Sharpness</span>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={2}
                          value={currentSnap.adjustments.sharpness}
                          onChange={(e) =>
                            commitChange(activeSide, (prev) => ({
                              ...prev,
                              adjustments: { ...prev.adjustments, sharpness: Number(e.target.value) },
                            }), { skipHistory: true })
                          }
                          className="flex-1 accent-royalblue"
                        />
                        <span className="w-7 text-right font-mono">{currentSnap.adjustments.sharpness}</span>
                      </label>
                    </div>

                    {/* Output Target / Size / DPI */}
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2.5">
                      <span className="font-bold text-royalblue block">Print Output Size &amp; DPI</span>
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          aria-label="Output print target"
                          value={currentSnap.outputTarget}
                          onChange={(e) => {
                            const nextTarget = e.target.value as OutputTargetId;
                            const nextOrient: PageOrientation =
                              nextTarget === 'A4' || nextTarget === 'PHOTO_4X6' ? 'PORTRAIT' : 'LANDSCAPE';
                            const nextAspect: AspectPresetId =
                              nextTarget === 'PVC_85_6X54' || nextTarget === 'PVC_EPSON_86X54'
                                ? 'PVC_85_6X54'
                                : nextTarget === 'PHOTO_4X6'
                                  ? 'PHOTO_4X6'
                                  : nextTarget === 'A4'
                                    ? 'A4'
                                    : 'ORIGINAL';
                            commitChange(activeSide, (prev) => ({
                              ...prev,
                              outputTarget: nextTarget,
                              orientation: nextOrient,
                              aspectPreset: nextAspect,
                              a4MarginMm: nextTarget === 'A4' ? 8 : 0,
                            }));
                          }}
                          className="border border-slate-300 rounded px-2 py-1.5 bg-white font-semibold"
                        >
                          <option value="PVC_85_6X54">PVC 85.6×54 mm</option>
                          <option value="PVC_EPSON_86X54">Epson 86×54 mm</option>
                          <option value="PHOTO_4X6">4×6 inch Photo</option>
                          <option value="A4">A4 (210×297 mm)</option>
                          <option value="FREE">Free / Original</option>
                        </select>

                        <select
                          aria-label="Output DPI"
                          value={currentSnap.outputDpi}
                          onChange={(e) =>
                            commitChange(activeSide, (prev) => ({
                              ...prev,
                              outputDpi: Number(e.target.value) as OutputDpi,
                            }))
                          }
                          className="border border-slate-300 rounded px-2 py-1.5 bg-white font-mono"
                        >
                          <option value={300}>300 DPI</option>
                          <option value={600} disabled={currentSnap.outputTarget === 'A4'}>
                            600 DPI {currentSnap.outputTarget === 'A4' ? '(PVC/4×6)' : ''}
                          </option>
                        </select>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <div className="inline-flex rounded border border-slate-300 bg-white overflow-hidden">
                          <button
                            type="button"
                            onClick={() => commitChange(activeSide, (prev) => ({ ...prev, orientation: 'PORTRAIT' }))}
                            className={`px-2 py-1 font-semibold cursor-pointer ${
                              currentSnap.orientation === 'PORTRAIT' ? 'bg-royalblue text-white' : 'text-slate-700'
                            }`}
                          >
                            Portrait
                          </button>
                          <button
                            type="button"
                            onClick={() => commitChange(activeSide, (prev) => ({ ...prev, orientation: 'LANDSCAPE' }))}
                            className={`px-2 py-1 font-semibold cursor-pointer ${
                              currentSnap.orientation === 'LANDSCAPE' ? 'bg-royalblue text-white' : 'text-slate-700'
                            }`}
                          >
                            Landscape
                          </button>
                        </div>

                        {currentSnap.outputTarget === 'A4' && (
                          <label className="inline-flex items-center gap-1">
                            <span>Margin</span>
                            <input
                              type="number"
                              min={0}
                              max={30}
                              value={currentSnap.a4MarginMm}
                              onChange={(e) =>
                                commitChange(activeSide, (prev) => ({
                                  ...prev,
                                  a4MarginMm: Math.max(0, Math.min(30, Number(e.target.value) || 0)),
                                }))
                              }
                              className="w-12 border border-slate-300 rounded px-1 py-0.5 font-mono text-right bg-white"
                            />
                            <span>mm</span>
                          </label>
                        )}
                      </div>

                      <p className="font-mono text-[11px] text-slate-600">
                        Exact: {targetMm.widthMm}×{targetMm.heightMm} mm · {targetPx.width}×{targetPx.height} px
                        {lowRes ? ` · Src ~${lowRes.effectiveDpi} DPI` : ''}
                      </p>
                    </div>

                    {/* Side-by-side Live Preview Cards */}
                    <div className={`grid ${isPair ? 'grid-cols-2' : 'grid-cols-1'} gap-2`}>
                      <div
                        onClick={() => setActiveSide('front')}
                        className={`border rounded-lg p-1.5 cursor-pointer bg-white ${
                          activeSide === 'front' ? 'border-royalblue ring-1 ring-royalblue/30' : 'border-slate-200'
                        }`}
                      >
                        <p className="text-[10px] font-bold text-royalblue mb-1">
                          {isPair ? 'Front Output' : 'Final Output Preview'}
                        </p>
                        <div className="aspect-[1.58/1] bg-slate-100 rounded overflow-hidden flex items-center justify-center">
                          {frontPreviewUrl ? (
                            <img src={frontPreviewUrl} alt="Edited front output" className="w-full h-full object-contain" />
                          ) : (
                            <span className="text-[10px] text-slate-400">Rendering…</span>
                          )}
                        </div>
                      </div>

                      {isPair && (
                        <div
                          onClick={() => setActiveSide('back')}
                          className={`border rounded-lg p-1.5 cursor-pointer bg-white ${
                            activeSide === 'back' ? 'border-saffron ring-1 ring-saffron/30' : 'border-slate-200'
                          }`}
                        >
                          <p className="text-[10px] font-bold text-saffron mb-1">Back Output</p>
                          <div className="aspect-[1.58/1] bg-slate-100 rounded overflow-hidden flex items-center justify-center">
                            {backPreviewUrl ? (
                              <img src={backPreviewUrl} alt="Edited back output" className="w-full h-full object-contain" />
                            ) : (
                              <span className="text-[10px] text-slate-400">Rendering…</span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* BEFORE / AFTER COMPARISON */}
              {viewMode === 'COMPARE' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="border border-slate-200 rounded-xl p-3 bg-slate-50 space-y-2">
                    <p className="text-xs font-bold text-slate-700">
                      Original Uploaded ({activeSide.toUpperCase()}) — Preserved Untouched
                    </p>
                    <div className="h-[52vh] bg-white border border-slate-200 rounded-lg flex items-center justify-center p-2">
                      {currentOriginalUrl ? (
                        <img src={currentOriginalUrl} alt="Original before edit" className="max-w-full max-h-full object-contain" />
                      ) : (
                        <span className="text-xs text-slate-400">No preview</span>
                      )}
                    </div>
                  </div>
                  <div className="border border-royalblue/40 rounded-xl p-3 bg-blue-50/30 space-y-2">
                    <p className="text-xs font-bold text-royalblue">
                      Edited Final Output ({activeSide.toUpperCase()}) — {targetMm.widthMm}×{targetMm.heightMm} mm
                    </p>
                    <div className="h-[52vh] bg-white border border-slate-200 rounded-lg flex items-center justify-center p-2">
                      {(activeSide === 'front' ? frontPreviewUrl : backPreviewUrl) ? (
                        <img
                          src={activeSide === 'front' ? frontPreviewUrl : backPreviewUrl}
                          alt="Edited after preview"
                          className="max-w-full max-h-full object-contain"
                        />
                      ) : (
                        <span className="text-xs text-slate-400">Rendering…</span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* FINAL PRINT PREVIEW */}
              {viewMode === 'FINAL_PREVIEW' && (
                <div className="space-y-4">
                  <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs text-amber-950 flex items-center justify-between flex-wrap gap-2">
                    <span className="font-extrabold tracking-wide text-royalblue">
                      FINAL PRINT PREVIEW – CONFIRM PRINT
                    </span>
                    <span className="font-mono">
                      {targetMm.widthMm} × {targetMm.heightMm} mm · {currentSnap.orientation} · {targetPx.width}×{targetPx.height} px
                    </span>
                  </div>

                  <div className={`grid grid-cols-1 ${isPair ? 'md:grid-cols-2' : ''} gap-5`}>
                    <div className="border border-slate-200 rounded-xl p-4 bg-slate-50 space-y-2">
                      <p className="text-xs font-bold text-royalblue">
                        {isPair ? 'FRONT SIDE' : 'FINAL DOCUMENT'} — {buildSummary(frontSnap)}
                      </p>
                      <div className="h-[46vh] bg-white border border-slate-300 rounded-lg flex items-center justify-center p-3">
                        {frontPreviewUrl ? (
                          <img src={frontPreviewUrl} alt="Final print preview front" className="max-w-full max-h-full object-contain shadow-xs" />
                        ) : (
                          <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
                        )}
                      </div>
                    </div>

                    {isPair && (
                      <div className="border border-slate-200 rounded-xl p-4 bg-slate-50 space-y-2">
                        <p className="text-xs font-bold text-saffron">
                          BACK SIDE — {buildSummary(backSnap)}
                        </p>
                        <div className="h-[46vh] bg-white border border-slate-300 rounded-lg flex items-center justify-center p-3">
                          {backPreviewUrl ? (
                            <img src={backPreviewUrl} alt="Final print preview back" className="max-w-full max-h-full object-contain shadow-xs" />
                          ) : (
                            <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer Confirm Bar */}
        <footer className="bg-white border-t border-slate-200 px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-slate-600">
            {busyText ? (
              <span className="inline-flex items-center gap-1.5 text-royalblue font-semibold">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                {busyText}
              </span>
            ) : (
              <span>
                No auto-print · Original uploaded file stays untouched. Clicking confirm saves the exact cropped/aligned file.
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2 text-xs sm:text-sm font-semibold text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!frontSurface || confirming || Boolean(pdfPasswordNeeded)}
              onClick={() => void handleConfirmSave()}
              className="inline-flex items-center gap-2 bg-saffron hover:bg-saffron-dark disabled:opacity-50 text-white text-xs sm:text-sm font-extrabold px-5 py-2.5 rounded-lg cursor-pointer"
            >
              {confirming ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              {viewMode === 'FINAL_PREVIEW' ? 'FINAL PRINT PREVIEW – CONFIRM PRINT' : 'Confirm & Save Edited File'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
};
