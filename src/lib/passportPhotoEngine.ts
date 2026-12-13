import { PDFDocument } from 'pdf-lib';
import { NormalizedCropRect } from './aadhaarPvcEngine';

export type PassportSizePreset = 'INDIAN_PASSPORT' | 'ID_PHOTO' | 'CUSTOM';
export type PaperSizePreset = 'PHOTO_4X6' | 'PHOTO_5X7' | 'A4';
export type PaperOrientation = 'LANDSCAPE' | 'PORTRAIT';
export type BackgroundColorPreset = 'WHITE' | 'LIGHT_BLUE' | 'LIGHT_GREY' | 'CUSTOM';

export const PASSPORT_SIZE_PRESETS: Record<
  Exclude<PassportSizePreset, 'CUSTOM'>,
  { label: string; hi: string; widthMm: number; heightMm: number }
> = {
  INDIAN_PASSPORT: {
    label: 'Indian Passport (35 × 45 mm)',
    hi: 'भारतीय पासपोर्ट (35 × 45 मिमी)',
    widthMm: 35,
    heightMm: 45,
  },
  ID_PHOTO: {
    label: 'ID Photo (30 × 40 mm)',
    hi: 'आईडी फ़ोटो (30 × 40 मिमी)',
    widthMm: 30,
    heightMm: 40,
  },
};

export const PAPER_SIZE_PRESETS: Record<
  PaperSizePreset,
  { label: string; longMm: number; shortMm: number }
> = {
  PHOTO_4X6: { label: '6 × 4 inch Photo Sheet (Default)', longMm: 152.4, shortMm: 101.6 },
  PHOTO_5X7: { label: '5 × 7 inch Photo Sheet (Fits 9× 35×45mm)', longMm: 177.8, shortMm: 127.0 },
  A4: { label: 'A4 Sheet (210 × 297 mm)', longMm: 297.0, shortMm: 210.0 },
};

export const BACKGROUND_PRESET_HEX: Record<Exclude<BackgroundColorPreset, 'CUSTOM'>, { label: string; hex: string }> = {
  WHITE: { label: 'Pure White', hex: '#FFFFFF' },
  LIGHT_BLUE: { label: 'Light Blue', hex: '#D8EEFF' },
  LIGHT_GREY: { label: 'Light Grey', hex: '#E5E7EB' },
};

export interface SheetLayoutPlan {
  paperPreset: PaperSizePreset;
  orientation: PaperOrientation;
  paperWidthMm: number;
  paperHeightMm: number;
  photoWidthMm: number;
  photoHeightMm: number;
  cols: number;
  rows: number;
  copyCount: number;
  requestedCopies: number;
  fitsNine: boolean;
  gapMm: number;
  marginXMm: number;
  marginYMm: number;
  fitExplanation: string;
  alternateOrientationCopies: number;
}

export function calculatePassportSheetLayout(params: {
  photoWidthMm: number;
  photoHeightMm: number;
  paperPreset: PaperSizePreset;
  orientation: PaperOrientation;
  requestedCopies?: number;
  gapMm?: number;
  minMarginMm?: number;
}): SheetLayoutPlan {
  const photoW = Math.max(15, Math.min(100, params.photoWidthMm));
  const photoH = Math.max(15, Math.min(120, params.photoHeightMm));
  const requested = Math.max(1, Math.min(36, params.requestedCopies ?? 9));
  const gapMm = Math.max(1, Math.min(6, params.gapMm ?? 2.0));
  const minMarginMm = Math.max(2, Math.min(10, params.minMarginMm ?? 3.0));

  const paperDef = PAPER_SIZE_PRESETS[params.paperPreset];
  const paperWidthMm = params.orientation === 'LANDSCAPE' ? paperDef.longMm : paperDef.shortMm;
  const paperHeightMm = params.orientation === 'LANDSCAPE' ? paperDef.shortMm : paperDef.longMm;

  const altWidthMm = params.orientation === 'LANDSCAPE' ? paperDef.shortMm : paperDef.longMm;
  const altHeightMm = params.orientation === 'LANDSCAPE' ? paperDef.longMm : paperDef.shortMm;

  const computeCapacity = (pw: number, ph: number) => {
    const maxCols = Math.max(0, Math.floor((pw - 2 * minMarginMm + gapMm) / (photoW + gapMm)));
    const maxRows = Math.max(0, Math.floor((ph - 2 * minMarginMm + gapMm) / (photoH + gapMm)));
    return { maxCols, maxRows, maxTotal: maxCols * maxRows };
  };

  const cap = computeCapacity(paperWidthMm, paperHeightMm);
  const altCap = computeCapacity(altWidthMm, altHeightMm);

  let cols = cap.maxCols;
  let rows = cap.maxRows;
  let copyCount = Math.min(requested, cap.maxTotal);

  if (requested === 9 && cap.maxCols >= 3 && cap.maxRows >= 3) {
    cols = 3;
    rows = 3;
    copyCount = 9;
  } else if (copyCount > 0 && cap.maxTotal > requested) {
    cols = Math.min(cap.maxCols, Math.ceil(Math.sqrt(requested)));
    rows = Math.min(cap.maxRows, Math.ceil(requested / Math.max(1, cols)));
    while (cols * rows < requested && cols < cap.maxCols) cols++;
    while (cols * rows < requested && rows < cap.maxRows) rows++;
    copyCount = Math.min(requested, cols * rows);
  }

  const usedW = cols > 0 ? cols * photoW + (cols - 1) * gapMm : 0;
  const usedH = rows > 0 ? rows * photoH + (rows - 1) * gapMm : 0;
  const marginXMm = Math.max(0, (paperWidthMm - usedW) / 2);
  const marginYMm = Math.max(0, (paperHeightMm - usedH) / 2);
  const fitsNine = cap.maxTotal >= 9;

  let fitExplanation = '';
  if (copyCount === 9 && cols === 3 && rows === 3) {
    fitExplanation = `Exact 3 × 3 grid (9 copies) of ${photoW} × ${photoH} mm fits cleanly on ${paperDef.label} (${paperWidthMm.toFixed(1)} × ${paperHeightMm.toFixed(1)} mm) with ${gapMm} mm cutting gaps and zero scaling.`;
  } else if (copyCount >= requested) {
    fitExplanation = `${copyCount} exact-size copies (${cols} × ${rows} grid) of ${photoW} × ${photoH} mm arranged on ${paperWidthMm.toFixed(1)} × ${paperHeightMm.toFixed(1)} mm with zero distortion.`;
  } else {
    const needW = (3 * photoW + 2 * gapMm).toFixed(1);
    const needH = (3 * photoH + 2 * gapMm).toFixed(1);
    fitExplanation = `9 copies in 3×3 require at least ${needW} × ${needH} mm, which exceeds ${paperWidthMm.toFixed(1)} × ${paperHeightMm.toFixed(1)} mm without shrinking photos. Automatically placed maximum ${copyCount} exact-size copies (${cols} × ${rows}). For 9 exact copies of ${photoW} × ${photoH} mm, switch paper to 5×7 inch or A4 (or use 30×40 mm on 4×6 Portrait).`;
  }

  return {
    paperPreset: params.paperPreset,
    orientation: params.orientation,
    paperWidthMm,
    paperHeightMm,
    photoWidthMm: photoW,
    photoHeightMm: photoH,
    cols,
    rows,
    copyCount,
    requestedCopies: requested,
    fitsNine,
    gapMm,
    marginXMm,
    marginYMm,
    fitExplanation,
    alternateOrientationCopies: Math.min(requested, altCap.maxTotal),
  };
}

