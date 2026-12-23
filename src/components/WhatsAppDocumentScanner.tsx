import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  Crop,
  Download,
  Eye,
  FileArchive,
  FileImage,
  FileText,
  IdCard,
  Loader2,
  Printer,
  RotateCcw,
  RotateCw,
  ScanLine,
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
  detectLocalFileType,
  formatBytes,
  loadHtmlImageFromFile,
  openLocalPdfDocument,
  RotationDegrees,
} from '../lib/aadhaarPvcEngine';
import { apiRequest, formatRupees } from '../lib/api';
import { NEUTRAL_CARD_ADJUSTMENTS, quadToBoundingCrop } from '../lib/pvcImageProcessing';
import {
  A4LayoutPlan,
  A4Orientation,
  autoDetectDocumentOnImage,
  CombinedA4Item,
  computeA4OnePageLayout,
  createStoredZipBytes,
  exportScannedJpgBytes300Dpi,
  FULL_IMAGE_QUAD,
  generateCombinedA4PdfBytes,
  renderScannedDocumentToCanvas,
  ScanFilterMode,
  ScannerDocDetection,
  ScannerLayoutMode,
  ScannerPageEditState,
  validateScannerUploadMeta,
} from '../lib/whatsappScannerEngine';
import type { ActiveCustomerOrderSession } from '../types';
import { VisualCropStage } from './VisualCropStage';

interface ScannedImageDocItem {
  kind: 'IMAGE';
  id: string;
  file: File; // original file preserved completely untouched
  name: string;
  originalUrl: string;
  image: HTMLImageElement;
  edit: ScannerPageEditState;
  undoStack: ScannerPageEditState[];
  detection: ScannerDocDetection | null;
  isIdCardSide: 'NONE' | 'FRONT' | 'BACK';
  previewUrl: string; // processed thumbnail/preview blob URL
  processedWidth: number;
  processedHeight: number;
  rotatedPreviewUrl: string; // full rotated (uncropped) image URL for VisualCropStage
  rotatedWidth: number;
  rotatedHeight: number;
  selected: boolean;
}

interface ScannedPdfPageItem {
  kind: 'PDF_PAGE';
  id: string;
  file: File; // original untouched PDF file
  sourcePdfId: string;
  sourcePdfBytes: Uint8Array; // shared original bytes for lossless vector export
  sourcePdfName: string;
  sourcePageNumber: number; // 1-based
  sourcePageCount: number;
  name: string;
  rotation: RotationDegrees;
  originalUrl: string; // crisp unrotated PDF.js thumbnail URL
  previewUrl: string; // rotated PDF.js thumbnail URL for UI preview
  pageWidthPt: number;
  pageHeightPt: number;
  processedWidth: number; // effective display width (respecting rotation)
  processedHeight: number; // effective display height (respecting rotation)
  isIdCardSide: 'NONE';
  selected: boolean;
}

type ScannedDocItem = ScannedImageDocItem | ScannedPdfPageItem;

interface UploadedPdfSource {
  id: string;
  file: File;
  name: string;
  pageCount: number;
}

type WorkflowStep = 'UPLOAD' | 'SCAN' | 'EDIT' | 'PREVIEW' | 'EXPORT';

interface WhatsAppDocumentScannerProps {
  isAdmin?: boolean;
  adminToken?: string;
  pricePerSheetPaise?: number;
  brotherPrinterName?: string;
  agentOnline?: boolean;
  brotherOnline?: boolean;
  onOrderCreated?: (session: ActiveCustomerOrderSession) => void;
  onRefreshDashboard?: () => void;
}

const STEPS: Array<{ id: WorkflowStep; label: string; hi: string }> = [
  { id: 'UPLOAD', label: '1. Upload', hi: 'अपलोड' },
  { id: 'SCAN', label: '2. Scan', hi: 'स्कैन' },
  { id: 'EDIT', label: '3. Crop & Adjust', hi: 'क्रॉप/एडजस्ट' },
  { id: 'PREVIEW', label: '4. Preview', hi: 'प्रीव्यू' },
  { id: 'EXPORT', label: '5. Download / Print', hi: 'डाउनलोड/प्रिंट' },
];

const FILTER_OPTIONS: Array<{ id: ScanFilterMode; label: string; desc: string }> = [
  { id: 'ORIGINAL', label: 'Original', desc: 'Untouched colors' },
  { id: 'MAGIC', label: 'Magic', desc: 'Bright white paper, vivid ink & photos' },
  { id: 'BW', label: 'B&W', desc: 'Sharp laser-ready black & white' },
  { id: 'CLEAR_TEXT', label: 'Clear Text', desc: 'Clean grayscale, sharp text' },
];

function cloneEdit(edit: ScannerPageEditState): ScannerPageEditState {
  return {
    rotation: edit.rotation,
    quad: {
      tl: { ...edit.quad.tl },
      tr: { ...edit.quad.tr },
      br: { ...edit.quad.br },
      bl: { ...edit.quad.bl },
    },
    filterMode: edit.filterMode,
    adjustments: { ...edit.adjustments },
  };
}

function buildRotatedSourceData(img: HTMLImageElement, rotation: RotationDegrees): Promise<{
  url: string;
  width: number;
  height: number;
}> {
  return new Promise((resolve, reject) => {
    const rotW = rotation === 90 || rotation === 270 ? img.naturalHeight : img.naturalWidth;
    const rotH = rotation === 90 || rotation === 270 ? img.naturalWidth : img.naturalHeight;
    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(rotW, rotH));
    const w = Math.max(1, Math.round(rotW * scale));
    const h = Math.max(1, Math.round(rotH * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) {
      reject(new Error('CANVAS_CONTEXT_UNAVAILABLE'));
      return;
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    if (rotation === 90 || rotation === 270) {
      ctx.drawImage(img, -h / 2, -w / 2, h, w);
    } else {
      ctx.drawImage(img, -w / 2, -h / 2, w, h);
    }
    ctx.restore();
    c.toBlob(
      (blob) => {
        c.width = 0;
        c.height = 0;
        if (!blob) reject(new Error('ROTATE_RENDER_FAILED'));
        else resolve({ url: URL.createObjectURL(blob), width: w, height: h });
      },
      'image/jpeg',
      0.92,
    );
  });
}

function canvasToObjectUrl(canvas: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new Error('PREVIEW_BLOB_FAILED'));
        else resolve(URL.createObjectURL(blob));
      },
      'image/jpeg',
      0.92,
    );
  });
}

function buildRotatedThumbnailFromUrl(imgUrl: string, rotation: RotationDegrees): Promise<{
  url: string;
  width: number;
  height: number;
}> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      buildRotatedSourceData(img, rotation).then(resolve).catch(reject);
    };
    img.onerror = () => reject(new Error('THUMBNAIL_ROTATE_FAILED'));
    img.src = imgUrl;
  });
}

