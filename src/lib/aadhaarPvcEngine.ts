import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument, rgb } from 'pdf-lib';
import {
  applyCardAdjustmentsToCanvas,
  CardAdjustmentSettings,
  detectCardQuadAndConfidence,
  hasSignificantAdjustments,
  injectJpegDpiMetadata,
  isAxisAlignedQuad,
  NEUTRAL_CARD_ADJUSTMENTS,
  PerspectiveQuad,
  SmartCardDetectionResult,
  warpPerspectiveToCanvas,
} from './pvcImageProcessing';

export type { CardAdjustmentSettings, PerspectiveQuad, SmartCardDetectionResult };
export { NEUTRAL_CARD_ADJUSTMENTS };

// Bundle PDF.js worker locally with Vite (zero external CDN or third-party requests)
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export const PVC_WIDTH_MM = 85.6;
export const PVC_HEIGHT_MM = 54.0;
export const PVC_ASPECT_RATIO = PVC_WIDTH_MM / PVC_HEIGHT_MM; // ~1.585185

// Dedicated EPSON EcoTank L8050 PVC ID Card Preset (CR80 Epson Photo+ Card 54 x 86 mm)
export const EPSON_L8050_PRESET = {
  id: 'EPSON_L8050_PVC' as const,
  name: 'EPSON L8050 – PVC ID CARD',
  widthMm: 86.0,
  heightMm: 54.0,
  aspectRatio: 86.0 / 54.0, // ~1.59259
  orientation: 'LANDSCAPE' as const,
  dpi: 300,
  outputWidthPx: Math.round((86.0 / 25.4) * 300), // 1016 px
  outputHeightPx: Math.round((54.0 / 25.4) * 300), // 638 px
  cardType: 'White inkjet-printable coated PVC',
  thicknessMm: 0.76,
  epsonPhotoPlusPaperSize: 'Card 54 × 86 mm',
  scalePercent: 100,
} as const;

export type PvcPrinterPresetId = 'EPSON_L8050_PVC' | 'STANDARD_PVC_600DPI';

// Exact 600 DPI equivalent for 85.6 x 54 mm PVC card
export const TARGET_600_DPI_CARD_W = Math.round((PVC_WIDTH_MM / 25.4) * 600); // 2022 px
export const TARGET_600_DPI_CARD_H = Math.round((PVC_HEIGHT_MM / 25.4) * 600); // 1276 px
export const MIN_300_DPI_CARD_W = Math.round((PVC_WIDTH_MM / 25.4) * 300); // 1011 px
export const HIGH_QUALITY_JPEG = 0.97; // 97% JPEG quality (>= 95% requirement)

export type RotationDegrees = 0 | 90 | 180 | 270;

export type PvcDocumentType =
  | 'AADHAAR'
  | 'PAN'
  | 'JAN_AADHAAR'
  | 'AYUSHMAN'
  | 'ABHA'
  | 'VOTER_ID'
  | 'RC'
  | 'DL'
  | 'FARMER_ID'
  | 'OTHER_ID';

export const PVC_DOCUMENT_LABELS: Record<PvcDocumentType, { label: string; hi: string; slug: string }> = {
  AADHAAR: { label: 'Aadhaar / e-Aadhaar', hi: 'आधार कार्ड', slug: 'aadhaar' },
  PAN: { label: 'PAN / e-PAN', hi: 'पैन कार्ड', slug: 'pan' },
  JAN_AADHAAR: { label: 'Jan Aadhaar', hi: 'जन आधार', slug: 'jan-aadhaar' },
  AYUSHMAN: { label: 'Ayushman Bharat (PM-JAY)', hi: 'आयुष्मान कार्ड', slug: 'ayushman' },
  ABHA: { label: 'ABHA Health Card', hi: 'आभा कार्ड', slug: 'abha' },
  VOTER_ID: { label: 'Voter ID / EPIC', hi: 'मतदाता पहचान पत्र', slug: 'voter-id' },
  RC: { label: 'Vehicle RC', hi: 'वाहन आरसी', slug: 'rc' },
  DL: { label: 'Driving Licence (DL)', hi: 'ड्राइविंग लाइसेंस', slug: 'dl' },
  FARMER_ID: { label: 'Farmer ID', hi: 'किसान आईडी', slug: 'farmer-id' },
  OTHER_ID: { label: 'Other ID Card', hi: 'अन्य आईडी कार्ड', slug: 'id-card' },
};

export interface NormalizedCropRect {
  x: number; // 0..1
  y: number; // 0..1
  width: number; // 0..1
  height: number; // 0..1
}

export interface BorderDetectionResult {
  crop: NormalizedCropRect;
  trimmedWhiteMargin: boolean;
  strippedOuterBorderLine: boolean;
  confidence: 'HIGH' | 'MEDIUM' | 'FALLBACK';
  note: string;
}

export interface RenderedPreviewSurface {
  blobUrl: string;
  width: number;
  height: number;
}

export interface GeneratedAsset {
  blobUrl: string;
  width: number;
  height: number;
  sizeBytes: number;
  filename: string;
}

export interface PvcExportBundle {
  printerPreset: PvcPrinterPresetId;
  cardWidthMm: number;
  cardHeightMm: number;
  combined: GeneratedAsset;
  front: GeneratedAsset;
  back: GeneratedAsset | null;
  pdf: GeneratedAsset; // A4 print-ready sheet
  frontCardPdf: GeneratedAsset & { bytes: Uint8Array }; // Exact 86x54mm Landscape PDF for Front pass
  backCardPdf: (GeneratedAsset & { bytes: Uint8Array }) | null; // Exact 86x54mm Landscape PDF for Back pass
  twoSidedCardPdf: GeneratedAsset | null; // 2-Page 86x54mm Landscape PDF (Epson Photo+ 2-Sided compatible)
  effectiveDpi: number;
  dpiMetadataEmbedded: number;
  jpegQualityPercent: number;
  safetyMarginMm: number;
  singleSided: boolean;
}

export interface LocalPdfDocument {
  doc: pdfjsLib.PDFDocumentProxy;
  numPages: number;
  destroy: () => Promise<void>;
}

export async function detectLocalFileType(file: File): Promise<'pdf' | 'jpeg' | 'png'> {
  const headerBuf = await file.slice(0, 8).arrayBuffer();
  const b = new Uint8Array(headerBuf);
  if (b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) {
    return 'pdf';
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return 'jpeg';
  }
  if (
    b.length >= 8 &&
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47 &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  ) {
    return 'png';
  }
  throw new Error('INVALID_FILE_TYPE: Only PDF, JPG, JPEG, and PNG files are supported.');
}

export async function openLocalPdfDocument(
  pdfBytes: Uint8Array,
  password?: string,
): Promise<LocalPdfDocument> {
  const task = pdfjsLib.getDocument({
    data: pdfBytes.slice(),
    password: password || undefined,
    useSystemFonts: true,
  });

  try {
    const doc = await task.promise;
    return {
      doc,
      numPages: doc.numPages,
      destroy: async () => {
        try {
          await doc.cleanup();
        } catch {
          // ignore cleanup errors
        }
        await task.destroy();
      },
    };
  } catch (err: unknown) {
    const e = err as { name?: string; code?: number; message?: string };
    if (e?.name === 'PasswordException') {
      if (e.code === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD) {
        throw new Error('PDF_PASSWORD_INCORRECT');
      }
      throw new Error('PDF_PASSWORD_REQUIRED');
    }
    throw new Error(e?.message || 'PDF_OPEN_FAILED');
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new Error('CANVAS_EXPORT_FAILED'));
        else resolve(blob);
      },
      mime,
      quality,
    );
  });
}

function releaseCanvas(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  canvas.width = 0;
  canvas.height = 0;
}

function applyFineRotationToCanvas(srcCanvas: HTMLCanvasElement, fineAngleDeg: number): HTMLCanvasElement {
  if (Math.abs(fineAngleDeg) < 0.05) return srcCanvas;

  const out = document.createElement('canvas');
  out.width = srcCanvas.width;
  out.height = srcCanvas.height;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  ctx.save();
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((fineAngleDeg * Math.PI) / 180);
  ctx.drawImage(srcCanvas, -srcCanvas.width / 2, -srcCanvas.height / 2);
  ctx.restore();

  releaseCanvas(srcCanvas);
  return out;
}

