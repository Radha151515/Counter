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

  // Prefer exact 3 x 3 grid whenever 9 copies fit cleanly!
  if (requested === 9 && cap.maxCols >= 3 && cap.maxRows >= 3) {
    cols = 3;
    rows = 3;
    copyCount = 9;
  } else if (copyCount > 0 && cap.maxTotal > requested) {
    // Choose a compact balanced grid that holds requested copies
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
  // Only allow 600 DPI export when source image genuinely supplies >= 450 DPI (never fake-upscale blurry images)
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

export function detectFaceFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): DetectedFaceBox {
  // Scan upper 78% of image for YCbCr skin-tone cluster representing face/head
  const yLimit = Math.floor(height * 0.78);
  const colCounts = new Float32Array(width);
  const rowCounts = new Float32Array(yLimit);
  let totalSkin = 0;

  for (let y = 0; y < yLimit; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];

      // Convert RGB to YCbCr (ITU-R BT.601)
      const yy = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

      // Inclusive skin-tone gamut across light, medium, and deeper Indian skin tones
      const isSkin =
        yy > 45 &&
        yy < 240 &&
        cb >= 77 &&
        cb <= 129 &&
        cr >= 131 &&
        cr <= 176 &&
        r > b;

      if (isSkin) {
        // Weight slightly toward horizontal center to ignore edge artifacts
        const centerDist = Math.abs(x / width - 0.5);
        const wgt = centerDist < 0.38 ? 1.0 : 0.45;
        colCounts[x] += wgt;
        rowCounts[y] += wgt;
        totalSkin += wgt;
      }
    }
  }

  if (totalSkin < width * height * 0.008) {
    return {
      x: 0.28,
      y: 0.14,
      width: 0.44,
      height: 0.44,
      method: 'CENTER_FALLBACK',
    };
  }

  // Find peak column & row density
  let maxCol = 0;
  for (let x = 0; x < width; x++) if (colCounts[x] > maxCol) maxCol = colCounts[x];
  let maxRow = 0;
  for (let y = 0; y < yLimit; y++) if (rowCounts[y] > maxRow) maxRow = rowCounts[y];

  const colThresh = maxCol * 0.28;
  const rowThresh = maxRow * 0.25;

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

  const faceW = Math.max(width * 0.12, maxX - minX);
  const faceH = Math.max(height * 0.14, maxY - minY);
  // Constrain face aspect ratio to sensible head bounds
  const clampedH = Math.min(faceH, faceW * 1.55);

  return {
    x: Math.max(0, Math.min(0.85, minX / width)),
    y: Math.max(0, Math.min(0.75, minY / height)),
    width: Math.max(0.14, Math.min(0.8, faceW / width)),
    height: Math.max(0.16, Math.min(0.75, clampedH / height)),
    method: 'LOCAL_SKIN_CLUSTER',
  };
}

export async function detectFaceOnImageElement(img: HTMLImageElement): Promise<DetectedFaceBox> {
  // 1. Try native browser FaceDetector API if supported (strictly local OS/browser API)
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

  // 2. Deterministic local Canvas YCbCr detector
  const maxDim = 320;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(16, Math.round(img.naturalWidth * scale));
  const h = Math.max(16, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { x: 0.28, y: 0.14, width: 0.44, height: 0.44, method: 'CENTER_FALLBACK' };
  }
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  canvas.width = 0;
  canvas.height = 0;
  return detectFaceFromRgba(data, w, h);
}

export function buildPassportCropFromFace(
  face: DetectedFaceBox,
  surfaceWidth: number,
  surfaceHeight: number,
  photoWidthMm: number,
  photoHeightMm: number,
): NormalizedCropRect {
  const targetRatio = photoWidthMm / photoHeightMm; // e.g. 35/45 = 0.7778
  const surfaceRatio = surfaceWidth / Math.max(1, surfaceHeight);

  // Standard passport framing: face height ~ 48% of photo height (including hair + shoulders ~ 65%)
  const faceCenterX = face.x + face.width / 2;
  const faceCenterY = face.y + face.height * 0.46;

  let cropH = Math.min(0.98, Math.max(0.32, face.height / 0.46));
  let cropW = (cropH * targetRatio) / surfaceRatio;

  if (cropW > 0.98) {
    cropW = 0.98;
    cropH = (cropW * surfaceRatio) / targetRatio;
  }
  if (cropH > 0.98) {
    cropH = 0.98;
    cropW = (cropH * targetRatio) / surfaceRatio;
  }

  // Position eyes/face around ~42% from top of frame (leaving clean headroom above crown)
  let x = faceCenterX - cropW / 2;
  let y = faceCenterY - cropH * 0.42;

  x = Math.max(0, Math.min(1 - cropW, x));
  y = Math.max(0, Math.min(1 - cropH, y));

  return { x, y, width: cropW, height: cropH };
}

// ============================================================================
// LOCAL AUTOMATIC BACKGROUND REMOVAL (Edge-Seeded Flood Fill + Face Shield)
// Never alters face pixels, skin tone, or identity!
// ============================================================================

export function computeLocalBackgroundAlphaMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: { sensitivity?: number; featherEdges?: boolean } = {},
): Uint8ClampedArray {
  const sensitivity = Math.max(15, Math.min(95, options.sensitivity ?? 44));
  const featherEdges = options.featherEdges ?? true;
  const total = width * height;
  const alpha = new Uint8ClampedArray(total);
  alpha.fill(255);

  // 1. Sample representative background clusters along top, upper-left, and upper-right borders
  const sampleCoords: Array<[number, number]> = [];
  const stepX = Math.max(1, Math.floor(width / 16));
  const stepY = Math.max(1, Math.floor((height * 0.65) / 12));
  for (let x = 0; x < width; x += stepX) {
    sampleCoords.push([x, 0]);
    if (height > 3) sampleCoords.push([x, 2]);
  }
  for (let y = 0; y < Math.floor(height * 0.65); y += stepY) {
    sampleCoords.push([0, y]);
    sampleCoords.push([width - 1, y]);
  }

  const samples: Array<[number, number, number]> = sampleCoords.map(([sx, sy]) => {
    const idx = (sy * width + sx) * 4;
    return [rgba[idx], rgba[idx + 1], rgba[idx + 2]];
  });

  // Deduplicate into compact palette centroids so distance check is fast
  const centroids: Array<[number, number, number]> = [];
  for (const s of samples) {
    const near = centroids.some(
      (c) => Math.abs(c[0] - s[0]) + Math.abs(c[1] - s[1]) + Math.abs(c[2] - s[2]) < 34,
    );
    if (!near && centroids.length < 18) centroids.push(s);
  }

  // 2. Define a protective oval around the central face & upper-torso area so skin/eyes/clothes never get punched out
  const faceCx = width * 0.5;
  const faceCy = height * 0.44;
  const faceRx = width * 0.24;
  const faceRy = height * 0.27;
  const torsoCy = height * 0.88;
  const torsoRx = width * 0.34;
  const torsoRy = height * 0.24;

  const isProtectedCore = (x: number, y: number): boolean => {
    const df = ((x - faceCx) / faceRx) ** 2 + ((y - faceCy) / faceRy) ** 2;
    if (df <= 1.0) return true;
    const dt = ((x - faceCx) / torsoRx) ** 2 + ((y - torsoCy) / torsoRy) ** 2;
    return dt <= 1.0;
  };

  const colorDistThresholdSq = (sensitivity * 1.45) ** 2;

  const matchesBackground = (pIdx: number): boolean => {
    const i4 = pIdx * 4;
    const r = rgba[i4];
    const g = rgba[i4 + 1];
    const b = rgba[i4 + 2];
    for (let k = 0; k < centroids.length; k++) {
      const c = centroids[k];
      const dr = r - c[0];
      const dg = g - c[1];
      const db = b - c[2];
      // Weighted perceptual RGB distance
      const dSq = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
      if (dSq * 3.0 <= colorDistThresholdSq) return true;
    }
    return false;
  };

  // 3. Breadth-first flood-fill starting from top, left, and right edges (never bottom center shoulders)
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const enqueueIfBg = (x: number, y: number) => {
    const p = y * width + x;
    if (visited[p] || isProtectedCore(x, y)) return;
    if (matchesBackground(p)) {
      visited[p] = 1;
      alpha[p] = 0;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < width; x++) enqueueIfBg(x, 0);
  for (let y = 0; y < Math.floor(height * 0.85); y++) {
    enqueueIfBg(0, y);
    enqueueIfBg(width - 1, y);
  }

  const neighborThresholdSq = (sensitivity * 0.9) ** 2;

  while (head < tail) {
    const cur = queue[head++];
    const cx = cur % width;
    const cy = (cur - cx) / width;
    const c4 = cur * 4;
    const cr = rgba[c4];
    const cg = rgba[c4 + 1];
    const cb = rgba[c4 + 2];

    const neighbors = [
      cx > 0 ? cur - 1 : -1,
      cx < width - 1 ? cur + 1 : -1,
      cy > 0 ? cur - width : -1,
      cy < height - 1 ? cur + width : -1,
    ];

    for (let n = 0; n < 4; n++) {
      const np = neighbors[n];
      if (np < 0 || visited[np]) continue;
      const nx = np % width;
      const ny = (np - nx) / width;
      if (isProtectedCore(nx, ny)) continue;

      const n4 = np * 4;
      const dr = rgba[n4] - cr;
      const dg = rgba[n4 + 1] - cg;
      const db = rgba[n4 + 2] - cb;
      const stepDistSq = dr * dr + dg * dg + db * db;

      if (matchesBackground(np) && stepDistSq <= neighborThresholdSq * 3.2) {
        visited[np] = 1;
        alpha[np] = 0;
        queue[tail++] = np;
      }
    }
  }

  // 4. Optional 1-pixel smooth edge feathering along foreground/background contour
  if (featherEdges) {
    const smoothed = new Uint8ClampedArray(alpha);
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const p = y * width + x;
        const sum =
          alpha[p] * 4 +
          alpha[p - 1] +
          alpha[p + 1] +
          alpha[p - width] +
          alpha[p + width];
        const avg = Math.round(sum / 8);
        // Only feather boundary pixels; keep solid interior and pure background crisp
        if (avg > 10 && avg < 245) {
          smoothed[p] = avg;
        }
      }
    }
    return smoothed;
  }

  return alpha;
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, 'F');
  const n = parseInt(full.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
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
  const dstData = ctx.createImageData(w, h);
  const s = srcData.data;
  const d = dstData.data;
  const [br, bg, bb] = hexToRgb(bgHex);

  for (let p = 0; p < w * h; p++) {
    const a = alphaMask[p] / 255;
    const inv = 1 - a;
    const i = p * 4;
    d[i] = Math.round(s[i] * a + br * inv);
    d[i + 1] = Math.round(s[i + 1] * a + bg * inv);
    d[i + 2] = Math.round(s[i + 2] * a + bb * inv);
    d[i + 3] = 255;
  }

  ctx.putImageData(dstData, 0, 0);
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
        // Ultra-subtle light-grey 1px border around each photo for clean scissor cutting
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
