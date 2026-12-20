// Pure client-side image processing utilities for the Universal PVC Card Studio.
// Zero network requests, zero server uploads, zero external AI dependencies.

export interface NormalizedPoint {
  x: number; // 0..1 relative to image width
  y: number; // 0..1 relative to image height
}

export interface PerspectiveQuad {
  tl: NormalizedPoint;
  tr: NormalizedPoint;
  br: NormalizedPoint;
  bl: NormalizedPoint;
}

export interface CardAdjustmentSettings {
  brightness: number; // -40 .. +40
  contrast: number; // -40 .. +40
  sharpness: number; // 0 .. 100
}

export const NEUTRAL_CARD_ADJUSTMENTS: CardAdjustmentSettings = {
  brightness: 0,
  contrast: 0,
  sharpness: 0,
};

export interface SmartCardDetectionResult {
  detected: boolean;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  confidenceScore: number; // 0..100
  manualCropRequired: boolean;
  quad: PerspectiveQuad | null;
  crop: { x: number; y: number; width: number; height: number };
  skewAngleDeg: number;
  hasPerspectiveTilt: boolean;
  recommendedAdjustments: CardAdjustmentSettings;
  reason: string;
}

const CR80_RATIO = 85.6 / 54.0; // ~1.585

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

export function cropRectToQuad(crop: { x: number; y: number; width: number; height: number }): PerspectiveQuad {
  const x0 = clamp01(crop.x);
  const y0 = clamp01(crop.y);
  const x1 = clamp01(crop.x + crop.width);
  const y1 = clamp01(crop.y + crop.height);
  return {
    tl: { x: x0, y: y0 },
    tr: { x: x1, y: y0 },
    br: { x: x1, y: y1 },
    bl: { x: x0, y: y1 },
  };
}

export function quadToBoundingCrop(quad: PerspectiveQuad): { x: number; y: number; width: number; height: number } {
  const xs = [quad.tl.x, quad.tr.x, quad.br.x, quad.bl.x];
  const ys = [quad.tl.y, quad.tr.y, quad.br.y, quad.bl.y];
  const minX = clamp01(Math.min(...xs));
  const maxX = clamp01(Math.max(...xs));
  const minY = clamp01(Math.min(...ys));
  const maxY = clamp01(Math.max(...ys));
  return {
    x: minX,
    y: minY,
    width: Math.max(0.05, maxX - minX),
    height: Math.max(0.05, maxY - minY),
  };
}

export function isAxisAlignedQuad(quad: PerspectiveQuad, tolerance = 0.008): boolean {
  return (
    Math.abs(quad.tl.y - quad.tr.y) <= tolerance &&
    Math.abs(quad.bl.y - quad.br.y) <= tolerance &&
    Math.abs(quad.tl.x - quad.bl.x) <= tolerance &&
    Math.abs(quad.tr.x - quad.br.x) <= tolerance
  );
}

export function hasSignificantAdjustments(adj?: CardAdjustmentSettings | null): boolean {
  if (!adj) return false;
  return Math.abs(adj.brightness) >= 0.5 || Math.abs(adj.contrast) >= 0.5 || adj.sharpness >= 1;
}

// ============================================================================
// 1. JPEG JFIF 300 DPI METADATA WRITER
// Ensures exported JPGs embed physical print density (pixels per inch)
// cleanly inside the APP0 JFIF header for Epson Photo+, Word, Photoshop, etc.
// ============================================================================

export function injectJpegDpiMetadata(jpegBytes: Uint8Array, dpi: number): Uint8Array {
  const safeDpi = Math.max(72, Math.min(1200, Math.round(dpi)));
  if (jpegBytes.length < 4 || jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) {
    return jpegBytes;
  }

  const dpiHi = (safeDpi >> 8) & 0xff;
  const dpiLo = safeDpi & 0xff;

  // Inspect segment immediately after SOI (0xFF 0xD8)
  if (jpegBytes.length >= 20 && jpegBytes[2] === 0xff && jpegBytes[3] === 0xe0) {
    const segLen = (jpegBytes[4] << 8) | jpegBytes[5];
    const isJfif =
      segLen >= 16 &&
      jpegBytes[6] === 0x4a && // 'J'
      jpegBytes[7] === 0x46 && // 'F'
      jpegBytes[8] === 0x49 && // 'I'
      jpegBytes[9] === 0x46 && // 'F'
      jpegBytes[10] === 0x00;

    if (isJfif) {
      const patched = new Uint8Array(jpegBytes);
      patched[13] = 1; // density units: 1 = pixels per inch (DPI)
      patched[14] = dpiHi;
      patched[15] = dpiLo;
      patched[16] = dpiHi;
      patched[17] = dpiLo;
      return patched;
    }
  }

  // Otherwise insert a canonical 18-byte JFIF APP0 segment immediately after SOI
  const app0 = new Uint8Array([
    0xff, 0xe0, // APP0 marker
    0x00, 0x10, // length = 16 bytes
    0x4a, 0x46, 0x49, 0x46, 0x00, // "JFIF\0"
    0x01, 0x02, // version 1.02
    0x01, // units: 1 = DPI
    dpiHi, dpiLo, // Xdensity
    dpiHi, dpiLo, // Ydensity
    0x00, 0x00, // no thumbnail
  ]);

  const out = new Uint8Array(jpegBytes.length + app0.length);
  out[0] = 0xff;
  out[1] = 0xd8;
  out.set(app0, 2);
  out.set(jpegBytes.subarray(2), 2 + app0.length);
  return out;
}