export async function renderPdfPageForPreview(
  pdfDoc: LocalPdfDocument,
  pageNumber: number,
  rotation: RotationDegrees,
  fineAngleDeg = 0,
): Promise<RenderedPreviewSurface> {
  const page = await pdfDoc.doc.getPage(pageNumber);
  const baseVp = page.getViewport({ scale: 1, rotation });
  const maxDim = Math.max(baseVp.width, baseVp.height);
  const scale = Math.min(3.0, Math.max(1.5, 2200 / maxDim));
  const viewport = page.getViewport({ scale, rotation });

  let canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvasContext: ctx,
    viewport,
    canvas,
  }).promise;

  canvas = applyFineRotationToCanvas(canvas, fineAngleDeg);

  const blob = await canvasToBlob(canvas, 'image/jpeg', 0.94);
  const width = canvas.width;
  const height = canvas.height;
  releaseCanvas(canvas);
  page.cleanup();

  return {
    blobUrl: URL.createObjectURL(blob),
    width,
    height,
  };
}

export function loadHtmlImageFromFile(file: File): Promise<{ image: HTMLImageElement; objectUrl: string }> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ image: img, objectUrl });
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('IMAGE_DECODE_FAILED'));
    };
    img.src = objectUrl;
  });
}

export function getRotatedDimensions(
  naturalW: number,
  naturalH: number,
  rotation: RotationDegrees,
): { width: number; height: number } {
  if (rotation === 90 || rotation === 270) {
    return { width: naturalH, height: naturalW };
  }
  return { width: naturalW, height: naturalH };
}

function drawRotatedImageToCanvas(
  img: HTMLImageElement,
  rotation: RotationDegrees,
  fineAngleDeg: number,
  targetW: number,
  targetH: number,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  ctx.save();
  ctx.translate(targetW / 2, targetH / 2);
  ctx.rotate(((rotation + fineAngleDeg) * Math.PI) / 180);
  if (rotation === 90 || rotation === 270) {
    ctx.drawImage(img, -targetH / 2, -targetW / 2, targetH, targetW);
  } else {
    ctx.drawImage(img, -targetW / 2, -targetH / 2, targetW, targetH);
  }
  ctx.restore();

  return canvas;
}

export async function renderImageForPreview(
  img: HTMLImageElement,
  rotation: RotationDegrees,
  fineAngleDeg = 0,
): Promise<RenderedPreviewSurface> {
  const rot = getRotatedDimensions(img.naturalWidth, img.naturalHeight, rotation);
  const maxDim = Math.max(rot.width, rot.height);
  const scale = maxDim > 2000 ? 2000 / maxDim : 1;
  const w = Math.max(1, Math.round(rot.width * scale));
  const h = Math.max(1, Math.round(rot.height * scale));

  const canvas = drawRotatedImageToCanvas(img, rotation, fineAngleDeg, w, h);
  const blob = await canvasToBlob(canvas, 'image/jpeg', 0.94);
  releaseCanvas(canvas);

  return {
    blobUrl: URL.createObjectURL(blob),
    width: w,
    height: h,
  };
}

export function buildDefaultCropForSurface(
  surfaceWidth: number,
  surfaceHeight: number,
  preset: 'FULL_CENTER' | 'EAADHAAR_FRONT' | 'EAADHAAR_BACK',
): NormalizedCropRect {
  const surfaceRatio = surfaceWidth / Math.max(1, surfaceHeight);

  if (preset === 'EAADHAAR_FRONT' || preset === 'EAADHAAR_BACK') {
    const w = 0.43;
    const h = Math.min(0.4, (w * surfaceRatio) / PVC_ASPECT_RATIO);
    const y = Math.max(0.05, Math.min(1 - h - 0.03, 0.68));
    const x = preset === 'EAADHAAR_FRONT' ? 0.055 : 0.515;
    return { x, y, width: w, height: h };
  }

  const pad = 0.96;
  let w = pad;
  let h = (w * surfaceRatio) / PVC_ASPECT_RATIO;
  if (h > pad) {
    h = pad;
    w = (h * PVC_ASPECT_RATIO) / surfaceRatio;
  }
  return {
    x: (1 - w) / 2,
    y: (1 - h) / 2,
    width: w,
    height: h,
  };
}

// ============================================================================
// PURE PIXEL-LEVEL CARD BORDER DETECTION & EXTRA-BORDER STRIPPER
// Removes outer white margins, black scanner edges, solid/dashed/dotted cut lines
// without ever cutting card text, photo, QR code, or official details.
// ============================================================================

function pixelLuminance(rgba: Uint8ClampedArray, idx: number): number {
  return 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
}

function pixelChroma(rgba: Uint8ClampedArray, idx: number): number {
  const r = rgba[idx];
  const g = rgba[idx + 1];
  const b = rgba[idx + 2];
  return Math.max(r, g, b) - Math.min(r, g, b);
}

interface LineMetrics {
  nonWhiteFrac: number;
  darkNeutralFrac: number;
  coloredFrac: number;
  transitions: number;
}

function measureHorizontalLine(
  rgba: Uint8ClampedArray,
  imgW: number,
  y: number,
  x0: number,
  x1: number,
): LineMetrics {
  const span = Math.max(1, x1 - x0 + 1);
  let nonWhite = 0;
  let darkNeutral = 0;
  let colored = 0;
  let transitions = 0;
  let prevInk = false;

  for (let x = x0; x <= x1; x++) {
    const idx = (y * imgW + x) * 4;
    const lum = pixelLuminance(rgba, idx);
    const chr = pixelChroma(rgba, idx);
    const isInk = lum < 235 || chr > 22;
    if (isInk) {
      nonWhite++;
      if (chr > 28) colored++;
      else if (lum < 150) darkNeutral++;
    }
    if (x > x0 && isInk !== prevInk) transitions++;
    prevInk = isInk;
  }

  return {
    nonWhiteFrac: nonWhite / span,
    darkNeutralFrac: darkNeutral / span,
    coloredFrac: colored / span,
    transitions,
  };
}

function measureVerticalLine(
  rgba: Uint8ClampedArray,
  imgW: number,
  x: number,
  y0: number,
  y1: number,
): LineMetrics {
  const span = Math.max(1, y1 - y0 + 1);
  let nonWhite = 0;
  let darkNeutral = 0;
  let colored = 0;
  let transitions = 0;
  let prevInk = false;

  for (let y = y0; y <= y1; y++) {
    const idx = (y * imgW + x) * 4;
    const lum = pixelLuminance(rgba, idx);
    const chr = pixelChroma(rgba, idx);
    const isInk = lum < 235 || chr > 22;
    if (isInk) {
      nonWhite++;
      if (chr > 28) colored++;
      else if (lum < 150) darkNeutral++;
    }
    if (y > y0 && isInk !== prevInk) transitions++;
    prevInk = isInk;
  }

  return {
    nonWhiteFrac: nonWhite / span,
    darkNeutralFrac: darkNeutral / span,
    coloredFrac: colored / span,
    transitions,
  };
}

function isPureBackgroundEdge(m: LineMetrics): boolean {
  // Either blank white paper margin OR uniform solid black scanner bezel edge
  return m.nonWhiteFrac < 0.014 || (m.darkNeutralFrac > 0.88 && m.coloredFrac < 0.02);
}

function isLikelyOuterCutBorderLine(m: LineMetrics): boolean {
  // Matches:
  // 1) Solid dark outline box (high darkNeutral, almost no color)
  // 2) Dashed / dotted cut line (repeated dark-white transitions with neutral gray/black ink)
  if (m.coloredFrac > 0.05) return false;
  const solidDarkLine = m.darkNeutralFrac > 0.35;
  const dashedOrDottedLine = m.transitions >= 12 && m.darkNeutralFrac > 0.06 && m.nonWhiteFrac < 0.82;
  return solidDarkLine || dashedOrDottedLine;
}

export interface DetectCardBoundaryOptions {
  searchRegion?: NormalizedCropRect;
  safetyMarginMm?: number;
  lockPvcRatio?: boolean;
}

