// Shared pure math, history, print-sizing, PDF-export, and browser render pipeline
// for AVIRAJ Counter Advanced Document Crop & Angle Adjustment.
// All math/PDF helpers are Node-testable (no Vite ?url or pdfjs worker imports).

import { PDFDocument, rgb } from 'pdf-lib';
import {
  applyCardAdjustmentsToCanvas,
  CardAdjustmentSettings,
  clamp01,
  cropRectToQuad,
  detectCardQuadAndConfidence,
  detectFineSkewAngleDeg,
  hasSignificantAdjustments,
  injectJpegDpiMetadata,
  isAxisAlignedQuad,
  NEUTRAL_CARD_ADJUSTMENTS,
  PerspectiveQuad,
  quadToBoundingCrop,
  warpPerspectiveToCanvas,
} from './pvcImageProcessing';

export type { CardAdjustmentSettings, PerspectiveQuad };
export { NEUTRAL_CARD_ADJUSTMENTS, clamp01, cropRectToQuad, quadToBoundingCrop, isAxisAlignedQuad };

export interface CropRect {
  x: number; // 0..1 normalized
  y: number; // 0..1 normalized
  width: number; // 0..1 normalized
  height: number; // 0..1 normalized
}

export type QuarterRotation = 0 | 90 | 180 | 270;
export type CropEditorMode = 'RECT' | 'QUAD';
export type AspectPresetId = 'ORIGINAL' | 'ID_CARD' | 'PVC_85_6X54' | 'PHOTO_4X6' | 'A4';
export type OutputTargetId = 'PVC_85_6X54' | 'PVC_EPSON_86X54' | 'PHOTO_4X6' | 'A4' | 'FREE';
export type OutputDpi = 300 | 600;
export type PageOrientation = 'PORTRAIT' | 'LANDSCAPE';

export type DocumentPresetType =
  | 'AADHAAR'
  | 'PAN'
  | 'JAN_AADHAAR'
  | 'FARMER_ID'
  | 'VOTER_ID'
  | 'DL'
  | 'RC'
  | 'AYUSHMAN'
  | 'OTHER_ID'
  | 'A4_DOC'
  | 'PHOTO_4X6';

export interface DocumentPresetMeta {
  label: string;
  hi: string;
  defaultAspect: AspectPresetId;
  defaultOutput: OutputTargetId;
  defaultOrientation: PageOrientation;
  lockRatioDefault: boolean;
}

export const DOCUMENT_PRESETS: Record<DocumentPresetType, DocumentPresetMeta> = {
  AADHAAR: { label: 'Aadhaar Card', hi: 'आधार कार्ड', defaultAspect: 'PVC_85_6X54', defaultOutput: 'PVC_85_6X54', defaultOrientation: 'LANDSCAPE', lockRatioDefault: true },
  PAN: { label: 'PAN Card', hi: 'पैन कार्ड', defaultAspect: 'PVC_85_6X54', defaultOutput: 'PVC_85_6X54', defaultOrientation: 'LANDSCAPE', lockRatioDefault: true },
  JAN_AADHAAR: { label: 'Jan Aadhaar', hi: 'जन आधार', defaultAspect: 'PVC_85_6X54', defaultOutput: 'PVC_85_6X54', defaultOrientation: 'LANDSCAPE', lockRatioDefault: true },
  FARMER_ID: { label: 'Farmer ID', hi: 'किसान आईडी', defaultAspect: 'PVC_85_6X54', defaultOutput: 'PVC_85_6X54', defaultOrientation: 'LANDSCAPE', lockRatioDefault: true },
  VOTER_ID: { label: 'Voter ID / EPIC', hi: 'मतदाता पहचान पत्र', defaultAspect: 'PVC_85_6X54', defaultOutput: 'PVC_85_6X54', defaultOrientation: 'LANDSCAPE', lockRatioDefault: true },
  DL: { label: 'Driving Licence', hi: 'ड्राइविंग लाइसेंस', defaultAspect: 'PVC_85_6X54', defaultOutput: 'PVC_85_6X54', defaultOrientation: 'LANDSCAPE', lockRatioDefault: true },
  RC: { label: 'Vehicle RC', hi: 'वाहन आरसी', defaultAspect: 'PVC_85_6X54', defaultOutput: 'PVC_85_6X54', defaultOrientation: 'LANDSCAPE', lockRatioDefault: true },
  AYUSHMAN: { label: 'Ayushman Card', hi: 'आयुष्मान कार्ड', defaultAspect: 'PVC_85_6X54', defaultOutput: 'PVC_85_6X54', defaultOrientation: 'LANDSCAPE', lockRatioDefault: true },
  OTHER_ID: { label: 'Other ID Card', hi: 'अन्य आईडी कार्ड', defaultAspect: 'ID_CARD', defaultOutput: 'PVC_85_6X54', defaultOrientation: 'LANDSCAPE', lockRatioDefault: true },
  A4_DOC: { label: 'General A4 Document', hi: 'सामान्य A4 दस्तावेज़', defaultAspect: 'A4', defaultOutput: 'A4', defaultOrientation: 'PORTRAIT', lockRatioDefault: false },
  PHOTO_4X6: { label: '4×6 Photo', hi: '4×6 फ़ोटो', defaultAspect: 'PHOTO_4X6', defaultOutput: 'PHOTO_4X6', defaultOrientation: 'PORTRAIT', lockRatioDefault: true },
};

