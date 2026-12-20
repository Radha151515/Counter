import { PDFDocument } from 'pdf-lib';
import type { LocalPdfDocument } from './aadhaarPvcEngine';
import {
  applyCardAdjustmentsToRgba,
  clamp01,
  computeAutoToneSuggestion,
  detectFineSkewAngleDeg,
  injectJpegDpiMetadata,
  NEUTRAL_CARD_ADJUSTMENTS,
  warpPerspectiveToCanvas,
  type CardAdjustmentSettings,
  type PerspectiveQuad,
} from './pvcImageProcessing';
import {
  CR80_DPI,
  CR80_MM,
  generateEpsonTrayCardPdfBytes,
  generateSingleCardPdfBytes,
  getCardDimensions,
  MM_TO_PT,
  type IdCardOrientation,
} from './idCardEngine';
import { createStoredZipBytes } from './whatsappScannerEngine';

export type FarmerCardSide = 'FRONT' | 'BACK';

export interface FarmerSourcePage {
  pageNumber: number; // 1-based
  width: number;
  height: number;
  previewDataUrl: string; // high-res rendered page preserved untouched
  imageDataForAnalysis: {
    width: number;
    height: number;
    data: Uint8ClampedArray;
  };
  textHints: Array<{ str: string; nx: number; ny: number }>;
}

export interface DetectedFarmerCardRegion {
  id: string;
  pageNumber: number;
  side: FarmerCardSide;
  confidence: number; // 0..100
  uncertain: boolean;
  manualCropRequired: boolean;
  method: 'CONNECTED_ISLAND' | 'WHITE_GUTTER_SPLIT' | 'WHOLE_IMAGE_SINGLE' | 'MANUAL_FALLBACK';
  skewDeg: number;
  quad: PerspectiveQuad;
  cropReason: string;
}

export interface FarmerCardSideEdit {
  pageNumber: number;
  quad: PerspectiveQuad;
  rotationDeg: number; // 0 | 90 | 180 | 270
  zoom: number; // 0.5..2.5
  adjustments: CardAdjustmentSettings;
  confidence: number;
  uncertain: boolean;
  cropReason: string;
}

export interface FarmerDetectionResult {
  front: FarmerCardSideEdit;
  back: FarmerCardSideEdit;
  candidates: DetectedFarmerCardRegion[];
  detectedLayout: 'ONE_PAGE_TWO_CARDS' | 'MULTI_PAGE_SEPARATE' | 'SINGLE_CARD_IMAGE' | 'UNCERTAIN_FALLBACK';
  summary: string;
}

export const DEFAULT_FULL_QUAD: PerspectiveQuad = {
  tl: { x: 0.03, y: 0.03 },
  tr: { x: 0.97, y: 0.03 },
  br: { x: 0.97, y: 0.97 },
  bl: { x: 0.03, y: 0.97 },
};

const CR80_RATIO_LANDSCAPE = CR80_MM.width / CR80_MM.height; // ~1.5926
const CR80_RATIO_PORTRAIT = CR80_MM.height / CR80_MM.width; // ~0.6279

function rectToQuad(x0: number, y0: number, x1: number, y1: number): PerspectiveQuad {
  const l = clamp01(x0);
  const t = clamp01(y0);
  const r = clamp01(x1);
  const b = clamp01(y1);
  return {
    tl: { x: l, y: t },
    tr: { x: r, y: t },
    br: { x: r, y: b },
    bl: { x: l, y: b },
  };
}

function estimatePageBackgroundRgb(
  data: Uint8ClampedArray,
  w: number,
  h: number,
): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  let c = 0;
  const stepX = Math.max(1, Math.floor(w / 40));
  const stepY = Math.max(1, Math.floor(h / 40));
  for (let x = 0; x < w; x += stepX) {
    for (const y of [0, 1, h - 2, h - 1]) {
      const idx = (Math.max(0, Math.min(h - 1, y)) * w + x) * 4;
      r += data[idx];
      g += data[idx + 1];
      b += data[idx + 2];
      c++;
    }
  }
  for (let y = 0; y < h; y += stepY) {
    for (const x of [0, 1, w - 2, w - 1]) {
      const idx = (y * w + Math.max(0, Math.min(w - 1, x))) * 4;
      r += data[idx];
      g += data[idx + 1];
      b += data[idx + 2];
      c++;
    }
  }
  return c > 0 ? [r / c, g / c, b / c] : [255, 255, 255];
}

/**
 * Pure pixel-level multi-card detector for Rajasthan Farmer Registry PDFs and scanned images.
 * Deliberately rejects full-page A4 frames so outer margins are never mistaken for an ID card.
 */