export function detectCardBoundaryFromRgba(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  options: DetectCardBoundaryOptions = {},
): BorderDetectionResult {
  const region = options.searchRegion || { x: 0, y: 0, width: 1, height: 1 };
  const safetyMarginMm = Math.max(0, Math.min(5, options.safetyMarginMm ?? 0));
  const lockPvcRatio = options.lockPvcRatio ?? true;

  const rx0 = Math.max(0, Math.floor(region.x * imgW));
  const ry0 = Math.max(0, Math.floor(region.y * imgH));
  const rx1 = Math.min(imgW - 1, Math.ceil((region.x + region.width) * imgW) - 1);
  const ry1 = Math.min(imgH - 1, Math.ceil((region.y + region.height) * imgH) - 1);

  const regW = Math.max(1, rx1 - rx0 + 1);
  const regH = Math.max(1, ry1 - ry0 + 1);

  let top = ry0;
  let bottom = ry1;
  let left = rx0;
  let right = rx1;

  // PASS 1: Trim outer white paper margins & solid black scan bezels
  while (top < bottom - 20 && isPureBackgroundEdge(measureHorizontalLine(rgba, imgW, top, left, right))) {
    top++;
  }
  while (bottom > top + 20 && isPureBackgroundEdge(measureHorizontalLine(rgba, imgW, bottom, left, right))) {
    bottom--;
  }
  while (left < right - 20 && isPureBackgroundEdge(measureVerticalLine(rgba, imgW, left, top, bottom))) {
    left++;
  }
  while (right > left + 20 && isPureBackgroundEdge(measureVerticalLine(rgba, imgW, right, top, bottom))) {
    right--;
  }

  const trimmedWhiteMargin = top > ry0 + 1 || bottom < ry1 - 1 || left > rx0 + 1 || right < rx1 - 1;
  let strippedOuterBorderLine = false;

  // PASS 2: Detect & strip outer solid/dashed/dotted cut-line frames separated by a clean white gap
  // Inspect up to 9% inward on each side (never reaches into inner card text/photo/QR)
  const stripCutLineFromSide = (side: 'top' | 'bottom' | 'left' | 'right'): boolean => {
    const curW = right - left + 1;
    const curH = bottom - top + 1;
    const maxScan = Math.max(8, Math.round((side === 'top' || side === 'bottom' ? curH : curW) * 0.09));

    // Only consider stripping if the immediate outer edge looks like a neutral cut/border line
    const edgeMetrics =
      side === 'top'
        ? measureHorizontalLine(rgba, imgW, top, left, right)
        : side === 'bottom'
          ? measureHorizontalLine(rgba, imgW, bottom, left, right)
          : side === 'left'
            ? measureVerticalLine(rgba, imgW, left, top, bottom)
            : measureVerticalLine(rgba, imgW, right, top, bottom);

    if (!isLikelyOuterCutBorderLine(edgeMetrics)) return false;

    // Scan inward past the border line thickness (1..10 px) looking for a clean white separator band (>= 2 px)
    let seenGapStart = -1;
    let gapLength = 0;

    for (let offset = 1; offset <= maxScan; offset++) {
      const m =
        side === 'top'
          ? measureHorizontalLine(rgba, imgW, top + offset, left + 2, right - 2)
          : side === 'bottom'
            ? measureHorizontalLine(rgba, imgW, bottom - offset, left + 2, right - 2)
            : side === 'left'
              ? measureVerticalLine(rgba, imgW, left + offset, top + 2, bottom - 2)
              : measureVerticalLine(rgba, imgW, right - offset, top + 2, bottom - 2);

      // Ignore the side rails of the outer box by sampling inset by 2..8 px on the perpendicular axis
      const inset = Math.max(4, Math.round((side === 'top' || side === 'bottom' ? curW : curH) * 0.04));
      const innerM =
        side === 'top'
          ? measureHorizontalLine(rgba, imgW, top + offset, left + inset, right - inset)
          : side === 'bottom'
            ? measureHorizontalLine(rgba, imgW, bottom - offset, left + inset, right - inset)
            : side === 'left'
              ? measureVerticalLine(rgba, imgW, left + offset, top + inset, bottom - inset)
              : measureVerticalLine(rgba, imgW, right - offset, top + inset, bottom - inset);

      const isBlankBand = innerM.nonWhiteFrac < 0.015;
      const stillBorderLine = offset <= 10 && isLikelyOuterCutBorderLine(m);

      if (isBlankBand) {
        if (seenGapStart === -1) seenGapStart = offset;
        gapLength++;
      } else if (seenGapStart !== -1 && gapLength >= 2) {
        // Found inner card content right after the outer border + white gap!
        if (side === 'top') top += offset;
        else if (side === 'bottom') bottom -= offset;
        else if (side === 'left') left += offset;
        else right -= offset;
        return true;
      } else if (!stillBorderLine) {
        // Immediately hit real card content with no gap (card itself has a printed border) — keep it intact!
        if (offset <= 4 && isLikelyOuterCutBorderLine(edgeMetrics) && innerM.nonWhiteFrac > 0.08) {
          // If it's just a 1-3px black scan border directly hugging the card edge, trim only those 1-3px
          if (edgeMetrics.darkNeutralFrac > 0.72) {
            if (side === 'top') top += offset;
            else if (side === 'bottom') bottom -= offset;
            else if (side === 'left') left += offset;
            else right -= offset;
            return true;
          }
        }
        return false;
      }
    }

    return false;
  };

  // Run up to 2 passes to catch double borders (outer dashed box + inner solid trim line)
  for (let pass = 0; pass < 2; pass++) {
    let anyStripped = false;
    if (stripCutLineFromSide('top')) anyStripped = true;
    if (stripCutLineFromSide('bottom')) anyStripped = true;
    if (stripCutLineFromSide('left')) anyStripped = true;
    if (stripCutLineFromSide('right')) anyStripped = true;
    if (anyStripped) {
      strippedOuterBorderLine = true;
      // Re-trim any white margin uncovered after removing the border line
      while (top < bottom - 20 && isPureBackgroundEdge(measureHorizontalLine(rgba, imgW, top, left, right))) {
        top++;
      }
      while (bottom > top + 20 && isPureBackgroundEdge(measureHorizontalLine(rgba, imgW, bottom, left, right))) {
        bottom--;
      }
      while (left < right - 20 && isPureBackgroundEdge(measureVerticalLine(rgba, imgW, left, top, bottom))) {
        left++;
      }
      while (right > left + 20 && isPureBackgroundEdge(measureVerticalLine(rgba, imgW, right, top, bottom))) {
        right--;
      }
    } else {
      break;
    }
  }

  let detW = right - left + 1;
  let detH = bottom - top + 1;

  // Validate detected box sanity (must be at least 20% of search region)
  if (detW < regW * 0.2 || detH < regH * 0.2) {
    return {
      crop: region,
      trimmedWhiteMargin: false,
      strippedOuterBorderLine: false,
      confidence: 'FALLBACK',
      note: 'Card edges were faint; preserved full search area for manual adjustment.',
    };
  }

  // PASS 3: Apply configurable safety margin (default 0 mm = exact tight edge)
  if (safetyMarginMm > 0) {
    const padX = Math.round((safetyMarginMm / PVC_WIDTH_MM) * detW);
    const padY = Math.round((safetyMarginMm / PVC_HEIGHT_MM) * detH);
    left = Math.max(0, left - padX);
    right = Math.min(imgW - 1, right + padX);
    top = Math.max(0, top - padY);
    bottom = Math.min(imgH - 1, bottom + padY);
    detW = right - left + 1;
    detH = bottom - top + 1;
  }

  // PASS 4: Align to exact PVC 85.6 x 54 mm aspect ratio WITHOUT cutting inward into card content
  if (lockPvcRatio) {
    const currentRatio = detW / Math.max(1, detH);
    if (Math.abs(currentRatio - PVC_ASPECT_RATIO) > 0.015) {
      if (currentRatio > PVC_ASPECT_RATIO) {
        // Wider than 1.585: expand height symmetrically so nothing on left/right is cut
        const desiredH = Math.round(detW / PVC_ASPECT_RATIO);
        const extraH = desiredH - detH;
        const addTop = Math.floor(extraH / 2);
        const addBottom = extraH - addTop;
        top = Math.max(0, top - addTop);
        bottom = Math.min(imgH - 1, bottom + addBottom);
        detH = bottom - top + 1;
        // If clamped by image edge, shift opposite side without shrinking past detected content
        if (detH < desiredH) {
          if (top === 0) bottom = Math.min(imgH - 1, top + desiredH - 1);
          else if (bottom === imgH - 1) top = Math.max(0, bottom - desiredH + 1);
          detH = bottom - top + 1;
        }
      } else {
        // Taller than 1.585: expand width symmetrically so nothing on top/bottom is cut
        const desiredW = Math.round(detH * PVC_ASPECT_RATIO);
        const extraW = desiredW - detW;
        const addLeft = Math.floor(extraW / 2);
        const addRight = extraW - addLeft;
        left = Math.max(0, left - addLeft);
        right = Math.min(imgW - 1, right + addRight);
        detW = right - left + 1;
        if (detW < desiredW) {
          if (left === 0) right = Math.min(imgW - 1, left + desiredW - 1);
          else if (right === imgW - 1) left = Math.max(0, right - desiredW + 1);
          detW = right - left + 1;
        }
      }
    }
  }

  const finalRatio = detW / Math.max(1, detH);
  const ratioDelta = Math.abs(finalRatio - PVC_ASPECT_RATIO);
  const confidence: 'HIGH' | 'MEDIUM' = ratioDelta < 0.08 ? 'HIGH' : 'MEDIUM';

  const actions: string[] = [];
  if (strippedOuterBorderLine) actions.push('outer border/cut-line stripped');
  if (trimmedWhiteMargin) actions.push('extra outer margin removed');
  if (actions.length === 0) actions.push('card edges tightly aligned');

  return {
    crop: {
      x: Math.max(0, Math.min(1, left / imgW)),
      y: Math.max(0, Math.min(1, top / imgH)),
      width: Math.max(0.08, Math.min(1, detW / imgW)),
      height: Math.max(0.08, Math.min(1, detH / imgH)),
    },
    trimmedWhiteMargin,
    strippedOuterBorderLine,
    confidence,
    note: `Auto-detected card boundary (${actions.join(' · ')}; safety margin ${safetyMarginMm.toFixed(1)} mm).`,
  };
}

