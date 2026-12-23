// Pure client-side WhatsApp Document Scanner & One-Page A4 PDF Engine.
// 100% local in-browser processing: zero server uploads for scanning, zero external AI calls.

import { PDFDocument, degrees } from 'pdf-lib';
import {
  applyCardAdjustmentsToRgba,
  CardAdjustmentSettings,
  clamp01,
  detectFineSkewAngleDeg,
  hasSignificantAdjustments,
  injectJpegDpiMetadata,
  isAxisAlignedQuad,
  NEUTRAL_CARD_ADJUSTMENTS,
  NormalizedPoint,
  PerspectiveQuad,
  warpPerspectiveToCanvas,
} from './pvcImageProcessing';
import type { RotationDegrees } from './aadhaarPvcEngine';

export type ScanFilterMode = 'ORIGINAL' | 'MAGIC' | 'BW' | 'CLEAR_TEXT';
export type A4Orientation = 'PORTRAIT' | 'LANDSCAPE';
export type ScannerLayoutMode = 'ONE_PAGE' | 'MULTI_PAGE';

export const A4_MM_PORTRAIT = { width: 210, height: 297 } as const;
export const A4_PT_PORTRAIT = { width: 595.28, height: 841.89 } as const;
export const MIN_LEGIBLE_WIDTH_MM = 52;
export const MIN_LEGIBLE_HEIGHT_MM = 42;
export const MAX_RECOMMENDED_ONE_PAGE_DOCS = 6;

export interface ScannerDocDetection {
  detected: boolean;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  confidenceScore: number;
  manualCropRequired: boolean;
  quad: PerspectiveQuad;
  hasPerspectiveTilt: boolean;
  skewAngleDeg: number;
  reason: string;
}

export interface ScannerPageEditState {
  rotation: RotationDegrees;
  quad: PerspectiveQuad;
  filterMode: ScanFilterMode;
  adjustments: CardAdjustmentSettings;
}

export interface A4PlacementSlot {
  docIndex: number;
  xMm: number;
  yMm: number;
  wMm: number;
  hMm: number;
  drawWMm: number;
  drawHMm: number;
  drawXMm: number;
  drawYMm: number;
  label?: string;
}

export interface A4LayoutPlan {
  pageWidthMm: number;
  pageHeightMm: number;
  orientation: A4Orientation;
  marginMm: number;
  spacingMm: number;
  cols: number;
  rows: number;
  slots: A4PlacementSlot[];
  legibilityWarning: boolean;
  warningMessage: string | null;
}

export interface PreparedScanImage {
  id: string;
  name: string;
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  isIdCardSide?: 'NONE' | 'FRONT' | 'BACK';
}

// ============================================================================
// 1. GENERAL DOCUMENT 4-CORNER DETECTION (A4, Receipts, Certificates, ID Cards)
// Unlike CR80-only detection, supports portrait A4 (0.71), landscape A4 (1.41),
// receipts, marksheets, and ID cards — always flags LOW confidence for manual crop!
// ============================================================================