export const MM_PER_INCH = 25.4;
export const PT_PER_MM = 72 / MM_PER_INCH;
export const FINE_ANGLE_MIN = -15;
export const FINE_ANGLE_MAX = 15;

export const STANDARD_PVC_MM = { width: 85.6, height: 54.0 };
export const EPSON_PVC_MM = { width: 86.0, height: 54.0 };
export const A4_SIZE_MM = { width: 210.0, height: 297.0 };
export const PHOTO_4X6_MM = { width: 101.6, height: 152.4 }; // exact 4 × 6 inch

export const ASPECT_PRESET_META: Record<
  AspectPresetId,
  { label: string; hi: string; ratio: number | null; locked: boolean }
> = {
  ORIGINAL: { label: 'Original', hi: 'मूल', ratio: null, locked: false },
  ID_CARD: { label: 'ID Card', hi: 'आईडी कार्ड', ratio: 85.6 / 54.0, locked: true },
  PVC_85_6X54: { label: 'PVC 85.6×54 mm', hi: 'पीवीसी 85.6×54', ratio: 85.6 / 54.0, locked: true },
  PHOTO_4X6: { label: '4×6 inch', hi: '4×6 इंच', ratio: 4 / 6, locked: true },
  A4: { label: 'A4', hi: 'A4 पेज', ratio: 210 / 297, locked: true },
};

export interface DocumentEditSnapshot {
  rotation: QuarterRotation;
  fineAngleDeg: number;
  crop: CropRect;
  quad: PerspectiveQuad | null;
  cropMode: CropEditorMode;
  aspectPreset: AspectPresetId;
  outputTarget: OutputTargetId;
  outputDpi: OutputDpi;
  orientation: PageOrientation;
  a4MarginMm: number;
  adjustments: CardAdjustmentSettings;
  pdfPage: number;
}

export interface LowResolutionWarning {
  isLowRes: boolean;
  severity: 'OK' | 'WARN' | 'CRITICAL';
  effectiveDpi: number;
  minRecommendedDpi: number;
  sourceCropWidthPx: number;
  sourceCropHeightPx: number;
  targetWidthPx: number;
  targetHeightPx: number;
  wouldUpscale: boolean;
  message: string;
}

export interface PhysicalSizeMm {
  widthMm: number;
  heightMm: number;
}

export interface PixelSize {
  width: number;
  height: number;
}

export interface EditHistoryStack<T> {
  past: T[];
  future: T[];
  maxSize: number;
}

export function clampFineAngle(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return Math.max(FINE_ANGLE_MIN, Math.min(FINE_ANGLE_MAX, Math.round(deg * 10) / 10));
}