async function sampleSurfaceRgba(
  surfaceBlobUrl: string,
  maxAnalysisDim = 1000,
): Promise<{ rgba: Uint8ClampedArray; width: number; height: number }> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('SURFACE_LOAD_FAILED'));
    el.src = surfaceBlobUrl;
  });

  const maxDim = Math.max(img.naturalWidth, img.naturalHeight);
  const scale = maxDim > maxAnalysisDim ? maxAnalysisDim / maxDim : 1;
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const imageData = ctx.getImageData(0, 0, w, h);
  releaseCanvas(canvas);
  return { rgba: imageData.data, width: w, height: h };
}

export async function autoDetectCardBoundaryOnSurface(
  surfaceBlobUrl: string,
  preset: 'FULL' | 'EAADHAAR_FRONT' | 'EAADHAAR_BACK',
  safetyMarginMm = 0,
  lockPvcRatio = true,
): Promise<BorderDetectionResult> {
  const { rgba, width, height } = await sampleSurfaceRgba(surfaceBlobUrl, 1100);

  let searchRegion: NormalizedCropRect = { x: 0, y: 0, width: 1, height: 1 };
  if (preset === 'EAADHAAR_FRONT') {
    searchRegion = { x: 0.01, y: 0.56, width: 0.49, height: 0.43 };
  } else if (preset === 'EAADHAAR_BACK') {
    searchRegion = { x: 0.50, y: 0.56, width: 0.49, height: 0.43 };
  }

  return detectCardBoundaryFromRgba(rgba, width, height, {
    searchRegion,
    safetyMarginMm,
    lockPvcRatio,
  });
}

export async function removeExtraBorderInsideCrop(
  surfaceBlobUrl: string,
  currentCrop: NormalizedCropRect,
  safetyMarginMm = 0,
  lockPvcRatio = true,
): Promise<BorderDetectionResult> {
  const { rgba, width, height } = await sampleSurfaceRgba(surfaceBlobUrl, 1100);
  return detectCardBoundaryFromRgba(rgba, width, height, {
    searchRegion: currentCrop,
    safetyMarginMm,
    lockPvcRatio,
  });
}

// Unified One-Click Auto Crop, Perspective/Skew Detection & Safe Auto Tone Analysis.
// Strictly preserves card borders, text, photos, QR codes, and barcodes.
// Flags manualCropRequired: true whenever detection confidence is low.
export async function autoAnalyzeAndAdjustCardSurface(
  surfaceBlobUrl: string,
  preset: 'FULL' | 'EAADHAAR_FRONT' | 'EAADHAAR_BACK',
  safetyMarginMm = 0,
  lockPvcRatio = true,
): Promise<SmartCardDetectionResult & { trimmedWhiteMargin: boolean; strippedOuterBorderLine: boolean }> {
  const { rgba, width, height } = await sampleSurfaceRgba(surfaceBlobUrl, 1100);

  let searchRegion: NormalizedCropRect = { x: 0, y: 0, width: 1, height: 1 };
  if (preset === 'EAADHAAR_FRONT') {
    searchRegion = { x: 0.01, y: 0.56, width: 0.49, height: 0.43 };
  } else if (preset === 'EAADHAAR_BACK') {
    searchRegion = { x: 0.50, y: 0.56, width: 0.49, height: 0.43 };
  }

  // Step 1: Run our safe white/black margin + dotted cut-line stripper first
  const marginResult = detectCardBoundaryFromRgba(rgba, width, height, {
    searchRegion,
    safetyMarginMm,
    lockPvcRatio,
  });

  // Step 2: For full card scans/photos (non-eAadhaar-split PDF), also run 4-corner perspective quad detection
  if (preset === 'FULL') {
    const quadResult = detectCardQuadAndConfidence(rgba, width, height, {
      searchRegion,
      safetyPaddingFrac: Math.max(0.01, safetyMarginMm / 120),
    });

    // If perspective tilt was clearly detected with medium/high confidence, prefer perspective quad!
    if (quadResult.detected && !quadResult.manualCropRequired && quadResult.quad && quadResult.hasPerspectiveTilt) {
      return {
        ...quadResult,
        trimmedWhiteMargin: marginResult.trimmedWhiteMargin,
        strippedOuterBorderLine: marginResult.strippedOuterBorderLine,
      };
    }

    // If quad detector explicitly says low confidence AND margin stripper didn't clearly remove a margin/cut-line,
    // request Manual Crop instead of guessing!
    if (
      quadResult.manualCropRequired &&
      !marginResult.trimmedWhiteMargin &&
      !marginResult.strippedOuterBorderLine
    ) {
      return {
        ...quadResult,
        trimmedWhiteMargin: false,
        strippedOuterBorderLine: false,
      };
    }

    // Otherwise use the ultra-safe margin/cut-line result if it succeeded cleanly
    if (marginResult.confidence !== 'FALLBACK') {
      const score = marginResult.confidence === 'HIGH' ? Math.max(82, quadResult.confidenceScore) : Math.max(66, quadResult.confidenceScore);
      return {
        detected: true,
        confidence: marginResult.confidence,
        confidenceScore: score,
        manualCropRequired: false,
        quad: null,
        crop: marginResult.crop,
        skewAngleDeg: quadResult.skewAngleDeg,
        hasPerspectiveTilt: false,
        recommendedAdjustments: quadResult.recommendedAdjustments,
        reason: marginResult.note,
        trimmedWhiteMargin: marginResult.trimmedWhiteMargin,
        strippedOuterBorderLine: marginResult.strippedOuterBorderLine,
      };
    }

    return {
      ...quadResult,
      manualCropRequired: true,
      confidence: 'LOW',
      trimmedWhiteMargin: marginResult.trimmedWhiteMargin,
      strippedOuterBorderLine: marginResult.strippedOuterBorderLine,
    };
  }

  // e-Aadhaar split PDF preset: check margin stripper confidence
  const eAadhaarTone = detectCardQuadAndConfidence(rgba, width, height, { searchRegion: marginResult.crop }).recommendedAdjustments;
  if (marginResult.confidence === 'FALLBACK') {
    return {
      detected: false,
      confidence: 'LOW',
      confidenceScore: 35,
      manualCropRequired: true,
      quad: null,
      crop: marginResult.crop,
      skewAngleDeg: 0,
      hasPerspectiveTilt: false,
      recommendedAdjustments: eAadhaarTone,
      reason: 'Card border inside e-Aadhaar PDF was faint. Please confirm crop manually before exporting.',
      trimmedWhiteMargin: false,
      strippedOuterBorderLine: false,
    };
  }

  return {
    detected: true,
    confidence: marginResult.confidence,
    confidenceScore: marginResult.confidence === 'HIGH' ? 92 : 74,
    manualCropRequired: false,
    quad: null,
    crop: marginResult.crop,
    skewAngleDeg: 0,
    hasPerspectiveTilt: false,
    recommendedAdjustments: eAadhaarTone,
    reason: marginResult.note,
    trimmedWhiteMargin: marginResult.trimmedWhiteMargin,
    strippedOuterBorderLine: marginResult.strippedOuterBorderLine,
  };
}

