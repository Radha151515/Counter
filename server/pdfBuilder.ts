import { PDFDocument, PDFImage, degrees, rgb } from 'pdf-lib';
import type { AllowedMime } from './security.ts';

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN = 28;

// Pure-TypeScript JPEG EXIF orientation reader (tags 1, 3, 6, 8)
function getJpegExifOrientation(bytes: Uint8Array): number {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const segLen = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (marker === 0xe1 && offset + 10 < bytes.length) {
      if (
        bytes[offset + 4] === 0x45 &&
        bytes[offset + 5] === 0x78 &&
        bytes[offset + 6] === 0x69 &&
        bytes[offset + 7] === 0x66
      ) {
        const tiffStart = offset + 10;
        const littleEndian = bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49;
        const readU16 = (pos: number) =>
          littleEndian ? bytes[pos] | (bytes[pos + 1] << 8) : (bytes[pos] << 8) | bytes[pos + 1];
        const readU32 = (pos: number) =>
          littleEndian
            ? bytes[pos] | (bytes[pos + 1] << 8) | (bytes[pos + 2] << 16) | (bytes[pos + 3] << 24)
            : (bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3];

        const firstIfdOffset = readU32(tiffStart + 4);
        const dirStart = tiffStart + firstIfdOffset;
        if (dirStart + 2 < bytes.length) {
          const entries = readU16(dirStart);
          for (let i = 0; i < entries; i++) {
            const entryOffset = dirStart + 2 + i * 12;
            if (entryOffset + 12 <= bytes.length && readU16(entryOffset) === 0x0112) {
              return readU16(entryOffset + 8);
            }
          }
        }
      }
    }
    offset += 2 + segLen;
  }
  return 1;
}

function drawOrientedImageInBox(
  page: ReturnType<PDFDocument['addPage']>,
  img: PDFImage,
  orientation: number,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
) {
  const rotated90 = orientation === 6 || orientation === 8;
  const effW = rotated90 ? img.height : img.width;
  const effH = rotated90 ? img.width : img.height;
  const scale = Math.min(boxW / effW, boxH / effH);

  const drawW = img.width * scale;
  const drawH = img.height * scale;
  const finalW = rotated90 ? drawH : drawW;
  const finalH = rotated90 ? drawW : drawH;
  const cx = boxX + (boxW - finalW) / 2;
  const cy = boxY + (boxH - finalH) / 2;

  if (orientation === 6) {
    page.drawImage(img, { x: cx, y: cy + finalH, width: drawW, height: drawH, rotate: degrees(-90) });
  } else if (orientation === 8) {
    page.drawImage(img, { x: cx + finalW, y: cy, width: drawW, height: drawH, rotate: degrees(90) });
  } else if (orientation === 3) {
    page.drawImage(img, { x: cx + finalW, y: cy + finalH, width: drawW, height: drawH, rotate: degrees(180) });
  } else {
    page.drawImage(img, { x: cx, y: cy, width: drawW, height: drawH });
  }
}

export interface DocBuildItem {
  displayName: string;
  docCategory: 'GENERAL' | 'AADHAAR_PAIR' | 'PAN' | 'CERTIFICATE' | 'MARKSHEET';
  frontBytes?: Uint8Array;
  frontMime?: AllowedMime;
  backBytes?: Uint8Array;
  backMime?: AllowedMime;
  singleBytes?: Uint8Array;
  singleMime?: AllowedMime;
}

export interface BuiltPdfSummary {
  pdfBytes: Uint8Array;
  totalA4Sheets: number;
  itemCounts: Array<{ rawPageCount: number; actualA4Sheets: number }>;
}