export function detectFarmerCardsInRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  pageNumber: number,
  textHints: Array<{ str: string; nx: number; ny: number }> = [],
  options?: { isSingleUploadedImage?: boolean },
): DetectedFarmerCardRegion[] {
  const [br, bg, bb] = estimatePageBackgroundRgb(rgba, width, height);

  // Build binary foreground mask (content deviating from page paper color)
  const total = width * height;
  const mask = new Uint8Array(total);
  let fgCount = 0;
  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    const dr = rgba[idx] - br;
    const dg = rgba[idx + 1] - bg;
    const db = rgba[idx + 2] - bb;
    const colorDist = Math.abs(dr) + Math.abs(dg) + Math.abs(db);
    if (colorDist > 42) {
      mask[i] = 1;
      fgCount++;
    }
  }

  // If image is nearly blank or completely noisy
  const fgRatio = fgCount / Math.max(1, total);
  if (fgRatio < 0.008) {
    return [
      {
        id: `p${pageNumber}-manual-0`,
        pageNumber,
        side: 'FRONT',
        confidence: 18,
        uncertain: true,
        manualCropRequired: true,
        method: 'MANUAL_FALLBACK',
        skewDeg: 0,
        quad: { ...DEFAULT_FULL_QUAD },
        cropReason: 'Very faint or blank page content — adjust corners manually.',
      },
    ];
  }

  // Morphological dilation to glue internal text, photo, header, QR, and card border into one island
  const dilateRadius = Math.max(2, Math.round(Math.min(width, height) * 0.014));
  const horiz = new Uint8Array(total);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    let run = 0;
    for (let x = 0; x < width + dilateRadius; x++) {
      if (x < width && mask[rowOff + x]) run = dilateRadius * 2 + 1;
      const ox = x - dilateRadius;
      if (ox >= 0 && ox < width && run > 0) horiz[rowOff + ox] = 1;
      if (run > 0) run--;
    }
  }
  const dilated = new Uint8Array(total);
  for (let x = 0; x < width; x++) {
    let run = 0;
    for (let y = 0; y < height + dilateRadius; y++) {
      if (y < height && horiz[y * width + x]) run = dilateRadius * 2 + 1;
      const oy = y - dilateRadius;
      if (oy >= 0 && oy < height && run > 0) dilated[oy * width + x] = 1;
      if (run > 0) run--;
    }
  }

  // BFS connected components on downsampled stride grid for speed
  const visited = new Uint8Array(total);
  const islands: Array<{
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    areaPx: number;
    fgPx: number;
  }> = [];

  const qx = new Int32Array(total);
  const qy = new Int32Array(total);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const start = y * width + x;
      if (!dilated[start] || visited[start]) continue;
      let head = 0;
      let tail = 0;
      qx[tail] = x;
      qy[tail] = y;
      tail++;
      visited[start] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let areaPx = 0;
      let fgPx = 0;

      while (head < tail) {
        const cx = qx[head];
        const cy = qy[head];
        head++;
        const ci = cy * width + cx;
        areaPx++;
        if (mask[ci]) fgPx++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        // 4-connected neighbors
        if (cx > 0 && dilated[ci - 1] && !visited[ci - 1]) {
          visited[ci - 1] = 1; qx[tail] = cx - 1; qy[tail] = cy; tail++;
        }
        if (cx + 1 < width && dilated[ci + 1] && !visited[ci + 1]) {
          visited[ci + 1] = 1; qx[tail] = cx + 1; qy[tail] = cy; tail++;
        }
        if (cy > 0 && dilated[ci - width] && !visited[ci - width]) {
          visited[ci - width] = 1; qx[tail] = cx; qy[tail] = cy - 1; tail++;
        }
        if (cy + 1 < height && dilated[ci + width] && !visited[ci + width]) {
          visited[ci + width] = 1; qx[tail] = cx; qy[tail] = cy + 1; tail++;
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const boxAreaFrac = (bw * bh) / Math.max(1, total);
      const fillRatio = fgPx / Math.max(1, bw * bh);
      // Filter plausible ID cards — NEVER accept tiny dust specks or full A4 background boxes
      if (boxAreaFrac >= 0.032 && boxAreaFrac <= 0.68 && fillRatio >= 0.035) {
        islands.push({ minX, maxX, minY, maxY, areaPx, fgPx });
      }
    }
  }

  // Score islands by how closely they match CR80 ID card aspect ratio and density
  const scoreBox = (minX: number, maxX: number, minY: number, maxY: number, fgPx: number) => {
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const aspect = bw / Math.max(1, bh);
    const landDiff = Math.abs(aspect - CR80_RATIO_LANDSCAPE) / CR80_RATIO_LANDSCAPE;
    const portDiff = Math.abs(aspect - CR80_RATIO_PORTRAIT) / CR80_RATIO_PORTRAIT;
    const bestAspectDiff = Math.min(landDiff, portDiff);
    const aspectScore = Math.max(0, 100 - bestAspectDiff * 135);
    const boxAreaFrac = (bw * bh) / Math.max(1, total);
    const sizeScore =
      boxAreaFrac >= 0.06 && boxAreaFrac <= 0.44
        ? 96
        : boxAreaFrac >= 0.035 && boxAreaFrac <= 0.58
          ? 74
          : 42;
    const density = fgPx / Math.max(1, bw * bh);
    const densityScore = density >= 0.09 && density <= 0.85 ? 92 : 55;
    return Math.round(aspectScore * 0.48 + sizeScore * 0.30 + densityScore * 0.22);
  };

  const padBox = (minX: number, minY: number, maxX: number, maxY: number) => {
    // Generous 1.4% padding keeps official card borders, corner strokes & QR quiet zones untouched
    const padX = Math.max(3, Math.round((maxX - minX) * 0.025));
    const padY = Math.max(3, Math.round((maxY - minY) * 0.03));
    return rectToQuad(
      (minX - padX) / width,
      (minY - padY) / height,
      (maxX + padX) / width,
      (maxY + padY) / height,
    );
  };

  const validCardIslands = islands
    .map((isl) => {
      const bw = isl.maxX - isl.minX + 1;
      const bh = isl.maxY - isl.minY + 1;
      const aspect = bw / Math.max(1, bh);
      const areaFrac = (bw * bh) / Math.max(1, total);
      const conf = scoreBox(isl.minX, isl.maxX, isl.minY, isl.maxY, isl.fgPx);
      return { ...isl, bw, bh, aspect, areaFrac, conf };
    })
    // Allow reasonable CR80 card tolerances (landscape ~1.1..2.25, portrait ~0.44..0.92)
    .filter((isl) => isl.aspect >= 0.44 && isl.aspect <= 2.30)
    .sort((a, b) => b.conf * Math.sqrt(b.areaFrac) - a.conf * Math.sqrt(a.areaFrac));

  // If TWO distinct non-overlapping card islands were found on the same page -> BEST CASE!
  if (validCardIslands.length >= 2) {
    const first = validCardIslands[0];
    const second = validCardIslands.find((cand) => {
      const ix0 = Math.max(first.minX, cand.minX);
      const iy0 = Math.max(first.minY, cand.minY);
      const ix1 = Math.min(first.maxX, cand.maxX);
      const iy1 = Math.min(first.maxY, cand.maxY);
      const inter = Math.max(0, ix1 - ix0) * Math.max(0, iy1 - iy0);
      const minArea = Math.min(first.bw * first.bh, cand.bw * cand.bh);
      return inter / Math.max(1, minArea) < 0.15;
    });

    if (second) {
      const pair = [first, second].sort((a, b) =>
        Math.abs(a.minY - b.minY) > Math.min(a.bh, b.bh) * 0.45 ? a.minY - b.minY : a.minX - b.minX,
      );
      const regions = pair.map((isl, idx): DetectedFarmerCardRegion => {
        const quad = padBox(isl.minX, isl.minY, isl.maxX, isl.maxY);
        const side = classifyFarmerCardSide(rgba, width, height, quad, textHints);
        const skew = estimateRegionSkewDeg(rgba, width, height, quad);
        const uncertain = isl.conf < 58;
        return {
          id: `p${pageNumber}-isl-${idx}`,
          pageNumber,
          side,
          confidence: isl.conf,
          uncertain,
          manualCropRequired: uncertain,
          method: 'CONNECTED_ISLAND',
          skewDeg: skew,
          quad,
          cropReason: uncertain
            ? 'Card boundary detected with moderate confidence — please double-check corners.'
            : 'Detected individual card boundary independently with clean outer margins removed.',
        };
      });
      // Ensure the two cards on one page get opposite Front/Back assignments
      if (regions[0].side === regions[1].side) {
        const s0 = computeSideScore(rgba, width, height, regions[0].quad, textHints);
        const s1 = computeSideScore(rgba, width, height, regions[1].quad, textHints);
        if (s0 >= s1) {
          regions[0].side = 'FRONT';
          regions[1].side = 'BACK';
        } else {
          regions[0].side = 'BACK';
          regions[1].side = 'FRONT';
        }
      }
      return regions;
    }
  }

  // Strategy B: Check if ONE big region holds BOTH cards separated by a clean vertical or horizontal whitespace gutter
  const splitCandidate = tryWhiteGutterSplit(mask, width, height, rgba, pageNumber, textHints);
  if (splitCandidate.length === 2) {
    return splitCandidate;
  }

  // Strategy C: Single distinct card detected on this page (ideal for multi-page PDF: Page 1 = Front, Page 2 = Back)
  if (validCardIslands.length === 1) {
    const isl = validCardIslands[0];
    const quad = padBox(isl.minX, isl.minY, isl.maxX, isl.maxY);
    const side = classifyFarmerCardSide(rgba, width, height, quad, textHints);
    const skew = estimateRegionSkewDeg(rgba, width, height, quad);
    const uncertain = isl.conf < 55;
    return [
      {
        id: `p${pageNumber}-single-0`,
        pageNumber,
        side,
        confidence: isl.conf,
        uncertain,
        manualCropRequired: uncertain,
        method: 'CONNECTED_ISLAND',
        skewDeg: skew,
        quad,
        cropReason: uncertain
          ? 'Single card candidate found with low confidence — verify crop corners.'
          : 'Single ID card isolated cleanly with outer page whitespace removed.',
      },
    ];
  }

  // Strategy D: Uploaded file is already a cropped single card JPG/PNG
  const pageAspect = width / Math.max(1, height);
  if (
    options?.isSingleUploadedImage &&
    (Math.abs(pageAspect - CR80_RATIO_LANDSCAPE) < 0.35 || Math.abs(pageAspect - CR80_RATIO_PORTRAIT) < 0.25)
  ) {
    const tight = findTightForegroundBounds(mask, width, height, 0, 0, width - 1, height - 1);
    const quad = tight ? padBox(tight.minX, tight.minY, tight.maxX, tight.maxY) : { ...DEFAULT_FULL_QUAD };
    const side = classifyFarmerCardSide(rgba, width, height, quad, textHints);
    const skew = estimateRegionSkewDeg(rgba, width, height, quad);
    return [
      {
        id: `p${pageNumber}-fullcard-0`,
        pageNumber,
        side,
        confidence: 78,
        uncertain: false,
        manualCropRequired: false,
        method: 'WHOLE_IMAGE_SINGLE',
        skewDeg: skew,
        quad,
        cropReason: 'Image already matches CR80 card proportions; outer edges trimmed lightly.',
      },
    ];
  }

  // Uncertain fallback: never silently claim the entire A4 page is an ID card!
  return [
    {
      id: `p${pageNumber}-fallback-0`,
      pageNumber,
      side: 'FRONT',
      confidence: 28,
      uncertain: true,
      manualCropRequired: true,
      method: 'MANUAL_FALLBACK',
      skewDeg: 0,
      quad: { ...DEFAULT_FULL_QUAD },
      cropReason:
        'Could not confidently separate card borders from the page background — use manual 4-corner crop.',
    },
  ];
}