export function normalizeQuarterRotation(deg: number): QuarterRotation {
  const mod = (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
  if (mod === 90 || mod === 180 || mod === 270) return mod;
  return 0;
}

export function clampCropRect(rect: CropRect, minSize = 0.05): CropRect {
  const w = Math.max(minSize, Math.min(1, Number.isFinite(rect.width) ? rect.width : 1));
  const h = Math.max(minSize, Math.min(1, Number.isFinite(rect.height) ? rect.height : 1));
  const x = Math.max(0, Math.min(1 - w, Number.isFinite(rect.x) ? rect.x : 0));
  const y = Math.max(0, Math.min(1 - h, Number.isFinite(rect.y) ? rect.y : 0));
  return { x, y, width: w, height: h };
}

export function cloneQuad(quad: PerspectiveQuad | null): PerspectiveQuad | null {
  if (!quad) return null;
  return {
    tl: { x: clamp01(quad.tl.x), y: clamp01(quad.tl.y) },
    tr: { x: clamp01(quad.tr.x), y: clamp01(quad.tr.y) },
    br: { x: clamp01(quad.br.x), y: clamp01(quad.br.y) },
    bl: { x: clamp01(quad.bl.x), y: clamp01(quad.bl.y) },
  };
}

export function cloneSnapshot(s: DocumentEditSnapshot): DocumentEditSnapshot {
  return {
    ...s,
    crop: { ...s.crop },
    quad: cloneQuad(s.quad),
    adjustments: { ...s.adjustments },
  };
}

export function snapshotsEqual(a: DocumentEditSnapshot, b: DocumentEditSnapshot): boolean {
  const eps = 1e-4;
  if (
    a.rotation !== b.rotation ||
    Math.abs(a.fineAngleDeg - b.fineAngleDeg) > eps ||
    a.cropMode !== b.cropMode ||
    a.aspectPreset !== b.aspectPreset ||
    a.outputTarget !== b.outputTarget ||
    a.outputDpi !== b.outputDpi ||
    a.orientation !== b.orientation ||
    Math.abs(a.a4MarginMm - b.a4MarginMm) > eps ||
    a.pdfPage !== b.pdfPage
  ) {
    return false;
  }
  if (
    Math.abs(a.crop.x - b.crop.x) > eps ||
    Math.abs(a.crop.y - b.crop.y) > eps ||
    Math.abs(a.crop.width - b.crop.width) > eps ||
    Math.abs(a.crop.height - b.crop.height) > eps
  ) {
    return false;
  }
  if (
    a.adjustments.brightness !== b.adjustments.brightness ||
    a.adjustments.contrast !== b.adjustments.contrast ||
    a.adjustments.sharpness !== b.adjustments.sharpness
  ) {
    return false;
  }
  if (Boolean(a.quad) !== Boolean(b.quad)) return false;
  if (a.quad && b.quad) {
    const keys: Array<keyof PerspectiveQuad> = ['tl', 'tr', 'br', 'bl'];
    for (const k of keys) {
      if (Math.abs(a.quad[k].x - b.quad[k].x) > eps || Math.abs(a.quad[k].y - b.quad[k].y) > eps) {
        return false;
      }
    }
  }
  return true;
}

export function createDefaultSnapshot(partial?: Partial<DocumentEditSnapshot>): DocumentEditSnapshot {
  return {
    rotation: 0,
    fineAngleDeg: 0,
    crop: { x: 0, y: 0, width: 1, height: 1 },
    quad: null,
    cropMode: 'RECT',
    aspectPreset: 'ORIGINAL',
    outputTarget: 'A4',
    outputDpi: 300,
    orientation: 'PORTRAIT',
    a4MarginMm: 8,
    adjustments: { ...NEUTRAL_CARD_ADJUSTMENTS },
    pdfPage: 1,
    ...partial,
  };
}

// Generic capped Undo/Redo history stack helpers
export function createHistoryStack<T>(maxSize = 30): EditHistoryStack<T> {
  return { past: [], future: [], maxSize: Math.max(5, maxSize) };
}

export function pushHistory<T>(
  stack: EditHistoryStack<T>,
  previousState: T,
  cloneFn: (v: T) => T = (v) => v,
): EditHistoryStack<T> {
  const nextPast = [...stack.past, cloneFn(previousState)];
  if (nextPast.length > stack.maxSize) {
    nextPast.splice(0, nextPast.length - stack.maxSize);
  }
  return { past: nextPast, future: [], maxSize: stack.maxSize };
}

export function stepUndo<T>(
  stack: EditHistoryStack<T>,
  currentState: T,
  cloneFn: (v: T) => T = (v) => v,
): { state: T; stack: EditHistoryStack<T> } | null {
  if (stack.past.length === 0) return null;
  const restored = cloneFn(stack.past[stack.past.length - 1]);
  return {
    state: restored,
    stack: {
      past: stack.past.slice(0, -1),
      future: [cloneFn(currentState), ...stack.future].slice(0, stack.maxSize),
      maxSize: stack.maxSize,
    },
  };
}

export function stepRedo<T>(
  stack: EditHistoryStack<T>,
  currentState: T,
  cloneFn: (v: T) => T = (v) => v,
): { state: T; stack: EditHistoryStack<T> } | null {
  if (stack.future.length === 0) return null;
  const restored = cloneFn(stack.future[0]);
  return {
    state: restored,
    stack: {
      past: [...stack.past, cloneFn(currentState)].slice(-stack.maxSize),
      future: stack.future.slice(1),
      maxSize: stack.maxSize,
    },
  };
}

export function getAspectPresetRatio(
  preset: AspectPresetId,
  orientation: PageOrientation,
  surfaceRatio = 1,
): number | undefined {
  if (preset === 'ORIGINAL') return surfaceRatio > 0 ? surfaceRatio : undefined;
  if (preset === 'ID_CARD' || preset === 'PVC_85_6X54') {
    const base = STANDARD_PVC_MM.width / STANDARD_PVC_MM.height;
    return orientation === 'PORTRAIT' ? 1 / base : base;
  }
  if (preset === 'PHOTO_4X6') {
    const base = PHOTO_4X6_MM.width / PHOTO_4X6_MM.height; // 4:6 portrait
    return orientation === 'LANDSCAPE' ? 1 / base : base;
  }
  if (preset === 'A4') {
    const base = A4_SIZE_MM.width / A4_SIZE_MM.height;
    return orientation === 'LANDSCAPE' ? 1 / base : base;
  }
  return undefined;
}

export function getTargetPhysicalSizeMm(
  target: OutputTargetId,
  orientation: PageOrientation = 'LANDSCAPE',
  fallbackAspect = STANDARD_PVC_MM.width / STANDARD_PVC_MM.height,
): PhysicalSizeMm {
  switch (target) {
    case 'PVC_85_6X54':
      return orientation === 'PORTRAIT'
        ? { widthMm: STANDARD_PVC_MM.height, heightMm: STANDARD_PVC_MM.width }
        : { widthMm: STANDARD_PVC_MM.width, heightMm: STANDARD_PVC_MM.height };
    case 'PVC_EPSON_86X54':
      return orientation === 'PORTRAIT'
        ? { widthMm: EPSON_PVC_MM.height, heightMm: EPSON_PVC_MM.width }
        : { widthMm: EPSON_PVC_MM.width, heightMm: EPSON_PVC_MM.height };
    case 'PHOTO_4X6':
      return orientation === 'LANDSCAPE'
        ? { widthMm: PHOTO_4X6_MM.height, heightMm: PHOTO_4X6_MM.width }
        : { widthMm: PHOTO_4X6_MM.width, heightMm: PHOTO_4X6_MM.height };
    case 'A4':
      return orientation === 'LANDSCAPE'
        ? { widthMm: A4_SIZE_MM.height, heightMm: A4_SIZE_MM.width }
        : { widthMm: A4_SIZE_MM.width, heightMm: A4_SIZE_MM.height };
    case 'FREE':
    default: {
      const safeAspect = Math.max(0.25, Math.min(4, fallbackAspect || 1));
      const baseW = 210;
      const baseH = baseW / safeAspect;
      return { widthMm: Math.round(baseW * 10) / 10, heightMm: Math.round(baseH * 10) / 10 };
    }
  }
}

export function getTargetPixelDimensions(
  target: OutputTargetId,
  dpi: OutputDpi = 300,
  orientation: PageOrientation = 'LANDSCAPE',
  sourceCropPx?: PixelSize,
): PixelSize {
  if (target === 'FREE' && sourceCropPx) {
    return {
      width: Math.max(1, Math.round(sourceCropPx.width)),
      height: Math.max(1, Math.round(sourceCropPx.height)),
    };
  }
  const mm = getTargetPhysicalSizeMm(
    target,
    orientation,
    sourceCropPx ? sourceCropPx.width / Math.max(1, sourceCropPx.height) : 1.585,
  );
  // A4 at 600 DPI would be ~4961x7016 (~35 MP) — keep browser memory safe at max 300 DPI for full A4 sheets.
  const effectiveTargetDpi = target === 'A4' ? Math.min(300, dpi) : dpi;
  return {
    width: Math.max(1, Math.round((mm.widthMm / MM_PER_INCH) * effectiveTargetDpi)),
    height: Math.max(1, Math.round((mm.heightMm / MM_PER_INCH) * effectiveTargetDpi)),
  };
}

// Compute rotated canvas bounding box so corners are NOT clipped during -15°..+15° fine rotation
export function getExpandedRotatedSize(width: number, height: number, angleDeg: number): PixelSize {
  const rad = Math.abs(angleDeg) * (Math.PI / 180);
  if (rad < 0.0005) {
    return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  }
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    width: Math.max(1, Math.ceil(width * cos + height * sin)),
    height: Math.max(1, Math.ceil(width * sin + height * cos)),
  };
}