function triggerDownload(blobUrl: string, filename: string) {
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export const WhatsAppDocumentScanner: React.FC<WhatsAppDocumentScannerProps> = ({
  isAdmin = false,
  adminToken = '',
  pricePerSheetPaise = 1000,
  brotherPrinterName = 'Brother DCP-B7640DWB',
  agentOnline = false,
  brotherOnline = false,
  onOrderCreated,
  onRefreshDashboard,
}) => {
  const [step, setStep] = useState<WorkflowStep>('UPLOAD');
  const [docs, setDocs] = useState<ScannedDocItem[]>([]);
  const [pdfSources, setPdfSources] = useState<UploadedPdfSource[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [isDragging, setIsDragging] = useState(false);

  // Edit stage view state
  const [stageZoom, setStageZoom] = useState(1);
  const [showCompareOriginal, setShowCompareOriginal] = useState(false);
  const [activePreviewPageIndex, setActivePreviewPageIndex] = useState(0);

  // A4 Layout options
  const [layoutMode, setLayoutMode] = useState<ScannerLayoutMode>('ONE_PAGE');
  const [orientation, setOrientation] = useState<A4Orientation>('PORTRAIT');
  const [marginMm, setMarginMm] = useState<number>(8);
  const [spacingMm, setSpacingMm] = useState<number>(6);
  const [idCardFrontBackMode, setIdCardFrontBackMode] = useState<boolean>(false);

  // Print options (zero auto-print — requires explicit user submission or admin authorization)
  const [copies, setCopies] = useState<number>(1);
  const [printMode, setPrintMode] = useState<'SIMPLEX' | 'DUPLEX'>('SIMPLEX');
  const [customerName, setCustomerName] = useState('');
  const [customerMobile, setCustomerMobile] = useState('');
  const [adminPaymentMode, setAdminPaymentMode] = useState<'CASH' | 'UPI_QR' | 'UNPAID'>('CASH');

  // Generated preview/export artifacts
  const [a4PreviewUrl, setA4PreviewUrl] = useState<string>('');
  const [busyText, setBusyText] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const trackedUrlsRef = useRef<Set<string>>(new Set());
  const trackUrl = (url: string) => {
    if (url) trackedUrlsRef.current.add(url);
    return url;
  };
  const revokeUrl = (url?: string | null) => {
    if (!url) return;
    URL.revokeObjectURL(url);
    trackedUrlsRef.current.delete(url);
  };

  useEffect(() => {
    return () => {
      trackedUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
      trackedUrlsRef.current.clear();
    };
  }, []);

  const activeDocs = useMemo(() => docs.filter((d) => d.selected), [docs]);
  const imageDocs = useMemo(
    () => activeDocs.filter((d): d is ScannedImageDocItem => d.kind === 'IMAGE'),
    [activeDocs],
  );
  const pdfPageDocs = useMemo(
    () => activeDocs.filter((d): d is ScannedPdfPageItem => d.kind === 'PDF_PAGE'),
    [activeDocs],
  );

  const selectedDoc = useMemo(
    () => docs.find((d) => d.id === selectedId) || activeDocs[0] || docs[0] || null,
    [docs, activeDocs, selectedId],
  );

  const rerenderDocOutputs = useCallback(
    async (
      item: Pick<ScannedImageDocItem, 'image' | 'edit' | 'rotatedPreviewUrl' | 'rotatedWidth' | 'rotatedHeight'>,
      rotationChanged: boolean,
    ) => {
      let rotatedPreviewUrl = item.rotatedPreviewUrl;
      let rotatedWidth = item.rotatedWidth;
      let rotatedHeight = item.rotatedHeight;

      if (rotationChanged || !rotatedPreviewUrl) {
        const rotData = await buildRotatedSourceData(item.image, item.edit.rotation);
        trackUrl(rotData.url);
        rotatedPreviewUrl = rotData.url;
        rotatedWidth = rotData.width;
        rotatedHeight = rotData.height;
      }

      const canvas = renderScannedDocumentToCanvas(item.image, item.edit, 1000);
      const previewUrl = trackUrl(await canvasToObjectUrl(canvas));
      const processedWidth = canvas.width;
      const processedHeight = canvas.height;
      canvas.width = 0;
      canvas.height = 0;

      return { rotatedPreviewUrl, rotatedWidth, rotatedHeight, previewUrl, processedWidth, processedHeight };
    },
    [],
  );

  const handleUploadFiles = async (fileList: File[]) => {
    if (fileList.length === 0) return;
    setErrorMsg('');
    setStatusMsg('');
    setBusyText(`Loading ${fileList.length} selected file${fileList.length > 1 ? 's' : ''} privately...`);

    const added: ScannedDocItem[] = [];
    const addedPdfSources: UploadedPdfSource[] = [];
    const rejected: string[] = [];
    let imageAddedCount = 0;
    let pdfFileAddedCount = 0;
    let pdfPageAddedCount = 0;

    try {
      for (const file of fileList) {
        let kind: 'pdf' | 'jpeg' | 'png';
        try {
          kind = await detectLocalFileType(file);
        } catch {
          rejected.push(`${file.name} (unsupported file — only JPG, JPEG, PNG, and PDF are allowed)`);
          continue;
        }

        const validation = validateScannerUploadMeta({
          filename: file.name,
          sizeBytes: file.size,
          detectedKind: kind,
        });
        if (!validation.ok) {
          rejected.push(`${file.name} (${validation.reason})`);
          continue;
        }

        if (kind === 'pdf') {
          setBusyText(`Reading PDF pages from ${file.name} (original quality preserved)...`);
          const pdfBytes = new Uint8Array(await file.arrayBuffer());
          let pdfDoc: Awaited<ReturnType<typeof openLocalPdfDocument>> | null = null;
          try {
            pdfDoc = await openLocalPdfDocument(pdfBytes);
            const sourcePdfId = crypto.randomUUID();
            const pageCount = pdfDoc.numPages;
            if (pageCount < 1) {
              rejected.push(`${file.name} (PDF has no pages)`);
              continue;
            }
            if (pageCount > 100) {
              rejected.push(`${file.name} (${pageCount} pages exceeds 100-page browser limit)`);
              continue;
            }

            addedPdfSources.push({
              id: sourcePdfId,
              file,
              name: file.name,
              pageCount,
            });

            for (let p = 1; p <= pageCount; p++) {
              setBusyText(`Rendering thumbnail ${p}/${pageCount} for ${file.name}...`);
              const page = await pdfDoc.doc.getPage(p);
              const baseVp = page.getViewport({ scale: 1 });
              // Crisp thumbnail only — actual PDF export embeds original untouched vector page
              const thumbScale = Math.min(2.0, Math.max(0.7, 900 / Math.max(baseVp.width, baseVp.height)));
              const vp = page.getViewport({ scale: thumbScale });
              const c = document.createElement('canvas');
              c.width = Math.max(1, Math.round(vp.width));
              c.height = Math.max(1, Math.round(vp.height));
              const ctx = c.getContext('2d');
              if (!ctx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
              ctx.fillStyle = '#FFFFFF';
              ctx.fillRect(0, 0, c.width, c.height);
              await page.render({ canvasContext: ctx, viewport: vp, canvas: c }).promise;
              const thumbUrl = trackUrl(await canvasToObjectUrl(c));
              c.width = 0;
              c.height = 0;
              page.cleanup();

              added.push({
                kind: 'PDF_PAGE',
                id: crypto.randomUUID(),
                file,
                sourcePdfId,
                sourcePdfBytes: pdfBytes,
                sourcePdfName: file.name,
                sourcePageNumber: p,
                sourcePageCount: pageCount,
                name: pageCount > 1 ? `${file.name} (Page ${p}/${pageCount})` : file.name,
                rotation: 0,
                originalUrl: thumbUrl,
                previewUrl: thumbUrl,
                pageWidthPt: baseVp.width,
                pageHeightPt: baseVp.height,
                processedWidth: Math.round(baseVp.width),
                processedHeight: Math.round(baseVp.height),
                isIdCardSide: 'NONE',
                selected: true,
              });
              pdfPageAddedCount += 1;
            }
            pdfFileAddedCount += 1;
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Unable to read PDF';
            if (msg === 'PDF_PASSWORD_REQUIRED' || msg === 'PDF_PASSWORD_INCORRECT') {
              rejected.push(`${file.name} (password-protected PDF — please unlock it before uploading)`);
            } else {
              rejected.push(`${file.name} (could not read PDF: ${msg})`);
            }
          } finally {
            if (pdfDoc) await pdfDoc.destroy();
          }
          continue;
        }

        // Standard WhatsApp JPG/JPEG/PNG image upload (unchanged local workflow)
        try {
          const loaded = await loadHtmlImageFromFile(file);
          trackUrl(loaded.objectUrl);

          const defaultEdit: ScannerPageEditState = {
            rotation: 0,
            quad: {
              tl: { ...FULL_IMAGE_QUAD.tl },
              tr: { ...FULL_IMAGE_QUAD.tr },
              br: { ...FULL_IMAGE_QUAD.br },
              bl: { ...FULL_IMAGE_QUAD.bl },
            },
            filterMode: 'ORIGINAL',
            adjustments: { ...NEUTRAL_CARD_ADJUSTMENTS },
          };

          const rotData = await buildRotatedSourceData(loaded.image, 0);
          trackUrl(rotData.url);

          added.push({
            kind: 'IMAGE',
            id: crypto.randomUUID(),
            file,
            name: file.name,
            originalUrl: loaded.objectUrl,
            image: loaded.image,
            edit: defaultEdit,
            undoStack: [],
            detection: null,
            isIdCardSide: 'NONE',
            previewUrl: rotData.url,
            processedWidth: rotData.width,
            processedHeight: rotData.height,
            rotatedPreviewUrl: rotData.url,
            rotatedWidth: rotData.width,
            rotatedHeight: rotData.height,
            selected: true,
          });
          imageAddedCount += 1;
        } catch {
          rejected.push(`${file.name} (could not decode image)`);
        }
      }

      if (addedPdfSources.length > 0) {
        setPdfSources((prev) => [...prev, ...addedPdfSources]);
      }

      if (added.length > 0) {
        const hadDocs = docs.length > 0;
        setDocs((prev) => {
          const next = [...prev, ...added];
          if (!selectedId) setSelectedId(added[0].id);
          return next;
        });
        // If customer starts directly with a multi-page PDF, default view to Multi-Page A4 so text stays full size
        if (!hadDocs && pdfPageAddedCount > 1) {
          setLayoutMode('MULTI_PAGE');
        }
        const parts: string[] = [];
        if (imageAddedCount > 0) {
          parts.push(`${imageAddedCount} image${imageAddedCount > 1 ? 's' : ''}`);
        }
        if (pdfFileAddedCount > 0) {
          parts.push(
            `${pdfFileAddedCount} PDF${pdfFileAddedCount > 1 ? 's' : ''} (${pdfPageAddedCount} page${pdfPageAddedCount > 1 ? 's' : ''}, original vector quality preserved)`,
          );
        }
        setStatusMsg(
          `Loaded ${parts.join(' and ')} locally. You can select/deselect PDF pages, reorder items, auto-scan photos, or go directly to Preview & Download.`,
        );
      }
      if (rejected.length > 0) {
        setErrorMsg(`Skipped invalid file(s): ${rejected.join(', ')}`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load uploaded files');
    } finally {
      setBusyText('');
    }
  };

  const handleMoveDoc = (idx: number, delta: -1 | 1) => {
    setDocs((prev) => {
      const target = idx + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  };

  const handleMoveActiveDoc = (docId: string, delta: -1 | 1) => {
    const idx = docs.findIndex((d) => d.id === docId);
    if (idx === -1) return;
    handleMoveDoc(idx, delta);
  };

  const handleTogglePdfPageSelected = (docId: string) => {
    setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, selected: !d.selected } : d)));
  };

  const handleSetAllPagesForPdf = (sourcePdfId: string, selected: boolean) => {
    setDocs((prev) =>
      prev.map((d) => (d.kind === 'PDF_PAGE' && d.sourcePdfId === sourcePdfId ? { ...d, selected } : d)),
    );
  };

  const handleRemovePdfSource = (sourcePdfId: string) => {
    setDocs((prev) => {
      const toRemove = prev.filter((d) => d.kind === 'PDF_PAGE' && d.sourcePdfId === sourcePdfId);
      toRemove.forEach((target) => {
        revokeUrl(target.originalUrl);
        if (target.previewUrl !== target.originalUrl) revokeUrl(target.previewUrl);
      });
      const next = prev.filter((d) => !(d.kind === 'PDF_PAGE' && d.sourcePdfId === sourcePdfId));
      if (toRemove.some((t) => t.id === selectedId)) {
        setSelectedId(next[0]?.id || '');
      }
      return next;
    });
    setPdfSources((prev) => prev.filter((s) => s.id !== sourcePdfId));
  };

  const handleRotatePdfPage = async (docId: string, deltaDeg: -90 | 90) => {
    const target = docs.find((d) => d.id === docId && d.kind === 'PDF_PAGE') as ScannedPdfPageItem | undefined;
    if (!target) return;
    const nextRot = ((((target.rotation + deltaDeg) % 360) + 360) % 360) as RotationDegrees;
    try {
      const rotated =
        nextRot === 0
          ? {
              url: target.originalUrl,
              width: Math.round(target.pageWidthPt),
              height: Math.round(target.pageHeightPt),
            }
          : await buildRotatedThumbnailFromUrl(target.originalUrl, nextRot);
      if (nextRot !== 0) trackUrl(rotated.url);
      const swapped = nextRot === 90 || nextRot === 270;
      setDocs((prev) =>
        prev.map((d) => {
          if (d.id !== docId || d.kind !== 'PDF_PAGE') return d;
          return {
            ...d,
            rotation: nextRot,
            previewUrl: rotated.url,
            processedWidth: swapped ? Math.round(d.pageHeightPt) : Math.round(d.pageWidthPt),
            processedHeight: swapped ? Math.round(d.pageWidthPt) : Math.round(d.pageHeightPt),
          };
        }),
      );
    } catch {
      setErrorMsg('Could not rotate PDF page preview.');
    }
  };

  const handleRemoveDoc = (id: string) => {
    setDocs((prev) => {
      const target = prev.find((d) => d.id === id);
      if (target) {
        revokeUrl(target.originalUrl);
        if (target.previewUrl !== target.originalUrl) revokeUrl(target.previewUrl);
        if (target.kind === 'IMAGE' && target.rotatedPreviewUrl !== target.previewUrl) {
          revokeUrl(target.rotatedPreviewUrl);
        }
      }
      const next = prev.filter((d) => d.id !== id);
      if (target?.kind === 'PDF_PAGE') {
        const stillHasPdf = next.some((d) => d.kind === 'PDF_PAGE' && d.sourcePdfId === target.sourcePdfId);
        if (!stillHasPdf) {
          setPdfSources((ps) => ps.filter((s) => s.id !== target.sourcePdfId));
        }
      }
      if (selectedId === id) setSelectedId(next[0]?.id || '');
      return next;
    });
  };

  const handleAutoScanAll = async () => {
    if (activeDocs.length === 0) return;
    if (imageDocs.length === 0) {
      setStatusMsg('All uploaded pages are PDFs — original vector quality is preserved automatically. Proceed to Preview & Download.');
      setStep('PREVIEW');
      return;
    }

    setErrorMsg('');
    setBusyText('Detecting document edges & 4 corners locally on uploaded images...');
    let manualCount = 0;
    let detectedCount = 0;

    try {
      const updated = await Promise.all(
        docs.map(async (item) => {
          if (item.kind !== 'IMAGE' || !item.selected) return item;
          const det = await autoDetectDocumentOnImage(item.image, item.edit.rotation);
          const nextEdit = cloneEdit(item.edit);
          const prevSnapshot = cloneEdit(item.edit);

          if (!det.manualCropRequired) {
            nextEdit.quad = det.quad;
            nextEdit.filterMode = item.edit.filterMode === 'ORIGINAL' ? 'MAGIC' : item.edit.filterMode;
            detectedCount++;
          } else {
            manualCount++;
            nextEdit.quad = det.quad;
          }

          const rendered = await rerenderDocOutputs({ ...item, edit: nextEdit }, false);
          return {
            ...item,
            edit: nextEdit,
            undoStack: [...item.undoStack.slice(-9), prevSnapshot],
            detection: det,
            previewUrl: rendered.previewUrl,
            processedWidth: rendered.processedWidth,
            processedHeight: rendered.processedHeight,
            rotatedPreviewUrl: rendered.rotatedPreviewUrl,
            rotatedWidth: rendered.rotatedWidth,
            rotatedHeight: rendered.rotatedHeight,
          };
        }),
      );

      setDocs(updated);
      const pdfNote = pdfPageDocs.length > 0 ? ` (${pdfPageDocs.length} PDF page(s) kept lossless without re-rasterizing)` : '';
      if (manualCount > 0) {
        setStatusMsg(
          `Auto Scan complete: ${detectedCount} image(s) detected cleanly, ${manualCount} flagged for Manual Crop${pdfNote}.`,
        );
        const firstLow = updated.find((d) => d.kind === 'IMAGE' && d.detection?.manualCropRequired);
        if (firstLow) setSelectedId(firstLow.id);
        setStep('EDIT');
      } else {
        setStatusMsg(
          `Auto Scan complete: all ${detectedCount} image(s) cropped & perspective-aligned locally with Magic mode${pdfNote}.`,
        );
        setStep('PREVIEW');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Auto scan failed');
    } finally {
      setBusyText('');
    }
  };

  const applyEditMutation = useCallback(
    async (
      docId: string,
      mutator: (prevEdit: ScannerPageEditState) => ScannerPageEditState,
      options?: { pushUndo?: boolean; rotationChanged?: boolean },
    ) => {
      const target = docs.find((d): d is ScannedImageDocItem => d.id === docId && d.kind === 'IMAGE');
      if (!target) return;
      const pushUndo = options?.pushUndo ?? true;
      const nextEdit = mutator(cloneEdit(target.edit));
      const rendered = await rerenderDocOutputs(
        { ...target, edit: nextEdit },
        Boolean(options?.rotationChanged),
      );

      setDocs((prev) =>
        prev.map((d) => {
          if (d.id !== docId || d.kind !== 'IMAGE') return d;
          return {
            ...d,
            edit: nextEdit,
            undoStack: pushUndo ? [...d.undoStack.slice(-11), cloneEdit(d.edit)] : d.undoStack,
            previewUrl: rendered.previewUrl,
            processedWidth: rendered.processedWidth,
            processedHeight: rendered.processedHeight,
            rotatedPreviewUrl: rendered.rotatedPreviewUrl,
            rotatedWidth: rendered.rotatedWidth,
            rotatedHeight: rendered.rotatedHeight,
          };
        }),
      );
    },
    [docs, rerenderDocOutputs],
  );

  const handleUndo = async (docId: string) => {
    const target = docs.find((d): d is ScannedImageDocItem => d.id === docId && d.kind === 'IMAGE');
    if (!target || target.undoStack.length === 0) return;
    const prevEdit = target.undoStack[target.undoStack.length - 1];
    const rotationChanged = prevEdit.rotation !== target.edit.rotation;
    const rendered = await rerenderDocOutputs({ ...target, edit: prevEdit }, rotationChanged);
    setDocs((prev) =>
      prev.map((d) => {
        if (d.id !== docId || d.kind !== 'IMAGE') return d;
        return {
          ...d,
          edit: prevEdit,
          undoStack: d.undoStack.slice(0, -1),
          previewUrl: rendered.previewUrl,
          processedWidth: rendered.processedWidth,
          processedHeight: rendered.processedHeight,
          rotatedPreviewUrl: rendered.rotatedPreviewUrl,
          rotatedWidth: rendered.rotatedWidth,
          rotatedHeight: rendered.rotatedHeight,
        };
      }),
    );
    setStatusMsg('Undid last change.');
  };

  const handleResetDoc = async (docId: string) => {
    const target = docs.find((d): d is ScannedImageDocItem => d.id === docId && d.kind === 'IMAGE');
    if (!target) return;
    const resetEdit: ScannerPageEditState = {
      rotation: 0,
      quad: {
        tl: { ...FULL_IMAGE_QUAD.tl },
        tr: { ...FULL_IMAGE_QUAD.tr },
        br: { ...FULL_IMAGE_QUAD.br },
        bl: { ...FULL_IMAGE_QUAD.bl },
      },
      filterMode: 'ORIGINAL',
      adjustments: { ...NEUTRAL_CARD_ADJUSTMENTS },
    };
    await applyEditMutation(docId, () => resetEdit, {
      pushUndo: true,
      rotationChanged: target.edit.rotation !== 0,
    });
    setStatusMsg('Restored untouched original image framing and colors.');
  };

  // Compute live One-Page A4 Layout Plan & Legibility Guard (using active selected pages only)
  const onePageLayout: A4LayoutPlan = useMemo(
    () =>
      computeA4OnePageLayout(
        activeDocs.map((d) => ({
          width: d.processedWidth,
          height: d.processedHeight,
          isIdCardSide: d.isIdCardSide,
        })),
        {
          orientation,
          marginMm,
          spacingMm,
          idCardFrontBackMode:
            idCardFrontBackMode &&
            activeDocs.length === 2 &&
            activeDocs.every((d) => d.kind === 'IMAGE'),
        },
      ),
    [activeDocs, orientation, marginMm, spacingMm, idCardFrontBackMode],
  );

  // Build logical multi-page A4 sheet descriptors (preserving tagged image Front/Back pairs)
  const multiPageSheets = useMemo(() => {
    const sheets: Array<{ items: ScannedDocItem[]; label: string }> = [];
    let i = 0;
    while (i < activeDocs.length) {
      const cur = activeDocs[i];
      const next = activeDocs[i + 1];
      if (
        idCardFrontBackMode &&
        cur.kind === 'IMAGE' &&
        next?.kind === 'IMAGE' &&
        cur.isIdCardSide === 'FRONT' &&
        next.isIdCardSide === 'BACK'
      ) {
        sheets.push({ items: [cur, next], label: `${cur.name} + ${next.name}` });
        i += 2;
      } else {
        sheets.push({ items: [cur], label: cur.name });
        i += 1;
      }
    }
    return sheets;
  }, [activeDocs, idCardFrontBackMode]);

  const multiPageCount = multiPageSheets.length;
  const activePrintPageCount = layoutMode === 'ONE_PAGE' ? (activeDocs.length > 0 ? 1 : 0) : multiPageCount;
  const effectiveSheetsPerCopy =
    printMode === 'DUPLEX' ? Math.ceil(activePrintPageCount / 2) : activePrintPageCount;
  const estimatedBillPaise = effectiveSheetsPerCopy * copies * pricePerSheetPaise;

  useEffect(() => {
    if (activePreviewPageIndex >= multiPageSheets.length && multiPageSheets.length > 0) {
      setActivePreviewPageIndex(multiPageSheets.length - 1);
    }
  }, [activePreviewPageIndex, multiPageSheets.length]);

  // Render live A4 sheet visual preview canvas whenever layout or active pages change on PREVIEW / EXPORT steps
  useEffect(() => {
    if ((step !== 'PREVIEW' && step !== 'EXPORT') || activeDocs.length === 0) return;
    let cancelled = false;

    const renderA4Preview = async () => {
      const pxPerMm = 3.5;
      const cw = Math.round(onePageLayout.pageWidthMm * pxPerMm);
      const ch = Math.round(onePageLayout.pageHeightMm * pxPerMm);
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, cw, ch);

      if (marginMm > 0) {
        ctx.strokeStyle = '#E2E8F0';
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        ctx.strokeRect(
          marginMm * pxPerMm,
          marginMm * pxPerMm,
          (onePageLayout.pageWidthMm - marginMm * 2) * pxPerMm,
          (onePageLayout.pageHeightMm - marginMm * 2) * pxPerMm,
        );
        ctx.setLineDash([]);
      }

      if (layoutMode === 'ONE_PAGE') {
        for (const slot of onePageLayout.slots) {
          const item = activeDocs[slot.docIndex];
          if (!item) continue;
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = reject;
            el.src = item.previewUrl;
          });
          if (cancelled) return;
          ctx.drawImage(
            img,
            slot.drawXMm * pxPerMm,
            slot.drawYMm * pxPerMm,
            slot.drawWMm * pxPerMm,
            slot.drawHMm * pxPerMm,
          );
          if (slot.label) {
            ctx.fillStyle = 'rgba(30, 58, 138, 0.85)';
            ctx.font = 'bold 12px sans-serif';
            ctx.fillText(slot.label, slot.drawXMm * pxPerMm + 6, slot.drawYMm * pxPerMm + 16);
          }
        }
      } else {
        const currentSheet = multiPageSheets[Math.min(activePreviewPageIndex, Math.max(0, multiPageSheets.length - 1))];
        if (currentSheet && currentSheet.items.length === 2) {
          const subLayout = computeA4OnePageLayout(
            currentSheet.items.map((it) => ({
              width: it.processedWidth,
              height: it.processedHeight,
              isIdCardSide: it.isIdCardSide,
            })),
            { orientation, marginMm, spacingMm, idCardFrontBackMode: true },
          );
          for (const slot of subLayout.slots) {
            const item = currentSheet.items[slot.docIndex];
            if (!item) continue;
            const img = await new Promise<HTMLImageElement>((resolve, reject) => {
              const el = new Image();
              el.onload = () => resolve(el);
              el.onerror = reject;
              el.src = item.previewUrl;
            });
            if (cancelled) return;
            ctx.drawImage(
              img,
              slot.drawXMm * pxPerMm,
              slot.drawYMm * pxPerMm,
              slot.drawWMm * pxPerMm,
              slot.drawHMm * pxPerMm,
            );
          }
        } else if (currentSheet?.items[0]) {
          const first = currentSheet.items[0];
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = reject;
            el.src = first.previewUrl;
          });
          if (cancelled) return;
          const availW = onePageLayout.pageWidthMm - marginMm * 2;
          const availH = onePageLayout.pageHeightMm - marginMm * 2;
          const ar = first.processedWidth / Math.max(1, first.processedHeight);
          let dw = availW;
          let dh = availW / ar;
          if (dh > availH) {
            dh = availH;
            dw = availH * ar;
          }
          const dx = marginMm + (availW - dw) / 2;
          const dy = marginMm + (availH - dh) / 2;
          ctx.drawImage(img, dx * pxPerMm, dy * pxPerMm, dw * pxPerMm, dh * pxPerMm);
        }
      }

      const url = trackUrl(await canvasToObjectUrl(canvas));
      canvas.width = 0;
      canvas.height = 0;
      if (cancelled) {
        revokeUrl(url);
        return;
      }
      setA4PreviewUrl((prev) => {
        if (prev) revokeUrl(prev);
        return url;
      });
    };

    void renderA4Preview();
    return () => {
      cancelled = true;
    };
  }, [step, activeDocs, multiPageSheets, activePreviewPageIndex, onePageLayout, layoutMode, marginMm, spacingMm, orientation]);

  const buildCombinedItems = async (): Promise<{
    items: CombinedA4Item[];
    tempCanvases: HTMLCanvasElement[];
  }> => {
    const items: CombinedA4Item[] = [];
    const tempCanvases: HTMLCanvasElement[] = [];

    for (const d of activeDocs) {
      if (d.kind === 'PDF_PAGE') {
        items.push({
          kind: 'PDF_PAGE',
          id: d.id,
          name: d.name,
          sourcePdfId: d.sourcePdfId,
          sourcePdfBytes: d.sourcePdfBytes,
          sourcePageIndex: d.sourcePageNumber - 1,
          width: d.pageWidthPt,
          height: d.pageHeightPt,
          rotation: d.rotation,
          isIdCardSide: 'NONE',
        });
      } else {
        const canvas = renderScannedDocumentToCanvas(d.image, d.edit, 1800);
        tempCanvases.push(canvas);
        items.push({
          kind: 'IMAGE',
          id: d.id,
          name: d.name,
          canvas,
          width: canvas.width,
          height: canvas.height,
          isIdCardSide: d.isIdCardSide,
        });
      }
    }

    return { items, tempCanvases };
  };

  const releaseCanvases = (canvases: HTMLCanvasElement[]) => {
    canvases.forEach((c) => {
      c.width = 0;
      c.height = 0;
    });
  };

  const handleDownloadOnePagePdf = async () => {
    if (activeDocs.length === 0) return;
    setBusyText('Generating print-ready One-Page A4 PDF (preserving original PDF quality)...');
    setErrorMsg('');
    const { items, tempCanvases } = await buildCombinedItems();
    try {
      const { pdfBytes, vectorPdfPagesEmbedded, imagesEmbedded } = await generateCombinedA4PdfBytes(items, {
        layoutMode: 'ONE_PAGE',
        orientation,
        marginMm,
        spacingMm,
        pairIdCards: idCardFrontBackMode,
      });
      const blob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      triggerDownload(url, `aviraj-whatsapp-scan-1page-a4-${stamp}.pdf`);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setStatusMsg(
        `One-Page A4 PDF downloaded (${imagesEmbedded} image(s), ${vectorPdfPagesEmbedded} lossless PDF page(s) — NOT printed automatically).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'PDF generation failed');
    } finally {
      releaseCanvases(tempCanvases);
      setBusyText('');
    }
  };

  const handleDownloadMultiPagePdf = async () => {
    if (activeDocs.length === 0) return;
    setBusyText('Combining pages into print-ready Multi-Page A4 PDF (original PDF quality preserved)...');
    setErrorMsg('');
    const { items, tempCanvases } = await buildCombinedItems();
    try {
      const { pdfBytes, pageCount, vectorPdfPagesEmbedded, imagesEmbedded } = await generateCombinedA4PdfBytes(items, {
        layoutMode: 'MULTI_PAGE',
        orientation,
        marginMm,
        spacingMm,
        pairIdCards: idCardFrontBackMode,
      });
      const blob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      triggerDownload(url, `aviraj-whatsapp-scan-${pageCount}pages-a4-${stamp}.pdf`);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setStatusMsg(
        `Multi-Page A4 PDF (${pageCount} page${pageCount > 1 ? 's' : ''}: ${imagesEmbedded} image(s), ${vectorPdfPagesEmbedded} lossless PDF page(s)) downloaded (NOT printed automatically).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Multi-page PDF generation failed');
    } finally {
      releaseCanvases(tempCanvases);
      setBusyText('');
    }
  };

  const handleDownloadAllJpgZip = async () => {
    if (imageDocs.length === 0) {
      setErrorMsg('No scanned images available for JPG ZIP export. Use Download PDF to preserve original PDF quality.');
      return;
    }
    setBusyText('Packaging all scanned 300 DPI JPGs into ZIP...');
    setErrorMsg('');
    const tempCanvases: HTMLCanvasElement[] = [];
    try {
      const entries: Array<{ filename: string; bytes: Uint8Array }> = [];
      for (let i = 0; i < imageDocs.length; i++) {
        const d = imageDocs[i];
        const canvas = renderScannedDocumentToCanvas(d.image, d.edit, 1800);
        tempCanvases.push(canvas);
        const bytes = await exportScannedJpgBytes300Dpi(canvas, 0.96);
        const base = d.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_');
        entries.push({ filename: `${String(i + 1).padStart(2, '0')}_${base}_scan_300dpi.jpg`, bytes });
      }
      const zipBytes = createStoredZipBytes(entries);
      const blob = new Blob([new Uint8Array(zipBytes)], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      triggerDownload(url, `aviraj-whatsapp-scans-300dpi-${stamp}.zip`);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setStatusMsg(
        `Downloaded ZIP with ${entries.length} high-quality 300 DPI JPG image(s)${pdfPageDocs.length > 0 ? ' (PDF pages remain lossless inside Download PDF).' : '.'}`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'ZIP export failed');
    } finally {
      releaseCanvases(tempCanvases);
      setBusyText('');
    }
  };

  const handleDownloadSingleJpg = async (item: ScannedImageDocItem, idx: number) => {
    setBusyText(`Exporting ${item.name} (300 DPI JPG)...`);
    const canvas = renderScannedDocumentToCanvas(item.image, item.edit, 1800);
    try {
      const bytes = await exportScannedJpgBytes300Dpi(canvas, 0.96);
      const blob = new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' });
      const url = URL.createObjectURL(blob);
      const base = item.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_');
      triggerDownload(url, `${String(idx + 1).padStart(2, '0')}_${base}_scan_300dpi.jpg`);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setStatusMsg(`Downloaded ${item.name} as 300 DPI JPG.`);
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      setBusyText('');
    }
  };

  // Build selected A4 PDF (lossless vector PDF pages + 300 DPI scanned images) and submit via existing workflow
  const handlePrintAction = async () => {
    if (activeDocs.length === 0) return;
    setErrorMsg('');
    setBusyText(
      isAdmin
        ? `Preparing authorized A4 PDF for ${brotherPrinterName}...`
        : 'Submitting print-ready A4 PDF to AVIRAJ Counter (Payment & Admin verification required)...',
    );
    const { items, tempCanvases } = await buildCombinedItems();

    try {
      const built = await generateCombinedA4PdfBytes(items, {
        layoutMode,
        orientation,
        marginMm,
        spacingMm,
        pairIdCards: idCardFrontBackMode,
      });

      const pdfFile = new File(
        [new Uint8Array(built.pdfBytes)],
        `whatsapp-scan-${layoutMode === 'ONE_PAGE' ? '1page' : `${built.pageCount}pages`}-a4.pdf`,
        { type: 'application/pdf' },
      );

      if (isAdmin && adminToken) {
        const form = new FormData();
        form.append('scanner_pdf', pdfFile);
        form.append('paper_size', 'A4');
        form.append('printer_name', brotherPrinterName);
        form.append('copies', String(copies));
        form.append('print_mode', printMode);
        form.append('payment_mode', adminPaymentMode);
        form.append('idempotency_key', `wascn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);

        const res = await apiRequest<{ message: string; job: { job_code: string } }>(
          '/api/admin/scanner-print/dispatch',
          { method: 'POST', body: form },
          { adminToken },
        );
        setStatusMsg(res.message);
        onRefreshDashboard?.();
      } else {
        // Customer route: creates an unpaid order requiring UPI/Cash payment verification & Admin approval
        const form = new FormData();
        form.append('copies', String(copies));
        form.append('print_mode', printMode);
        if (customerName.trim()) form.append('customer_name', customerName.trim());
        if (customerMobile.trim()) form.append('customer_mobile', customerMobile.trim());
        form.append('doc_0', pdfFile);
        form.append(
          'manifest',
          JSON.stringify([
            {
              kind: 'SINGLE',
              docCategory: 'GENERAL',
              displayName: `WhatsApp Docs (${built.pageCount} A4 page${built.pageCount > 1 ? 's' : ''})`,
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
          `Order ${res.order.order_code} created (${res.order.total_a4_sheets} A4 sheet${res.order.total_a4_sheets > 1 ? 's' : ''} · ${formatRupees(res.order.total_amount_paise)}). Complete payment & wait for Admin approval — nothing prints automatically.`,
        );
        onOrderCreated?.({
          token: res.customer_token,
          order: res.order,
          items: res.items,
        });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to submit A4 PDF for printing');
    } finally {
      releaseCanvases(tempCanvases);
      setBusyText('');
    }
  };

  return (
    <section className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-semibold text-saffron">
            AVIRAJ GYAN SETU · 100% Private Local Processing · Zero Auto-Print
          </p>
          <h1 className="text-xl sm:text-2xl font-extrabold text-royalblue tracking-tight">
            WhatsApp Document Scanner &amp; One-Page A4 PDF Studio
          </h1>
          <p className="text-xs sm:text-sm text-slate-600">
            WhatsApp से डाउनलोड की गई फ़ोटो या PDF को क्रॉप, व्यवस्थित और कम्बाइन कर प्रिंट-रेडी A4 PDF बनाएँ · {formatRupees(pricePerSheetPaise)} प्रति A4 शीट
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0 text-xs">
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 text-royalblue font-semibold border border-blue-200">
            <Printer className="w-3.5 h-3.5" />
            Default A4: {brotherPrinterName}
          </span>
        </div>
      </div>

      {/* 5-Step Mobile-First Workflow Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-2 flex items-center gap-1 overflow-x-auto">
        {STEPS.map((s) => {
          const active = step === s.id;
          const disabled = s.id !== 'UPLOAD' && activeDocs.length === 0;
          return (
            <button
              key={s.id}
              type="button"
              disabled={disabled}
              onClick={() => setStep(s.id)}
              className={`flex-1 min-w-[112px] px-3 py-2.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer disabled:opacity-40 ${
                active
                  ? 'bg-royalblue text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-royalblue'
              }`}
            >
              {s.label}
              <span className={`block text-[10px] font-medium ${active ? 'text-blue-100' : 'text-slate-400'}`}>
                {s.hi}
              </span>
            </button>
          );
        })}
      </div>

      {busyText && (
        <div className="bg-blue-50 border border-blue-200 text-royalblue px-4 py-3 rounded-lg text-sm font-semibold flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
          {busyText}
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-lg text-sm font-medium">
          {errorMsg}
        </div>
      )}

      {statusMsg && !errorMsg && (
        <div role="status" className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-4 py-3 rounded-lg text-sm font-medium">
          {statusMsg}
        </div>
      )}

      {/* STEP 1: UPLOAD */}
      {step === 'UPLOAD' && (
        <div className="space-y-6">
          <label
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (e.dataTransfer.files) void handleUploadFiles(Array.from(e.dataTransfer.files));
            }}
            className={`flex flex-col items-center justify-center border-2 border-dashed rounded-xl p-8 sm:p-12 text-center cursor-pointer transition-colors bg-white ${
              isDragging ? 'border-saffron bg-orange-50/40' : 'border-slate-300 hover:border-royalblue'
            }`}
          >
            <Upload className="w-10 h-10 text-saffron mb-3" />
            <p className="text-base font-bold text-royalblue">
              Upload WhatsApp Images &amp; PDF Documents
            </p>
            <p className="text-xs sm:text-sm text-slate-500 mt-1 max-w-md">
              Select multiple WhatsApp photos or PDF documents from your mobile gallery or file manager.
            </p>
            <p className="text-[11px] font-mono text-slate-400 mt-1">
              Supported: JPG, JPEG, PNG (max 15 MB) · PDF (max 25 MB, original quality preserved)
            </p>
            <span className="mt-4 inline-flex items-center gap-2 bg-royalblue hover:bg-royalblue-dark text-white text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg">
              <FileImage className="w-4 h-4" />
              Select WhatsApp Images / PDF
            </span>
            <input
              type="file"
              multiple
              accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void handleUploadFiles(Array.from(e.target.files));
                e.target.value = '';
              }}
            />
          </label>

          {/* Uploaded PDF Page Selector (supports multi-page & multiple PDFs) */}
          {pdfSources.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm sm:text-base font-bold text-royalblue flex items-center gap-2">
                    <FileText className="w-4 h-4 text-saffron" />
                    PDF Page Selection ({pdfSources.length} PDF{pdfSources.length > 1 ? 's' : ''})
                  </h2>
                  <p className="text-xs text-slate-500">
                    Select required pages from each PDF. Unchecked pages will be excluded from the combined A4 PDF and billing. Original PDF quality is preserved.
                  </p>
                </div>
              </div>

              <div className="space-y-4">
                {pdfSources.map((src) => {
                  const pages = docs.filter(
                    (d): d is ScannedPdfPageItem => d.kind === 'PDF_PAGE' && d.sourcePdfId === src.id,
                  );
                  const selectedCount = pages.filter((p) => p.selected).length;
                  return (
                    <div key={src.id} className="border border-slate-200 rounded-lg p-3.5 bg-slate-50/50 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs sm:text-sm font-bold text-slate-900 truncate">{src.name}</p>
                          <p className="text-[11px] font-mono text-slate-500">
                            {formatBytes(src.file.size)} · {selectedCount}/{pages.length} page{pages.length > 1 ? 's' : ''} selected · Lossless Vector PDF
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => handleSetAllPagesForPdf(src.id, true)}
                            className="px-2.5 py-1 rounded border border-royalblue/40 bg-white text-royalblue font-semibold hover:bg-blue-50 cursor-pointer"
                          >
                            Select All
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSetAllPagesForPdf(src.id, false)}
                            className="px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-100 cursor-pointer"
                          >
                            Clear
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemovePdfSource(src.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-200 bg-white text-red-700 font-semibold hover:bg-red-50 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            Remove PDF
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2.5">
                        {pages.map((pg) => (
                          <div
                            key={pg.id}
                            className={`rounded-lg border p-1.5 text-center transition-colors ${
                              pg.selected
                                ? 'border-royalblue bg-blue-50/60'
                                : 'border-slate-200 bg-white opacity-60'
                            }`}
                          >
                            <label className="block cursor-pointer space-y-1">
                              <div className="aspect-[3/4] bg-white border border-slate-200 rounded overflow-hidden flex items-center justify-center relative">
                                <img
                                  src={pg.previewUrl}
                                  alt={pg.name}
                                  className="max-w-full max-h-full object-contain"
                                />
                                <input
                                  type="checkbox"
                                  checked={pg.selected}
                                  onChange={() => handleTogglePdfPageSelected(pg.id)}
                                  className="absolute top-1 left-1 w-4 h-4 accent-royalblue cursor-pointer"
                                />
                              </div>
                              <span className="block text-[11px] font-mono font-semibold text-slate-700">
                                Page {pg.sourcePageNumber}
                              </span>
                            </label>
                            <div className="flex items-center justify-center gap-1 mt-1">
                              <button
                                type="button"
                                aria-label={`Rotate ${pg.name} left`}
                                onClick={() => void handleRotatePdfPage(pg.id, -90)}
                                className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-100 cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3 text-slate-600" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Rotate ${pg.name} right`}
                                onClick={() => void handleRotatePdfPage(pg.id, 90)}
                                className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-100 cursor-pointer"
                              >
                                <RotateCw className="w-3 h-3 text-slate-600" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {docs.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm sm:text-base font-bold text-royalblue">
                  Combined Queue ({activeDocs.length} Selected / {docs.length} Total) — Set Page Order
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  {imageDocs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleAutoScanAll()}
                      className="inline-flex items-center gap-1.5 bg-saffron hover:bg-saffron-dark text-white text-xs sm:text-sm font-bold px-4 py-2 rounded-lg cursor-pointer"
                    >
                      <ScanLine className="w-4 h-4" />
                      Auto Scan All Photos ({imageDocs.length})
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={activeDocs.length === 0}
                    onClick={() => setStep('PREVIEW')}
                    className="inline-flex items-center gap-1.5 bg-royalblue hover:bg-royalblue-dark disabled:opacity-40 text-white text-xs font-bold px-4 py-2 rounded-lg cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    Preview A4 ({activeDocs.length})
                  </button>
                  <button
                    type="button"
                    disabled={activeDocs.length === 0}
                    onClick={() => setStep('SCAN')}
                    className="inline-flex items-center gap-1.5 border border-royalblue text-royalblue hover:bg-blue-50 disabled:opacity-40 text-xs font-semibold px-3.5 py-2 rounded-lg cursor-pointer"
                  >
                    Next: Scan
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {docs.map((item, idx) => (
                  <div
                    key={item.id}
                    className={`border rounded-lg p-3 space-y-2.5 ${
                      item.selected ? 'border-slate-200 bg-slate-50/60' : 'border-slate-200 bg-slate-100/70 opacity-65'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <img
                        src={item.previewUrl}
                        alt={item.name}
                        className="w-16 h-20 object-contain rounded border border-slate-300 bg-white shrink-0"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="text-xs font-bold text-slate-900 truncate">
                          {idx + 1}. {item.name}
                        </p>
                        <p className="text-[11px] font-mono text-slate-500">
                          {item.kind === 'PDF_PAGE'
                            ? `PDF Page ${item.sourcePageNumber}/${item.sourcePageCount} · ${item.selected ? 'Included' : 'Skipped'}`
                            : `${formatBytes(item.file.size)} · Original preserved`}
                        </p>
                        {item.kind === 'IMAGE' ? (
                          <select
                            value={item.isIdCardSide}
                            onChange={(e) => {
                              const val = e.target.value as 'NONE' | 'FRONT' | 'BACK';
                              setDocs((prev) =>
                                prev.map((d) =>
                                  d.id === item.id && d.kind === 'IMAGE' ? { ...d, isIdCardSide: val } : d,
                                ),
                              );
                              if (val !== 'NONE') setIdCardFrontBackMode(true);
                            }}
                            className="text-[11px] border border-slate-300 rounded px-1.5 py-1 bg-white text-slate-700"
                          >
                            <option value="NONE">Regular Document</option>
                            <option value="FRONT">ID Card Front</option>
                            <option value="BACK">ID Card Back</option>
                          </select>
                        ) : (
                          <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-royalblue cursor-pointer">
                            <input
                              type="checkbox"
                              checked={item.selected}
                              onChange={() => handleTogglePdfPageSelected(item.id)}
                              className="accent-royalblue"
                            />
                            Include in A4 PDF
                          </label>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between border-t border-slate-200 pt-2">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMoveDoc(idx, -1)}
                          aria-label="Move up"
                          className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                        >
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === docs.length - 1}
                          onClick={() => handleMoveDoc(idx, 1)}
                          aria-label="Move down"
                          className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                        >
                          <ArrowDown className="w-3 h-3" />
                        </button>
                        {item.kind === 'PDF_PAGE' && (
                          <>
                            <button
                              type="button"
                              aria-label="Rotate left"
                              onClick={() => void handleRotatePdfPage(item.id, -90)}
                              className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              aria-label="Rotate right"
                              onClick={() => void handleRotatePdfPage(item.id, 90)}
                              className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 cursor-pointer"
                            >
                              <RotateCw className="w-3 h-3" />
                            </button>
                          </>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        {item.kind === 'IMAGE' && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedId(item.id);
                              setStep('EDIT');
                            }}
                            className="text-[11px] font-semibold text-royalblue hover:underline cursor-pointer"
                          >
                            Edit
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleRemoveDoc(item.id)}
                          aria-label={`Remove ${item.name}`}
                          className="p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* STEP 2: AUTO SCAN */}
      {step === 'SCAN' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
            <div>
              <h2 className="text-base font-bold text-royalblue">
                Automatic 4-Corner Document Detection &amp; Straightening
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Automatically detects edges, trims outer backgrounds, fixes tilt/perspective, and applies Magic scan clarity. Low-confidence images request Manual Crop instead of cutting content.
              </p>
            </div>
            <button
              type="button"
              disabled={Boolean(busyText)}
              onClick={() => void handleAutoScanAll()}
              className="inline-flex items-center gap-2 bg-saffron hover:bg-saffron-dark disabled:opacity-50 text-white text-sm font-bold px-5 py-2.5 rounded-lg cursor-pointer"
            >
              <ScanLine className="w-4 h-4" />
              {imageDocs.length > 0 ? `AUTO SCAN PHOTOS (${imageDocs.length})` : 'CONTINUE TO PREVIEW'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {activeDocs.map((item, idx) => (
              <div key={item.id} className="border border-slate-200 rounded-lg p-3 space-y-2.5">
                <div className="aspect-[3/4] bg-slate-100 rounded overflow-hidden border border-slate-200 flex items-center justify-center">
                  <img src={item.previewUrl} alt={item.name} className="max-w-full max-h-full object-contain" />
                </div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-slate-800 truncate">
                    {idx + 1}. {item.name}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">
                    {item.kind === 'PDF_PAGE' ? 'PDF VECTOR' : item.edit.filterMode}
                  </span>
                </div>
                {item.kind === 'PDF_PAGE' ? (
                  <>
                    <div className="text-[11px] bg-blue-50 border border-blue-200 text-royalblue rounded px-2.5 py-1.5 flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 shrink-0" />
                      <span>Original PDF vector quality preserved</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleRotatePdfPage(item.id, -90)}
                        className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 text-xs font-semibold text-slate-700 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Left
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRotatePdfPage(item.id, 90)}
                        className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 text-xs font-semibold text-slate-700 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                      >
                        <RotateCw className="w-3 h-3" />
                        Right
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveDoc(item.id)}
                        aria-label={`Remove ${item.name}`}
                        className="p-1.5 text-red-600 border border-red-200 rounded hover:bg-red-50 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    {item.detection ? (
                      item.detection.manualCropRequired ? (
                        <div className="text-[11px] bg-amber-50 border border-amber-300 text-amber-900 rounded px-2.5 py-1.5 flex items-start gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-700" />
                          <span>Manual Crop Requested ({item.detection.confidenceScore}%)</span>
                        </div>
                      ) : (
                        <div className="text-[11px] bg-emerald-50 border border-emerald-200 text-emerald-800 rounded px-2.5 py-1.5 flex items-center gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          <span>Detected cleanly ({item.detection.confidenceScore}%)</span>
                        </div>
                      )
                    ) : (
                      <p className="text-[11px] text-slate-400">Not scanned yet</p>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedId(item.id);
                        setStep('EDIT');
                      }}
                      className="w-full py-1.5 text-xs font-semibold text-royalblue border border-royalblue/40 rounded hover:bg-blue-50 cursor-pointer"
                    >
                      Open Manual Crop &amp; Adjust
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between pt-2">
            <button
              type="button"
              onClick={() => setStep('UPLOAD')}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-royalblue cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Upload
            </button>
            <button
              type="button"
              onClick={() => setStep('PREVIEW')}
              className="inline-flex items-center gap-1.5 bg-royalblue hover:bg-royalblue-dark text-white text-xs sm:text-sm font-bold px-4 py-2 rounded-lg cursor-pointer"
            >
              Preview One-Page A4 Layout
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* STEP 3: CROP & ADJUST */}
      {step === 'EDIT' && selectedDoc && (
        <div className="space-y-4">
          {/* Thumbnail selector strip */}
          <div className="bg-white border border-slate-200 rounded-xl p-3 flex items-center gap-2 overflow-x-auto">
            {activeDocs.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelectedId(item.id)}
                className={`shrink-0 flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer ${
                  item.id === selectedDoc.id
                    ? 'border-royalblue bg-blue-50/70 text-royalblue font-bold'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                <img src={item.previewUrl} alt="" className="w-7 h-9 object-contain rounded border border-slate-300 bg-white" />
                <span className="max-w-[100px] truncate">{idx + 1}. {item.name}</span>
                {item.kind === 'IMAGE' && item.detection?.manualCropRequired && (
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                )}
              </button>
            ))}
          </div>

          {selectedDoc.kind === 'PDF_PAGE' ? (
            <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
                <div>
                  <h2 className="text-base font-bold text-royalblue flex items-center gap-2">
                    <FileText className="w-4 h-4 text-saffron" />
                    {selectedDoc.name}
                  </h2>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Original vector PDF page ({Math.round(selectedDoc.pageWidthPt)}×{Math.round(selectedDoc.pageHeightPt)} pt, rotation {selectedDoc.rotation}°). Not converted to a low-quality image.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => void handleRotatePdfPage(selectedDoc.id, -90)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 bg-white border border-slate-300 rounded font-medium hover:bg-slate-100 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Rotate Left
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRotatePdfPage(selectedDoc.id, 90)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 bg-white border border-slate-300 rounded font-medium hover:bg-slate-100 cursor-pointer"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    Rotate Right
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemoveDoc(selectedDoc.id)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 bg-white border border-red-200 text-red-700 rounded font-medium hover:bg-red-50 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove Page
                  </button>
                  <button
                    type="button"
                    onClick={() => setStep('PREVIEW')}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-saffron hover:bg-saffron-dark text-white rounded font-bold cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    Preview A4 Layout
                  </button>
                </div>
              </div>
              <div className="bg-slate-100 border border-slate-200 rounded-xl p-4 flex justify-center max-h-[60vh] overflow-auto">
                <img
                  src={selectedDoc.previewUrl}
                  alt={selectedDoc.name}
                  className="max-w-full max-h-[55vh] object-contain bg-white border border-slate-300 shadow-sm"
                />
              </div>
            </div>
          ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left 8 cols: 4-corner manual crop stage */}
            <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
              {selectedDoc.detection?.manualCropRequired && (
                <div className="bg-amber-50 border border-amber-300 text-amber-950 rounded-lg px-3.5 py-2.5 text-xs flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <div>
                    <strong>Manual Crop Requested:</strong> {selectedDoc.detection.reason}
                  </div>
                </div>
              )}

              {/* Toolbar: Rotate, Zoom, Undo, Reset, Compare */}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      void applyEditMutation(
                        selectedDoc.id,
                        (prev) => ({
                          ...prev,
                          rotation: ((((prev.rotation - 90) % 360) + 360) % 360) as RotationDegrees,
                        }),
                        { rotationChanged: true },
                      )
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-300 rounded font-medium hover:bg-slate-100 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Rotate Left
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void applyEditMutation(
                        selectedDoc.id,
                        (prev) => ({
                          ...prev,
                          rotation: (((prev.rotation + 90) % 360) as RotationDegrees),
                        }),
                        { rotationChanged: true },
                      )
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-300 rounded font-medium hover:bg-slate-100 cursor-pointer"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    Rotate Right
                  </button>

                  <div className="inline-flex items-center gap-1 bg-white border border-slate-300 rounded px-1.5 py-1">
                    <button
                      type="button"
                      aria-label="Zoom out"
                      onClick={() => setStageZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))}
                      className="p-0.5 text-slate-600 hover:text-royalblue cursor-pointer"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <span className="font-mono tabular-nums min-w-[2.8rem] text-center">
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
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowCompareOriginal((v) => !v)}
                    className={`px-2.5 py-1.5 rounded border font-semibold cursor-pointer ${
                      showCompareOriginal
                        ? 'bg-slate-800 text-white border-slate-800'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    {showCompareOriginal ? 'Back to Crop' : 'View Original'}
                  </button>
                  <button
                    type="button"
                    disabled={selectedDoc.undoStack.length === 0}
                    onClick={() => void handleUndo(selectedDoc.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-300 rounded font-medium hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                    Undo
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleResetDoc(selectedDoc.id)}
                    className="px-2.5 py-1.5 bg-white border border-slate-300 text-red-700 rounded font-medium hover:bg-red-50 cursor-pointer"
                  >
                    Reset
                  </button>
                </div>
              </div>

              {showCompareOriginal ? (
                <div className="bg-slate-100 border border-slate-300 rounded-xl p-3 flex justify-center max-h-[60vh] overflow-auto">
                  <img
                    src={selectedDoc.originalUrl}
                    alt="Original untouched WhatsApp upload"
                    className="max-w-full max-h-[56vh] object-contain rounded bg-white border border-slate-300"
                  />
                </div>
              ) : (
                <VisualCropStage
                  imageUrl={selectedDoc.rotatedPreviewUrl}
                  surfaceWidth={selectedDoc.rotatedWidth}
                  surfaceHeight={selectedDoc.rotatedHeight}
                  crop={quadToBoundingCrop(selectedDoc.edit.quad)}
                  onChange={() => {}}
                  quad={selectedDoc.edit.quad}
                  onQuadChange={(nextQuad) => {
                    void applyEditMutation(selectedDoc.id, (prev) => ({ ...prev, quad: nextQuad }));
                  }}
                  cropMode="QUAD"
                  zoom={stageZoom}
                  lockPvcRatio={false}
                  sideLabel="DRAG 4 CORNERS"
                  accentColor="saffron"
                  lowConfidenceWarning={Boolean(selectedDoc.detection?.manualCropRequired)}
                />
              )}
            </div>

            {/* Right 4 cols: Scan Modes, Brightness/Contrast/Sharpness & Processed Preview */}
            <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-5">
              <div className="space-y-2">
                <h3 className="text-sm font-bold text-royalblue flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-saffron" />
                  Scan Enhancement Mode
                </h3>
                <div className="grid grid-cols-2 gap-2">
                  {FILTER_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        void applyEditMutation(selectedDoc.id, (prev) => ({ ...prev, filterMode: opt.id }))
                      }
                      className={`text-left px-3 py-2 rounded-lg border text-xs cursor-pointer transition-colors ${
                        selectedDoc.edit.filterMode === opt.id
                          ? 'bg-royalblue text-white border-royalblue'
                          : 'bg-slate-50 text-slate-800 border-slate-200 hover:border-royalblue'
                      }`}
                    >
                      <span className="font-bold block">{opt.label}</span>
                      <span
                        className={`text-[10px] block leading-tight mt-0.5 ${
                          selectedDoc.edit.filterMode === opt.id ? 'text-blue-100' : 'text-slate-500'
                        }`}
                      >
                        {opt.desc}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-3 text-xs border-t border-slate-200 pt-4">
                <h3 className="text-sm font-bold text-royalblue flex items-center gap-1.5">
                  <SlidersHorizontal className="w-4 h-4 text-slate-500" />
                  Fine Adjustments
                </h3>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span className="font-medium text-slate-700">Brightness</span>
                    <span className="font-mono tabular-nums">{selectedDoc.edit.adjustments.brightness}</span>
                  </div>
                  <input
                    type="range"
                    min={-40}
                    max={40}
                    value={selectedDoc.edit.adjustments.brightness}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      void applyEditMutation(
                        selectedDoc.id,
                        (prev) => ({ ...prev, adjustments: { ...prev.adjustments, brightness: val } }),
                        { pushUndo: false },
                      );
                    }}
                    className="w-full accent-royalblue"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span className="font-medium text-slate-700">Contrast</span>
                    <span className="font-mono tabular-nums">{selectedDoc.edit.adjustments.contrast}</span>
                  </div>
                  <input
                    type="range"
                    min={-40}
                    max={40}
                    value={selectedDoc.edit.adjustments.contrast}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      void applyEditMutation(
                        selectedDoc.id,
                        (prev) => ({ ...prev, adjustments: { ...prev.adjustments, contrast: val } }),
                        { pushUndo: false },
                      );
                    }}
                    className="w-full accent-royalblue"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span className="font-medium text-slate-700">Sharpness</span>
                    <span className="font-mono tabular-nums">{selectedDoc.edit.adjustments.sharpness}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={2}
                    value={selectedDoc.edit.adjustments.sharpness}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      void applyEditMutation(
                        selectedDoc.id,
                        (prev) => ({ ...prev, adjustments: { ...prev.adjustments, sharpness: val } }),
                        { pushUndo: false },
                      );
                    }}
                    className="w-full accent-royalblue"
                  />
                </label>
              </div>

              {/* Processed Preview */}
              <div className="space-y-2 border-t border-slate-200 pt-4">
                <p className="text-xs font-bold text-slate-700 flex items-center justify-between">
                  <span>Processed Result</span>
                  <span className="font-mono text-[10px] text-slate-500">
                    {selectedDoc.processedWidth}×{selectedDoc.processedHeight} px
                  </span>
                </p>
                <div className="bg-slate-100 border border-slate-200 rounded-lg p-2 flex justify-center max-h-60 overflow-hidden">
                  <img
                    src={selectedDoc.previewUrl}
                    alt="Processed scanned preview"
                    className="max-w-full max-h-56 object-contain bg-white border border-slate-300"
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={() => setStep('PREVIEW')}
                className="w-full bg-saffron hover:bg-saffron-dark text-white text-sm font-bold py-2.5 rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <Eye className="w-4 h-4" />
                Preview A4 Layout
              </button>
            </div>
          </div>
          )}
        </div>
      )}

      {/* STEP 4: A4 LAYOUT PREVIEW */}
      {step === 'PREVIEW' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-5 text-xs">
            <h2 className="text-base font-bold text-royalblue">A4 Page Layout Options</h2>

            <div className="space-y-2">
              <span className="font-semibold text-slate-700 block">PDF Layout Mode</span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setLayoutMode('ONE_PAGE')}
                  className={`py-2 px-3 rounded-lg border font-bold cursor-pointer ${
                    layoutMode === 'ONE_PAGE'
                      ? 'bg-royalblue text-white border-royalblue'
                      : 'bg-white text-slate-700 border-slate-300'
                  }`}
                >
                  One-Page A4
                </button>
                <button
                  type="button"
                  onClick={() => setLayoutMode('MULTI_PAGE')}
                  className={`py-2 px-3 rounded-lg border font-bold cursor-pointer ${
                    layoutMode === 'MULTI_PAGE'
                      ? 'bg-royalblue text-white border-royalblue'
                      : 'bg-white text-slate-700 border-slate-300'
                  }`}
                >
                  Multi-Page A4
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <span className="font-semibold text-slate-700 block">A4 Orientation (Strict 210×297 mm)</span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setOrientation('PORTRAIT')}
                  className={`py-2 px-3 rounded-lg border font-semibold cursor-pointer ${
                    orientation === 'PORTRAIT'
                      ? 'bg-saffron text-white border-saffron'
                      : 'bg-white text-slate-700 border-slate-300'
                  }`}
                >
                  Portrait
                </button>
                <button
                  type="button"
                  onClick={() => setOrientation('LANDSCAPE')}
                  className={`py-2 px-3 rounded-lg border font-semibold cursor-pointer ${
                    orientation === 'LANDSCAPE'
                      ? 'bg-saffron text-white border-saffron'
                      : 'bg-white text-slate-700 border-slate-300'
                  }`}
                >
                  Landscape
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="font-semibold text-slate-700 block">Margin (mm)</span>
                <select
                  value={marginMm}
                  onChange={(e) => setMarginMm(Number(e.target.value))}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 bg-white font-mono"
                >
                  <option value={0}>0 mm</option>
                  <option value={6}>6 mm</option>
                  <option value={8}>8 mm (Standard)</option>
                  <option value={12}>12 mm</option>
                  <option value={15}>15 mm</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="font-semibold text-slate-700 block">Spacing (mm)</span>
                <select
                  value={spacingMm}
                  onChange={(e) => setSpacingMm(Number(e.target.value))}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 bg-white font-mono"
                >
                  <option value={0}>0 mm</option>
                  <option value={4}>4 mm</option>
                  <option value={6}>6 mm</option>
                  <option value={10}>10 mm</option>
                  <option value={12}>12 mm</option>
                </select>
              </label>
            </div>

            <label className="flex items-start gap-2 bg-slate-50 border border-slate-200 rounded-lg p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={idCardFrontBackMode}
                onChange={(e) => setIdCardFrontBackMode(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <strong className="flex items-center gap-1 text-slate-800">
                  <IdCard className="w-3.5 h-3.5 text-saffron" />
                  ID Card Front / Back Arrangement
                </strong>
                <span className="text-[11px] text-slate-500">
                  Cleanly stacks 2 ID images on a single A4 page with aspect ratio preserved.
                </span>
              </span>
            </label>

            <div className="bg-blue-50/70 border border-blue-200 rounded-lg p-3 space-y-1 font-mono text-[11px] text-royalblue">
              <div>Selected Pages/Images: <strong>{activeDocs.length}</strong> ({imageDocs.length} image, {pdfPageDocs.length} PDF)</div>
              <div>
                Output A4 Pages:{' '}
                <strong>{activePrintPageCount}</strong> ({orientation})
              </div>
              <div>
                Est. Print Charge ({formatRupees(pricePerSheetPaise)}/sheet):{' '}
                <strong>{formatRupees(estimatedBillPaise)}</strong>
              </div>
              {layoutMode === 'ONE_PAGE' && (
                <div>Grid: <strong>{onePageLayout.cols} × {onePageLayout.rows}</strong></div>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => setStep('EXPORT')}
                className="w-full bg-saffron hover:bg-saffron-dark text-white text-sm font-bold py-2.5 rounded-lg cursor-pointer"
              >
                Continue to Download &amp; Print →
              </button>
              <button
                type="button"
                onClick={() => setStep('EDIT')}
                className="w-full border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-semibold py-2 rounded-lg cursor-pointer"
              >
                <Crop className="w-3.5 h-3.5 inline mr-1" />
                Back to Crop &amp; Adjust
              </button>
            </div>
          </div>

          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm sm:text-base font-bold text-royalblue">
                {layoutMode === 'ONE_PAGE'
                  ? `One-Page A4 Preview (${orientation})`
                  : `Multi-Page A4 Preview (Page ${Math.min(activePreviewPageIndex + 1, Math.max(1, multiPageCount))} of ${multiPageCount})`}
              </h3>
              <span className="text-xs font-mono text-slate-500">
                {onePageLayout.pageWidthMm} × {onePageLayout.pageHeightMm} mm (Strict A4)
              </span>
            </div>

            {layoutMode === 'ONE_PAGE' && onePageLayout.legibilityWarning && onePageLayout.warningMessage && (
              <div
                role="alert"
                className="bg-amber-50 border border-amber-300 text-amber-950 rounded-lg px-4 py-3 text-xs flex items-start gap-2.5"
              >
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-bold">Readability Warning — Too Many Pages on One Sheet</p>
                  <p>{onePageLayout.warningMessage}</p>
                  <button
                    type="button"
                    onClick={() => setLayoutMode('MULTI_PAGE')}
                    className="text-royalblue font-bold underline cursor-pointer"
                  >
                    Switch to Multi-Page A4 PDF
                  </button>
                </div>
              </div>
            )}

            <div className="bg-slate-200/70 rounded-xl p-4 sm:p-6 flex justify-center">
              {a4PreviewUrl ? (
                <img
                  src={a4PreviewUrl}
                  alt="A4 layout preview"
                  className="max-w-full max-h-[68vh] bg-white shadow-lg border border-slate-300"
                />
              ) : (
                <div className="py-16 text-xs text-slate-500">Rendering A4 preview...</div>
              )}
            </div>

            {/* All PDF pages & images strip with rotate, reorder, and remove controls */}
            <div className="space-y-2 border-t border-slate-200 pt-3">
              <p className="text-xs font-bold text-slate-700">
                All Included Pages ({activeDocs.length}) — Tap to Preview, Rotate, Reorder, or Remove
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
                {activeDocs.map((item, activeIdx) => {
                  const rawIdx = docs.findIndex((d) => d.id === item.id);
                  const sheetIdx = multiPageSheets.findIndex((sh) => sh.items.some((x) => x.id === item.id));
                  const isActivePreview = layoutMode === 'MULTI_PAGE' && sheetIdx === activePreviewPageIndex;
                  return (
                    <div
                      key={item.id}
                      className={`rounded-lg border p-2 space-y-1.5 text-[11px] ${
                        isActivePreview ? 'border-royalblue bg-blue-50/70' : 'border-slate-200 bg-slate-50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (layoutMode === 'MULTI_PAGE' && sheetIdx >= 0) {
                            setActivePreviewPageIndex(sheetIdx);
                          }
                        }}
                        className="w-full aspect-[3/4] bg-white border border-slate-200 rounded overflow-hidden flex items-center justify-center cursor-pointer"
                      >
                        <img src={item.previewUrl} alt={item.name} className="max-w-full max-h-full object-contain" />
                      </button>
                      <p className="font-semibold text-slate-800 truncate">
                        {activeIdx + 1}. {item.name}
                      </p>
                      <p className="font-mono text-[10px] text-slate-500">
                        {item.kind === 'PDF_PAGE' ? `Vector PDF · ${item.rotation}°` : `Image · ${item.edit.rotation}°`}
                      </p>
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            disabled={rawIdx <= 0}
                            aria-label="Move earlier"
                            onClick={() => handleMoveActiveDoc(item.id, -1)}
                            className="p-1 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                          >
                            <ArrowLeft className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={rawIdx === docs.length - 1}
                            aria-label="Move later"
                            onClick={() => handleMoveActiveDoc(item.id, 1)}
                            className="p-1 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                          >
                            <ArrowRight className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            aria-label="Rotate left"
                            onClick={() => {
                              if (item.kind === 'PDF_PAGE') {
                                void handleRotatePdfPage(item.id, -90);
                              } else {
                                void applyEditMutation(
                                  item.id,
                                  (prev) => ({
                                    ...prev,
                                    rotation: ((((prev.rotation - 90) % 360) + 360) % 360) as RotationDegrees,
                                  }),
                                  { rotationChanged: true },
                                );
                              }
                            }}
                            className="p-1 rounded border border-slate-300 bg-white hover:bg-slate-100 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            aria-label="Rotate right"
                            onClick={() => {
                              if (item.kind === 'PDF_PAGE') {
                                void handleRotatePdfPage(item.id, 90);
                              } else {
                                void applyEditMutation(
                                  item.id,
                                  (prev) => ({
                                    ...prev,
                                    rotation: (((prev.rotation + 90) % 360) as RotationDegrees),
                                  }),
                                  { rotationChanged: true },
                                );
                              }
                            }}
                            className="p-1 rounded border border-slate-300 bg-white hover:bg-slate-100 cursor-pointer"
                          >
                            <RotateCw className="w-3 h-3" />
                          </button>
                        </div>
                        <button
                          type="button"
                          aria-label={`Remove ${item.name}`}
                          onClick={() => handleRemoveDoc(item.id)}
                          className="p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* STEP 5: DOWNLOAD & AUTHORIZED PRINT */}
      {step === 'EXPORT' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Downloads */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
            <div className="space-y-1">
              <h2 className="text-base sm:text-lg font-bold text-royalblue">
                Download High-Quality Scanned Files (300 DPI)
              </h2>
              <p className="text-xs text-slate-600">
                All files are generated locally with strict A4 dimensions (210×297 mm) and 300 DPI metadata. Downloading never prints automatically.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                disabled={Boolean(busyText)}
                onClick={() => void handleDownloadOnePagePdf()}
                className="inline-flex items-center justify-center gap-2 bg-royalblue hover:bg-royalblue-dark disabled:opacity-50 text-white text-xs sm:text-sm font-bold px-4 py-3 rounded-lg cursor-pointer"
              >
                <FileText className="w-4 h-4" />
                DOWNLOAD ONE-PAGE PDF
              </button>

              <button
                type="button"
                disabled={Boolean(busyText)}
                onClick={() => void handleDownloadMultiPagePdf()}
                className="inline-flex items-center justify-center gap-2 bg-saffron hover:bg-saffron-dark disabled:opacity-50 text-white text-xs sm:text-sm font-bold px-4 py-3 rounded-lg cursor-pointer"
              >
                <FileText className="w-4 h-4" />
                DOWNLOAD MULTI-PAGE PDF
              </button>

              <button
                type="button"
                disabled={Boolean(busyText) || imageDocs.length === 0}
                onClick={() => void handleDownloadAllJpgZip()}
                className="sm:col-span-2 inline-flex items-center justify-center gap-2 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs sm:text-sm font-bold px-4 py-3 rounded-lg cursor-pointer"
              >
                <FileArchive className="w-4 h-4" />
                DOWNLOAD ALL JPG (ZIP · {imageDocs.length} High-Quality 300 DPI Images)
              </button>
            </div>

            {imageDocs.length > 0 && (
              <div className="border-t border-slate-200 pt-4 space-y-2.5">
                <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wide">
                  Download Individual JPG (Images Only)
                </h3>
                <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                  {imageDocs.map((item, idx) => (
                    <div key={item.id} className="flex items-center justify-between gap-3 px-3 py-2 bg-slate-50/50 text-xs">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <img src={item.previewUrl} alt="" className="w-8 h-10 object-cover rounded border border-slate-300 bg-white" />
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-800 truncate">{idx + 1}. {item.name}</p>
                          <p className="text-[10px] font-mono text-slate-500">
                            {item.edit.filterMode} · {item.processedWidth}×{item.processedHeight} px
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(busyText)}
                        onClick={() => void handleDownloadSingleJpg(item, idx)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 bg-white border border-royalblue text-royalblue hover:bg-blue-50 font-semibold rounded cursor-pointer shrink-0"
                      >
                        <Download className="w-3.5 h-3.5" />
                        JPG
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {pdfPageDocs.length > 0 && (
              <div className="border-t border-slate-200 pt-3 text-[11px] text-slate-600 flex items-start gap-2">
                <FileText className="w-4 h-4 text-royalblue shrink-0 mt-0.5" />
                <span>
                  {pdfPageDocs.length} uploaded PDF page{pdfPageDocs.length > 1 ? 's' : ''} are embedded at original vector quality inside the downloaded One-Page / Multi-Page A4 PDF (not downgraded to JPG).
                </span>
              </div>
            )}
          </div>

          {/* Authorized Print Integration */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4">
            <div className="space-y-1">
              <h2 className="text-base font-bold text-royalblue flex items-center gap-2">
                <Printer className="w-4 h-4 text-saffron" />
                {isAdmin ? 'Admin Authorized A4 Print' : 'Send to Print Counter'}
              </h2>
              <p className="text-xs text-slate-600">
                Target Printer: <strong className="font-mono">{brotherPrinterName}</strong> (Strict A4 · Zero Letter fallback)
                {isAdmin && (
                  <span className={agentOnline && brotherOnline ? ' text-emerald-700 font-semibold' : ' text-amber-700 font-semibold'}>
                    {' '}· {agentOnline ? (brotherOnline ? 'Ready' : 'Offline') : 'Agent Offline'}
                  </span>
                )}
              </p>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-600">PDF Mode</span>
                <strong className="text-royalblue">
                  {layoutMode === 'ONE_PAGE' ? 'One-Page A4' : 'Multi-Page A4'} ({orientation})
                </strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Actual A4 Pages</span>
                <strong className="font-mono">{activePrintPageCount}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Rate per Sheet</span>
                <strong className="font-mono">{formatRupees(pricePerSheetPaise)}</strong>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-2 text-sm">
                <span className="font-bold text-slate-800">Estimated Total</span>
                <strong className="font-mono text-royalblue">{formatRupees(estimatedBillPaise)}</strong>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-semibold text-slate-700 block">Copies</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={copies}
                  onChange={(e) => setCopies(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 font-mono"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold text-slate-700 block">Print Mode</span>
                <select
                  value={printMode}
                  onChange={(e) => setPrintMode(e.target.value as 'SIMPLEX' | 'DUPLEX')}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 bg-white"
                >
                  <option value="SIMPLEX">Single-Sided (Simplex)</option>
                  <option value="DUPLEX">Double-Sided (Duplex)</option>
                </select>
              </label>
            </div>

            {!isAdmin ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <input
                  type="text"
                  placeholder="Your Name (Optional)"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  className="border border-slate-300 rounded-lg px-3 py-2"
                />
                <input
                  type="tel"
                  placeholder="Mobile (Optional)"
                  value={customerMobile}
                  onChange={(e) => setCustomerMobile(e.target.value)}
                  className="border border-slate-300 rounded-lg px-3 py-2"
                />
              </div>
            ) : (
              <label className="block space-y-1 text-xs">
                <span className="font-semibold text-slate-700">Payment Mode (Accounting)</span>
                <select
                  value={adminPaymentMode}
                  onChange={(e) => setAdminPaymentMode(e.target.value as 'CASH' | 'UPI_QR' | 'UNPAID')}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 bg-white"
                >
                  <option value="CASH">Cash Received</option>
                  <option value="UPI_QR">UPI Received</option>
                  <option value="UNPAID">Unpaid / Pending</option>
                </select>
              </label>
            )}

            <button
              type="button"
              disabled={Boolean(busyText) || activeDocs.length === 0}
              onClick={() => void handlePrintAction()}
              className="w-full inline-flex items-center justify-center gap-2 bg-royalblue hover:bg-royalblue-dark disabled:opacity-50 text-white text-sm font-bold py-3 rounded-lg cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              {isAdmin
                ? `Queue Authorized A4 Print (${formatRupees(estimatedBillPaise)})`
                : `Submit to Print Counter (${formatRupees(estimatedBillPaise)})`}
            </button>

            <p className="text-[11px] text-slate-500 flex items-start gap-1.5 leading-relaxed">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0 mt-0.5" />
              {isAdmin
                ? 'Queued jobs require an active Windows Print Agent connected to Brother DCP-B7640DWB and enforce strict A4 paper size (no Letter fallback).'
                : 'Submitting creates a private counter order only. Payment verification and Admin print authorization are mandatory before anything prints.'}
            </p>
          </div>
        </div>
      )}
    </section>
  );
};