function median(vals: number[]): number {
  if (vals.length === 0) return 0;
  const sorted = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function polygonArea(pts: Array<{ x: number; y: number }>): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return Math.abs(area) * 0.5;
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

function interiorAngleDeg(
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number },
): number {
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

export const FULL_IMAGE_QUAD: PerspectiveQuad = {
  tl: { x: 0, y: 0 },
  tr: { x: 1, y: 0 },
  br: { x: 1, y: 1 },
  bl: { x: 0, y: 1 },
};

export function detectDocumentQuadFromRgba(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
): ScannerDocDetection {
  if (srcW < 40 || srcH < 40) {
    return {
      detected: false,
      confidence: 'LOW',
      confidenceScore: 0,
      manualCropRequired: true,
      quad: { ...FULL_IMAGE_QUAD },
      hasPerspectiveTilt: false,
      skewAngleDeg: 0,
      reason: 'Image is too small for automatic edge detection. Please adjust corners manually.',
    };
  }

  const maxGrid = 220;
  const scale = Math.min(1, maxGrid / Math.max(srcW, srcH));
  const gw = Math.max(28, Math.round(srcW * scale));
  const gh = Math.max(28, Math.round(srcH * scale));

  const rgb = new Uint8Array(gw * gh * 3);
  for (let y = 0; y < gh; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y / gh) * srcH));
    for (let x = 0; x < gw; x++) {
      const sx = Math.min(srcW - 1, Math.floor((x / gw) * srcW));
      const si = (sy * srcW + sx) * 4;
      const gi = (y * gw + x) * 3;
      rgb[gi] = rgba[si];
      rgb[gi + 1] = rgba[si + 1];
      rgb[gi + 2] = rgba[si + 2];
    }
  }

  // Estimate outer border background RGB from median of border ring pixels
  const bR: number[] = [];
  const bG: number[] = [];
  const bB: number[] = [];
  const ring = Math.max(2, Math.round(Math.min(gw, gh) * 0.025));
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

  if (bgMad > 52) {
    return {
      detected: false,
      confidence: 'LOW',
      confidenceScore: Math.round(bgUniformity * 38),
      manualCropRequired: true,
      quad: {
        tl: { x: 0.03, y: 0.03 },
        tr: { x: 0.97, y: 0.03 },
        br: { x: 0.97, y: 0.97 },
        bl: { x: 0.03, y: 0.97 },
      },
      hasPerspectiveTilt: false,
      skewAngleDeg: 0,
      reason: 'Busy background detected around the document. Please drag the 4 corners manually to protect content.',
    };
  }

  // Build foreground mask (separate paper/document from desk/bedsheet/table)
  const threshold = Math.max(20, Math.min(60, bgMad * 2.5 + 18));
  const mask = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const gi = (y * gw + x) * 3;
      const r = rgb[gi];
      const g = rgb[gi + 1];
      const b = rgb[gi + 2];
      const d = Math.hypot(r - bgR, g - bgG, b - bgB);
      if (d > threshold) {
        mask[y * gw + x] = 1;
      }
    }
  }

  // 3x3 morphological dilate to unite dark text & white paper interior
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

  // Connected components BFS -> largest object is the document
  const labels = new Int32Array(gw * gh);
  let nextLabel = 1;
  let bestLabel = 0;
  let bestCount = 0;
  const qx = new Int32Array(gw * gh);
  const qy = new Int32Array(gw * gh);

  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const idx = y * gw + x;
      if (!dilated[idx] || labels[idx] !== 0) continue;
      let head = 0;
      let tail = 0;
      qx[tail] = x;
      qy[tail] = y;
      tail++;
      labels[idx] = nextLabel;

      while (head < tail) {
        const cx = qx[head];
        const cy = qy[head];
        head++;
        const nbrs = [
          [cx - 1, cy],
          [cx + 1, cy],
          [cx, cy - 1],
          [cx, cy + 1],
        ];
        for (let k = 0; k < 4; k++) {
          const nx = nbrs[k][0];
          const ny = nbrs[k][1];
          if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
          const nIdx = ny * gw + nx;
          if (dilated[nIdx] && labels[nIdx] === 0) {
            labels[nIdx] = nextLabel;
            qx[tail] = nx;
            qy[tail] = ny;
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

  if (bestLabel === 0 || bestCount < gw * gh * 0.1) {
    return {
      detected: false,
      confidence: 'LOW',
      confidenceScore: 20,
      manualCropRequired: true,
      quad: { ...FULL_IMAGE_QUAD },
      hasPerspectiveTilt: false,
      skewAngleDeg: 0,
      reason: 'Could not isolate a clear document outline. Please drag the 4 corners manually.',
    };
  }

  let minX = gw;
  let maxX = 0;
  let minY = gh;
  let maxY = 0;
  let tl = { x: gw, y: gh };
  let tr = { x: 0, y: gh };
  let br = { x: 0, y: 0 };
  let bl = { x: gw, y: 0 };
  let sumMin = Infinity;
  let sumMax = -Infinity;
  let diffMax = -Infinity;
  let diffMin = Infinity;

  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      if (labels[y * gw + x] !== bestLabel) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      const s = x + y;
      const d = x - y;
      if (s < sumMin) {
        sumMin = s;
        tl = { x, y };
      }
      if (s > sumMax) {
        sumMax = s;
        br = { x, y };
      }
      if (d > diffMax) {
        diffMax = d;
        tr = { x, y };
      }
      if (d < diffMin) {
        diffMin = d;
        bl = { x, y };
      }
    }
  }

  const pts = [tl, tr, br, bl];
  const quadArea = polygonArea(pts);
  const gridArea = gw * gh;
  const areaFrac = quadArea / gridArea;
  const boxW = Math.max(1, maxX - minX + 1);
  const boxH = Math.max(1, maxY - minY + 1);
  const boxFillRatio = bestCount / Math.max(1, boxW * boxH);
  const quadFillRatio = Math.min(1, bestCount / Math.max(1, quadArea));
  const convex = isConvexQuad(pts);

  const angles = [
    interiorAngleDeg(bl, tl, tr),
    interiorAngleDeg(tl, tr, br),
    interiorAngleDeg(tr, br, bl),
    interiorAngleDeg(br, bl, tl),
  ];
  const minAngle = Math.min(...angles);
  const maxAngle = Math.max(...angles);
  const angleScore = minAngle >= 58 && maxAngle <= 122 ? 1 : minAngle >= 45 && maxAngle <= 135 ? 0.55 : 0;

  // Document aspect check (supports tall receipts, A4 portrait/landscape, squares, ID cards)
  const avgW = ((Math.hypot(tr.x - tl.x, tr.y - tl.y) + Math.hypot(br.x - bl.x, br.y - bl.y)) * 0.5) / gw * srcW;
  const avgH = ((Math.hypot(bl.x - tl.x, bl.y - tl.y) + Math.hypot(br.x - tr.x, br.y - tr.y)) * 0.5) / gh * srcH;
  const docRatio = avgW / Math.max(1, avgH);
  const aspectScore = docRatio >= 0.42 && docRatio <= 2.35 ? 1 : 0.35;

  const areaScore = areaFrac >= 0.14 && areaFrac <= 0.96 ? 1 : areaFrac >= 0.10 ? 0.6 : 0.2;

  if (!convex || angleScore === 0) {
    return {
      detected: false,
      confidence: 'LOW',
      confidenceScore: 30,
      manualCropRequired: true,
      quad: { ...FULL_IMAGE_QUAD },
      hasPerspectiveTilt: false,
      skewAngleDeg: 0,
      reason: 'Document edges appear curved or irregular. Please adjust the 4 corners manually.',
    };
  }

  const score = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        bgUniformity * 22 +
          Math.min(1, quadFillRatio / 0.78) * 30 +
          angleScore * 20 +
          aspectScore * 16 +
          areaScore * 12,
      ),
    ),
  );

  // Small outward safety padding (~1.2%) so borders, QR codes, signatures & text never clip
  const cx = (tl.x + tr.x + br.x + bl.x) * 0.25;
  const cy = (tl.y + tr.y + br.y + bl.y) * 0.25;
  const expand = (p: { x: number; y: number }): NormalizedPoint => ({
    x: clamp01((p.x + (p.x - cx) * 0.024) / gw),
    y: clamp01((p.y + (p.y - cy) * 0.024) / gh),
  });

  const quad: PerspectiveQuad = {
    tl: expand(tl),
    tr: expand(tr),
    br: expand(br),
    bl: expand(bl),
  };

  const hasPerspectiveTilt = !isAxisAlignedQuad(quad, 0.022) && boxFillRatio < 0.97;
  const edgeTouchCount =
    (minX <= 1 ? 1 : 0) + (maxX >= gw - 2 ? 1 : 0) + (minY <= 1 ? 1 : 0) + (maxY >= gh - 2 ? 1 : 0);

  if (edgeTouchCount === 4 && areaFrac > 0.92) {
    const skew = detectFineSkewAngleDeg(rgba, srcW, srcH);
    return {
      detected: true,
      confidence: 'HIGH',
      confidenceScore: Math.max(score, 78),
      manualCropRequired: false,
      quad: { ...FULL_IMAGE_QUAD },
      hasPerspectiveTilt: false,
      skewAngleDeg: skew,
      reason: 'Document already fills the frame cleanly with minimal outer margin.',
    };
  }

  if (score < 58) {
    return {
      detected: false,
      confidence: 'LOW',
      confidenceScore: score,
      manualCropRequired: true,
      quad: { ...FULL_IMAGE_QUAD },
      hasPerspectiveTilt: false,
      skewAngleDeg: 0,
      reason: `Low edge confidence (${score}%). Please adjust 4 corners manually so nothing is cut off.`,
    };
  }

  const skew = hasPerspectiveTilt ? 0 : detectFineSkewAngleDeg(rgba, srcW, srcH);
  return {
    detected: true,
    confidence: score >= 78 ? 'HIGH' : 'MEDIUM',
    confidenceScore: score,
    manualCropRequired: false,
    quad,
    hasPerspectiveTilt,
    skewAngleDeg: skew,
    reason: hasPerspectiveTilt
      ? `All 4 tilted corners detected (${score}% confidence) — ready to straighten.`
      : `Document boundaries detected cleanly (${score}% confidence) with safety padding.`,
  };
}