// Normalize a crop rectangle from one image (Front) onto another image (Back) of potentially different dimensions.
// Normalized coordinates (0..1) guarantee equivalent proportional framing regardless of pixel resolution.
export function applyNormalizedCropToTarget(
  sourceCrop: CropRect,
  _targetWidth: number,
  _targetHeight: number,
): CropRect {
  return clampCropRect({
    x: sourceCrop.x,
    y: sourceCrop.y,
    width: sourceCrop.width,
    height: sourceCrop.height,
  });
}

// Compute pixel rectangle in target image coordinates from a normalized crop rect
export function normalizedCropToPixelRect(
  crop: CropRect,
  imageWidth: number,
  imageHeight: number,
): { x: number; y: number; width: number; height: number } {
  const safe = clampCropRect(crop, 0.01);
  const x = Math.round(safe.x * imageWidth);
  const y = Math.round(safe.y * imageHeight);
  const width = Math.max(1, Math.min(imageWidth - x, Math.round(safe.width * imageWidth)));
  const height = Math.max(1, Math.min(imageHeight - y, Math.round(safe.height * imageHeight)));
  return { x, y, width, height };
}

// Fit a crop rect to a desired aspect ratio (targetRatio = width / height) centered within current rect bounds
export function fitCropToAspectRatio(
  crop: CropRect,
  surfaceWidth: number,
  surfaceHeight: number,
  targetAspectRatio: number,
): CropRect {
  if (targetAspectRatio <= 0 || surfaceWidth <= 0 || surfaceHeight <= 0) return clampCropRect(crop);
  const surfaceRatio = surfaceWidth / surfaceHeight;
  const cx = crop.x + crop.width / 2;
  const cy = crop.y + crop.height / 2;

  let w = crop.width;
  let h = (w * surfaceRatio) / targetAspectRatio;

  if (h > crop.height) {
    h = crop.height;
    w = (h * targetAspectRatio) / surfaceRatio;
  }

  // Clamp within 0..1 while maintaining ratio
  if (w > 1) {
    w = 1;
    h = (w * surfaceRatio) / targetAspectRatio;
  }
  if (h > 1) {
    h = 1;
    w = (h * targetAspectRatio) / surfaceRatio;
  }

  const x = Math.max(0, Math.min(1 - w, cx - w / 2));
  const y = Math.max(0, Math.min(1 - h, cy - h / 2));
  return clampCropRect({ x, y, width: w, height: h });
}