export function readJpegDpiMetadata(jpegBytes: Uint8Array): { units: number; xDpi: number; yDpi: number } | null {
  if (jpegBytes.length < 20 || jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) return null;
  if (jpegBytes[2] !== 0xff || jpegBytes[3] !== 0xe0) return null;
  const isJfif =
    jpegBytes[6] === 0x4a &&
    jpegBytes[7] === 0x46 &&
    jpegBytes[8] === 0x49 &&
    jpegBytes[9] === 0x46 &&
    jpegBytes[10] === 0x00;
  if (!isJfif) return null;
  return {
    units: jpegBytes[13],
    xDpi: (jpegBytes[14] << 8) | jpegBytes[15],
    yDpi: (jpegBytes[16] << 8) | jpegBytes[17],
  };
}

// ============================================================================
// 2. PROJECTIVE HOMOGRAPHY SOLVER & PERSPECTIVE WARP
// Exact 3x3 matrix mapping destination card rectangle -> source 4-corner quad
// ============================================================================

function solve8x8(matrix: number[][], rhs: number[]): number[] | null {
  const n = 8;
  const a = matrix.map((row, i) => [...row, rhs[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(a[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(a[r][col]);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-10) return null;

    if (pivotRow !== col) {
      const tmp = a[col];
      a[col] = a[pivotRow];
      a[pivotRow] = tmp;
    }

    const pivot = a[col][col];
    for (let j = col; j <= n; j++) {
      a[col][j] /= pivot;
    }

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = a[r][col];
      for (let j = col; j <= n; j++) {
        a[r][j] -= factor * a[col][j];
      }
    }
  }

  return a.map((row) => row[n]);
}

export type HomographyMatrix = [number, number, number, number, number, number, number, number, number];

// Computes H mapping (u, v) in srcQuadDstCoords -> (x, y) in targetCoords
export function computeHomography(
  srcPts: Array<{ x: number; y: number }>,
  dstPts: Array<{ x: number; y: number }>,
): HomographyMatrix | null {
  if (srcPts.length !== 4 || dstPts.length !== 4) return null;
  const m: number[][] = [];
  const rhs: number[] = [];

  for (let i = 0; i < 4; i++) {
    const sx = srcPts[i].x;
    const sy = srcPts[i].y;
    const dx = dstPts[i].x;
    const dy = dstPts[i].y;
    m.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy]);
    rhs.push(dx);
    m.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy]);
    rhs.push(dy);
  }

  const sol = solve8x8(m, rhs);
  if (!sol || sol.some((v) => !Number.isFinite(v))) return null;
  return [sol[0], sol[1], sol[2], sol[3], sol[4], sol[5], sol[6], sol[7], 1];
}

export function applyHomography(h: HomographyMatrix, x: number, y: number): { x: number; y: number } {
  const denom = h[6] * x + h[7] * y + h[8];
  if (Math.abs(denom) < 1e-8) return { x: 0, y: 0 };
  return {
    x: (h[0] * x + h[1] * y + h[2]) / denom,
    y: (h[3] * x + h[4] * y + h[5]) / denom,
  };
}