export function resolvePassportOutputDpi(
  cropSourcePxW: number,
  cropSourcePxH: number,
  photoWidthMm: number,
  photoHeightMm: number,
  prefer600Dpi: boolean,
): { dpi: 300 | 600; supports600Dpi: boolean; sourceEffectiveDpi: number } {
  const dpiW = (cropSourcePxW / photoWidthMm) * 25.4;
  const dpiH = (cropSourcePxH / photoHeightMm) * 25.4;
  const sourceEffectiveDpi = Math.round(Math.min(dpiW, dpiH));
  const supports600Dpi = sourceEffectiveDpi >= 450;
  return {
    dpi: prefer600Dpi && supports600Dpi ? 600 : 300,
    supports600Dpi,
    sourceEffectiveDpi,
  };
}

// ============================================================================
// LOCAL FACE & HEAD POSITION DETECTION (Zero external AI / Zero network)
// ============================================================================

export interface DetectedFaceBox {
  x: number; // 0..1
  y: number; // 0..1
  width: number; // 0..1
  height: number; // 0..1
  method: 'NATIVE_FACE_DETECTOR' | 'LOCAL_SKIN_CLUSTER' | 'CENTER_FALLBACK';
}

export function isSkinToneRgb(r: number, g: number, b: number): boolean {
  const yy = 0.299 * r + 0.587 * g + 0.114 * b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return (
    yy > 42 &&
    yy < 242 &&
    cb >= 77 &&
    cb <= 126 &&
    cr >= 135 &&
    cr <= 176 &&
    r - b >= 20 &&
    r - g >= 6
  );
}

export function detectFaceFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): DetectedFaceBox {
  const yLimit = Math.floor(height * 0.72);
  const colCounts = new Float32Array(width);
  const rowCounts = new Float32Array(yLimit);
  let totalSkin = 0;

  for (let y = 0; y < yLimit; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];

      if (isSkinToneRgb(r, g, b)) {
        const centerDist = Math.abs(x / width - 0.5);
        const wgt = centerDist < 0.36 ? 1.0 : 0.4;
        colCounts[x] += wgt;
        rowCounts[y] += wgt;
        totalSkin += wgt;
      }
    }
  }

  if (totalSkin < width * height * 0.006) {
    return {
      x: 0.32,
      y: 0.12,
      width: 0.36,
      height: 0.34,
      method: 'CENTER_FALLBACK',
    };
  }

  let maxCol = 0;
  for (let x = 0; x < width; x++) if (colCounts[x] > maxCol) maxCol = colCounts[x];
  let maxRow = 0;
  for (let y = 0; y < yLimit; y++) if (rowCounts[y] > maxRow) maxRow = rowCounts[y];

  const colThresh = maxCol * 0.3;
  const rowThresh = maxRow * 0.28;

  let minX = width;
  let maxX = 0;
  for (let x = 0; x < width; x++) {
    if (colCounts[x] >= colThresh) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
  }

  let minY = yLimit;
  let maxY = 0;
  for (let y = 0; y < yLimit; y++) {
    if (rowCounts[y] >= rowThresh) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  const faceW = Math.max(width * 0.1, maxX - minX);
  const faceH = Math.max(height * 0.12, maxY - minY);
  const clampedH = Math.min(faceH, faceW * 1.5);

  return {
    x: Math.max(0, Math.min(0.85, minX / width)),
    y: Math.max(0, Math.min(0.7, minY / height)),
    width: Math.max(0.12, Math.min(0.75, faceW / width)),
    height: Math.max(0.14, Math.min(0.65, clampedH / height)),
    method: 'LOCAL_SKIN_CLUSTER',
  };
}