// Centered, aspect-ratio-preserving placement inside A4 or 4×6 page with custom margin (mm).
export function computePagePlacementMm(
  srcWidth: number,
  srcHeight: number,
  pageWidthMm: number,
  pageHeightMm: number,
  marginMm: number,
): { xMm: number; yMm: number; widthMm: number; heightMm: number; marginMm: number } {
  const safeMargin = Math.max(0, Math.min(Math.min(pageWidthMm, pageHeightMm) / 2 - 5, marginMm));
  const availW = Math.max(10, pageWidthMm - safeMargin * 2);
  const availH = Math.max(10, pageHeightMm - safeMargin * 2);
  const srcRatio = Math.max(1, srcWidth) / Math.max(1, srcHeight);
  const boxRatio = availW / availH;

  let widthMm = availW;
  let heightMm = availH;
  if (srcRatio > boxRatio) {
    widthMm = availW;
    heightMm = availW / srcRatio;
  } else {
    heightMm = availH;
    widthMm = availH * srcRatio;
  }

  return {
    xMm: (pageWidthMm - widthMm) / 2,
    yMm: (pageHeightMm - heightMm) / 2,
    widthMm,
    heightMm,
    marginMm: safeMargin,
  };
}

// Low-resolution warning detector based on effective DPI of the cropped region mapped to physical print size.
export function computeLowResWarning(
  srcWidth: number,
  srcHeight: number,
  crop: CropRect,
  target: OutputTargetId,
  requestedDpi: OutputDpi = 300,
  orientation: PageOrientation = 'LANDSCAPE',
): LowResolutionWarning {
  const px = normalizedCropToPixelRect(crop, srcWidth, srcHeight);
  const mm = getTargetPhysicalSizeMm(target, orientation, px.width / Math.max(1, px.height));
  const effDpiX = (px.width / mm.widthMm) * MM_PER_INCH;
  const effDpiY = (px.height / mm.heightMm) * MM_PER_INCH;
  const effectiveDpi = Math.round(Math.min(effDpiX, effDpiY));

  const targetPx = getTargetPixelDimensions(target, requestedDpi, orientation, px);
  const minRecommendedDpi = target === 'A4' ? 150 : 200;
  const wouldUpscale = px.width < targetPx.width * 0.9 || px.height < targetPx.height * 0.9;

  if (effectiveDpi < 120) {
    return {
      isLowRes: true,
      severity: 'CRITICAL',
      effectiveDpi,
      minRecommendedDpi,
      sourceCropWidthPx: px.width,
      sourceCropHeightPx: px.height,
      targetWidthPx: targetPx.width,
      targetHeightPx: targetPx.height,
      wouldUpscale,
      message: `Very low resolution (~${effectiveDpi} DPI). Print may look blurry or pixelated — consider uploading a clearer photo or scan. Original resolution is preserved without artificial upscaling.`,
    };
  }
  if (effectiveDpi < minRecommendedDpi) {
    return {
      isLowRes: true,
      severity: 'WARN',
      effectiveDpi,
      minRecommendedDpi,
      sourceCropWidthPx: px.width,
      sourceCropHeightPx: px.height,
      targetWidthPx: targetPx.width,
      targetHeightPx: targetPx.height,
      wouldUpscale,
      message: `Low resolution (~${effectiveDpi} DPI, recommended ≥${minRecommendedDpi} DPI for ${mm.widthMm}×${mm.heightMm} mm). Check Final Print Preview carefully before printing.`,
    };
  }
  return {
    isLowRes: false,
    severity: 'OK',
    effectiveDpi,
    minRecommendedDpi,
    sourceCropWidthPx: px.width,
    sourceCropHeightPx: px.height,
    targetWidthPx: targetPx.width,
    targetHeightPx: targetPx.height,
    wouldUpscale,
    message: `Sharp print resolution (~${effectiveDpi} DPI) for ${mm.widthMm}×${mm.heightMm} mm.`,
  };
}