// ============================================================================
// 1:1 PREVIEW & 600 DPI EXPORT PIPELINE (JPG + PRINT-READY PDF)
// Both preview and final export share the exact same crop & fill projection
// ============================================================================

function drawCroppedRegionToCardCanvas(
  src: HTMLCanvasElement | HTMLImageElement,
  srcW: number,
  srcH: number,
  crop: NormalizedCropRect,
  cardW: number,
  cardH: number,
): HTMLCanvasElement {
  const sx = Math.max(0, Math.round(crop.x * srcW));
  const sy = Math.max(0, Math.round(crop.y * srcH));
  const sw = Math.max(1, Math.min(srcW - sx, Math.round(crop.width * srcW)));
  const sh = Math.max(1, Math.min(srcH - sy, Math.round(crop.height * srcH)));

  const card = document.createElement('canvas');
  card.width = cardW;
  card.height = cardH;
  const ctx = card.getContext('2d');
  if (!ctx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, cardW, cardH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  // Aspect-ratio-preserving contain fit (zero stretching/distortion).
  // When crop ratio matches PVC_ASPECT_RATIO (default lock + auto-detect), dw === cardW & dh === cardH (zero extra border!)
  const scale = Math.min(cardW / sw, cardH / sh);
  const dw = Math.round(sw * scale);
  const dh = Math.round(sh * scale);
  const dx = Math.round((cardW - dw) / 2);
  const dy = Math.round((cardH - dh) / 2);

  ctx.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
  return card;
}

export async function renderCropPreviewThumbnail(
  previewUrl: string,
  crop: NormalizedCropRect,
  options?: {
    quad?: PerspectiveQuad | null;
    adjustments?: CardAdjustmentSettings | null;
    targetAspectRatio?: number;
  },
): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('PREVIEW_LOAD_FAILED'));
    el.src = previewUrl;
  });

  const outW = 720;
  const outH = Math.round(outW / (options?.targetAspectRatio || PVC_ASPECT_RATIO));
  const useQuad = options?.quad && !isAxisAlignedQuad(options.quad, 0.005);

  const canvas = useQuad
    ? warpPerspectiveToCanvas(img, img.naturalWidth, img.naturalHeight, options!.quad!, outW, outH)
    : drawCroppedRegionToCardCanvas(img, img.naturalWidth, img.naturalHeight, crop, outW, outH);

  if (options?.adjustments && hasSignificantAdjustments(options.adjustments)) {
    applyCardAdjustmentsToCanvas(canvas, options.adjustments);
  }

  const blob = await canvasToBlob(canvas, 'image/jpeg', 0.94);
  releaseCanvas(canvas);
  return URL.createObjectURL(blob);
}