export async function autoDetectDocumentOnImage(
  img: HTMLImageElement,
  rotation: RotationDegrees,
): Promise<ScannerDocDetection> {
  const rotW = rotation === 90 || rotation === 270 ? img.naturalHeight : img.naturalWidth;
  const rotH = rotation === 90 || rotation === 270 ? img.naturalWidth : img.naturalHeight;
  const maxDim = 900;
  const scale = Math.min(1, maxDim / Math.max(rotW, rotH));
  const w = Math.max(1, Math.round(rotW * scale));
  const h = Math.max(1, Math.round(rotH * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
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

  const rgba = ctx.getImageData(0, 0, w, h).data;
  c.width = 0;
  c.height = 0;

  return detectDocumentQuadFromRgba(rgba, w, h);
}

// ============================================================================
// 2. DOCUMENT SCAN FILTERS (Original, Magic, Black & White, Clear Text)
// All run purely on pixel arrays with adaptive illumination normalization
// so shadows from WhatsApp phone photos turn clean white without losing ink/QR!
// ============================================================================

function computeLocalMeanGray(gray: Uint8Array, w: number, h: number, radius: number): Float32Array {
  // Fast integral-image box blur for local adaptive illumination estimation
  const stride = w + 1;
  const sat = new Float64Array(stride * (h + 1));

  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const srcOff = y * w;
    const dstOff = (y + 1) * stride;
    const prevOff = y * stride;
    for (let x = 0; x < w; x++) {
      rowSum += gray[srcOff + x];
      sat[dstOff + x + 1] = sat[prevOff + x + 1] + rowSum;
    }
  }

  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    const topOff = y0 * stride;
    const botOff = (y1 + 1) * stride;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      const count = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum = sat[botOff + x1 + 1] - sat[topOff + x1 + 1] - sat[botOff + x0] + sat[topOff + x0];
      out[y * w + x] = sum / count;
    }
  }
  return out;
}

export function applyScanFilterToRgba(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  mode: ScanFilterMode,
): Uint8ClampedArray {
  if (mode === 'ORIGINAL') return rgba;

  const out = new Uint8ClampedArray(rgba.length);
  const gray = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
    gray[p] = Math.round(0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]);
  }

  const radius = Math.max(12, Math.min(44, Math.round(Math.min(w, h) * 0.045)));
  const localMean = computeLocalMeanGray(gray, w, h, radius);

  if (mode === 'BW') {
    // Crisp adaptive threshold B&W — laser-print sharp for text, tables, QR codes
    for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
      const g = gray[p];
      const m = localMean[p];
      const isDark = g < m * 0.87 && g < 215;
      const val = isDark ? (g < m * 0.65 ? 0 : Math.round(((g / Math.max(1, m)) - 0.65) * 320)) : 255;
      const clamped = Math.max(0, Math.min(255, val));
      out[i] = clamped;
      out[i + 1] = clamped;
      out[i + 2] = clamped;
      out[i + 3] = 255;
    }
    return out;
  }

  if (mode === 'CLEAR_TEXT') {
    // High-contrast grayscale paper whitening — removes gray/yellow cast while preserving faint seals & signatures
    for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
      const g = gray[p];
      const m = Math.max(85, localMean[p]);
      // Divide illumination out -> white paper becomes ~255, ink stays rich dark gray/black
      let norm = (g / m) * 248;
      // Gentle S-curve boost around text ink vs paper background
      if (norm > 218) norm = 255;
      else if (norm < 165) norm = norm * 0.78;
      else norm = 128 + ((norm - 165) / 53) * 127;
      const clamped = Math.max(0, Math.min(255, Math.round(norm)));
      out[i] = clamped;
      out[i + 1] = clamped;
      out[i + 2] = clamped;
      out[i + 3] = 255;
    }
    return out;
  }

  // MAGIC mode: color-preserving adaptive white-balance (keeps photos, stamps, holograms vivid while whitening paper)
  for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const m = Math.max(90, localMean[p]);
    const gain = Math.min(1.65, 246 / m);
    const nr = r * gain;
    const ng = g * gain;
    const nb = b * gain;
    // Soft contrast lift around midpoint
    const lift = (v: number) => {
      const c = (v - 128) * 1.16 + 134;
      return Math.max(0, Math.min(255, Math.round(c > 240 && Math.max(nr, ng, nb) - Math.min(nr, ng, nb) < 22 ? 255 : c)));
    };
    out[i] = lift(nr);
    out[i + 1] = lift(ng);
    out[i + 2] = lift(nb);
    out[i + 3] = 255;
  }
  return out;
}