function findTightForegroundBounds(
  mask: Uint8Array,
  w: number,
  h: number,
  rx0: number,
  ry0: number,
  rx1: number,
  ry1: number,
): { minX: number; minY: number; maxX: number; maxY: number; fgPx: number } | null {
  let minX = rx1;
  let minY = ry1;
  let maxX = rx0;
  let maxY = ry0;
  let fgPx = 0;
  for (let y = ry0; y <= ry1; y++) {
    const off = y * w;
    for (let x = rx0; x <= rx1; x++) {
      if (mask[off + x]) {
        fgPx++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (fgPx < 40 || maxX <= minX + 10 || maxY <= minY + 10) return null;
  return { minX, minY, maxX, maxY, fgPx };
}

function tryWhiteGutterSplit(
  mask: Uint8Array,
  w: number,
  h: number,
  rgba: Uint8ClampedArray,
  pageNumber: number,
  textHints: Array<{ str: string; nx: number; ny: number }>,
): DetectedFarmerCardRegion[] {
  const tryAxis = (axis: 'HORIZONTAL' | 'VERTICAL'): DetectedFarmerCardRegion[] => {
    const len = axis === 'HORIZONTAL' ? h : w;
    const cross = axis === 'HORIZONTAL' ? w : h;
    const proj = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      let sum = 0;
      for (let j = 0; j < cross; j++) {
        const idx = axis === 'HORIZONTAL' ? i * w + j : j * w + i;
        if (mask[idx]) sum++;
      }
      proj[i] = sum / Math.max(1, cross);
    }

    // Look for a clean empty gutter inside middle 28%..72%
    const lo = Math.floor(len * 0.28);
    const hi = Math.floor(len * 0.72);
    let bestStart = -1;
    let bestLen = 0;
    let curStart = -1;
    for (let i = lo; i <= hi; i++) {
      if (proj[i] <= 0.015) {
        if (curStart === -1) curStart = i;
        if (i - curStart + 1 > bestLen) {
          bestLen = i - curStart + 1;
          bestStart = curStart;
        }
      } else {
        curStart = -1;
      }
    }

    if (bestLen < Math.max(6, Math.floor(len * 0.025))) return [];
    const mid = Math.floor(bestStart + bestLen / 2);
    const b1 =
      axis === 'HORIZONTAL'
        ? findTightForegroundBounds(mask, w, h, 0, 0, w - 1, mid - 1)
        : findTightForegroundBounds(mask, w, h, 0, 0, mid - 1, h - 1);
    const b2 =
      axis === 'HORIZONTAL'
        ? findTightForegroundBounds(mask, w, h, 0, mid + 1, w - 1, h - 1)
        : findTightForegroundBounds(mask, w, h, mid + 1, 0, w - 1, h - 1);

    if (!b1 || !b2) return [];

    const checkPlausible = (b: { minX: number; minY: number; maxX: number; maxY: number }) => {
      const bw = b.maxX - b.minX + 1;
      const bh = b.maxY - b.minY + 1;
      const aspect = bw / Math.max(1, bh);
      const areaFrac = (bw * bh) / (w * h);
      return aspect >= 0.48 && aspect <= 2.25 && areaFrac >= 0.045 && areaFrac <= 0.46;
    };

    if (!checkPlausible(b1) || !checkPlausible(b2)) return [];

    const pad = (b: { minX: number; minY: number; maxX: number; maxY: number }) => {
      const px = Math.max(3, Math.round((b.maxX - b.minX) * 0.024));
      const py = Math.max(3, Math.round((b.maxY - b.minY) * 0.028));
      return rectToQuad((b.minX - px) / w, (b.minY - py) / h, (b.maxX + px) / w, (b.maxY + py) / h);
    };

    const q1 = pad(b1);
    const q2 = pad(b2);
    const s1 = computeSideScore(rgba, w, h, q1, textHints);
    const s2 = computeSideScore(rgba, w, h, q2, textHints);
    const firstIsFront = s1 >= s2;

    return [
      {
        id: `p${pageNumber}-gutter-0`,
        pageNumber,
        side: firstIsFront ? 'FRONT' : 'BACK',
        confidence: 74,
        uncertain: false,
        manualCropRequired: false,
        method: 'WHITE_GUTTER_SPLIT',
        skewDeg: estimateRegionSkewDeg(rgba, w, h, q1),
        quad: q1,
        cropReason: `Two cards separated along ${axis === 'HORIZONTAL' ? 'horizontal' : 'vertical'} whitespace gutter.`,
      },
      {
        id: `p${pageNumber}-gutter-1`,
        pageNumber,
        side: firstIsFront ? 'BACK' : 'FRONT',
        confidence: 74,
        uncertain: false,
        manualCropRequired: false,
        method: 'WHITE_GUTTER_SPLIT',
        skewDeg: estimateRegionSkewDeg(rgba, w, h, q2),
        quad: q2,
        cropReason: `Two cards separated along ${axis === 'HORIZONTAL' ? 'horizontal' : 'vertical'} whitespace gutter.`,
      },
    ];
  };

  const vSplit = tryAxis('VERTICAL');
  if (vSplit.length === 2) return vSplit;
  return tryAxis('HORIZONTAL');
}

function estimateRegionSkewDeg(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  quad: PerspectiveQuad,
): number {
  try {
    const x0 = Math.max(0, Math.floor(Math.min(quad.tl.x, quad.bl.x) * w));
    const x1 = Math.min(w, Math.ceil(Math.max(quad.tr.x, quad.br.x) * w));
    const y0 = Math.max(0, Math.floor(Math.min(quad.tl.y, quad.tr.y) * h));
    const y1 = Math.min(h, Math.ceil(Math.max(quad.bl.y, quad.br.y) * h));
    const rw = x1 - x0;
    const rh = y1 - y0;
    if (rw < 40 || rh < 40) return 0;
    const sub = new Uint8ClampedArray(rw * rh * 4);
    for (let y = 0; y < rh; y++) {
      const srcOff = ((y0 + y) * w + x0) * 4;
      sub.set(rgba.subarray(srcOff, srcOff + rw * 4), y * rw * 4);
    }
    const deg = detectFineSkewAngleDeg(sub, rw, rh);
    return Number.isFinite(deg) ? Number(deg.toFixed(1)) : 0;
  } catch {
    return 0;
  }
}

const FRONT_KEYWORDS = [
  'farmer', 'kisan', 'किसान', 'dob', 'date of birth', 'birth', 'gender',
  'male', 'female', 'father', 's/o', 'd/o', 'w/o', 'valid', 'rajasthan',
  'agristack', 'identity', 'id card', 'नाम', 'पिता', 'जन्म', 'लिंग',
];
const BACK_KEYWORDS = [
  'address', 'पता', 'village', 'gram', 'tehsil', 'district', 'pincode', 'pin code',
  'land', 'khasra', 'khata', 'survey', 'helpline', 'terms', 'note', 'instruction',
  'सूचना', 'निर्देश', 'if found', 'return', 'qr', 'district:', 'dist',
];

function computeSideScore(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  quad: PerspectiveQuad,
  textHints: Array<{ str: string; nx: number; ny: number }>,
): number {
  const x0 = Math.min(quad.tl.x, quad.bl.x);
  const x1 = Math.max(quad.tr.x, quad.br.x);
  const y0 = Math.min(quad.tl.y, quad.tr.y);
  const y1 = Math.max(quad.bl.y, quad.br.y);

  let score = 0;

  // 1. Local text-layer hints (NEVER leaves browser, NEVER persisted)
  const localText = textHints
    .filter((t) => t.nx >= x0 && t.nx <= x1 && t.ny >= y0 && t.ny <= y1)
    .map((t) => t.str)
    .join(' ')
    .toLowerCase();

  if (localText.length > 0) {
    for (const kw of FRONT_KEYWORDS) if (localText.includes(kw)) score += 2.2;
    for (const kw of BACK_KEYWORDS) if (localText.includes(kw)) score -= 2.4;
  }

  // 2. Visual heuristic: Front cards tend to have slightly more chromatic header/photo warmth
  const px0 = Math.max(0, Math.floor(x0 * w));
  const px1 = Math.min(w, Math.ceil(x1 * w));
  const py0 = Math.max(0, Math.floor(y0 * h));
  const py1 = Math.min(h, Math.ceil(y1 * h));
  let satSum = 0;
  let samples = 0;
  for (let y = py0; y < py1; y += 3) {
    for (let x = px0; x < px1; x += 3) {
      const idx = (y * w + x) * 4;
      const mx = Math.max(rgba[idx], rgba[idx + 1], rgba[idx + 2]);
      const mn = Math.min(rgba[idx], rgba[idx + 1], rgba[idx + 2]);
      satSum += mx - mn;
      samples++;
    }
  }
  const avgSat = samples > 0 ? satSum / samples : 0;
  // Slightly warmer/richer color favors front card when no text hints exist
  score += (avgSat - 14) * 0.08;
  return score;
}

export function classifyFarmerCardSide(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  quad: PerspectiveQuad,
  textHints: Array<{ str: string; nx: number; ny: number }> = [],
): FarmerCardSide {
  return computeSideScore(rgba, w, h, quad, textHints) >= 0 ? 'FRONT' : 'BACK';
}

// ============================================================================
// LOAD ORIGINAL FARMER PDF / JPG / PNG LOCALLY (PRESERVES ORIGINAL FILE)
// ============================================================================
export async function loadFarmerSourcePages(
  file: File,
  password?: string,
): Promise<{ pages: FarmerSourcePage[]; sourceType: 'pdf' | 'jpeg' | 'png'; numPages: number }> {
  const { detectLocalFileType, openLocalPdfDocument } = await import('./aadhaarPvcEngine');
  const sourceType = await detectLocalFileType(file);
  if (sourceType !== 'pdf') {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read image file'));
      reader.readAsDataURL(file);
    });
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode image'));
      el.src = dataUrl;
    });
    const maxDim = 520;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const aw = Math.max(32, Math.round(img.naturalWidth * scale));
    const ah = Math.max(32, Math.round(img.naturalHeight * scale));
    const c = document.createElement('canvas');
    c.width = aw;
    c.height = ah;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, aw, ah);
    ctx.drawImage(img, 0, 0, aw, ah);
    const id = ctx.getImageData(0, 0, aw, ah);
    return {
      sourceType,
      numPages: 1,
      pages: [
        {
          pageNumber: 1,
          width: img.naturalWidth,
          height: img.naturalHeight,
          previewDataUrl: dataUrl,
          imageDataForAnalysis: { width: aw, height: ah, data: new Uint8ClampedArray(id.data) },
          textHints: [],
        },
      ],
    };
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  let pdfDoc: LocalPdfDocument | null = null;
  try {
    pdfDoc = await openLocalPdfDocument(bytes, password);
    const pagesToRender = Math.min(pdfDoc.numPages, 6); // cap safely to protect browser memory
    const pages: FarmerSourcePage[] = [];

    for (let pNum = 1; pNum <= pagesToRender; pNum++) {
      const page = await pdfDoc.doc.getPage(pNum);
      const baseVp = page.getViewport({ scale: 1 });
      // Render at high resolution (~2200px long side) so extracted CR80 300 DPI cards stay crisp
      const targetLong = 2200;
      const renderScale = Math.min(3.2, Math.max(1.8, targetLong / Math.max(baseVp.width, baseVp.height)));
      const vp = page.getViewport({ scale: renderScale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
      const previewDataUrl = canvas.toDataURL('image/jpeg', 0.96);

      // Analysis canvas
      const maxDim = 520;
      const aScale = Math.min(1, maxDim / Math.max(canvas.width, canvas.height));
      const aw = Math.max(32, Math.round(canvas.width * aScale));
      const ah = Math.max(32, Math.round(canvas.height * aScale));
      const aCanvas = document.createElement('canvas');
      aCanvas.width = aw;
      aCanvas.height = ah;
      const actx = aCanvas.getContext('2d')!;
      actx.fillStyle = '#FFFFFF';
      actx.fillRect(0, 0, aw, ah);
      actx.drawImage(canvas, 0, 0, aw, ah);
      const imgData = actx.getImageData(0, 0, aw, ah);

      // Extract local PDF text hints strictly for Front vs Back detection (never uploaded or logged)
      const textHints: Array<{ str: string; nx: number; ny: number }> = [];
      try {
        const tc = await page.getTextContent();
        for (const item of tc.items) {
          if ('str' in item && item.str && 'transform' in item && Array.isArray(item.transform)) {
            const tx = Number(item.transform[4] || 0);
            const ty = Number(item.transform[5] || 0);
            const nx = clamp01(tx / Math.max(1, baseVp.width));
            const ny = clamp01(1 - ty / Math.max(1, baseVp.height));
            textHints.push({ str: item.str, nx, ny });
          }
        }
      } catch {
        // Scanned PDFs have no text layer — visual heuristics handle them gracefully
      }

      pages.push({
        pageNumber: pNum,
        width: canvas.width,
        height: canvas.height,
        previewDataUrl,
        imageDataForAnalysis: { width: aw, height: ah, data: new Uint8ClampedArray(imgData.data) },
        textHints,
      });

      canvas.width = 0;
      canvas.height = 0;
      aCanvas.width = 0;
      aCanvas.height = 0;
    }

    return { sourceType: 'pdf', numPages: pdfDoc.numPages, pages };
  } finally {
    if (pdfDoc) await pdfDoc.destroy();
  }
}

export function autoDetectFarmerFrontAndBack(
  pages: FarmerSourcePage[],
  sourceType: 'pdf' | 'jpeg' | 'png',
): FarmerDetectionResult {
  const allCandidates: DetectedFarmerCardRegion[] = [];
  for (const page of pages) {
    const found = detectFarmerCardsInRgba(
      page.imageDataForAnalysis.data,
      page.imageDataForAnalysis.width,
      page.imageDataForAnalysis.height,
      page.pageNumber,
      page.textHints,
      { isSingleUploadedImage: sourceType !== 'pdf' },
    );
    allCandidates.push(...found);
  }

  const makeEdit = (r: DetectedFarmerCardRegion, fallbackPage: number): FarmerCardSideEdit => ({
    pageNumber: r.pageNumber || fallbackPage,
    quad: {
      tl: { ...r.quad.tl },
      tr: { ...r.quad.tr },
      br: { ...r.quad.br },
      bl: { ...r.quad.bl },
    },
    rotationDeg: 0,
    zoom: 1,
    adjustments: { ...NEUTRAL_CARD_ADJUSTMENTS },
    confidence: r.confidence,
    uncertain: r.uncertain,
    cropReason: r.cropReason,
  });

  // Case 1: 2+ detected regions across single page
  const page1Regions = allCandidates.filter((c) => c.pageNumber === 1);
  if (page1Regions.length >= 2) {
    const frontCand = page1Regions.find((c) => c.side === 'FRONT') || page1Regions[0];
    const backCand = page1Regions.find((c) => c !== frontCand) || page1Regions[1];
    return {
      front: makeEdit(frontCand, 1),
      back: makeEdit(backCand, 1),
      candidates: allCandidates,
      detectedLayout: 'ONE_PAGE_TWO_CARDS',
      summary: 'Detected both Front and Back Farmer ID cards on Page 1.',
    };
  }

  // Case 2: Multi-page PDF with cards on separate pages
  if (pages.length >= 2 && allCandidates.length >= 2) {
    const frontCand = allCandidates.find((c) => c.side === 'FRONT') || allCandidates[0];
    const backCand = allCandidates.find((c) => c.pageNumber !== frontCand.pageNumber) || allCandidates[1];
    return {
      front: makeEdit(frontCand, 1),
      back: makeEdit(backCand, 2),
      candidates: allCandidates,
      detectedLayout: 'MULTI_PAGE_SEPARATE',
      summary: `Detected Front (Page ${frontCand.pageNumber}) and Back (Page ${backCand.pageNumber}) across pages.`,
    };
  }

  // Case 3: Single card detected (user can add/pick Back image or adjust page 2)
  const first = allCandidates[0];
  const uncertain = !first || first.uncertain;
  const fallbackFront: DetectedFarmerCardRegion = first || {
    id: 'fallback-f',
    pageNumber: 1,
    side: 'FRONT',
    confidence: 25,
    uncertain: true,
    manualCropRequired: true,
    method: 'MANUAL_FALLBACK',
    skewDeg: 0,
    quad: { ...DEFAULT_FULL_QUAD },
    cropReason: 'Manual 4-corner adjustment required.',
  };
  const backPage = pages.length >= 2 ? 2 : 1;
  const fallbackBack: DetectedFarmerCardRegion = {
    id: 'fallback-b',
    pageNumber: backPage,
    side: 'BACK',
    confidence: pages.length >= 2 ? 50 : 25,
    uncertain: true,
    manualCropRequired: true,
    method: 'MANUAL_FALLBACK',
    skewDeg: 0,
    quad: { ...DEFAULT_FULL_QUAD },
    cropReason:
      pages.length >= 2
        ? 'Adjust 4 corners for the Back card on Page 2.'
        : 'Only 1 card detected on this page — upload the Back side or adjust corners manually.',
  };

  return {
    front: makeEdit(fallbackFront, 1),
    back: makeEdit(fallbackBack, backPage),
    candidates: allCandidates,
    detectedLayout: sourceType !== 'pdf' ? 'SINGLE_CARD_IMAGE' : uncertain ? 'UNCERTAIN_FALLBACK' : 'MULTI_PAGE_SEPARATE',
    summary: uncertain
      ? 'Detection uncertain — please confirm the 4 corners manually before exporting.'
      : 'Front card isolated cleanly. Confirm or upload the Back side.',
  };
}

// ============================================================================
// COLOR-PRESERVING AUTO-ENHANCE & CR80 300 DPI OUTPUT RENDERING
// ============================================================================
export async function computeConservativeAutoEnhance(
  sourceDataUrl: string,
  quad: PerspectiveQuad,
): Promise<CardAdjustmentSettings> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Image load failed'));
    el.src = sourceDataUrl;
  });

  const tmp = warpPerspectiveToCanvas(img, img.naturalWidth, img.naturalHeight, quad, 400, 252);
  const ctx = tmp.getContext('2d')!;
  const data = ctx.getImageData(0, 0, tmp.width, tmp.height).data;
  const sug = computeAutoToneSuggestion(data, tmp.width, tmp.height);
  tmp.width = 0;
  tmp.height = 0;

  // Conservative clamps preserve official colors, photos, QR readability & card borders!
  return {
    brightness: Math.max(-18, Math.min(18, Math.round(sug.brightness))),
    contrast: Math.max(-14, Math.min(22, Math.round(sug.contrast))),
    sharpness: Math.max(0, Math.min(35, Math.round(sug.sharpness || 14))),
  };
}