async function renderPdfRegionCanvas(
  pdfDoc: LocalPdfDocument,
  pageNumber: number,
  rotation: RotationDegrees,
  fineAngleDeg: number,
  crop: NormalizedCropRect,
  targetCardW: number,
  targetCardH: number,
): Promise<HTMLCanvasElement> {
  const page = await pdfDoc.doc.getPage(pageNumber);
  const baseVp = page.getViewport({ scale: 1, rotation });
  const cropPtsW = Math.max(10, crop.width * baseVp.width);
  const cropPtsH = Math.max(10, crop.height * baseVp.height);

  // Render vector PDF at 600 DPI equivalent
  const desiredScale = Math.min(targetCardW / cropPtsW, targetCardH / cropPtsH);
  const safeScale = Math.min(12, Math.max(1, desiredScale));

  if (Math.abs(fineAngleDeg) >= 0.05) {
    // Render full page at high-res (capped to protect browser RAM), apply exact same fineAngleDeg, then slice crop
    const maxPageScale = Math.min(safeScale, 4200 / Math.max(baseVp.width, baseVp.height));
    const vp = page.getViewport({ scale: maxPageScale, rotation });
    let fullCanvas = document.createElement('canvas');
    fullCanvas.width = Math.round(vp.width);
    fullCanvas.height = Math.round(vp.height);
    const fCtx = fullCanvas.getContext('2d');
    if (!fCtx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
    fCtx.fillStyle = '#FFFFFF';
    fCtx.fillRect(0, 0, fullCanvas.width, fullCanvas.height);

    await page.render({ canvasContext: fCtx, viewport: vp, canvas: fullCanvas }).promise;
    fullCanvas = applyFineRotationToCanvas(fullCanvas, fineAngleDeg);
    const card = drawCroppedRegionToCardCanvas(
      fullCanvas,
      fullCanvas.width,
      fullCanvas.height,
      crop,
      targetCardW,
      targetCardH,
    );
    releaseCanvas(fullCanvas);
    page.cleanup();
    return card;
  }

  const viewport = page.getViewport({ scale: safeScale, rotation });
  const originX = crop.x * viewport.width;
  const originY = crop.y * viewport.height;
  const cropPxW = Math.max(1, Math.round(crop.width * viewport.width));
  const cropPxH = Math.max(1, Math.round(crop.height * viewport.height));

  const rawCanvas = document.createElement('canvas');
  rawCanvas.width = cropPxW;
  rawCanvas.height = cropPxH;
  const ctx = rawCanvas.getContext('2d');
  if (!ctx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, cropPxW, cropPxH);

  await page.render({
    canvasContext: ctx,
    viewport,
    transform: [1, 0, 0, 1, -originX, -originY],
    canvas: rawCanvas,
  }).promise;

  page.cleanup();
  const card = drawCroppedRegionToCardCanvas(
    rawCanvas,
    rawCanvas.width,
    rawCanvas.height,
    { x: 0, y: 0, width: 1, height: 1 },
    targetCardW,
    targetCardH,
  );
  releaseCanvas(rawCanvas);
  return card;
}

function renderImageRegionCanvas(
  img: HTMLImageElement,
  rotation: RotationDegrees,
  fineAngleDeg: number,
  crop: NormalizedCropRect,
): HTMLCanvasElement {
  const rot = getRotatedDimensions(img.naturalWidth, img.naturalHeight, rotation);
  const fullRotated = drawRotatedImageToCanvas(img, rotation, fineAngleDeg, rot.width, rot.height);

  const sx = Math.max(0, Math.round(crop.x * rot.width));
  const sy = Math.max(0, Math.round(crop.y * rot.height));
  const sw = Math.max(1, Math.min(rot.width - sx, Math.round(crop.width * rot.width)));
  const sh = Math.max(1, Math.min(rot.height - sy, Math.round(crop.height * rot.height)));

  const out = document.createElement('canvas');
  out.width = sw;
  out.height = sh;
  const ctx = out.getContext('2d');
  if (!ctx) {
    releaseCanvas(fullRotated);
    throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, sw, sh);
  ctx.drawImage(fullRotated, sx, sy, sw, sh, 0, 0, sw, sh);
  releaseCanvas(fullRotated);
  return out;
}

export async function generateExactCardPdfBytes(
  pagesJpegBytes: Uint8Array[],
  cardWidthMm: number = EPSON_L8050_PRESET.widthMm,
  cardHeightMm: number = EPSON_L8050_PRESET.heightMm,
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  // Exact physical CR80 Landscape page dimensions in PDF points (100% scale, zero border)
  const pageW = (cardWidthMm / 25.4) * 72; // 243.78 pt for 86 mm
  const pageH = (cardHeightMm / 25.4) * 72; // 153.07 pt for 54 mm

  for (const jpgBytes of pagesJpegBytes) {
    const page = pdfDoc.addPage([pageW, pageH]);
    const embedded = await pdfDoc.embedJpg(jpgBytes);
    page.drawImage(embedded, {
      x: 0,
      y: 0,
      width: pageW,
      height: pageH,
    });
  }

  return pdfDoc.save();
}

export async function generateEpsonL8050TestCardBundle(): Promise<{
  previewUrl: string;
  pdfBytes: Uint8Array;
  pdfUrl: string;
  widthPx: number;
  heightPx: number;
  filename: string;
}> {
  const w = EPSON_L8050_PRESET.outputWidthPx; // 1016 px
  const h = EPSON_L8050_PRESET.outputHeightPx; // 638 px
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');

  // Clean white inkjet PVC background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);

  // Outer 1 mm safety alignment border (12 px @ 300 DPI)
  const pad = Math.round((1.5 / 25.4) * 300);
  ctx.strokeStyle = '#1E3A8A';
  ctx.lineWidth = 3;
  ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);

  // Corner L calibration ticks
  ctx.strokeStyle = '#FF6B00';
  ctx.lineWidth = 5;
  const tick = 34;
  // Top-left
  ctx.beginPath();
  ctx.moveTo(4, 4 + tick);
  ctx.lineTo(4, 4);
  ctx.lineTo(4 + tick, 4);
  // Top-right
  ctx.moveTo(w - 4 - tick, 4);
  ctx.lineTo(w - 4, 4);
  ctx.lineTo(w - 4, 4 + tick);
  // Bottom-left
  ctx.moveTo(4, h - 4 - tick);
  ctx.lineTo(4, h - 4);
  ctx.lineTo(4 + tick, h - 4);
  // Bottom-right
  ctx.moveTo(w - 4 - tick, h - 4);
  ctx.lineTo(w - 4, h - 4);
  ctx.lineTo(w - 4, h - 4 - tick);
  ctx.stroke();

  // Center alignment crosshair
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(w / 2 - 45, h / 2);
  ctx.lineTo(w / 2 + 45, h / 2);
  ctx.moveTo(w / 2, h / 2 - 45);
  ctx.lineTo(w / 2, h / 2 + 45);
  ctx.stroke();

  // Header & alignment text
  ctx.fillStyle = '#1E3A8A';
  ctx.font = 'bold 34px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('AVIRAJ GYAN SETU — EPSON L8050 PVC TEST CARD', w / 2, 95);

  ctx.fillStyle = '#FF6B00';
  ctx.font = 'bold 24px monospace';
  ctx.fillText('▲ TOP / LANDSCAPE ALIGNMENT EDGE ▲', w / 2, 142);

  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 26px monospace';
  ctx.fillText('86.0 × 54.0 mm (CR80) · 300 DPI · 1016 × 638 px · 100% SCALE', w / 2, h / 2 + 100);

  ctx.fillStyle = '#334155';
  ctx.font = '22px sans-serif';
  ctx.fillText('White Inkjet-Printable Coated PVC (0.76 mm) + Epson ID Card Tray ONLY', w / 2, h - 76);

  const jpgBlob = await canvasToBlob(canvas, 'image/jpeg', HIGH_QUALITY_JPEG);
  releaseCanvas(canvas);
  const jpgBytes = new Uint8Array(await jpgBlob.arrayBuffer());
  const pdfBytes = await generateExactCardPdfBytes([jpgBytes], EPSON_L8050_PRESET.widthMm, EPSON_L8050_PRESET.heightMm);
  const pdfBlob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });

  return {
    previewUrl: URL.createObjectURL(jpgBlob),
    pdfBytes,
    pdfUrl: URL.createObjectURL(pdfBlob),
    widthPx: w,
    heightPx: h,
    filename: 'epson-l8050-pvc-86x54mm-test-card.pdf',
  };
}

export async function generatePvcPrintPdfBytes(
  frontJpegBytes: Uint8Array,
  backJpegBytes: Uint8Array | null,
  cardWidthMm = PVC_WIDTH_MM,
  cardHeightMm = PVC_HEIGHT_MM,
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  // A4 portrait in points: 210 x 297 mm -> 595.28 x 841.89 pt
  const pageW = (210 / 25.4) * 72;
  const pageH = (297 / 25.4) * 72;
  const page = pdfDoc.addPage([pageW, pageH]);

  const cardPtW = (cardWidthMm / 25.4) * 72;
  const cardPtH = (cardHeightMm / 25.4) * 72;
  const gapPt = (6 / 25.4) * 72;
  const topMarginPt = (24 / 25.4) * 72;
  const yBottom = pageH - topMarginPt - cardPtH;

  const frontImg = await pdfDoc.embedJpg(frontJpegBytes);

  const drawCutTicks = (x: number, y: number, w: number, h: number) => {
    const tick = 8;
    const offset = 3;
    const color = rgb(0.55, 0.55, 0.55);
    const thickness = 0.5;
    page.drawLine({ start: { x: x - offset - tick, y }, end: { x: x - offset, y }, thickness, color });
    page.drawLine({ start: { x, y: y - offset - tick }, end: { x, y: y - offset }, thickness, color });
    page.drawLine({ start: { x: x + w + offset, y }, end: { x: x + w + offset + tick, y }, thickness, color });
    page.drawLine({ start: { x: x + w, y: y - offset - tick }, end: { x: x + w, y: y - offset }, thickness, color });
    page.drawLine({ start: { x: x - offset - tick, y: y + h }, end: { x: x - offset, y: y + h }, thickness, color });
    page.drawLine({ start: { x, y: y + h + offset }, end: { x, y: y + h + offset + tick }, thickness, color });
    page.drawLine({ start: { x: x + w + offset, y: y + h }, end: { x: x + w + offset + tick, y: y + h }, thickness, color });
    page.drawLine({ start: { x: x + w, y: y + h + offset }, end: { x: x + w, y: y + h + offset + tick }, thickness, color });
  };

  if (backJpegBytes) {
    const backImg = await pdfDoc.embedJpg(backJpegBytes);
    const totalW = cardPtW * 2 + gapPt;
    const startX = (pageW - totalW) / 2;
    page.drawImage(frontImg, { x: startX, y: yBottom, width: cardPtW, height: cardPtH });
    drawCutTicks(startX, yBottom, cardPtW, cardPtH);

    const backX = startX + cardPtW + gapPt;
    page.drawImage(backImg, { x: backX, y: yBottom, width: cardPtW, height: cardPtH });
    drawCutTicks(backX, yBottom, cardPtW, cardPtH);
  } else {
    const startX = (pageW - cardPtW) / 2;
    page.drawImage(frontImg, { x: startX, y: yBottom, width: cardPtW, height: cardPtH });
    drawCutTicks(startX, yBottom, cardPtW, cardPtH);
  }

  return pdfDoc.save();
}

export interface ExportSideSource {
  kind: 'PDF' | 'IMAGE';
  pdfDoc?: LocalPdfDocument;
  pageNumber?: number;
  image?: HTMLImageElement;
  rotation: RotationDegrees;
  fineAngleDeg?: number;
  crop: NormalizedCropRect;
  quad?: PerspectiveQuad | null;
  adjustments?: CardAdjustmentSettings | null;
}