export function renderScannedDocumentToCanvas(
  img: HTMLImageElement,
  edit: ScannerPageEditState,
  maxOutputDim = 1800,
): HTMLCanvasElement {
  const rotW = edit.rotation === 90 || edit.rotation === 270 ? img.naturalHeight : img.naturalWidth;
  const rotH = edit.rotation === 90 || edit.rotation === 270 ? img.naturalWidth : img.naturalHeight;

  const srcScale = Math.min(1, maxOutputDim / Math.max(rotW, rotH));
  const sw = Math.max(1, Math.round(rotW * srcScale));
  const sh = Math.max(1, Math.round(rotH * srcScale));

  const rotCanvas = document.createElement('canvas');
  rotCanvas.width = sw;
  rotCanvas.height = sh;
  const rCtx = rotCanvas.getContext('2d');
  if (!rCtx) throw new Error('CANVAS_CONTEXT_UNAVAILABLE');
  rCtx.fillStyle = '#FFFFFF';
  rCtx.fillRect(0, 0, sw, sh);
  rCtx.imageSmoothingEnabled = true;
  rCtx.imageSmoothingQuality = 'high';
  rCtx.save();
  rCtx.translate(sw / 2, sh / 2);
  rCtx.rotate((edit.rotation * Math.PI) / 180);
  if (edit.rotation === 90 || edit.rotation === 270) {
    rCtx.drawImage(img, -sh / 2, -sw / 2, sh, sw);
  } else {
    rCtx.drawImage(img, -sw / 2, -sh / 2, sw, sh);
  }
  rCtx.restore();

  // Determine warped output dimensions preserving real quad aspect ratio
  const q = edit.quad;
  const topLen = Math.hypot((q.tr.x - q.tl.x) * sw, (q.tr.y - q.tl.y) * sh);
  const botLen = Math.hypot((q.br.x - q.bl.x) * sw, (q.br.y - q.bl.y) * sh);
  const leftLen = Math.hypot((q.bl.x - q.tl.x) * sw, (q.bl.y - q.tl.y) * sh);
  const rightLen = Math.hypot((q.br.x - q.tr.x) * sw, (q.br.y - q.tr.y) * sh);
  const outW = Math.max(80, Math.min(maxOutputDim, Math.round(Math.max(topLen, botLen))));
  const outH = Math.max(80, Math.min(maxOutputDim, Math.round(Math.max(leftLen, rightLen))));

  let working = warpPerspectiveToCanvas(rotCanvas, sw, sh, q, outW, outH);
  rotCanvas.width = 0;
  rotCanvas.height = 0;

  // Apply scan filter + manual brightness/contrast/sharpness
  if (edit.filterMode !== 'ORIGINAL' || hasSignificantAdjustments(edit.adjustments)) {
    const wCtx = working.getContext('2d', { willReadFrequently: true });
    if (wCtx) {
      const imgData = wCtx.getImageData(0, 0, working.width, working.height);
      let pixels = applyScanFilterToRgba(imgData.data, working.width, working.height, edit.filterMode);
      if (hasSignificantAdjustments(edit.adjustments)) {
        pixels = applyCardAdjustmentsToRgba(pixels, working.width, working.height, edit.adjustments);
      }
      wCtx.putImageData(new ImageData(new Uint8ClampedArray(pixels), working.width, working.height), 0, 0);
    }
  }

  return working;
}

// ============================================================================
// 3. ONE-PAGE A4 LAYOUT PLANNER WITH LEGIBILITY WARNING GUARD
// Never silently shrinks text to unreadable sizes!
// ============================================================================