export async function renderExtractedFarmerCardToCanvas(
  sourceDataUrl: string,
  edit: FarmerCardSideEdit,
  orientation: IdCardOrientation,
  targetCanvas: HTMLCanvasElement,
): Promise<void> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Image load failed'));
    el.src = sourceDataUrl;
  });

  const dims = getCardDimensions(orientation);
  if (targetCanvas.width !== dims.widthPx || targetCanvas.height !== dims.heightPx) {
    targetCanvas.width = dims.widthPx;
    targetCanvas.height = dims.heightPx;
  }

  // 1. Perspective warp the quad into a native-aspect intermediate canvas
  const qW = Math.max(
    Math.hypot((edit.quad.tr.x - edit.quad.tl.x) * img.naturalWidth, (edit.quad.tr.y - edit.quad.tl.y) * img.naturalHeight),
    Math.hypot((edit.quad.br.x - edit.quad.bl.x) * img.naturalWidth, (edit.quad.br.y - edit.quad.bl.y) * img.naturalHeight),
  );
  const qH = Math.max(
    Math.hypot((edit.quad.bl.x - edit.quad.tl.x) * img.naturalWidth, (edit.quad.bl.y - edit.quad.tl.y) * img.naturalHeight),
    Math.hypot((edit.quad.br.x - edit.quad.tr.x) * img.naturalWidth, (edit.quad.br.y - edit.quad.tr.y) * img.naturalHeight),
  );

  const safeRatio = Math.max(0.4, Math.min(2.6, qW / Math.max(1, qH)));
  const warpW = safeRatio >= 1 ? 1040 : Math.round(1040 * safeRatio);
  const warpH = safeRatio >= 1 ? Math.round(1040 / safeRatio) : 1040;

  const warped = warpPerspectiveToCanvas(
    img,
    img.naturalWidth,
    img.naturalHeight,
    edit.quad,
    Math.max(64, warpW),
    Math.max(64, warpH),
  );

  // 2. Apply color-preserving brightness / contrast / sharpness adjustments
  const adj = edit.adjustments;
  if (adj.brightness !== 0 || adj.contrast !== 0 || adj.sharpness > 0) {
    const wctx = warped.getContext('2d')!;
    const id = wctx.getImageData(0, 0, warped.width, warped.height);
    const out = applyCardAdjustmentsToRgba(id.data, warped.width, warped.height, adj);
    wctx.putImageData(new ImageData(new Uint8ClampedArray(out), warped.width, warped.height), 0, 0);
  }

  // 3. Draw rotated + aspect-preserving (contain — ZERO stretching or clipping!) onto CR80 300 DPI canvas
  const ctx = targetCanvas.getContext('2d')!;
  ctx.save();
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, dims.widthPx, dims.heightPx);

  const rot = ((edit.rotationDeg % 360) + 360) % 360;
  const effW = rot === 90 || rot === 270 ? warped.height : warped.width;
  const effH = rot === 90 || rot === 270 ? warped.width : warped.height;
  // Contain fit preserves complete official borders, photos & QR codes with zero distortion
  const fitScale = Math.min(dims.widthPx / Math.max(1, effW), dims.heightPx / Math.max(1, effH));

  ctx.translate(dims.widthPx / 2, dims.heightPx / 2);
  if (rot !== 0) ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(
    warped,
    -warped.width * fitScale * 0.5,
    -warped.height * fitScale * 0.5,
    warped.width * fitScale,
    warped.height * fitScale,
  );
  ctx.restore();

  warped.width = 0;
  warped.height = 0;
}