export async function detectFaceOnImageElement(img: HTMLImageElement): Promise<DetectedFaceBox> {
  const wAny = window as unknown as {
    FaceDetector?: new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }) => {
      detect: (source: HTMLImageElement) => Promise<Array<{ boundingBox: DOMRectReadOnly }>>;
    };
  };

  if (typeof wAny.FaceDetector === 'function') {
    try {
      const detector = new wAny.FaceDetector({ fastMode: true, maxDetectedFaces: 1 });
      const faces = await detector.detect(img);
      if (faces.length > 0) {
        const b = faces[0].boundingBox;
        return {
          x: Math.max(0, b.x / img.naturalWidth),
          y: Math.max(0, b.y / img.naturalHeight),
          width: Math.min(1, b.width / img.naturalWidth),
          height: Math.min(1, b.height / img.naturalHeight),
          method: 'NATIVE_FACE_DETECTOR',
        };
      }
    } catch {
      // Fallback to deterministic local skin-cluster detector
    }
  }

  const maxDim = 320;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(16, Math.round(img.naturalWidth * scale));
  const h = Math.max(16, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { x: 0.32, y: 0.12, width: 0.36, height: 0.34, method: 'CENTER_FALLBACK' };
  }
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  canvas.width = 0;
  canvas.height = 0;
  return detectFaceFromRgba(data, w, h);
}

/**
 * Safe full-frame initial passport framing: fits the MAXIMUM possible area of the original photo
 * inside the selected passport aspect ratio without zooming in or aggressively cutting shoulders/arms.
 * Used as default for Step 2 so Admin sees full framing and explicitly adjusts/approves any tighter crop.
 */
export function buildFullSafePassportCrop(
  surfaceWidth: number,
  surfaceHeight: number,
  photoWidthMm: number,
  photoHeightMm: number,
): NormalizedCropRect {
  const targetRatio = photoWidthMm / Math.max(1, photoHeightMm);
  const surfaceRatio = surfaceWidth / Math.max(1, surfaceHeight);

  let cropW = 1;
  let cropH = 1;
  if (surfaceRatio > targetRatio) {
    // Source is wider than passport ratio -> keep full height (100%), center horizontally
    cropH = 1;
    cropW = Math.min(1, targetRatio / surfaceRatio);
  } else {
    // Source is taller than passport ratio -> keep full width (100%), align toward top/upper-body
    cropW = 1;
    cropH = Math.min(1, surfaceRatio / targetRatio);
  }

  const x = Math.max(0, (1 - cropW) / 2);
  // Keep top anchored gently near top so head & hair are never cut off
  const y = Math.max(0, Math.min(1 - cropH, (1 - cropH) * 0.25));
  return { x, y, width: cropW, height: cropH };
}

/**
 * Optional explicit Admin-triggered "Suggest Head Framing" (never runs automatically on upload/BG removal!).
 * Uses generous headroom and shoulder clearance so shoulders/arms are preserved wherever image allows.
 */
export function buildPassportCropFromFace(
  face: DetectedFaceBox,
  surfaceWidth: number,
  surfaceHeight: number,
  photoWidthMm: number,
  photoHeightMm: number,
): NormalizedCropRect {
  const targetRatio = photoWidthMm / Math.max(1, photoHeightMm);
  const surfaceRatio = surfaceWidth / Math.max(1, surfaceHeight);

  const faceCenterX = face.x + face.width / 2;
  const faceCenterY = face.y + face.height * 0.48;

  // Generous framing: leave full hair, ears, neck, and shoulders visible (face ~ 34% of frame height)
  let cropH = Math.min(1.0, Math.max(0.55, face.height / 0.34));
  let cropW = (cropH * targetRatio) / surfaceRatio;

  if (cropW > 1.0) {
    cropW = 1.0;
    cropH = (cropW * surfaceRatio) / targetRatio;
  }
  if (cropH > 1.0) {
    cropH = 1.0;
    cropW = (cropH * targetRatio) / surfaceRatio;
  }

  let x = faceCenterX - cropW / 2;
  let y = faceCenterY - cropH * 0.38;

  x = Math.max(0, Math.min(1 - cropW, x));
  y = Math.max(0, Math.min(1 - cropH, y));

  return { x, y, width: cropW, height: cropH };
}

// ============================================================================
// PERCEPTUAL CIELAB + FULL-PERSON EDGE-GUIDED BACKGROUND SEGMENTATION
// Preserves full head, hair, ears, neck, shoulders, arms, dark & white clothes,
// and body shadows on the EXACT original uncropped image canvas!
// ============================================================================