export function computeA4OnePageLayout(
  docs: Array<{ width: number; height: number; isIdCardSide?: 'NONE' | 'FRONT' | 'BACK' }>,
  options: {
    orientation: A4Orientation;
    marginMm: number;
    spacingMm: number;
    idCardFrontBackMode?: boolean;
  },
): A4LayoutPlan {
  const pageWidthMm = options.orientation === 'LANDSCAPE' ? A4_MM_PORTRAIT.height : A4_MM_PORTRAIT.width;
  const pageHeightMm = options.orientation === 'LANDSCAPE' ? A4_MM_PORTRAIT.width : A4_MM_PORTRAIT.height;
  const marginMm = Math.max(0, Math.min(25, options.marginMm));
  const spacingMm = Math.max(0, Math.min(20, options.spacingMm));

  const availW = Math.max(40, pageWidthMm - marginMm * 2);
  const availH = Math.max(40, pageHeightMm - marginMm * 2);
  const count = docs.length;

  if (count === 0) {
    return {
      pageWidthMm,
      pageHeightMm,
      orientation: options.orientation,
      marginMm,
      spacingMm,
      cols: 1,
      rows: 1,
      slots: [],
      legibilityWarning: false,
      warningMessage: null,
    };
  }

  // Special clean Front/Back arrangement for exactly 2 ID cards
  if (count === 2 && options.idCardFrontBackMode) {
    const slotW = options.orientation === 'LANDSCAPE' ? (availW - spacingMm) / 2 : availW;
    const slotH = options.orientation === 'LANDSCAPE' ? availH : (availH - spacingMm) / 2;

    const place = (docIdx: number, xMm: number, yMm: number, label: string): A4PlacementSlot => {
      const ar = docs[docIdx].width / Math.max(1, docs[docIdx].height);
      const fitScale = Math.min(slotW / Math.max(1, ar * 100), slotH / 100);
      const drawWMm = ar * 100 * fitScale;
      const drawHMm = 100 * fitScale;
      return {
        docIndex: docIdx,
        xMm,
        yMm,
        wMm: slotW,
        hMm: slotH,
        drawWMm,
        drawHMm,
        drawXMm: xMm + (slotW - drawWMm) / 2,
        drawYMm: yMm + (slotH - drawHMm) / 2,
        label,
      };
    };

    const slots =
      options.orientation === 'LANDSCAPE'
        ? [place(0, marginMm, marginMm, 'FRONT'), place(1, marginMm + slotW + spacingMm, marginMm, 'BACK')]
        : [place(0, marginMm, marginMm, 'FRONT'), place(1, marginMm, marginMm + slotH + spacingMm, 'BACK')];

    return {
      pageWidthMm,
      pageHeightMm,
      orientation: options.orientation,
      marginMm,
      spacingMm,
      cols: options.orientation === 'LANDSCAPE' ? 2 : 1,
      rows: options.orientation === 'LANDSCAPE' ? 1 : 2,
      slots,
      legibilityWarning: false,
      warningMessage: null,
    };
  }

  // Evaluate grid candidates to maximize total drawn document area while preserving aspect ratios
  let bestCols = 1;
  let bestRows = count;
  let bestArea = -1;
  let bestSlots: A4PlacementSlot[] = [];

  for (let cols = 1; cols <= Math.min(count, 4); cols++) {
    const rows = Math.ceil(count / cols);
    const cellW = (availW - spacingMm * (cols - 1)) / cols;
    const cellH = (availH - spacingMm * (rows - 1)) / rows;
    if (cellW <= 5 || cellH <= 5) continue;

    let totalArea = 0;
    const candidateSlots: A4PlacementSlot[] = [];
    for (let i = 0; i < count; i++) {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const xMm = marginMm + c * (cellW + spacingMm);
      const yMm = marginMm + r * (cellH + spacingMm);
      const ar = docs[i].width / Math.max(1, docs[i].height);
      let drawWMm = cellW;
      let drawHMm = cellW / ar;
      if (drawHMm > cellH) {
        drawHMm = cellH;
        drawWMm = cellH * ar;
      }
      totalArea += drawWMm * drawHMm;
      candidateSlots.push({
        docIndex: i,
        xMm,
        yMm,
        wMm: cellW,
        hMm: cellH,
        drawWMm,
        drawHMm,
        drawXMm: xMm + (cellW - drawWMm) / 2,
        drawYMm: yMm + (cellH - drawHMm) / 2,
      });
    }

    if (totalArea > bestArea) {
      bestArea = totalArea;
      bestCols = cols;
      bestRows = rows;
      bestSlots = candidateSlots;
    }
  }

  // Legibility guard — warn explicitly if documents get too small to read comfortably
  const minW = Math.min(...bestSlots.map((s) => s.drawWMm));
  const minH = Math.min(...bestSlots.map((s) => s.drawHMm));
  let legibilityWarning = false;
  let warningMessage: string | null = null;

  if (count > MAX_RECOMMENDED_ONE_PAGE_DOCS) {
    legibilityWarning = true;
    warningMessage = `${count} documents on a single A4 page will shrink text below comfortable print readability (smallest ~${Math.round(minW)}×${Math.round(minH)} mm). Switch to Multi-Page PDF to preserve crisp readable text.`;
  } else if (minW < MIN_LEGIBLE_WIDTH_MM || minH < MIN_LEGIBLE_HEIGHT_MM) {
    legibilityWarning = true;
    warningMessage = `Smallest image on this one-page layout is ${Math.round(minW)}×${Math.round(minH)} mm — fine text may be hard to read. Try Landscape orientation, smaller margins, or Multi-Page PDF.`;
  }

  return {
    pageWidthMm,
    pageHeightMm,
    orientation: options.orientation,
    marginMm,
    spacingMm,
    cols: bestCols,
    rows: bestRows,
    slots: bestSlots,
    legibilityWarning,
    warningMessage,
  };
}

// ============================================================================
// 4. PRINT-READY A4 PDF & 300 DPI JPG EXPORTS + PURE-TS ZIP PACKAGER
// ============================================================================

const MM_TO_PT = 72 / 25.4;

function canvasToJpegBytesWith300Dpi(canvas: HTMLCanvasElement, quality = 0.96): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          reject(new Error('CANVAS_EXPORT_FAILED'));
          return;
        }
        const raw = new Uint8Array(await blob.arrayBuffer());
        resolve(injectJpegDpiMetadata(raw, 300));
      },
      'image/jpeg',
      Math.max(0.92, Math.min(1.0, quality)),
    );
  });
}

export async function exportScannedJpgBytes300Dpi(canvas: HTMLCanvasElement, quality = 0.96): Promise<Uint8Array> {
  return canvasToJpegBytesWith300Dpi(canvas, quality);
}