export async function exportFarmerCardJpg300Dpi(
  sourceDataUrl: string,
  edit: FarmerCardSideEdit,
  orientation: IdCardOrientation,
  qualityPercent = 98,
): Promise<Uint8Array> {
  const c = document.createElement('canvas');
  await renderExtractedFarmerCardToCanvas(sourceDataUrl, edit, orientation, c);
  const q = Math.max(0.95, Math.min(1, qualityPercent / 100));
  const blob: Blob = await new Promise((resolve, reject) => {
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('JPG export failed'))), 'image/jpeg', q);
  });
  c.width = 0;
  c.height = 0;
  return injectJpegDpiMetadata(new Uint8Array(await blob.arrayBuffer()), CR80_DPI);
}

export async function generateFarmerBothJpgZip(
  frontJpg: Uint8Array,
  backJpg: Uint8Array,
  prefix = 'farmer_id',
): Promise<Uint8Array> {
  return createStoredZipBytes([
    { filename: `${prefix}_FRONT_CR80_300DPI.jpg`, bytes: frontJpg },
    { filename: `${prefix}_BACK_CR80_300DPI.jpg`, bytes: backJpg },
  ]);
}

export async function generateFarmerA4SheetPdf(
  frontJpg: Uint8Array,
  backJpg: Uint8Array,
  orientation: IdCardOrientation,
): Promise<Uint8Array> {
  const dims = getCardDimensions(orientation);
  const a4W = 210 * MM_TO_PT;
  const a4H = 297 * MM_TO_PT;
  const pdf = await PDFDocument.create();
  pdf.setTitle('AVIRAJ Counter - Farmer ID Front & Back (A4 Sheet)');
  const page = pdf.addPage([a4W, a4H]);
  const fImg = await pdf.embedJpg(frontJpg);
  const bImg = await pdf.embedJpg(backJpg);

  const gap = 8 * MM_TO_PT;
  if (orientation === 'LANDSCAPE') {
    const totalW = dims.widthPt * 2 + gap;
    const x0 = (a4W - totalW) / 2;
    const y = a4H - 22 * MM_TO_PT - dims.heightPt;
    page.drawImage(fImg, { x: x0, y, width: dims.widthPt, height: dims.heightPt });
    page.drawImage(bImg, { x: x0 + dims.widthPt + gap, y, width: dims.widthPt, height: dims.heightPt });
  } else {
    const totalW = dims.widthPt * 2 + gap;
    const x0 = (a4W - totalW) / 2;
    const y = a4H - 22 * MM_TO_PT - dims.heightPt;
    page.drawImage(fImg, { x: x0, y, width: dims.widthPt, height: dims.heightPt });
    page.drawImage(bImg, { x: x0 + dims.widthPt + gap, y, width: dims.widthPt, height: dims.heightPt });
  }
  return pdf.save();
}

export { generateSingleCardPdfBytes, generateEpsonTrayCardPdfBytes };