async function renderPdfQuadToCardCanvas(
  pdfDoc: LocalPdfDocument,
  pageNumber: number,
  rotation: RotationDegrees,
  fineAngleDeg: number,
  quad: PerspectiveQuad,
  targetCardW: number,
  targetCardH: number,
): Promise<HTMLCanvasElement> {
  const page = await pdfDoc.doc.getPage(pageNumber);
  const baseVp = page.getViewport({ scale: 1, rotation });
  const maxPageScale = Math.min(4.0, 2600 / Math.max(baseVp.width, baseVp.height));
  const vp = page.getViewport({ scale: Math.max(1.5, maxPageScale), rotation });
  let fullCanvas = document.createElement('canvas');
  fullCanvas.width = Math.round(vp.width);
  fullCanvas.height = Math.round(vp.height);
  const fCtx = fullCanvas.getContext('2d');
  if (!fCtx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
  fCtx.fillStyle = '#FFFFFF';
  fCtx.fillRect(0, 0, fullCanvas.width, fullCanvas.height);

  await page.render({ canvasContext: fCtx, viewport: vp, canvas: fullCanvas }).promise;
  fullCanvas = applyFineRotationToCanvas(fullCanvas, fineAngleDeg);
  const warped = warpPerspectiveToCanvas(fullCanvas, fullCanvas.width, fullCanvas.height, quad, targetCardW, targetCardH);
  releaseCanvas(fullCanvas);
  page.cleanup();
  return warped;
}

function renderImageQuadToCardCanvas(
  img: HTMLImageElement,
  rotation: RotationDegrees,
  fineAngleDeg: number,
  quad: PerspectiveQuad,
  targetCardW: number,
  targetCardH: number,
): HTMLCanvasElement {
  const rot = getRotatedDimensions(img.naturalWidth, img.naturalHeight, rotation);
  const maxDim = Math.max(rot.width, rot.height);
  const scale = maxDim > 2600 ? 2600 / maxDim : 1;
  const w = Math.max(1, Math.round(rot.width * scale));
  const h = Math.max(1, Math.round(rot.height * scale));
  const fullRotated = drawRotatedImageToCanvas(img, rotation, fineAngleDeg, w, h);
  const warped = warpPerspectiveToCanvas(fullRotated, w, h, quad, targetCardW, targetCardH);
  releaseCanvas(fullRotated);
  return warped;
}

export async function generateHighQualityPvcJpgs(
  frontSource: ExportSideSource,
  backSource: ExportSideSource | null,
  options: {
    docType?: PvcDocumentType;
    safetyMarginMm?: number;
    printerPreset?: PvcPrinterPresetId;
    jpegQuality?: number; // clamped to 0.95..1.00
    targetDpi?: 300 | 600;
  } = {},
): Promise<PvcExportBundle> {
  const docSlug = PVC_DOCUMENT_LABELS[options.docType || 'AADHAAR'].slug;
  const safetyMarginMm = options.safetyMarginMm ?? 0;
  const printerPreset: PvcPrinterPresetId = options.printerPreset || 'EPSON_L8050_PVC';
  const jpegQuality = Math.max(0.95, Math.min(1.0, options.jpegQuality ?? HIGH_QUALITY_JPEG));

  const isEpsonL8050 = printerPreset === 'EPSON_L8050_PVC';
  const cardWidthMm = isEpsonL8050 ? EPSON_L8050_PRESET.widthMm : PVC_WIDTH_MM;
  const cardHeightMm = isEpsonL8050 ? EPSON_L8050_PRESET.heightMm : PVC_HEIGHT_MM;
  const targetRatio = cardWidthMm / cardHeightMm;
  const requestedDpi = options.targetDpi || 600;

  let cardW = isEpsonL8050
    ? EPSON_L8050_PRESET.outputWidthPx
    : requestedDpi === 300
      ? MIN_300_DPI_CARD_W
      : TARGET_600_DPI_CARD_W;
  let cardH = isEpsonL8050
    ? EPSON_L8050_PRESET.outputHeightPx
    : requestedDpi === 300
      ? Math.round((PVC_HEIGHT_MM / 25.4) * 300)
      : TARGET_600_DPI_CARD_H;

  let frontCard: HTMLCanvasElement;
  let backCard: HTMLCanvasElement | null = null;

  const frontIsPdf = frontSource.kind === 'PDF' && Boolean(frontSource.pdfDoc);
  const backIsPdf = backSource !== null && backSource.kind === 'PDF' && Boolean(backSource.pdfDoc);
  const frontUseQuad = Boolean(frontSource.quad && !isAxisAlignedQuad(frontSource.quad, 0.005));
  const backUseQuad = Boolean(backSource?.quad && !isAxisAlignedQuad(backSource.quad, 0.005));

  if (frontUseQuad || backUseQuad || (frontIsPdf && (!backSource || backIsPdf))) {
    frontCard = frontUseQuad
      ? frontIsPdf
        ? await renderPdfQuadToCardCanvas(
            frontSource.pdfDoc!,
            frontSource.pageNumber || 1,
            frontSource.rotation,
            frontSource.fineAngleDeg || 0,
            frontSource.quad!,
            cardW,
            cardH,
          )
        : renderImageQuadToCardCanvas(
            frontSource.image!,
            frontSource.rotation,
            frontSource.fineAngleDeg || 0,
            frontSource.quad!,
            cardW,
            cardH,
          )
      : frontIsPdf
        ? await renderPdfRegionCanvas(
            frontSource.pdfDoc!,
            frontSource.pageNumber || 1,
            frontSource.rotation,
            frontSource.fineAngleDeg || 0,
            frontSource.crop,
            cardW,
            cardH,
          )
        : (() => {
            const raw = renderImageRegionCanvas(
              frontSource.image!,
              frontSource.rotation,
              frontSource.fineAngleDeg || 0,
              frontSource.crop,
            );
            const normalized = drawCroppedRegionToCardCanvas(
              raw,
              raw.width,
              raw.height,
              { x: 0, y: 0, width: 1, height: 1 },
              cardW,
              cardH,
            );
            releaseCanvas(raw);
            return normalized;
          })();

    if (backSource) {
      backCard = backUseQuad
        ? backIsPdf
          ? await renderPdfQuadToCardCanvas(
              backSource.pdfDoc!,
              backSource.pageNumber || 1,
              backSource.rotation,
              backSource.fineAngleDeg || 0,
              backSource.quad!,
              cardW,
              cardH,
            )
          : renderImageQuadToCardCanvas(
              backSource.image!,
              backSource.rotation,
              backSource.fineAngleDeg || 0,
              backSource.quad!,
              cardW,
              cardH,
            )
        : backIsPdf
          ? await renderPdfRegionCanvas(
              backSource.pdfDoc!,
              backSource.pageNumber || 1,
              backSource.rotation,
              backSource.fineAngleDeg || 0,
              backSource.crop,
              cardW,
              cardH,
            )
          : (() => {
              const raw = renderImageRegionCanvas(
                backSource.image!,
                backSource.rotation,
                backSource.fineAngleDeg || 0,
                backSource.crop,
              );
              const normalized = drawCroppedRegionToCardCanvas(
                raw,
                raw.width,
                raw.height,
                { x: 0, y: 0, width: 1, height: 1 },
                cardW,
                cardH,
              );
              releaseCanvas(raw);
              return normalized;
            })();
    }
  } else {
    const frontRaw = frontIsPdf
      ? await renderPdfRegionCanvas(
          frontSource.pdfDoc!,
          frontSource.pageNumber || 1,
          frontSource.rotation,
          frontSource.fineAngleDeg || 0,
          frontSource.crop,
          cardW,
          cardH,
        )
      : renderImageRegionCanvas(frontSource.image!, frontSource.rotation, frontSource.fineAngleDeg || 0, frontSource.crop);

    const backRaw = backSource
      ? backIsPdf
        ? await renderPdfRegionCanvas(
            backSource.pdfDoc!,
            backSource.pageNumber || 1,
            backSource.rotation,
            backSource.fineAngleDeg || 0,
            backSource.crop,
            cardW,
            cardH,
          )
        : renderImageRegionCanvas(backSource.image!, backSource.rotation, backSource.fineAngleDeg || 0, backSource.crop)
      : null;

    if (!isEpsonL8050) {
      const maxNativeW = Math.max(frontRaw.width, backRaw ? backRaw.width : 0);
      cardW = Math.min(TARGET_600_DPI_CARD_W, Math.max(MIN_300_DPI_CARD_W, maxNativeW));
      cardH = Math.round(cardW / targetRatio);
    }

    frontCard = drawCroppedRegionToCardCanvas(
      frontRaw,
      frontRaw.width,
      frontRaw.height,
      { x: 0, y: 0, width: 1, height: 1 },
      cardW,
      cardH,
    );
    releaseCanvas(frontRaw);

    if (backRaw) {
      backCard = drawCroppedRegionToCardCanvas(
        backRaw,
        backRaw.width,
        backRaw.height,
        { x: 0, y: 0, width: 1, height: 1 },
        cardW,
        cardH,
      );
      releaseCanvas(backRaw);
    }
  }

  // Apply non-destructive brightness / contrast / subtle sharpness adjustments to separate output canvases
  if (frontSource.adjustments && hasSignificantAdjustments(frontSource.adjustments)) {
    applyCardAdjustmentsToCanvas(frontCard, frontSource.adjustments);
  }
  if (backCard && backSource?.adjustments && hasSignificantAdjustments(backSource.adjustments)) {
    applyCardAdjustmentsToCanvas(backCard, backSource.adjustments);
  }

  // Tightly aligned combined side-by-side output — ZERO chunky outer white border
  const centerGapPx = Math.max(12, Math.round((1.2 / cardWidthMm) * cardW));
  const combinedW = backCard ? cardW * 2 + centerGapPx : cardW;
  const combinedH = cardH;

  const combinedCanvas = document.createElement('canvas');
  combinedCanvas.width = combinedW;
  combinedCanvas.height = combinedH;
  const cCtx = combinedCanvas.getContext('2d');
  if (!cCtx) {
    releaseCanvas(frontCard);
    if (backCard) releaseCanvas(backCard);
    throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
  }

  cCtx.fillStyle = '#FFFFFF';
  cCtx.fillRect(0, 0, combinedW, combinedH);
  cCtx.drawImage(frontCard, 0, 0);
  if (backCard) {
    cCtx.drawImage(backCard, cardW + centerGapPx, 0);
  }

  const [rawCombinedBlob, rawFrontBlob, rawBackBlob] = await Promise.all([
    canvasToBlob(combinedCanvas, 'image/jpeg', jpegQuality),
    canvasToBlob(frontCard, 'image/jpeg', jpegQuality),
    backCard ? canvasToBlob(backCard, 'image/jpeg', jpegQuality) : Promise.resolve(null),
  ]);

  releaseCanvas(combinedCanvas);
  releaseCanvas(frontCard);
  if (backCard) releaseCanvas(backCard);

  // Stamp real JFIF APP0 DPI metadata (300 DPI for Epson L8050, effective DPI for 600 DPI preset)
  const effectiveDpi = isEpsonL8050 ? EPSON_L8050_PRESET.dpi : Math.round((cardW / cardWidthMm) * 25.4);
  const dpiToEmbed = isEpsonL8050 ? 300 : Math.max(300, effectiveDpi);

  const rawCombinedBytes = new Uint8Array(await rawCombinedBlob.arrayBuffer());
  const rawFrontBytes = new Uint8Array(await rawFrontBlob.arrayBuffer());
  const rawBackBytes = rawBackBlob ? new Uint8Array(await rawBackBlob.arrayBuffer()) : null;

  const combinedBytes = injectJpegDpiMetadata(rawCombinedBytes, dpiToEmbed);
  const frontJpgBytes = injectJpegDpiMetadata(rawFrontBytes, dpiToEmbed);
  const backJpgBytes = rawBackBytes ? injectJpegDpiMetadata(rawBackBytes, dpiToEmbed) : null;

  const combinedBlob = new Blob([new Uint8Array(combinedBytes)], { type: 'image/jpeg' });
  const frontBlob = new Blob([new Uint8Array(frontJpgBytes)], { type: 'image/jpeg' });
  const backBlob = backJpgBytes ? new Blob([new Uint8Array(backJpgBytes)], { type: 'image/jpeg' }) : null;

  // Build exact-scale PDFs:
  // 1) A4 sheet PDF (existing compatibility)
  // 2) Exact 86x54mm (or 85.6x54mm) Landscape Front PDF (for Epson L8050 Pass 1)
  // 3) Exact 86x54mm (or 85.6x54mm) Landscape Back PDF (for Epson L8050 Pass 2)
  // 4) Exact 2-Page 86x54mm Landscape PDF (for Epson Photo+ 2-Sided workflow)
  const [a4PdfBytes, frontCardPdfBytes, backCardPdfBytes, twoSidedPdfBytes] = await Promise.all([
    generatePvcPrintPdfBytes(frontJpgBytes, backJpgBytes, cardWidthMm, cardHeightMm),
    generateExactCardPdfBytes([frontJpgBytes], cardWidthMm, cardHeightMm),
    backJpgBytes ? generateExactCardPdfBytes([backJpgBytes], cardWidthMm, cardHeightMm) : Promise.resolve(null),
    backJpgBytes ? generateExactCardPdfBytes([frontJpgBytes, backJpgBytes], cardWidthMm, cardHeightMm) : Promise.resolve(null),
  ]);

  const a4PdfBlob = new Blob([new Uint8Array(a4PdfBytes)], { type: 'application/pdf' });
  const frontCardPdfBlob = new Blob([new Uint8Array(frontCardPdfBytes)], { type: 'application/pdf' });
  const backCardPdfBlob = backCardPdfBytes ? new Blob([new Uint8Array(backCardPdfBytes)], { type: 'application/pdf' }) : null;
  const twoSidedPdfBlob = twoSidedPdfBytes ? new Blob([new Uint8Array(twoSidedPdfBytes)], { type: 'application/pdf' }) : null;

  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const presetTag = isEpsonL8050 ? 'epson-l8050-86x54mm' : 'pvc-600dpi';

  return {
    printerPreset,
    cardWidthMm,
    cardHeightMm,
    combined: {
      blobUrl: URL.createObjectURL(combinedBlob),
      width: combinedW,
      height: combinedH,
      sizeBytes: combinedBlob.size,
      filename: `${docSlug}-${presetTag}-combined-${stamp}.jpg`,
    },
    front: {
      blobUrl: URL.createObjectURL(frontBlob),
      width: cardW,
      height: cardH,
      sizeBytes: frontBlob.size,
      filename: `${docSlug}-${presetTag}-front-${stamp}.jpg`,
    },
    back: backBlob
      ? {
          blobUrl: URL.createObjectURL(backBlob),
          width: cardW,
          height: cardH,
          sizeBytes: backBlob.size,
          filename: `${docSlug}-${presetTag}-back-${stamp}.jpg`,
        }
      : null,
    pdf: {
      blobUrl: URL.createObjectURL(a4PdfBlob),
      width: 210,
      height: 297,
      sizeBytes: a4PdfBlob.size,
      filename: `${docSlug}-pvc-a4-sheet-${stamp}.pdf`,
    },
    frontCardPdf: {
      blobUrl: URL.createObjectURL(frontCardPdfBlob),
      width: cardWidthMm,
      height: cardHeightMm,
      sizeBytes: frontCardPdfBlob.size,
      filename: `${docSlug}-${presetTag}-front-${stamp}.pdf`,
      bytes: frontCardPdfBytes,
    },
    backCardPdf:
      backCardPdfBlob && backCardPdfBytes
        ? {
            blobUrl: URL.createObjectURL(backCardPdfBlob),
            width: cardWidthMm,
            height: cardHeightMm,
            sizeBytes: backCardPdfBlob.size,
            filename: `${docSlug}-${presetTag}-back-${stamp}.pdf`,
            bytes: backCardPdfBytes,
          }
        : null,
    twoSidedCardPdf: twoSidedPdfBlob
      ? {
          blobUrl: URL.createObjectURL(twoSidedPdfBlob),
          width: cardWidthMm,
          height: cardHeightMm,
          sizeBytes: twoSidedPdfBlob.size,
          filename: `${docSlug}-${presetTag}-2sided-photoplus-${stamp}.pdf`,
        }
      : null,
    effectiveDpi,
    dpiMetadataEmbedded: dpiToEmbed,
    jpegQualityPercent: Math.round(jpegQuality * 100),
    safetyMarginMm,
    singleSided: !backBlob,
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