export async function generateOnePageA4PdfBytes(
  pages: PreparedScanImage[],
  layout: A4LayoutPlan,
): Promise<{ pdfBytes: Uint8Array; pageCount: number }> {
  const pdf = await PDFDocument.create();
  const pageW = layout.pageWidthMm * MM_TO_PT;
  const pageH = layout.pageHeightMm * MM_TO_PT;
  const pdfPage = pdf.addPage([pageW, pageH]);

  for (const slot of layout.slots) {
    const item = pages[slot.docIndex];
    if (!item) continue;
    const jpgBytes = await canvasToJpegBytesWith300Dpi(item.canvas, 0.96);
    const embedded = await pdf.embedJpg(jpgBytes);
    // PDF Y origin is bottom-left
    const xPt = slot.drawXMm * MM_TO_PT;
    const wPt = slot.drawWMm * MM_TO_PT;
    const hPt = slot.drawHMm * MM_TO_PT;
    const yPt = pageH - (slot.drawYMm + slot.drawHMm) * MM_TO_PT;
    pdfPage.drawImage(embedded, { x: xPt, y: yPt, width: wPt, height: hPt });
  }

  return { pdfBytes: await pdf.save(), pageCount: 1 };
}

export async function generateMultiPageA4PdfBytes(
  pages: PreparedScanImage[],
  options: {
    orientation: A4Orientation;
    marginMm: number;
    spacingMm: number;
    pairIdCards?: boolean;
  },
): Promise<{ pdfBytes: Uint8Array; pageCount: number }> {
  const pdf = await PDFDocument.create();
  const pageWmm = options.orientation === 'LANDSCAPE' ? A4_MM_PORTRAIT.height : A4_MM_PORTRAIT.width;
  const pageHmm = options.orientation === 'LANDSCAPE' ? A4_MM_PORTRAIT.width : A4_MM_PORTRAIT.height;
  const pageW = pageWmm * MM_TO_PT;
  const pageH = pageHmm * MM_TO_PT;
  const m = Math.max(0, Math.min(25, options.marginMm));
  const gap = Math.max(0, Math.min(20, options.spacingMm));

  let i = 0;
  while (i < pages.length) {
    const cur = pages[i];
    const next = pages[i + 1];

    // If explicitly tagged Front + Back pair, place both cleanly on one A4 sheet
    if (options.pairIdCards && next && cur.isIdCardSide === 'FRONT' && next.isIdCardSide === 'BACK') {
      const subLayout = computeA4OnePageLayout(
        [
          { width: cur.width, height: cur.height, isIdCardSide: 'FRONT' },
          { width: next.width, height: next.height, isIdCardSide: 'BACK' },
        ],
        { orientation: options.orientation, marginMm: m, spacingMm: gap, idCardFrontBackMode: true },
      );
      const pdfPage = pdf.addPage([pageW, pageH]);
      for (let k = 0; k < 2; k++) {
        const slot = subLayout.slots[k];
        const jpgBytes = await canvasToJpegBytesWith300Dpi(k === 0 ? cur.canvas : next.canvas, 0.96);
        const embedded = await pdf.embedJpg(jpgBytes);
        pdfPage.drawImage(embedded, {
          x: slot.drawXMm * MM_TO_PT,
          y: pageH - (slot.drawYMm + slot.drawHMm) * MM_TO_PT,
          width: slot.drawWMm * MM_TO_PT,
          height: slot.drawHMm * MM_TO_PT,
        });
      }
      i += 2;
      continue;
    }

    const pdfPage = pdf.addPage([pageW, pageH]);
    const availW = pageWmm - m * 2;
    const availH = pageHmm - m * 2;
    const ar = cur.width / Math.max(1, cur.height);
    let drawW = availW;
    let drawH = availW / ar;
    if (drawH > availH) {
      drawH = availH;
      drawW = availH * ar;
    }
    const drawX = m + (availW - drawW) / 2;
    const drawY = m + (availH - drawH) / 2;

    const jpgBytes = await canvasToJpegBytesWith300Dpi(cur.canvas, 0.96);
    const embedded = await pdf.embedJpg(jpgBytes);
    pdfPage.drawImage(embedded, {
      x: drawX * MM_TO_PT,
      y: pageH - (drawY + drawH) * MM_TO_PT,
      width: drawW * MM_TO_PT,
      height: drawH * MM_TO_PT,
    });
    i += 1;
  }

  return { pdfBytes: await pdf.save(), pageCount: pdf.getPageCount() };
}

// Minimal pure-TypeScript uncompressed ZIP builder (zero dependencies) for Download All JPG
const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function createStoredZipBytes(entries: Array<{ filename: string; bytes: Uint8Array }>): Uint8Array {
  const enc = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const safeName = entry.filename.replace(/[/\\:*?"<>|]/g, '_');
    const nameBytes = enc.encode(safeName);
    const data = entry.bytes;
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true); // stored (no recompression of JPEG)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    localChunks.push(local, data);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    centralChunks.push(central);
    offset += local.length + data.length;
  }

  let centralSize = 0;
  for (const ch of centralChunks) centralSize += ch.length;

  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const total = offset + centralSize + end.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const ch of localChunks) {
    out.set(ch, pos);
    pos += ch.length;
  }
  for (const ch of centralChunks) {
    out.set(ch, pos);
    pos += ch.length;
  }
  out.set(end, pos);
  return out;
}

export { NEUTRAL_CARD_ADJUSTMENTS };

// ============================================================================
// 5. VECTOR-PRESERVING MIXED IMAGE + PDF A4 COMBINER
// Embeds original PDF pages directly via pdf-lib embedPage() so text, vectors,
// fonts, and sharpness stay lossless (never downgraded to low-quality images).
// ============================================================================

export type ScannerUploadKind = 'pdf' | 'jpeg' | 'png';

export const SCANNER_MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB per image
export const SCANNER_MAX_PDF_BYTES = 25 * 1024 * 1024; // 25 MB per PDF