export function warpPerspectiveRgba(
  srcRgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  quad: PerspectiveQuad,
  outW: number,
  outH: number,
): Uint8ClampedArray {
  const dstRect = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 },
  ];
  const srcPts = [
    { x: quad.tl.x * (srcW - 1), y: quad.tl.y * (srcH - 1) },
    { x: quad.tr.x * (srcW - 1), y: quad.tr.y * (srcH - 1) },
    { x: quad.br.x * (srcW - 1), y: quad.br.y * (srcH - 1) },
    { x: quad.bl.x * (srcW - 1), y: quad.bl.y * (srcH - 1) },
  ];

  const invH = computeHomography(dstRect, srcPts);
  const out = new Uint8ClampedArray(outW * outH * 4);
  if (!invH) {
    out.fill(255);
    return out;
  }

  const maxX = srcW - 1;
  const maxY = srcH - 1;

  for (let y = 0; y < outH; y++) {
    const rowOff = y * outW * 4;
    for (let x = 0; x < outW; x++) {
      const denom = invH[6] * x + invH[7] * y + invH[8];
      const sx = denom !== 0 ? (invH[0] * x + invH[1] * y + invH[2]) / denom : -1;
      const sy = denom !== 0 ? (invH[3] * x + invH[4] * y + invH[5]) / denom : -1;

      const dIdx = rowOff + x * 4;
      if (sx < 0 || sy < 0 || sx > maxX || sy > maxY) {
        out[dIdx] = 255;
        out[dIdx + 1] = 255;
        out[dIdx + 2] = 255;
        out[dIdx + 3] = 255;
        continue;
      }

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(maxX, x0 + 1);
      const y1 = Math.min(maxY, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;

      out[dIdx] = Math.round(srcRgba[i00] * w00 + srcRgba[i10] * w10 + srcRgba[i01] * w01 + srcRgba[i11] * w11);
      out[dIdx + 1] = Math.round(
        srcRgba[i00 + 1] * w00 + srcRgba[i10 + 1] * w10 + srcRgba[i01 + 1] * w01 + srcRgba[i11 + 1] * w11,
      );
      out[dIdx + 2] = Math.round(
        srcRgba[i00 + 2] * w00 + srcRgba[i10 + 2] * w10 + srcRgba[i01 + 2] * w01 + srcRgba[i11 + 2] * w11,
      );
      out[dIdx + 3] = 255;
    }
  }

  return out;
}

export function warpPerspectiveToCanvas(
  src: HTMLCanvasElement | HTMLImageElement,
  srcW: number,
  srcH: number,
  quad: PerspectiveQuad,
  outW: number,
  outH: number,
): HTMLCanvasElement {
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = srcW;
  srcCanvas.height = srcH;
  const sCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!sCtx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
  sCtx.fillStyle = '#FFFFFF';
  sCtx.fillRect(0, 0, srcW, srcH);
  sCtx.drawImage(src, 0, 0, srcW, srcH);
  const srcData = sCtx.getImageData(0, 0, srcW, srcH).data;

  const warpedRgba = warpPerspectiveRgba(srcData, srcW, srcH, quad, outW, outH);

  // Release temporary source buffer
  srcCanvas.width = 0;
  srcCanvas.height = 0;

  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const oCtx = out.getContext('2d');
  if (!oCtx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
  const imgData = new ImageData(new Uint8ClampedArray(warpedRgba), outW, outH);
  oCtx.putImageData(imgData, 0, 0);
  return out;
}

// ============================================================================
// 3. SAFE CARD ADJUSTMENTS (BRIGHTNESS, CONTRAST, SUBTLE UNSHARP MASK)
// Preserves text legibility, QR codes, barcodes, and watermarks.
// ============================================================================

export function applyCardAdjustmentsToRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  adjustments: CardAdjustmentSettings,
): Uint8ClampedArray {
  if (!hasSignificantAdjustments(adjustments)) {
    return rgba;
  }

  const out = new Uint8ClampedArray(rgba.length);
  const bOffset = Math.max(-40, Math.min(40, adjustments.brightness)) * 2.1;
  const cVal = Math.max(-40, Math.min(40, adjustments.contrast)) * 1.9;
  const contrastFactor = (259 * (cVal + 255)) / (255 * (259 - cVal));

  // Step 1: brightness + contrast
  for (let i = 0; i < rgba.length; i += 4) {
    const r = contrastFactor * (rgba[i] + bOffset - 128) + 128;
    const g = contrastFactor * (rgba[i + 1] + bOffset - 128) + 128;
    const b = contrastFactor * (rgba[i + 2] + bOffset - 128) + 128;
    out[i] = Math.max(0, Math.min(255, Math.round(r)));
    out[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
    out[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
    out[i + 3] = 255;
  }

  // Step 2: gentle unsharp-mask convolution (preserves crisp QR edges)
  const sharpAmt = Math.max(0, Math.min(100, adjustments.sharpness)) / 100;
  if (sharpAmt >= 0.02 && width >= 4 && height >= 4) {
    const k = sharpAmt * 0.55; // conservative strength to prevent halos/ringing
    const srcCopy = new Uint8ClampedArray(out);
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const idx = (y * width + x) * 4;
        const up = idx - width * 4;
        const dn = idx + width * 4;
        const lf = idx - 4;
        const rt = idx + 4;
        for (let c = 0; c < 3; c++) {
          const center = srcCopy[idx + c];
          const avg = (srcCopy[up + c] + srcCopy[dn + c] + srcCopy[lf + c] + srcCopy[rt + c]) * 0.25;
          const v = center + (center - avg) * (k * 2.2);
          out[idx + c] = Math.max(0, Math.min(255, Math.round(v)));
        }
      }
    }
  }

  return out;
}