function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  // Fast sRGB linearization
  let sr = r / 255;
  let sg = g / 255;
  let sb = b / 255;
  sr = sr > 0.04045 ? Math.pow((sr + 0.055) / 1.055, 2.4) : sr / 12.92;
  sg = sg > 0.04045 ? Math.pow((sg + 0.055) / 1.055, 2.4) : sg / 12.92;
  sb = sb > 0.04045 ? Math.pow((sb + 0.055) / 1.055, 2.4) : sb / 12.92;

  // D65 reference white
  let x = (sr * 0.4124564 + sg * 0.3575761 + sb * 0.1804375) / 0.95047;
  let y = sr * 0.2126729 + sg * 0.7151522 + sb * 0.072175;
  let z = (sr * 0.0193339 + sg * 0.119192 + sb * 0.9503041) / 1.08883;

  const eps = 0.008856;
  const kappa = 903.3;
  x = x > eps ? Math.cbrt(x) : (kappa * x + 16) / 116;
  y = y > eps ? Math.cbrt(y) : (kappa * y + 16) / 116;
  z = z > eps ? Math.cbrt(z) : (kappa * z + 16) / 116;

  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

function labDistSq(l1: number, a1: number, b1: number, l2: number, a2: number, b2: number): number {
  const dl = l1 - l2;
  const da = a1 - a2;
  const db = b1 - b2;
  // Slightly up-weight chromaticity (a*, b*) so shadows on skin/clothes don't look like background
  return dl * dl + (da * da + db * db) * 1.45;
}

/** Compact binary min-heap for fast O(N log N) geodesic edge-stopping propagation */
class MinHeap {
  private keys: Float32Array;
  private vals: Int32Array;
  public size = 0;

  constructor(capacity: number) {
    this.keys = new Float32Array(Math.max(16, capacity));
    this.vals = new Int32Array(Math.max(16, capacity));
  }

  private grow() {
    const nextCap = this.keys.length * 2;
    const nk = new Float32Array(nextCap);
    const nv = new Int32Array(nextCap);
    nk.set(this.keys);
    nv.set(this.vals);
    this.keys = nk;
    this.vals = nv;
  }

  push(key: number, val: number) {
    if (this.size >= this.keys.length) this.grow();
    let i = this.size++;
    this.keys[i] = key;
    this.vals[i] = val;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= this.keys[i]) break;
      const tk = this.keys[p];
      const tv = this.vals[p];
      this.keys[p] = this.keys[i];
      this.vals[p] = this.vals[i];
      this.keys[i] = tk;
      this.vals[i] = tv;
      i = p;
    }
  }

  pop(): number {
    const out = this.vals[0];
    this.size--;
    if (this.size > 0) {
      this.keys[0] = this.keys[this.size];
      this.vals[0] = this.vals[this.size];
      let i = 0;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < this.size && this.keys[l] < this.keys[smallest]) smallest = l;
        if (r < this.size && this.keys[r] < this.keys[smallest]) smallest = r;
        if (smallest === i) break;
        const tk = this.keys[i];
        const tv = this.vals[i];
        this.keys[i] = this.keys[smallest];
        this.vals[i] = this.vals[smallest];
        this.keys[smallest] = tk;
        this.vals[smallest] = tv;
        i = smallest;
      }
    }
    return out;
  }
}

export interface FullPersonSegmentationOptions {
  sensitivity?: number; // 15..85 (default 42)
  featherEdges?: boolean; // default true (boundary-only)
  faceBox?: DetectedFaceBox | null;
}

/**
 * Full-person subject segmentation operating on the FULL uncropped image canvas.
 * Removes ONLY the outer background while preserving 100% of the person:
 * head, hair strands, ears, neck, shoulders, arms, dark clothes, white/light clothes, and body shadows.
 */
export function computeLocalBackgroundAlphaMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: FullPersonSegmentationOptions = {},
): Uint8ClampedArray {
  const sensitivity = Math.max(15, Math.min(85, options.sensitivity ?? 42));
  const featherEdges = options.featherEdges ?? true;
  const total = width * height;
  const alpha = new Uint8ClampedArray(total);
  alpha.fill(255); // Default: 100% preserve person

  if (width < 4 || height < 4) return alpha;

  // 1. Precompute CIELAB channels & skin map
  const L = new Float32Array(total);
  const A = new Float32Array(total);
  const B = new Float32Array(total);
  const skinMask = new Uint8Array(total);

  for (let p = 0; p < total; p++) {
    const i4 = p * 4;
    const r = rgba[i4];
    const g = rgba[i4 + 1];
    const b = rgba[i4 + 2];
    const [ll, aa, bb] = rgbToLab(r, g, b);
    L[p] = ll;
    A[p] = aa;
    B[p] = bb;
    if (isSkinToneRgb(r, g, b)) skinMask[p] = 1;
  }

  // 2. Compute perceptual color-aware Sobel edge gradient (stops background leaks at shirt/hair/arm seams!)
  const grad = new Float32Array(total);
  for (let y = 1; y < height - 1; y++) {
    const rowOff = y * width;
    for (let x = 1; x < width - 1; x++) {
      const p = rowOff + x;
      const tl = p - width - 1;
      const t = p - width;
      const tr = p - width + 1;
      const ml = p - 1;
      const mr = p + 1;
      const bl = p + width - 1;
      const b0 = p + width;
      const br = p + width + 1;

      const gxL = -L[tl] + L[tr] - 2 * L[ml] + 2 * L[mr] - L[bl] + L[br];
      const gyL = -L[tl] - 2 * L[t] - L[tr] + L[bl] + 2 * L[b0] + L[br];
      const gxA = -A[tl] + A[tr] - 2 * A[ml] + 2 * A[mr] - A[bl] + A[br];
      const gyA = -A[tl] - 2 * A[t] - A[tr] + A[bl] + 2 * A[b0] + A[br];
      const gxB = -B[tl] + B[tr] - 2 * B[ml] + 2 * B[mr] - B[bl] + B[br];
      const gyB = -B[tl] - 2 * B[t] - B[tr] + B[bl] + 2 * B[b0] + B[br];

      const gL = Math.hypot(gxL, gyL) * 0.25;
      const gChroma = (Math.hypot(gxA, gyA) + Math.hypot(gxB, gyB)) * 0.3;
      grad[p] = gL + gChroma;
    }
  }

  // 3. Detect face on FULL uncropped photo to locate head, hair, neck, and torso core
  const face = options.faceBox ?? detectFaceFromRgba(rgba, width, height);
  const faceX = face.x * width;
  const faceY = face.y * height;
  const faceW = face.width * width;
  const faceH = face.height * height;
  const faceCx = faceX + faceW * 0.5;
  const faceCy = faceY + faceH * 0.48;
  const chinY = Math.min(height - 1, faceY + faceH);
  const crownTopY = Math.max(0, faceY - faceH * 0.42);
  const shoulderBandY = Math.min(height * 0.85, chinY + faceH * 0.15);

  // Conservative inner anatomical core (strictly inside head/face + neck + central chest spine).
  // Ears, hair strands, wide shoulders & arms are preserved via Foreground Palette + Edge-Stopping Geodesic Growth!
  const isProtectedAnatomicalCore = (x: number, y: number): boolean => {
    const hx = (x - faceCx) / Math.max(8, faceW * 0.44);
    const hy = (y - faceCy) / Math.max(10, faceH * 0.46);
    if (hx * hx + hy * hy <= 1.0) return true;

    if (y >= chinY + faceH * 0.12) {
      const progress = Math.min(1, (y - chinY) / Math.max(12, faceH * 0.75));
      const coreHalfW = faceW * (0.24 + 0.36 * Math.max(0, progress));
      if (Math.abs(x - faceCx) <= coreHalfW) return true;
    }
    return false;
  };

  // 4. Sample TRUE background strictly from top & upper-side borders ABOVE shoulder level
  //    (NEVER sample lower edges or bottom where shoulders/sleeves/clothes touch the border!)
  const bgRaw: Array<[number, number, number]> = [];
  const sampleUpperY = Math.max(6, Math.min(Math.floor(height * 0.48), Math.floor(shoulderBandY)));
  const stepX = Math.max(1, Math.floor(width / 24));
  const stepY = Math.max(1, Math.floor(sampleUpperY / 16));

  const tryAddBgSample = (x: number, y: number) => {
    const p = y * width + x;
    if (skinMask[p] || grad[p] > 18) return;
    if (isProtectedAnatomicalCore(x, y)) return;
    bgRaw.push([L[p], A[p], B[p]]);
  };

  // Top edge (skip directly over crown if head touches very top)
  for (let x = 0; x < width; x += stepX) {
    if (crownTopY < height * 0.04 && Math.abs(x - faceCx) < faceW * 0.65) continue;
    tryAddBgSample(x, 1);
    if (height > 5) tryAddBgSample(x, 3);
  }
  // Upper left & right margins (strictly above shoulders)
  for (let y = 1; y < sampleUpperY; y += stepY) {
    tryAddBgSample(1, y);
    if (width > 5) tryAddBgSample(3, y);
    tryAddBgSample(width - 2, y);
    if (width > 5) tryAddBgSample(width - 4, y);
  }

  // Fallback to extreme top-left & top-right corners if portrait is tightly framed
  if (bgRaw.length === 0) {
    const corners: Array<[number, number]> = [
      [1, 1],
      [width - 2, 1],
      [2, 2],
      [width - 3, 2],
    ];
    for (const [cx, cy] of corners) {
      const p = cy * width + cx;
      bgRaw.push([L[p], A[p], B[p]]);
    }
  }

  // Cluster background samples into compact CIELAB centroids
  const bgClusters: Array<[number, number, number]> = [];
  for (const s of bgRaw) {
    const near = bgClusters.some((c) => labDistSq(c[0], c[1], c[2], s[0], s[1], s[2]) < 49);
    if (!near && bgClusters.length < 12) bgClusters.push(s);
  }
  if (bgClusters.length === 0) bgClusters.push(bgRaw[0]);

  const minBgDist = (p: number): number => {
    const ll = L[p];
    const aa = A[p];
    const bb = B[p];
    let best = Infinity;
    for (let k = 0; k < bgClusters.length; k++) {
      const c = bgClusters[k];
      const d = labDistSq(ll, aa, bb, c[0], c[1], c[2]);
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  };

  // 5. Sample FOREGROUND person palette strictly from interior person pixels (Skin + Hair + Central Chest)
  //    Never contaminate fgClusters with outer wall background pixels!
  const fgClusters: Array<[number, number, number]> = [];
  const addFgSample = (p: number) => {
    const ll = L[p];
    const aa = A[p];
    const bb = B[p];
    const near = fgClusters.some((c) => labDistSq(c[0], c[1], c[2], ll, aa, bb) < 49);
    if (!near && fgClusters.length < 18) fgClusters.push([ll, aa, bb]);
  };

  // 5a. Face & skin samples strictly inside inner face ellipse
  const fx0 = Math.max(1, Math.floor(faceCx - faceW * 0.36));
  const fx1 = Math.min(width - 2, Math.floor(faceCx + faceW * 0.36));
  const fy0 = Math.max(1, Math.floor(faceCy - faceH * 0.36));
  const fy1 = Math.min(height - 2, Math.floor(faceCy + faceH * 0.36));
  const fStep = Math.max(2, Math.floor(Math.min(faceW, faceH) / 8));
  for (let y = fy0; y <= fy1; y += fStep) {
    for (let x = fx0; x <= fx1; x += fStep) {
      const ex = (x - faceCx) / Math.max(4, faceW * 0.36);
      const ey = (y - faceCy) / Math.max(4, faceH * 0.36);
      if (ex * ex + ey * ey > 1.0) continue;
      const p = y * width + x;
      if (skinMask[p] || minBgDist(p) > 8.0) addFgSample(p);
    }
  }

  // 5b. Hair dome samples (directly above forehead, strictly distinct from wall background)
  const hairY0 = Math.max(1, Math.floor(faceY - faceH * 0.32));
  const hairY1 = Math.max(hairY0 + 1, Math.floor(faceY + faceH * 0.04));
  const hairX0 = Math.max(1, Math.floor(faceCx - faceW * 0.34));
  const hairX1 = Math.min(width - 2, Math.floor(faceCx + faceW * 0.34));
  for (let y = hairY0; y <= hairY1; y += Math.max(2, Math.floor((hairY1 - hairY0) / 5))) {
    for (let x = hairX0; x <= hairX1; x += Math.max(2, Math.floor((hairX1 - hairX0) / 6))) {
      const p = y * width + x;
      if (minBgDist(p) > 10.0) addFgSample(p);
    }
  }

  // 5c. Clothing / Chest / Torso interior samples strictly inside central chest spine
  const clothY0 = Math.min(height - 2, Math.floor(chinY + faceH * 0.32));
  const clothY1 = height - 2;
  const clothX0 = Math.max(1, Math.floor(faceCx - faceW * 0.42));
  const clothX1 = Math.min(width - 2, Math.floor(faceCx + faceW * 0.42));
  if (clothY1 > clothY0) {
    const cyStep = Math.max(2, Math.floor((clothY1 - clothY0) / 8));
    const cxStep = Math.max(2, Math.floor((clothX1 - clothX0) / 8));
    for (let y = clothY0; y <= clothY1; y += cyStep) {
      for (let x = clothX0; x <= clothX1; x += cxStep) {
        const p = y * width + x;
        if (minBgDist(p) > 3.0) {
          addFgSample(p);
        }
      }
    }
  }

  const minFgDist = (p: number): number => {
    if (fgClusters.length === 0) return 999;
    const ll = L[p];
    const aa = A[p];
    const bb = B[p];
    let best = Infinity;
    for (let k = 0; k < fgClusters.length; k++) {
      const c = fgClusters[k];
      const d = labDistSq(ll, aa, bb, c[0], c[1], c[2]);
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  };

  // 6. Edge-Stopping Geodesic Background Propagation from Verified Outer Borders
  const maxBgDeltaE = 8 + sensitivity * 0.44; // ~26.5 DeltaE at default 42
  const strictCornerDeltaE = Math.min(18, maxBgDeltaE * 0.62);
  const edgeStopGrad = Math.max(8, 22 - sensitivity * 0.16);
  const maxGeodesicCost = 22 + sensitivity * 1.15;

  const distCost = new Float32Array(total);
  distCost.fill(Infinity);
  const isBg = new Uint8Array(total);
  const heap = new MinHeap(Math.min(total, 65536));

  const trySeedBorder = (x: number, y: number, strictOnly: boolean) => {
    const p = y * width + x;
    if (distCost[p] === 0 || isProtectedAnatomicalCore(x, y)) return;
    if (skinMask[p]) return;
    const dBg = minBgDist(p);
    const dFg = minFgDist(p);
    const limit = strictOnly ? strictCornerDeltaE : maxBgDeltaE * 0.85;
    if (dBg > limit) return;
    // Never seed on a pixel that looks more like the person's clothing/hair than the upper background!
    if (strictOnly && dFg <= dBg * 1.1 && dBg > 5.0) return;
    if (grad[p] > edgeStopGrad * 1.1) return;

    distCost[p] = 0;
    isBg[p] = 1;
    heap.push(0, p);
  };

  // Seed along top border
  for (let x = 0; x < width; x++) {
    if (crownTopY < height * 0.04 && Math.abs(x - faceCx) < faceW * 0.65) continue;
    trySeedBorder(x, 0, false);
  }
  // Seed along left & right borders: standard tolerance above shoulders, strict verified-bg-only below shoulders
  for (let y = 0; y < height; y++) {
    const belowShoulders = y >= sampleUpperY;
    trySeedBorder(0, y, belowShoulders);
    trySeedBorder(width - 1, y, belowShoulders);
  }

  const dx4 = [-1, 1, 0, 0];
  const dy4 = [0, 0, -1, 1];

  while (heap.size > 0) {
    const cur = heap.pop();
    const curCost = distCost[cur];
    if (curCost > maxGeodesicCost) continue;

    const cx = cur % width;
    const cy = (cur - cx) / width;
    const cL = L[cur];
    const cA = A[cur];
    const cB = B[cur];

    for (let dir = 0; dir < 4; dir++) {
      const nx = cx + dx4[dir];
      const ny = cy + dy4[dir];
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const np = ny * width + nx;
      if (isBg[np]) continue;
      if (isProtectedAnatomicalCore(nx, ny)) continue;

      const dBg = minBgDist(np);
      if (dBg > maxBgDeltaE) continue;

      const dFg = minFgDist(np);

      // Protect genuine skin inside the person's body width (ears, neck, hands, arms)
      // while still allowing terracotta/tan walls that closely match the sampled upper background.
      if (skinMask[np] && Math.abs(nx - faceCx) < faceW * 2.6 && (dBg > 7.5 || dFg < dBg * 1.05)) continue;
      const gVal = grad[np];
      const stepDeltaE = Math.sqrt(labDistSq(cL, cA, cB, L[np], A[np], B[np]));

      // Hard Edge Barrier: stop dead at crisp clothing, hair, shoulder, or arm boundary!
      if (gVal > edgeStopGrad && (stepDeltaE > 5.0 || dBg > 6.5)) continue;

      // Foreground vs Background competition (protects white shirts on light walls & dark clothes on dark walls!)
      if (ny >= crownTopY && dBg > 5.0 && dFg < dBg * 0.92) continue;

      // Extra protection in lower-body / shoulder / arm zone when crossing a subtle clothing edge
      if (ny >= shoulderBandY && gVal > edgeStopGrad * 0.6 && dFg < dBg * 1.2 && dBg > 4.0) continue;

      const stepCost =
        Math.max(0, stepDeltaE - 1.5) * 0.7 +
        Math.max(0, gVal - 4.0) * 0.85 +
        Math.max(0, dBg - 6.0) * 0.45 +
        (dBg > 5.0 && dFg < dBg * 1.15 ? 8.0 : 0);

      const nextCost = curCost + stepCost;
      if (nextCost <= maxGeodesicCost && nextCost < distCost[np]) {
        distCost[np] = nextCost;
        isBg[np] = 1;
        heap.push(nextCost, np);
      }
    }
  }

  // Write initial alpha mask from connected outer background
  for (let p = 0; p < total; p++) {
    alpha[p] = isBg[p] ? 0 : 255;
  }

  // 7. Morphological Cleanup:
  //    - Close tiny 1px edge nicks into the person silhouette (so hair & shirt edges never look jagged or eaten)
  //    - Ensure any enclosed pockets inside the person remain 100% foreground (already guaranteed by border-seeded growth!)
  const cleaned = new Uint8ClampedArray(alpha);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const p = row + x;
      if (alpha[p] === 0) {
        let fgNeighbors = 0;
        if (alpha[p - 1] > 128) fgNeighbors++;
        if (alpha[p + 1] > 128) fgNeighbors++;
        if (alpha[p - width] > 128) fgNeighbors++;
        if (alpha[p + width] > 128) fgNeighbors++;
        if (alpha[p - width - 1] > 128) fgNeighbors++;
        if (alpha[p - width + 1] > 128) fgNeighbors++;
        if (alpha[p + width - 1] > 128) fgNeighbors++;
        if (alpha[p + width + 1] > 128) fgNeighbors++;
        // If surrounded mostly by foreground (narrow nook/hair strand), restore to foreground!
        if (fgNeighbors >= 5) cleaned[p] = 255;
      }
    }
  }

  if (!featherEdges) return cleaned;

  // 8. Boundary-Only Soft Edge Feathering (strictly 1-2px along actual contour — 0% effect inside person!)
  const feathered = new Uint8ClampedArray(cleaned);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const p = row + x;
      const center = cleaned[p];
      const nL = cleaned[p - 1];
      const nR = cleaned[p + 1];
      const nT = cleaned[p - width];
      const nB = cleaned[p + width];

      // Strictly touch ONLY contour pixels where foreground meets background!
      const isContour =
        (center === 255 && (nL === 0 || nR === 0 || nT === 0 || nB === 0)) ||
        (center === 0 && (nL === 255 || nR === 255 || nT === 255 || nB === 255));

      if (!isContour) continue;

      const avg =
        (center * 4 +
          nL +
          nR +
          nT +
          nB +
          cleaned[p - width - 1] * 0.5 +
          cleaned[p - width + 1] * 0.5 +
          cleaned[p + width - 1] * 0.5 +
          cleaned[p + width + 1] * 0.5) /
        10;

      // Bias slightly toward foreground on hair/clothing contour so person edges are NEVER clipped inward
      const dBg = minBgDist(p);
      const dFg = minFgDist(p);
      const fgBias = dFg < dBg ? 18 : 0;
      feathered[p] = Math.max(0, Math.min(255, Math.round(avg + fgBias)));
    }
  }

  return feathered;
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, 'F');
  const n = parseInt(full.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Pure RGBA compositing helper (works in both Browser and Node tests!).
 * Preserves 100% original RGB for every solid foreground pixel (alpha === 255).
 * Replaces ONLY background pixels (alpha === 0) and smoothly blends boundary contour pixels.
 */
export function compositeRgbaWithBackground(
  srcRgba: Uint8ClampedArray,
  alphaMask: Uint8ClampedArray | null,
  bgHex: string,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(srcRgba.length);
  const pixelCount = srcRgba.length >> 2;
  if (!alphaMask || alphaMask.length !== pixelCount) {
    out.set(srcRgba);
    return out;
  }

  const [br, bg, bb] = hexToRgb(bgHex);
  for (let p = 0; p < pixelCount; p++) {
    const aByte = alphaMask[p];
    const i = p * 4;
    if (aByte === 255) {
      // Bit-for-bit preservation of original person pixels (face, skin tone, hair, clothes)
      out[i] = srcRgba[i];
      out[i + 1] = srcRgba[i + 1];
      out[i + 2] = srcRgba[i + 2];
      out[i + 3] = 255;
    } else if (aByte === 0) {
      out[i] = br;
      out[i + 1] = bg;
      out[i + 2] = bb;
      out[i + 3] = 255;
    } else {
      const a = aByte / 255;
      const inv = 1 - a;
      out[i] = Math.round(srcRgba[i] * a + br * inv);
      out[i + 1] = Math.round(srcRgba[i + 1] * a + bg * inv);
      out[i + 2] = Math.round(srcRgba[i + 2] * a + bb * inv);
      out[i + 3] = 255;
    }
  }
  return out;
}

export function compositePhotoWithBackground(
  srcCanvas: HTMLCanvasElement,
  alphaMask: Uint8ClampedArray | null,
  bgHex: string,
): HTMLCanvasElement {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');

  if (!alphaMask || alphaMask.length !== w * h) {
    ctx.drawImage(srcCanvas, 0, 0);
    return out;
  }

  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
  const srcData = srcCtx.getImageData(0, 0, w, h);
  const composited = compositeRgbaWithBackground(srcData.data, alphaMask, bgHex);
  const dstData = ctx.createImageData(w, h);
  dstData.data.set(composited);
  ctx.putImageData(dstData, 0, 0);
  return out;
}

/**
 * Resample a working-resolution alpha mask cleanly to exact full original image dimensions (origW x origH)
 * without cropping, shifting, or distorting the mask!
 */
export function scaleAlphaMaskToCanvasSize(
  mask: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8ClampedArray {
  if (srcW === dstW && srcH === dstH) return mask.slice();

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = srcW;
  maskCanvas.height = srcH;
  const mCtx = maskCanvas.getContext('2d');
  if (!mCtx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');

  const mImg = mCtx.createImageData(srcW, srcH);
  for (let p = 0; p < srcW * srcH; p++) {
    const v = mask[p];
    mImg.data[p * 4] = v;
    mImg.data[p * 4 + 1] = v;
    mImg.data[p * 4 + 2] = v;
    mImg.data[p * 4 + 3] = 255;
  }
  mCtx.putImageData(mImg, 0, 0);

  const scaledCanvas = document.createElement('canvas');
  scaledCanvas.width = dstW;
  scaledCanvas.height = dstH;
  const sCtx = scaledCanvas.getContext('2d', { willReadFrequently: true });
  if (!sCtx) {
    maskCanvas.width = 0;
    maskCanvas.height = 0;
    throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
  }

  sCtx.imageSmoothingEnabled = true;
  sCtx.imageSmoothingQuality = 'high';
  sCtx.drawImage(maskCanvas, 0, 0, dstW, dstH);
  const sData = sCtx.getImageData(0, 0, dstW, dstH).data;
  const out = new Uint8ClampedArray(dstW * dstH);
  for (let p = 0; p < out.length; p++) out[p] = sData[p * 4];

  maskCanvas.width = 0;
  maskCanvas.height = 0;
  scaledCanvas.width = 0;
  scaledCanvas.height = 0;
  return out;
}

// ============================================================================
// PRINT SHEET CANVAS & PRINT-READY PDF GENERATION (Exact mm via pdf-lib)
// ============================================================================

export function renderPassportSheetCanvas(
  singlePhotoCanvas: HTMLCanvasElement,
  layout: SheetLayoutPlan,
  dpi: 300 | 600,
  drawCutGuides = true,
): HTMLCanvasElement {
  const pxPerMm = dpi / 25.4;
  const sheetW = Math.round(layout.paperWidthMm * pxPerMm);
  const sheetH = Math.round(layout.paperHeightMm * pxPerMm);
  const cellW = Math.round(layout.photoWidthMm * pxPerMm);
  const cellH = Math.round(layout.photoHeightMm * pxPerMm);
  const gapPx = Math.round(layout.gapMm * pxPerMm);
  const marginX = Math.round(layout.marginXMm * pxPerMm);
  const marginY = Math.round(layout.marginYMm * pxPerMm);

  const sheet = document.createElement('canvas');
  sheet.width = sheetW;
  sheet.height = sheetH;
  const ctx = sheet.getContext('2d');
  if (!ctx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, sheetW, sheetH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  let placed = 0;
  for (let r = 0; r < layout.rows; r++) {
    for (let c = 0; c < layout.cols; c++) {
      if (placed >= layout.copyCount) break;
      const x = marginX + c * (cellW + gapPx);
      const y = marginY + r * (cellH + gapPx);

      ctx.drawImage(singlePhotoCanvas, 0, 0, singlePhotoCanvas.width, singlePhotoCanvas.height, x, y, cellW, cellH);

      if (drawCutGuides) {
        ctx.strokeStyle = '#CBD5E1';
        ctx.lineWidth = Math.max(1, Math.round(dpi / 300));
        ctx.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH - 1);
      }
      placed++;
    }
  }

  return sheet;
}

export async function generatePassportSheetPdfBytes(
  sheetJpegBytes: Uint8Array,
  paperWidthMm: number,
  paperHeightMm: number,
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const pageW = (paperWidthMm / 25.4) * 72;
  const pageH = (paperHeightMm / 25.4) * 72;
  const page = pdfDoc.addPage([pageW, pageH]);
  const jpg = await pdfDoc.embedJpg(sheetJpegBytes);
  page.drawImage(jpg, { x: 0, y: 0, width: pageW, height: pageH });
  return pdfDoc.save();
}