// Pure pdf-lib PDF builder for exact PVC (85.6×54 / 86×54 mm), 4×6 inch, or A4 (portrait/landscape, centered with custom margins).
export async function buildExactDocumentPdfBytes(
  pages: Array<{
    jpegBytes: Uint8Array;
    widthPx: number;
    heightPx: number;
  }>,
  options: {
    target: OutputTargetId;
    orientation: PageOrientation;
    marginMm?: number;
    containMode?: boolean; // true = centered contain inside page margins (default for A4/4x6); false = edge-to-edge fill (default for PVC)
  },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle('AVIRAJ Counter Print Output');
  doc.setCreator('AVIRAJ Counter Document Crop Engine');

  const pageSizeMm = getTargetPhysicalSizeMm(
    options.target,
    options.orientation,
    pages[0] ? pages[0].widthPx / Math.max(1, pages[0].heightPx) : 1.585,
  );
  const pageWPt = pageSizeMm.widthMm * PT_PER_MM;
  const pageHPt = pageSizeMm.heightMm * PT_PER_MM;
  const contain = options.containMode ?? (options.target === 'A4' || options.target === 'PHOTO_4X6');
  const marginMm = contain ? Math.max(0, options.marginMm ?? (options.target === 'A4' ? 8 : 0)) : 0;

  for (const p of pages) {
    const img = await doc.embedJpg(p.jpegBytes);
    const page = doc.addPage([pageWPt, pageHPt]);
    page.drawRectangle({ x: 0, y: 0, width: pageWPt, height: pageHPt, color: rgb(1, 1, 1) });

    if (contain) {
      const place = computePagePlacementMm(p.widthPx, p.heightPx, pageSizeMm.widthMm, pageSizeMm.heightMm, marginMm);
      page.drawImage(img, {
        x: place.xMm * PT_PER_MM,
        y: (pageSizeMm.heightMm - place.yMm - place.heightMm) * PT_PER_MM,
        width: place.widthMm * PT_PER_MM,
        height: place.heightMm * PT_PER_MM,
      });
    } else {
      page.drawImage(img, { x: 0, y: 0, width: pageWPt, height: pageHPt });
    }
  }

  return doc.save();
}

// ---------- Browser-side Shared Rendering & Auto-Detection Pipeline ----------

function releaseTmpCanvas(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  canvas.width = 0;
  canvas.height = 0;
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality = 0.96): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('CANVAS_EXPORT_FAILED'))),
      'image/jpeg',
      Math.max(0.85, Math.min(1.0, quality)),
    );
  });
}