export function applyCardAdjustmentsToCanvas(
  canvas: HTMLCanvasElement,
  adjustments?: CardAdjustmentSettings | null,
): void {
  if (!adjustments || !hasSignificantAdjustments(adjustments)) return;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  if (w === 0 || h === 0) return;
  const data = ctx.getImageData(0, 0, w, h);
  const adjusted = applyCardAdjustmentsToRgba(data.data, w, h, adjustments);
  ctx.putImageData(new ImageData(new Uint8ClampedArray(adjusted), w, h), 0, 0);
}

// Conservative auto tone recommendation: gently balances visibly dim/flat scans without clipping whites
export function computeAutoToneSuggestion(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  region?: { x: number; y: number; width: number; height: number },
): CardAdjustmentSettings {
  const x0 = region ? Math.max(0, Math.floor(region.x * width)) : Math.floor(width * 0.08);
  const y0 = region ? Math.max(0, Math.floor(region.y * height)) : Math.floor(height * 0.08);
  const x1 = region ? Math.min(width - 1, Math.ceil((region.x + region.width) * width)) : Math.floor(width * 0.92);
  const y1 = region ? Math.min(height - 1, Math.ceil((region.y + region.height) * height)) : Math.floor(height * 0.92);

  const hist = new Uint32Array(256);
  let total = 0;
  const stepX = Math.max(1, Math.floor((x1 - x0) / 140));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 100));

  for (let y = y0; y <= y1; y += stepY) {
    for (let x = x0; x <= x1; x += stepX) {
      const i = (y * width + x) * 4;
      const lum = Math.min(255, Math.max(0, Math.round(0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2])));
      hist[lum]++;
      total++;
    }
  }

  if (total < 100) return { ...NEUTRAL_CARD_ADJUSTMENTS };

  const percentile = (p: number) => {
    const target = total * p;
    let sum = 0;
    for (let i = 0; i < 256; i++) {
      sum += hist[i];
      if (sum >= target) return i;
    }
    return 255;
  };

  const p05 = percentile(0.05);
  const p50 = percentile(0.5);
  const p95 = percentile(0.95);
  const span = p95 - p05;

  let brightness = 0;
  let contrast = 0;
  let sharpness = 12; // subtle text clarity lift

  // Only lift brightness if scan is clearly dim/shadowed
  if (p95 < 215 && p50 < 155) {
    brightness = Math.min(14, Math.round((222 - p95) * 0.28));
  } else if (p50 < 110) {
    brightness = Math.min(12, Math.round((130 - p50) * 0.22));
  }

  // Only add gentle contrast if histogram is compressed/flat
  if (span < 165) {
    contrast = Math.min(15, Math.round((175 - span) * 0.18));
  }

  // Keep clean crisp digital PDF renders almost untouched
  if (span >= 195 && p95 >= 242 && p05 <= 40) {
    brightness = 0;
    contrast = 0;
    sharpness = 8;
  }

  return { brightness, contrast, sharpness };
}

// ============================================================================
// 4. INTELLIGENT CARD BOUNDARY / 4-CORNER QUAD DETECTION & CONFIDENCE SCORING
// Handles white scanner beds, gray/beige tables, dark mats, & slightly tilted cards.
// Strictly flags LOW confidence -> manualCropRequired: true instead of guessing!
// ============================================================================

function median(vals: number[]): number {
  if (vals.length === 0) return 0;
  const sorted = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function polygonArea(pts: Array<{ x: number; y: number }>): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return Math.abs(area) * 0.5;
}

function interiorAngleDeg(a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }): number {
  const v1x = a.x - b.x;
  const v1y = a.y - b.y;
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const m1 = Math.hypot(v1x, v1y);
  const m2 = Math.hypot(v2x, v2y);
  if (m1 < 1e-6 || m2 < 1e-6) return 0;
  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (m1 * m2)));
  return (Math.acos(cos) * 180) / Math.PI;
}