export function validateScannerUploadMeta(params: {
  filename: string;
  sizeBytes: number;
  detectedKind: ScannerUploadKind;
}): { ok: true } | { ok: false; reason: string } {
  if (params.sizeBytes <= 0) {
    return { ok: false, reason: 'File is empty' };
  }
  if (params.detectedKind === 'pdf') {
    if (params.sizeBytes > SCANNER_MAX_PDF_BYTES) {
      return { ok: false, reason: 'PDF exceeds 25 MB limit' };
    }
    return { ok: true };
  }
  if (params.detectedKind === 'jpeg' || params.detectedKind === 'png') {
    if (params.sizeBytes > SCANNER_MAX_IMAGE_BYTES) {
      return { ok: false, reason: 'Image exceeds 15 MB limit' };
    }
    return { ok: true };
  }
  return { ok: false, reason: 'Only JPG, JPEG, PNG, and PDF files are supported' };
}

export interface RotatedDrawBox {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Counter-clockwise degrees expected by pdf-lib's degrees() */
  pdfRotateDeg: number;
}

/**
 * Compute exact pdf-lib drawEmbeddedPage/drawImage placement so a page rotated
 * clockwise by 0, 90, 180, or 270 degrees fits centered inside [boxX, boxY, boxW, boxH]
 * (PDF bottom-left origin) with zero clipping or off-page drift.
 */
export function computeRotatedPageDrawBox(
  srcWidthPt: number,
  srcHeightPt: number,
  rotationCw: RotationDegrees,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
): RotatedDrawBox {
  const safeW = Math.max(1, srcWidthPt);
  const safeH = Math.max(1, srcHeightPt);
  const rot = ((((rotationCw % 360) + 360) % 360) as RotationDegrees);
  const swapped = rot === 90 || rot === 270;
  const effW = swapped ? safeH : safeW;
  const effH = swapped ? safeW : safeH;

  const scale = Math.min(boxW / effW, boxH / effH);
  const drawW = safeW * scale;
  const drawH = safeH * scale;
  const renderedW = effW * scale;
  const renderedH = effH * scale;

  const minX = boxX + (boxW - renderedW) / 2;
  const minY = boxY + (boxH - renderedH) / 2;

  // pdf-lib rotates counter-clockwise around anchor (x, y).
  // For CW rotation R:
  //   0°   -> CCW 0°:   anchor at (minX, minY)
  //   90°  -> CCW 270°: (u,v) -> (v, -u), so anchor at (minX, minY + renderedH)
  //   180° -> CCW 180°: (u,v) -> (-u,-v), so anchor at (minX + renderedW, minY + renderedH)
  //   270° -> CCW 90°:  (u,v) -> (-v, u), so anchor at (minX + renderedW, minY)
  if (rot === 90) {
    return { x: minX, y: minY + renderedH, width: drawW, height: drawH, pdfRotateDeg: -90 };
  }
  if (rot === 180) {
    return { x: minX + renderedW, y: minY + renderedH, width: drawW, height: drawH, pdfRotateDeg: -180 };
  }
  if (rot === 270) {
    return { x: minX + renderedW, y: minY, width: drawW, height: drawH, pdfRotateDeg: 90 };
  }
  return { x: minX, y: minY, width: drawW, height: drawH, pdfRotateDeg: 0 };
}

export interface CombinedImageItem {
  kind: 'IMAGE';
  id: string;
  name: string;
  width: number;
  height: number;
  isIdCardSide?: 'NONE' | 'FRONT' | 'BACK';
  /** Provide canvas in browser OR jpgBytes directly in Node/unit tests */
  canvas?: HTMLCanvasElement;
  jpgBytes?: Uint8Array;
}

export interface CombinedPdfPageItem {
  kind: 'PDF_PAGE';
  id: string;
  name: string;
  sourcePdfId: string;
  sourcePdfBytes: Uint8Array;
  /** 0-based page index inside the source PDF */
  sourcePageIndex: number;
  /** Natural rendered width/height in points (after any source PDF rotation metadata) */
  width: number;
  height: number;
  /** Additional user clockwise rotation applied in scanner studio */
  rotation: RotationDegrees;
  isIdCardSide?: 'NONE';
}

export type CombinedA4Item = CombinedImageItem | CombinedPdfPageItem;

export interface CombinedPdfResult {
  pdfBytes: Uint8Array;
  pageCount: number;
  vectorPdfPagesEmbedded: number;
  imagesEmbedded: number;
}

async function resolveImageJpgBytes(item: CombinedImageItem): Promise<Uint8Array> {
  if (item.jpgBytes) return item.jpgBytes;
  if (!item.canvas) {
    throw new Error(`MISSING_IMAGE_DATA:${item.name}`);
  }
  return canvasToJpegBytesWith300Dpi(item.canvas, 0.96);
}

/**
 * Combines scanned images and original PDF pages into a strict A4 PDF
 * (210×297 mm Portrait or 297×210 mm Landscape) while keeping all PDF pages
 * in lossless vector quality via pdf-lib embedPage().
 */