// Corner-safe image rotation (90° steps + -15°..+15° fine angle without clipping corners)
export function renderRotatedImageToCanvas(
  img: HTMLImageElement,
  rotation: QuarterRotation,
  fineAngleDeg: number,
  maxEdgePx = 2800,
): HTMLCanvasElement {
  const safeFine = clampFineAngle(fineAngleDeg);
  const swap = rotation === 90 || rotation === 270;
  const qW = swap ? img.naturalHeight : img.naturalWidth;
  const qH = swap ? img.naturalWidth : img.naturalHeight;
  const expanded = getExpandedRotatedSize(qW, qH, safeFine);
  const maxDim = Math.max(expanded.width, expanded.height);
  const scale = maxDim > maxEdgePx ? maxEdgePx / maxDim : 1;

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(expanded.width * scale));
  canvas.height = Math.max(1, Math.round(expanded.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((safeFine * Math.PI) / 180);
  ctx.rotate((rotation * Math.PI) / 180);
  const drawW = img.naturalWidth * scale;
  const drawH = img.naturalHeight * scale;
  ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();

  return canvas;
}

export interface RenderedDocumentOutput {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  dpiEmbedded: number;
  physicalMm: PhysicalSizeMm;
  lowResWarning: LowResolutionWarning;
}

// Single shared render pipeline: produces the EXACT canvas used for BOTH final preview AND final exported JPEG/PDF.
export async function renderDocumentWithEditsToCanvas(
  sourceImageUrl: string,
  sourceWidth: number,
  sourceHeight: number,
  state: DocumentEditSnapshot,
  options?: { isPreview?: boolean },
): Promise<RenderedDocumentOutput> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Failed to load source surface for rendering.'));
    el.src = sourceImageUrl;
  });

  const maxPreviewEdge = options?.isPreview ? 1200 : 3500;
  const useQuad = Boolean(state.cropMode === 'QUAD' && state.quad && !isAxisAlignedQuad(state.quad, 0.004));

  const cropPx = normalizedCropToPixelRect(state.crop, sourceWidth, sourceHeight);
  const physicalMm = getTargetPhysicalSizeMm(
    state.outputTarget,
    state.orientation,
    cropPx.width / Math.max(1, cropPx.height),
  );
  const lowResWarning = computeLowResWarning(
    sourceWidth,
    sourceHeight,
    state.crop,
    state.outputTarget,
    state.outputDpi,
    state.orientation,
  );

  // Determine exact output canvas pixel dimensions
  let outPx = getTargetPixelDimensions(state.outputTarget, state.outputDpi, state.orientation, cropPx);

  // Never artificially upscale low-res A4/FREE photos beyond reasonable limits, while keeping PVC exact physical ratios
  if (options?.isPreview) {
    const maxDim = Math.max(outPx.width, outPx.height);
    if (maxDim > maxPreviewEdge) {
      const s = maxPreviewEdge / maxDim;
      outPx = {
        width: Math.max(1, Math.round(outPx.width * s)),
        height: Math.max(1, Math.round(outPx.height * s)),
      };
    }
  } else if (state.outputTarget === 'A4' && lowResWarning.wouldUpscale) {
    // Keep natural cropped pixel density inside A4 without pointless upscaling blur
    const scaleDown = Math.min(1, maxPreviewEdge / Math.max(cropPx.width, cropPx.height));
    outPx = {
      width: Math.max(1, Math.round(cropPx.width * scaleDown)),
      height: Math.max(1, Math.round(cropPx.height * scaleDown)),
    };
  }

  let workingCanvas: HTMLCanvasElement;
  if (useQuad && state.quad) {
    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = img.naturalWidth;
    srcCanvas.height = img.naturalHeight;
    const sCtx = srcCanvas.getContext('2d');
    if (!sCtx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
    sCtx.drawImage(img, 0, 0);

    const warpW = Math.max(1, Math.min(outPx.width, Math.max(cropPx.width, outPx.width)));
    const warpH = Math.max(1, Math.min(outPx.height, Math.max(cropPx.height, outPx.height)));
    workingCanvas = warpPerspectiveToCanvas(srcCanvas, srcCanvas.width, srcCanvas.height, state.quad, warpW, warpH);
    releaseTmpCanvas(srcCanvas);
  } else {
    const sx = Math.round(state.crop.x * img.naturalWidth);
    const sy = Math.round(state.crop.y * img.naturalHeight);
    const sw = Math.max(1, Math.min(img.naturalWidth - sx, Math.round(state.crop.width * img.naturalWidth)));
    const sh = Math.max(1, Math.min(img.naturalHeight - sy, Math.round(state.crop.height * img.naturalHeight)));

    workingCanvas = document.createElement('canvas');
    workingCanvas.width = sw;
    workingCanvas.height = sh;
    const wCtx = workingCanvas.getContext('2d');
    if (!wCtx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
    wCtx.fillStyle = '#FFFFFF';
    wCtx.fillRect(0, 0, sw, sh);
    wCtx.imageSmoothingEnabled = true;
    wCtx.imageSmoothingQuality = 'high';
    wCtx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
  }

  // Place cleanly onto exact output canvas (A4/4x6 centered with margin, PVC aspect-preserving fit)
  const outCanvas = document.createElement('canvas');
  outCanvas.width = outPx.width;
  outCanvas.height = outPx.height;
  const oCtx = outCanvas.getContext('2d');
  if (!oCtx) {
    releaseTmpCanvas(workingCanvas);
    throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
  }
  oCtx.fillStyle = '#FFFFFF';
  oCtx.fillRect(0, 0, outPx.width, outPx.height);
  oCtx.imageSmoothingEnabled = true;
  oCtx.imageSmoothingQuality = 'high';

  const isPaged = state.outputTarget === 'A4';
  if (isPaged && !options?.isPreview) {
    // Draw cropped document edge-to-edge on its image canvas; PDF wrapper applies A4 margin & centering.
    const ratio = workingCanvas.width / Math.max(1, workingCanvas.height);
    const boxRatio = outPx.width / Math.max(1, outPx.height);
    let dw = outPx.width;
    let dh = outPx.height;
    if (ratio > boxRatio) {
      dh = outPx.width / ratio;
    } else {
      dw = outPx.height * ratio;
    }
    oCtx.drawImage(workingCanvas, (outPx.width - dw) / 2, (outPx.height - dh) / 2, dw, dh);
  } else if (isPaged) {
    const place = computePagePlacementMm(
      workingCanvas.width,
      workingCanvas.height,
      physicalMm.widthMm,
      physicalMm.heightMm,
      state.a4MarginMm,
    );
    const pxScaleX = outPx.width / physicalMm.widthMm;
    const pxScaleY = outPx.height / physicalMm.heightMm;
    oCtx.drawImage(
      workingCanvas,
      place.xMm * pxScaleX,
      place.yMm * pxScaleY,
      place.widthMm * pxScaleX,
      place.heightMm * pxScaleY,
    );
  } else {
    // PVC / 4x6: preserve exact proportions (centered contain — never distort/stretch faces or QR codes!)
    const ratio = workingCanvas.width / Math.max(1, workingCanvas.height);
    const boxRatio = outPx.width / Math.max(1, outPx.height);
    let dw = outPx.width;
    let dh = outPx.height;
    if (Math.abs(ratio - boxRatio) < 0.03) {
      // Near-exact match: fill edge-to-edge cleanly
      dw = outPx.width;
      dh = outPx.height;
    } else if (ratio > boxRatio) {
      dh = outPx.width / ratio;
    } else {
      dw = outPx.height * ratio;
    }
    oCtx.drawImage(workingCanvas, (outPx.width - dw) / 2, (outPx.height - dh) / 2, dw, dh);
  }

  releaseTmpCanvas(workingCanvas);

  if (hasSignificantAdjustments(state.adjustments)) {
    applyCardAdjustmentsToCanvas(outCanvas, state.adjustments);
  }

  const dpiEmbedded = state.outputTarget === 'A4' ? Math.min(300, state.outputDpi) : state.outputDpi;
  return {
    canvas: outCanvas,
    width: outPx.width,
    height: outPx.height,
    dpiEmbedded,
    physicalMm,
    lowResWarning,
  };
}

export async function exportDocumentToJpegFile(
  surfaceUrl: string,
  surfaceWidth: number,
  surfaceHeight: number,
  state: DocumentEditSnapshot,
  baseFilename: string,
  quality = 0.96,
): Promise<{ file: File; bytes: Uint8Array; width: number; height: number; dpiEmbedded: number; lowResWarning: LowResolutionWarning }> {
  const rendered = await renderDocumentWithEditsToCanvas(surfaceUrl, surfaceWidth, surfaceHeight, state, {
    isPreview: false,
  });
  try {
    const rawBlob = await canvasToJpegBlob(rendered.canvas, quality);
    const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());
    const dpiBytes = injectJpegDpiMetadata(rawBytes, rendered.dpiEmbedded);
    const safeName = baseFilename.replace(/\.[^.]+$/, '') + `-edited-${rendered.dpiEmbedded}dpi.jpg`;
    const file = new File([new Uint8Array(dpiBytes)], safeName, { type: 'image/jpeg' });
    return {
      file,
      bytes: dpiBytes,
      width: rendered.width,
      height: rendered.height,
      dpiEmbedded: rendered.dpiEmbedded,
      lowResWarning: rendered.lowResWarning,
    };
  } finally {
    releaseTmpCanvas(rendered.canvas);
  }
}