function isConvexQuad(pts: Array<{ x: number; y: number }>): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const c = pts[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-6) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

// Conservative skew detector using Sobel horizontal-edge projection variance (-8°..+8°)
export function detectFineSkewAngleDeg(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  region?: { x: number; y: number; width: number; height: number },
): number {
  const rx0 = region ? Math.max(0, Math.floor(region.x * srcW)) : 0;
  const ry0 = region ? Math.max(0, Math.floor(region.y * srcH)) : 0;
  const rw = region ? Math.max(20, Math.floor(region.width * srcW)) : srcW;
  const rh = region ? Math.max(20, Math.floor(region.height * srcH)) : srcH;

  const targetW = 160;
  const scale = Math.min(1, targetW / rw);
  const w = Math.max(24, Math.round(rw * scale));
  const h = Math.max(24, Math.round(rh * scale));

  // Build grayscale grid + edge magnitude points
  const gray = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(srcH - 1, ry0 + Math.floor(y / scale));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(srcW - 1, rx0 + Math.floor(x / scale));
      const idx = (sy * srcW + sx) * 4;
      gray[y * w + x] = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
    }
  }

  const edgePts: Array<{ x: number; y: number; w: number }> = [];
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const gx = gray[y * w + (x + 1)] - gray[y * w + (x - 1)];
      const gy = gray[(y + 1) * w + x] - gray[(y - 1) * w + x];
      const mag = Math.abs(gx) + Math.abs(gy);
      if (mag > 42) {
        edgePts.push({ x: x - w * 0.5, y: y - h * 0.5, w: Math.min(180, mag) });
      }
    }
  }

  if (edgePts.length < 180) return 0;

  const scoreAngle = (deg: number): number => {
    const rad = (deg * Math.PI) / 180;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    const bins = new Float32Array(h + 60);
    const offset = Math.floor(bins.length / 2);
    for (let i = 0; i < edgePts.length; i++) {
      const p = edgePts[i];
      const ry = Math.round(p.x * sin + p.y * cos) + offset;
      if (ry >= 0 && ry < bins.length) bins[ry] += p.w;
    }
    let sumSq = 0;
    for (let i = 0; i < bins.length; i++) {
      sumSq += bins[i] * bins[i];
    }
    return sumSq;
  };

  const baseScore = scoreAngle(0);
  let bestAngle = 0;
  let bestScore = baseScore;

  for (let a = -8; a <= 8; a += 0.5) {
    const s = scoreAngle(a);
    if (s > bestScore) {
      bestScore = s;
      bestAngle = a;
    }
  }

  // Refine around best coarse angle in 0.25° steps
  const center = bestAngle;
  for (let a = center - 0.5; a <= center + 0.5; a += 0.25) {
    const s = scoreAngle(a);
    if (s > bestScore) {
      bestScore = s;
      bestAngle = a;
    }
  }

  // Conservative gate: only apply skew correction when clearly stronger than 0°
  if (Math.abs(bestAngle) < 0.5 || bestScore < baseScore * 1.07) {
    return 0;
  }
  return Math.round(bestAngle * 4) / 4;
}