export async function buildMasterA4PrintPdf(items: DocBuildItem[]): Promise<BuiltPdfSummary> {
  const masterPdf = await PDFDocument.create();
  const itemCounts: Array<{ rawPageCount: number; actualA4Sheets: number }> = [];

  for (const item of items) {
    if (item.docCategory === 'AADHAAR_PAIR') {
      if (!item.frontBytes || !item.backBytes || !item.frontMime || !item.backMime) {
        throw new Error('AADHAAR_PAIR_REQUIRES_FRONT_AND_BACK');
      }
      if (item.frontMime === 'application/pdf' || item.backMime === 'application/pdf') {
        throw new Error('AADHAAR_PAIR_IMAGES_MUST_BE_JPG_OR_PNG');
      }

      const frontImg =
        item.frontMime === 'image/png'
          ? await masterPdf.embedPng(item.frontBytes)
          : await masterPdf.embedJpg(item.frontBytes);
      const backImg =
        item.backMime === 'image/png'
          ? await masterPdf.embedPng(item.backBytes)
          : await masterPdf.embedJpg(item.backBytes);

      const frontOrient = item.frontMime === 'image/jpeg' ? getJpegExifOrientation(item.frontBytes) : 1;
      const backOrient = item.backMime === 'image/jpeg' ? getJpegExifOrientation(item.backBytes) : 1;

      const page = masterPdf.addPage([A4_WIDTH, A4_HEIGHT]);
      const slotW = A4_WIDTH - MARGIN * 2;
      const slotH = (A4_HEIGHT - MARGIN * 3) / 2;

      // Top half: Aadhaar Front (aspect ratio preserved, zero cropping)
      drawOrientedImageInBox(page, frontImg, frontOrient, MARGIN, A4_HEIGHT / 2 + MARGIN / 2, slotW, slotH);

      // Subtle cut/fold horizontal guide
      page.drawLine({
        start: { x: MARGIN, y: A4_HEIGHT / 2 },
        end: { x: A4_WIDTH - MARGIN, y: A4_HEIGHT / 2 },
        thickness: 0.6,
        color: rgb(0.78, 0.78, 0.78),
      });

      // Bottom half: Aadhaar Back (aspect ratio preserved, zero cropping)
      drawOrientedImageInBox(page, backImg, backOrient, MARGIN, MARGIN, slotW, slotH);

      itemCounts.push({ rawPageCount: 2, actualA4Sheets: 1 });
      continue;
    }

    if (!item.singleBytes || !item.singleMime) {
      throw new Error('MISSING_DOCUMENT_BYTES');
    }

    if (item.singleMime === 'application/pdf') {
      const srcPdf = await PDFDocument.load(item.singleBytes, { ignoreEncryption: false });
      const count = srcPdf.getPageCount();
      if (count < 1) throw new Error('EMPTY_PDF_NOT_ALLOWED');
      const srcPages = srcPdf.getPages();

      for (let pageIdx = 0; pageIdx < srcPages.length; pageIdx++) {
        try {
          const [ep] = await masterPdf.embedPages([srcPages[pageIdx]]);
          const page = masterPdf.addPage([A4_WIDTH, A4_HEIGHT]);
          const scale = Math.min((A4_WIDTH - 16) / ep.width, (A4_HEIGHT - 16) / ep.height);
          const w = ep.width * scale;
          const h = ep.height * scale;
          page.drawPage(ep, {
            x: (A4_WIDTH - w) / 2,
            y: (A4_HEIGHT - h) / 2,
            width: w,
            height: h,
          });
        } catch {
          // Fallback for blank or content-less PDF pages where embedPages cannot wrap a form XObject
          const [copied] = await masterPdf.copyPages(srcPdf, [pageIdx]);
          masterPdf.addPage(copied);
        }
      }
      itemCounts.push({ rawPageCount: count, actualA4Sheets: count });
    } else {
      const img =
        item.singleMime === 'image/png'
          ? await masterPdf.embedPng(item.singleBytes)
          : await masterPdf.embedJpg(item.singleBytes);
      const orient = item.singleMime === 'image/jpeg' ? getJpegExifOrientation(item.singleBytes) : 1;
      const page = masterPdf.addPage([A4_WIDTH, A4_HEIGHT]);
      drawOrientedImageInBox(page, img, orient, MARGIN, MARGIN, A4_WIDTH - MARGIN * 2, A4_HEIGHT - MARGIN * 2);
      itemCounts.push({ rawPageCount: 1, actualA4Sheets: 1 });
    }
  }

  const totalA4Sheets = masterPdf.getPageCount();
  if (totalA4Sheets < 1) throw new Error('NO_PRINTABLE_SHEETS_GENERATED');
  const pdfBytes = await masterPdf.save();
  return { pdfBytes, totalA4Sheets, itemCounts };
}