export async function generateCombinedA4PdfBytes(
  items: CombinedA4Item[],
  options: {
    layoutMode: ScannerLayoutMode;
    orientation: A4Orientation;
    marginMm: number;
    spacingMm: number;
    pairIdCards?: boolean;
  },
): Promise<CombinedPdfResult> {
  const outPdf = await PDFDocument.create();
  const pageWmm = options.orientation === 'LANDSCAPE' ? A4_MM_PORTRAIT.height : A4_MM_PORTRAIT.width;
  const pageHmm = options.orientation === 'LANDSCAPE' ? A4_MM_PORTRAIT.width : A4_MM_PORTRAIT.height;
  const pageW = pageWmm * MM_TO_PT;
  const pageH = pageHmm * MM_TO_PT;
  const m = Math.max(0, Math.min(25, options.marginMm));
  const gap = Math.max(0, Math.min(20, options.spacingMm));

  // Cache parsed source PDFs so multi-page uploads parse once per file
  const sourceDocCache = new Map<string, PDFDocument>();
  const getSourcePdf = async (sourcePdfId: string, bytes: Uint8Array) => {
    let cached = sourceDocCache.get(sourcePdfId);
    if (!cached) {
      cached = await PDFDocument.load(bytes, { ignoreEncryption: false });
      sourceDocCache.set(sourcePdfId, cached);
    }
    return cached;
  };

  let vectorPdfPagesEmbedded = 0;
  let imagesEmbedded = 0;

  const drawItemInMmBox = async (
    targetPage: ReturnType<PDFDocument['addPage']>,
    item: CombinedA4Item,
    boxXMm: number,
    boxYMmTop: number,
    boxWMm: number,
    boxHMm: number,
  ) => {
    const boxXPt = boxXMm * MM_TO_PT;
    const boxWPt = boxWMm * MM_TO_PT;
    const boxHPt = boxHMm * MM_TO_PT;
    const boxYPtBottom = pageH - (boxYMmTop + boxHMm) * MM_TO_PT;

    if (item.kind === 'PDF_PAGE') {
      const srcDoc = await getSourcePdf(item.sourcePdfId, item.sourcePdfBytes);
      const srcPage = srcDoc.getPage(item.sourcePageIndex);
      const embedded = await outPdf.embedPage(srcPage);
      const box = computeRotatedPageDrawBox(
        embedded.width,
        embedded.height,
        item.rotation,
        boxXPt,
        boxYPtBottom,
        boxWPt,
        boxHPt,
      );
      targetPage.drawPage(embedded, {
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        rotate: box.pdfRotateDeg !== 0 ? degrees(box.pdfRotateDeg) : undefined,
      });
      vectorPdfPagesEmbedded += 1;
    } else {
      const jpgBytes = await resolveImageJpgBytes(item);
      const embedded = await outPdf.embedJpg(jpgBytes);
      const ar = item.width / Math.max(1, item.height);
      let drawWMm = boxWMm;
      let drawHMm = boxWMm / ar;
      if (drawHMm > boxHMm) {
        drawHMm = boxHMm;
        drawWMm = boxHMm * ar;
      }
      const xPt = (boxXMm + (boxWMm - drawWMm) / 2) * MM_TO_PT;
      const wPt = drawWMm * MM_TO_PT;
      const hPt = drawHMm * MM_TO_PT;
      const yPt = pageH - (boxYMmTop + (boxHMm - drawHMm) / 2 + drawHMm) * MM_TO_PT;
      targetPage.drawImage(embedded, { x: xPt, y: yPt, width: wPt, height: hPt });
      imagesEmbedded += 1;
    }
  };

  if (items.length === 0) {
    return { pdfBytes: await outPdf.save(), pageCount: 0, vectorPdfPagesEmbedded: 0, imagesEmbedded: 0 };
  }

  if (options.layoutMode === 'ONE_PAGE') {
    const dims = items.map((it) => {
      if (it.kind === 'PDF_PAGE') {
        const swapped = it.rotation === 90 || it.rotation === 270;
        return {
          width: swapped ? it.height : it.width,
          height: swapped ? it.width : it.height,
          isIdCardSide: 'NONE' as const,
        };
      }
      return { width: it.width, height: it.height, isIdCardSide: it.isIdCardSide };
    });

    const allImages = items.every((it) => it.kind === 'IMAGE');
    const layout = computeA4OnePageLayout(dims, {
      orientation: options.orientation,
      marginMm: m,
      spacingMm: gap,
      idCardFrontBackMode: allImages && Boolean(options.pairIdCards) && items.length === 2,
    });

    const targetPage = outPdf.addPage([pageW, pageH]);
    for (const slot of layout.slots) {
      const item = items[slot.docIndex];
      if (!item) continue;
      await drawItemInMmBox(targetPage, item, slot.drawXMm, slot.drawYMm, slot.drawWMm, slot.drawHMm);
    }

    return {
      pdfBytes: await outPdf.save(),
      pageCount: outPdf.getPageCount(),
      vectorPdfPagesEmbedded,
      imagesEmbedded,
    };
  }

  // MULTI_PAGE mode: preserve order & pair explicitly tagged ID Front+Back images on one A4 page
  let i = 0;
  while (i < items.length) {
    const cur = items[i];
    const next = items[i + 1];

    if (
      options.pairIdCards &&
      cur.kind === 'IMAGE' &&
      next?.kind === 'IMAGE' &&
      cur.isIdCardSide === 'FRONT' &&
      next.isIdCardSide === 'BACK'
    ) {
      const subLayout = computeA4OnePageLayout(
        [
          { width: cur.width, height: cur.height, isIdCardSide: 'FRONT' },
          { width: next.width, height: next.height, isIdCardSide: 'BACK' },
        ],
        { orientation: options.orientation, marginMm: m, spacingMm: gap, idCardFrontBackMode: true },
      );
      const targetPage = outPdf.addPage([pageW, pageH]);
      for (let k = 0; k < 2; k++) {
        const slot = subLayout.slots[k];
        await drawItemInMmBox(
          targetPage,
          k === 0 ? cur : next,
          slot.drawXMm,
          slot.drawYMm,
          slot.drawWMm,
          slot.drawHMm,
        );
      }
      i += 2;
      continue;
    }

    const targetPage = outPdf.addPage([pageW, pageH]);
    await drawItemInMmBox(targetPage, cur, m, m, pageWmm - m * 2, pageHmm - m * 2);
    i += 1;
  }

  return {
    pdfBytes: await outPdf.save(),
    pageCount: outPdf.getPageCount(),
    vectorPdfPagesEmbedded,
    imagesEmbedded,
  };
}