export function detectCardQuadAndConfidence(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  options: {
    searchRegion?: { x: number; y: number; width: number; height: number };
    safetyPaddingFrac?: number;
  } = {},
): SmartCardDetectionResult {
  const region = options.searchRegion || { x: 0, y: 0, width: 1, height: 1 };
  const padFrac = options.safetyPaddingFrac ?? 0.012; // ~1.2% outward safety pad so borders/text/QR never clip
  const neutralAdj = computeAutoToneSuggestion(rgba, srcW, srcH, region);

  const rx0 = Math.max(0, Math.floor(region.x * srcW));
  const ry0 = Math.max(0, Math.floor(region.y * srcH));
  const rx1 = Math.min(srcW - 1, Math.ceil((region.x + region.width) * srcW) - 1);
  const ry1 = Math.min(srcH - 1, Math.ceil((region.y + region.height) * srcH) - 1);
  const rw = rx1 - rx0 + 1;
  const rh = ry1 - ry0 + 1;

  if (rw < 40 || rh < 40) {
    return {
      detected: false,
      confidence: 'LOW',
      confidenceScore: 0,
      manualCropRequired: true,
      quad: null,
      crop: region,
      skewAngleDeg: 0,
      hasPerspectiveTilt: false,
      recommendedAdjustments: neutralAdj,
      reason: 'Image region is too small for reliable automatic card boundary detection. Please use Manual Crop.',
    };
  }

  // Downscale region for fast connected-component foreground extraction
  const maxGrid = 220;
  const scale = Math.min(1, maxGrid / Math.max(rw, rh));
  const gw = Math.max(24, Math.round(rw * scale));
  const gh = Math.max(24, Math.round(rh * scale));

  const rgb = new Uint8Array(gw * gh * 3);
  for (let y = 0; y < gh; y++) {
    const sy = Math.min(ry1, ry0 + Math.floor((y / gh) * rh));
    for (let x = 0; x < gw; x++) {
      const sx = Math.min(rx1, rx0 + Math.floor((x / gw) * rw));
      const si = (sy * srcW + sx) * 4;
      const gi = (y * gw + x) * 3;
      rgb[gi] = rgba[si];
      rgb[gi + 1] = rgba[si + 1];
      rgb[gi + 2] = rgba[si + 2];
    }
  }

  // Estimate outer border background RGB robustly from median of border ring pixels
  const bR: number[] = [];
  const bG: number[] = [];
  const bB: number[] = [];
  const ring = Math.max(2, Math.round(Math.min(gw, gh) * 0.02));
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      if (y < ring || y >= gh - ring || x < ring || x >= gw - ring) {
        const gi = (y * gw + x) * 3;
        bR.push(rgb[gi]);
        bG.push(rgb[gi + 1]);
        bB.push(rgb[gi + 2]);
      }
    }
  }

  const bgR = median(bR);
  const bgG = median(bG);
  const bgB = median(bB);

  const bgDists: number[] = [];
  for (let i = 0; i < bR.length; i++) {
    bgDists.push(Math.hypot(bR[i] - bgR, bG[i] - bgG, bB[i] - bgB));
  }
  const bgMad = median(bgDists);
  const bgUniformity = Math.max(0, Math.min(1, 1 - bgMad / 55));

  // If outer border itself is heavily cluttered/non-uniform, request manual crop instead of guessing
  if (bgMad > 48) {
    return {
      detected: false,
      confidence: 'LOW',
      confidenceScore: Math.round(bgUniformity * 40),
      manualCropRequired: true,
      quad: null,
      crop: region,
      skewAngleDeg: 0,
      hasPerspectiveTilt: false,
      recommendedAdjustments: neutralAdj,
      reason: 'Background around the card is cluttered or uneven. Manual Crop is requested to protect card edges.',
    };
  }

  // Build binary foreground mask (pixels distinctly separated from border background)
  const colorThreshold = Math.max(22, Math.min(58, bgMad * 2.6 + 18));
  const mask = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const gi = (y * gw + x) * 3;
      const r = rgb[gi];
      const g = rgb[gi + 1];
      const b = rgb[gi + 2];
      const d = Math.hypot(r - bgR, g - bgG, b - bgB);
      const localMax = Math.max(r, g, b);
      const localMin = Math.min(r, g, b);
      const sat = localMax - localMin;
      if (d > colorThreshold || (sat > 32 && d > colorThreshold * 0.65)) {
        mask[y * gw + x] = 1;
      }
    }
  }

  // Light 3x3 morphological closing (dilate then fill holes) to bridge white card interiors & thin margins
  const dilated = new Uint8Array(gw * gh);
  for (let y = 1; y < gh - 1; y++) {
    for (let x = 1; x < gw - 1; x++) {
      let any = 0;
      for (let dy = -1; dy <= 1 && !any; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (mask[(y + dy) * gw + (x + dx)]) {
            any = 1;
            break;
          }
        }
      }
      dilated[y * gw + x] = any;
    }
  }

  // Connected-component labeling (BFS) to find largest foreground object (the ID card)
  const labels = new Int32Array(gw * gh);
  let nextLabel = 1;
  let bestLabel = 0;
  let bestCount = 0;
  const queueX = new Int32Array(gw * gh);
  const queueY = new Int32Array(gw * gh);

  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const idx = y * gw + x;
      if (!dilated[idx] || labels[idx] !== 0) continue;
      let head = 0;
      let tail = 0;
      queueX[tail] = x;
      queueY[tail] = y;
      tail++;
      labels[idx] = nextLabel;

      while (head < tail) {
        const cx = queueX[head];
        const cy = queueY[head];
        head++;
        const neighbors = [
          [cx - 1, cy],
          [cx + 1, cy],
          [cx, cy - 1],
          [cx, cy + 1],
        ];
        for (let k = 0; k < 4; k++) {
          const nx = neighbors[k][0];
          const ny = neighbors[k][1];
          if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
          const nIdx = ny * gw + nx;
          if (dilated[nIdx] && labels[nIdx] === 0) {
            labels[nIdx] = nextLabel;
            queueX[tail] = nx;
            queueY[tail] = ny;
            tail++;
          }
        }
      }

      if (tail > bestCount) {
        bestCount = tail;
        bestLabel = nextLabel;
      }
      nextLabel++;
    }
  }

  if (bestLabel === 0 || bestCount < gw * gh * 0.08) {
    return {
      detected: false,
      confidence: 'LOW',
      confidenceScore: 15,
      manualCropRequired: true,
      quad: null,
      crop: region,
      skewAngleDeg: 0,
      hasPerspectiveTilt: false,
      recommendedAdjustments: neutralAdj,
      reason: 'Could not clearly separate the ID card from the background. Please use Manual Crop.',
    };
  }

  // Extract boundary points of the largest component and compute extreme 4 corners
  let minX = gw;
  let maxX = 0;
  let minY = gh;
  let maxY = 0;
  let tl = { x: gw, y: gh };
  let tr = { x: 0, y: gh };
  let br = { x: 0, y: 0 };
  let bl = { x: gw, y: 0 };
  let bestSumMin = Infinity;
  let bestSumMax = -Infinity;
  let bestDiffMax = -Infinity; // x - y
  let bestDiffMin = Infinity; // x - y

  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      if (labels[y * gw + x] !== bestLabel) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      const s = x + y;
      const d = x - y;
      if (s < bestSumMin) {
        bestSumMin = s;
        tl = { x, y };
      }
      if (s > bestSumMax) {
        bestSumMax = s;
        br = { x, y };
      }
      if (d > bestDiffMax) {
        bestDiffMax = d;
        tr = { x, y };
      }
      if (d < bestDiffMin) {
        bestDiffMin = d;
        bl = { x, y };
      }
    }
  }

  const quadPts = [tl, tr, br, bl];
  const quadArea = polygonArea(quadPts);
  const gridArea = gw * gh;
  const areaFrac = quadArea / gridArea;
  const boxW = Math.max(1, maxX - minX + 1);
  const boxH = Math.max(1, maxY - minY + 1);
  const boxFillRatio = bestCount / Math.max(1, boxW * boxH);
  const quadFillRatio = Math.min(1, bestCount / Math.max(1, quadArea));

  // If the detected region touches all 4 outer edges almost completely, it's already cropped or background didn't separate
  const edgeTouchCount =
    (minX <= 1 ? 1 : 0) + (maxX >= gw - 2 ? 1 : 0) + (minY <= 1 ? 1 : 0) + (maxY >= gh - 2 ? 1 : 0);

  const convex = isConvexQuad(quadPts);
  const angles = [
    interiorAngleDeg(bl, tl, tr),
    interiorAngleDeg(tl, tr, br),
    interiorAngleDeg(tr, br, bl),
    interiorAngleDeg(br, bl, tl),
  ];
  const minAngle = Math.min(...angles);
  const maxAngle = Math.max(...angles);
  const angleScore = minAngle >= 62 && maxAngle <= 118 ? 1 : minAngle >= 48 && maxAngle <= 132 ? 0.55 : 0;

  // Estimate card edge lengths in true image pixel units
  const pxScaleX = rw / gw;
  const pxScaleY = rh / gh;
  const pTL = { x: tl.x * pxScaleX, y: tl.y * pxScaleY };
  const pTR = { x: tr.x * pxScaleX, y: tr.y * pxScaleY };
  const pBR = { x: br.x * pxScaleX, y: br.y * pxScaleY };
  const pBL = { x: bl.x * pxScaleX, y: bl.y * pxScaleY };

  const topLen = dist(pTL, pTR);
  const botLen = dist(pBL, pBR);
  const leftLen = dist(pTL, pBL);
  const rightLen = dist(pTR, pBR);
  const avgW = (topLen + botLen) * 0.5;
  const avgH = (leftLen + rightLen) * 0.5;
  const ratio = avgW / Math.max(1, avgH);
  const ratioDeltaLandscape = Math.abs(ratio - CR80_RATIO);
  const ratioDeltaPortrait = Math.abs(1 / Math.max(0.01, ratio) - CR80_RATIO);
  const bestRatioDelta = Math.min(ratioDeltaLandscape, ratioDeltaPortrait);

  let aspectScore = 0;
  if (bestRatioDelta <= 0.16) aspectScore = 1;
  else if (bestRatioDelta <= 0.30) aspectScore = 0.72;
  else if (bestRatioDelta <= 0.48) aspectScore = 0.42;

  const areaScore =
    areaFrac >= 0.14 && areaFrac <= 0.94 ? 1 : areaFrac >= 0.10 && areaFrac <= 0.97 ? 0.6 : 0.2;

  // Reject if clearly non-convex or degenerate geometry
  if (!convex || angleScore === 0 || avgW < 40 || avgH < 30) {
    return {
      detected: false,
      confidence: 'LOW',
      confidenceScore: 28,
      manualCropRequired: true,
      quad: null,
      crop: region,
      skewAngleDeg: 0,
      hasPerspectiveTilt: false,
      recommendedAdjustments: neutralAdj,
      reason: 'Detected card outline is irregular or distorted. Please adjust corners or crop manually.',
    };
  }

  // Weighted confidence score (0..100)
  const rawScore =
    bgUniformity * 22 +
    Math.min(1, quadFillRatio / 0.78) * 28 +
    angleScore * 20 +
    aspectScore * 18 +
    areaScore * 12;

  const confidenceScore = Math.max(0, Math.min(100, Math.round(rawScore)));

  // Apply gentle outward safety padding around detected quad center so card edges/text/QR NEVER clip
  const cx = (tl.x + tr.x + br.x + bl.x) * 0.25;
  const cy = (tl.y + tr.y + br.y + bl.y) * 0.25;
  const expandPt = (p: { x: number; y: number }): NormalizedPoint => {
    const gx = p.x + (p.x - cx) * padFrac * 2;
    const gy = p.y + (p.y - cy) * padFrac * 2;
    return {
      x: clamp01((rx0 + (gx / gw) * rw) / srcW),
      y: clamp01((ry0 + (gy / gh) * rh) / srcH),
    };
  };

  const normalizedQuad: PerspectiveQuad = {
    tl: expandPt(tl),
    tr: expandPt(tr),
    br: expandPt(br),
    bl: expandPt(bl),
  };

  // Detect whether genuine perspective tilt / trapezoid warp exists (vs clean flat flatbed scan)
  const hasPerspectiveTilt = !isAxisAlignedQuad(normalizedQuad, 0.022) && boxFillRatio < 0.97;

  // Compute safe axis-aligned bounding crop as well
  const bboxCrop = quadToBoundingCrop(normalizedQuad);

  // Full-bleed image case: card fills the entire frame cleanly with virtually no outer margin
  if (edgeTouchCount === 4 && areaFrac > 0.92) {
    const skew = detectFineSkewAngleDeg(rgba, srcW, srcH, region);
    return {
      detected: true,
      confidence: bestRatioDelta <= 0.2 ? 'HIGH' : 'MEDIUM',
      confidenceScore: Math.max(confidenceScore, 70),
      manualCropRequired: false,
      quad: null,
      crop: region,
      skewAngleDeg: skew,
      hasPerspectiveTilt: false,
      recommendedAdjustments: neutralAdj,
      reason: 'Card already fills the frame cleanly with no extra outer margin to trim.',
    };
  }

  // Strict safeguard: if confidence < 58, DO NOT force an auto-crop that could cut off details
  if (confidenceScore < 58) {
    return {
      detected: false,
      confidence: 'LOW',
      confidenceScore,
      manualCropRequired: true,
      quad: null,
      crop: region,
      skewAngleDeg: 0,
      hasPerspectiveTilt: false,
      recommendedAdjustments: neutralAdj,
      reason: `Low boundary confidence (${confidenceScore}%). Please use Manual Crop or drag 4-corner perspective handles to avoid cutting card content.`,
    };
  }

  const confidence: 'HIGH' | 'MEDIUM' = confidenceScore >= 78 ? 'HIGH' : 'MEDIUM';
  const skew = hasPerspectiveTilt ? 0 : detectFineSkewAngleDeg(rgba, srcW, srcH, bboxCrop);

  return {
    detected: true,
    confidence,
    confidenceScore,
    manualCropRequired: false,
    quad: hasPerspectiveTilt ? normalizedQuad : null,
    crop: bboxCrop,
    skewAngleDeg: skew,
    hasPerspectiveTilt,
    recommendedAdjustments: neutralAdj,
    reason: hasPerspectiveTilt
      ? `Perspective card corners detected (${confidenceScore}% confidence) — ready to flatten & normalize.`
      : `Card boundary detected cleanly (${confidenceScore}% confidence) with safety padding.`,
  };
}