export async function detectDocumentEdgesAuto(
  surfaceUrl: string,
): Promise<{
  crop: CropRect;
  quad: PerspectiveQuad | null;
  hasPerspectiveTilt: boolean;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  confidenceScore: number;
  manualCropRequired: boolean;
  skewAngleDeg: number;
  reason: string;
}> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Image load failed for auto-detection.'));
    el.src = surfaceUrl;
  });

  const maxDim = Math.max(img.naturalWidth, img.naturalHeight);
  const scale = maxDim > 700 ? 700 / maxDim : 1;
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return {
      crop: { x: 0.02, y: 0.02, width: 0.96, height: 0.96 },
      quad: null,
      hasPerspectiveTilt: false,
      confidence: 'LOW',
      confidenceScore: 20,
      manualCropRequired: true,
      skewAngleDeg: 0,
      reason: 'Canvas unavailable — please adjust crop manually.',
    };
  }
  ctx.drawImage(img, 0, 0, w, h);
  const imageData = ctx.getImageData(0, 0, w, h);
  releaseTmpCanvas(c);

  const detected = detectCardQuadAndConfidence(imageData.data, w, h);
  const skew = detectFineSkewAngleDeg(imageData.data, w, h);
  return {
    crop: detected.crop,
    quad: detected.quad,
    hasPerspectiveTilt: detected.hasPerspectiveTilt,
    confidence: detected.confidence,
    confidenceScore: detected.confidenceScore,
    manualCropRequired: detected.manualCropRequired,
    skewAngleDeg: clampFineAngle(skew),
    reason: detected.reason,
  };
}

// Auto-crop plain white outer margins cleanly (preserves all content, QR, signatures, borders)
export async function autoCropWhiteMargins(surfaceUrl: string): Promise<{ crop: CropRect; trimmed: boolean }> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Image load failed for margin trim.'));
    el.src = surfaceUrl;
  });

  const maxDim = Math.max(img.naturalWidth, img.naturalHeight);
  const scale = maxDim > 700 ? 700 / maxDim : 1;
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { crop: { x: 0, y: 0, width: 1, height: 1 }, trimmed: false };
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  releaseTmpCanvas(c);

  const isInk = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    return luma < 242;
  };

  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < h; y++) {
    let rowInk = 0;
    for (let x = 0; x < w; x++) {
      if (isInk(x, y)) rowInk++;
    }
    if (rowInk >= Math.max(2, Math.round(w * 0.008))) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxY < minY) return { crop: { x: 0, y: 0, width: 1, height: 1 }, trimmed: false };

  for (let x = 0; x < w; x++) {
    let colInk = 0;
    for (let y = minY; y <= maxY; y++) {
      if (isInk(x, y)) colInk++;
    }
    if (colInk >= Math.max(2, Math.round(h * 0.008))) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
  }
  if (maxX < minX) return { crop: { x: 0, y: 0, width: 1, height: 1 }, trimmed: false };

  // Safe 1.5% outer breathing room so document borders/text are never clipped
  const padX = Math.max(4, Math.round(w * 0.015));
  const padY = Math.max(4, Math.round(h * 0.015));
  const x0 = Math.max(0, minX - padX);
  const y0 = Math.max(0, minY - padY);
  const x1 = Math.min(w, maxX + padX);
  const y1 = Math.min(h, maxY + padY);

  const crop = clampCropRect({
    x: x0 / w,
    y: y0 / h,
    width: (x1 - x0) / w,
    height: (y1 - y0) / h,
  });
  const trimmed = crop.width < 0.96 || crop.height < 0.96;
  return { crop, trimmed };
}

export async function autoDetectSkewAngleFromUrl(surfaceUrl: string): Promise<number> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Image load failed for deskew.'));
    el.src = surfaceUrl;
  });

  const maxDim = Math.max(img.naturalWidth, img.naturalHeight);
  const scale = maxDim > 700 ? 700 / maxDim : 1;
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return 0;
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  releaseTmpCanvas(c);

  const detected = detectFineSkewAngleDeg(data, w, h);
  return clampFineAngle(-detected);
}
