import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  A4_PT_PORTRAIT,
  applyScanFilterToRgba,
  computeA4OnePageLayout,
  computeRotatedPageDrawBox,
  createStoredZipBytes,
  detectDocumentQuadFromRgba,
  generateCombinedA4PdfBytes,
  SCANNER_MAX_IMAGE_BYTES,
  SCANNER_MAX_PDF_BYTES,
  validateScannerUploadMeta,
  type CombinedA4Item,
} from '../src/lib/whatsappScannerEngine';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`PASS [${passed}] ${name}`);
}

// Minimal valid 1x1 JPEG bytes for pure-Node pdf-lib tests
function makeMinimalJpegBytes(): Uint8Array {
  return Uint8Array.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
    0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08,
    0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0a, 0x0c, 0x14, 0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12,
    0x13, 0x0f, 0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20, 0x24, 0x2e, 0x27, 0x20,
    0x22, 0x2c, 0x23, 0x1c, 0x1c, 0x28, 0x37, 0x29, 0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27,
    0x39, 0x3d, 0x38, 0x32, 0x3c, 0x2e, 0x33, 0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
    0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x1f, 0x00, 0x00, 0x01, 0x05, 0x01, 0x01,
    0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04,
    0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0xff, 0xc4, 0x00, 0xb5, 0x10, 0x00, 0x02, 0x01, 0x03,
    0x03, 0x02, 0x04, 0x03, 0x05, 0x05, 0x04, 0x04, 0x00, 0x00, 0x01, 0x7d, 0x01, 0x02, 0x03, 0x00,
    0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32,
    0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72,
    0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35,
    0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55,
    0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75,
    0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94,
    0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2,
    0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9,
    0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6,
    0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa, 0xff, 0xda,
    0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xfb, 0xd5, 0xff, 0xd9,
  ]);
}

async function makeVectorPdf(pages: Array<{ width: number; height: number; label: string }>): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const p of pages) {
    const page = doc.addPage([p.width, p.height]);
    page.drawRectangle({ x: 16, y: 16, width: p.width - 32, height: p.height - 32, borderColor: rgb(0.1, 0.25, 0.6), borderWidth: 2 });
    page.drawText(p.label, { x: 32, y: p.height - 60, size: 18, font, color: rgb(0, 0, 0) });
  }
  return doc.save();
}

function assertStrictA4(width: number, height: number, orientation: 'PORTRAIT' | 'LANDSCAPE') {
  const expectedW = orientation === 'LANDSCAPE' ? A4_PT_PORTRAIT.height : A4_PT_PORTRAIT.width;
  const expectedH = orientation === 'LANDSCAPE' ? A4_PT_PORTRAIT.width : A4_PT_PORTRAIT.height;
  assert.ok(Math.abs(width - expectedW) < 0.5, `Expected A4 width ${expectedW}, got ${width}`);
  assert.ok(Math.abs(height - expectedH) < 0.5, `Expected A4 height ${expectedH}, got ${height}`);
}

async function run() {
  const jpgBytes = makeMinimalJpegBytes();
  const singlePdf = await makeVectorPdf([{ width: 612, height: 792, label: 'SINGLE PDF VECTOR PAGE' }]);
  const multiPdfA = await makeVectorPdf([
    { width: 595, height: 842, label: 'DOC A PAGE 1' },
    { width: 842, height: 595, label: 'DOC A PAGE 2 LANDSCAPE' },
    { width: 595, height: 842, label: 'DOC A PAGE 3' },
  ]);
  const multiPdfB = await makeVectorPdf([
    { width: 500, height: 700, label: 'DOC B PAGE 1' },
    { width: 600, height: 600, label: 'DOC B PAGE 2' },
  ]);

  // 1. File validation (PDF <= 25 MB, JPG/PNG <= 15 MB, rejects empty/oversized/unsupported)
  await test('validateScannerUploadMeta enforces PDF/image limits and rejects empty/oversized files', () => {
    assert.deepEqual(validateScannerUploadMeta({ filename: 'doc.pdf', sizeBytes: 1024, detectedKind: 'pdf' }), { ok: true });
    assert.deepEqual(validateScannerUploadMeta({ filename: 'doc.pdf', sizeBytes: SCANNER_MAX_PDF_BYTES, detectedKind: 'pdf' }), { ok: true });
    assert.deepEqual(validateScannerUploadMeta({ filename: 'photo.jpg', sizeBytes: SCANNER_MAX_IMAGE_BYTES, detectedKind: 'jpeg' }), { ok: true });
    assert.deepEqual(validateScannerUploadMeta({ filename: 'scan.png', sizeBytes: 2048, detectedKind: 'png' }), { ok: true });

    const empty = validateScannerUploadMeta({ filename: 'empty.pdf', sizeBytes: 0, detectedKind: 'pdf' });
    assert.equal(empty.ok, false);

    const bigPdf = validateScannerUploadMeta({ filename: 'huge.pdf', sizeBytes: SCANNER_MAX_PDF_BYTES + 1, detectedKind: 'pdf' });
    assert.equal(bigPdf.ok, false);
    if (!bigPdf.ok) assert.match(bigPdf.reason, /25 MB/);

    const bigImg = validateScannerUploadMeta({ filename: 'huge.jpg', sizeBytes: SCANNER_MAX_IMAGE_BYTES + 1, detectedKind: 'jpeg' });
    assert.equal(bigImg.ok, false);
    if (!bigImg.ok) assert.match(bigImg.reason, /15 MB/);

    const badKind = validateScannerUploadMeta({
      filename: 'file.exe',
      sizeBytes: 128,
      detectedKind: 'unknown' as unknown as 'pdf',
    });
    assert.equal(badKind.ok, false);
  });

  // 2. Single PDF upload -> strict A4 MULTI_PAGE & ONE_PAGE with lossless vector embedding
  await test('Single PDF upload embeds losslessly into strict A4 in MULTI_PAGE and ONE_PAGE modes', async () => {
    const items: CombinedA4Item[] = [
      {
        kind: 'PDF_PAGE',
        id: 'p1',
        name: 'receipt.pdf (P1)',
        sourcePdfId: 'pdf-single',
        sourcePdfBytes: singlePdf,
        sourcePageIndex: 0,
        width: 612,
        height: 792,
        rotation: 0,
      },
    ];

    const multiRes = await generateCombinedA4PdfBytes(items, {
      layoutMode: 'MULTI_PAGE',
      orientation: 'PORTRAIT',
      marginMm: 8,
      spacingMm: 6,
    });
    assert.equal(multiRes.pageCount, 1);
    assert.equal(multiRes.vectorPdfPagesEmbedded, 1);
    assert.equal(multiRes.imagesEmbedded, 0);
    const loadedMulti = await PDFDocument.load(multiRes.pdfBytes);
    assertStrictA4(loadedMulti.getPage(0).getWidth(), loadedMulti.getPage(0).getHeight(), 'PORTRAIT');

    const oneRes = await generateCombinedA4PdfBytes(items, {
      layoutMode: 'ONE_PAGE',
      orientation: 'LANDSCAPE',
      marginMm: 6,
      spacingMm: 6,
    });
    assert.equal(oneRes.pageCount, 1);
    assert.equal(oneRes.vectorPdfPagesEmbedded, 1);
    assert.equal(oneRes.imagesEmbedded, 0);
    const loadedOne = await PDFDocument.load(oneRes.pdfBytes);
    assertStrictA4(loadedOne.getPage(0).getWidth(), loadedOne.getPage(0).getHeight(), 'LANDSCAPE');
  });

  // 3. Multiple PDF upload combined into one strict A4 PDF preserving page count and vector quality
  await test('Multiple PDFs combine into a single strict A4 PDF preserving order and vector pages', async () => {
    const items: CombinedA4Item[] = [
      { kind: 'PDF_PAGE', id: 'a1', name: 'a.pdf P1', sourcePdfId: 'A', sourcePdfBytes: multiPdfA, sourcePageIndex: 0, width: 595, height: 842, rotation: 0 },
      { kind: 'PDF_PAGE', id: 'b1', name: 'b.pdf P1', sourcePdfId: 'B', sourcePdfBytes: multiPdfB, sourcePageIndex: 0, width: 500, height: 700, rotation: 0 },
      { kind: 'PDF_PAGE', id: 'a2', name: 'a.pdf P2', sourcePdfId: 'A', sourcePdfBytes: multiPdfA, sourcePageIndex: 1, width: 842, height: 595, rotation: 0 },
    ];

    const res = await generateCombinedA4PdfBytes(items, {
      layoutMode: 'MULTI_PAGE',
      orientation: 'PORTRAIT',
      marginMm: 6,
      spacingMm: 6,
    });
    assert.equal(res.pageCount, 3);
    assert.equal(res.vectorPdfPagesEmbedded, 3);
    assert.equal(res.imagesEmbedded, 0);

    const loaded = await PDFDocument.load(res.pdfBytes);
    assert.equal(loaded.getPageCount(), 3);
    for (let i = 0; i < 3; i++) {
      assertStrictA4(loaded.getPage(i).getWidth(), loaded.getPage(i).getHeight(), 'PORTRAIT');
    }
  });

  // 4. Multiple image upload with ONE_PAGE, MULTI_PAGE, and ID Front/Back pairing
  await test('Multiple images work in ONE_PAGE, MULTI_PAGE, and ID Card Front+Back pairing', async () => {
    const imgs: CombinedA4Item[] = [
      { kind: 'IMAGE', id: 'i1', name: 'front.jpg', width: 1000, height: 630, isIdCardSide: 'FRONT', jpgBytes },
      { kind: 'IMAGE', id: 'i2', name: 'back.jpg', width: 1000, height: 630, isIdCardSide: 'BACK', jpgBytes },
      { kind: 'IMAGE', id: 'i3', name: 'bill.jpg', width: 900, height: 1200, isIdCardSide: 'NONE', jpgBytes },
    ];

    const multiPaired = await generateCombinedA4PdfBytes(imgs, {
      layoutMode: 'MULTI_PAGE',
      orientation: 'PORTRAIT',
      marginMm: 8,
      spacingMm: 6,
      pairIdCards: true,
    });
    assert.equal(multiPaired.pageCount, 2); // Front+Back paired on sheet 1, bill on sheet 2
    assert.equal(multiPaired.imagesEmbedded, 3);
    assert.equal(multiPaired.vectorPdfPagesEmbedded, 0);

    const onePage = await generateCombinedA4PdfBytes(imgs, {
      layoutMode: 'ONE_PAGE',
      orientation: 'PORTRAIT',
      marginMm: 6,
      spacingMm: 6,
      pairIdCards: true,
    });
    assert.equal(onePage.pageCount, 1);
    assert.equal(onePage.imagesEmbedded, 3);
    assert.equal(onePage.vectorPdfPagesEmbedded, 0);
    const loadedOne = await PDFDocument.load(onePage.pdfBytes);
    assertStrictA4(loadedOne.getPage(0).getWidth(), loadedOne.getPage(0).getHeight(), 'PORTRAIT');
  });

  // 5. Mixed PDF + image upload preserving order in both MULTI_PAGE and ONE_PAGE
  await test('Mixed PDF pages and images combine cleanly in MULTI_PAGE and ONE_PAGE modes', async () => {
    const mixed: CombinedA4Item[] = [
      { kind: 'IMAGE', id: 'm-img1', name: 'cover.jpg', width: 1000, height: 1400, isIdCardSide: 'NONE', jpgBytes },
      { kind: 'PDF_PAGE', id: 'm-pdf1', name: 'form.pdf P1', sourcePdfId: 'A', sourcePdfBytes: multiPdfA, sourcePageIndex: 0, width: 595, height: 842, rotation: 0 },
      { kind: 'IMAGE', id: 'm-img2', name: 'sig.jpg', width: 800, height: 400, isIdCardSide: 'NONE', jpgBytes },
      { kind: 'PDF_PAGE', id: 'm-pdf2', name: 'appendix.pdf P2', sourcePdfId: 'B', sourcePdfBytes: multiPdfB, sourcePageIndex: 1, width: 600, height: 600, rotation: 0 },
    ];

    const multi = await generateCombinedA4PdfBytes(mixed, {
      layoutMode: 'MULTI_PAGE',
      orientation: 'PORTRAIT',
      marginMm: 6,
      spacingMm: 6,
      pairIdCards: true,
    });
    assert.equal(multi.pageCount, 4);
    assert.equal(multi.vectorPdfPagesEmbedded, 2);
    assert.equal(multi.imagesEmbedded, 2);

    const single = await generateCombinedA4PdfBytes(mixed, {
      layoutMode: 'ONE_PAGE',
      orientation: 'LANDSCAPE',
      marginMm: 6,
      spacingMm: 6,
      pairIdCards: false,
    });
    assert.equal(single.pageCount, 1);
    assert.equal(single.vectorPdfPagesEmbedded, 2);
    assert.equal(single.imagesEmbedded, 2);
    const loadedSingle = await PDFDocument.load(single.pdfBytes);
    assertStrictA4(loadedSingle.getPage(0).getWidth(), loadedSingle.getPage(0).getHeight(), 'LANDSCAPE');
  });

  // 6. Multi-page PDF subset selection (e.g., pages 1 and 3 of 3) yields 2-page strict A4 PDF
  await test('Subset page selection from a multi-page PDF produces exact selected page count', async () => {
    const selectedSubset: CombinedA4Item[] = [
      { kind: 'PDF_PAGE', id: 'sub1', name: 'multi.pdf P1', sourcePdfId: 'A', sourcePdfBytes: multiPdfA, sourcePageIndex: 0, width: 595, height: 842, rotation: 0 },
      { kind: 'PDF_PAGE', id: 'sub3', name: 'multi.pdf P3', sourcePdfId: 'A', sourcePdfBytes: multiPdfA, sourcePageIndex: 2, width: 595, height: 842, rotation: 0 },
    ];

    const res = await generateCombinedA4PdfBytes(selectedSubset, {
      layoutMode: 'MULTI_PAGE',
      orientation: 'PORTRAIT',
      marginMm: 6,
      spacingMm: 6,
    });
    assert.equal(res.pageCount, 2);
    assert.equal(res.vectorPdfPagesEmbedded, 2);
    const loaded = await PDFDocument.load(res.pdfBytes);
    assert.equal(loaded.getPageCount(), 2);
    assertStrictA4(loaded.getPage(0).getWidth(), loaded.getPage(0).getHeight(), 'PORTRAIT');
    assertStrictA4(loaded.getPage(1).getWidth(), loaded.getPage(1).getHeight(), 'PORTRAIT');
  });

  // 7. Rotation math (0/90/180/270 CW) stays strictly inside target A4 box & embeds cleanly
  await test('computeRotatedPageDrawBox keeps rotated PDF pages strictly centered within bounds', async () => {
    const boxX = 20;
    const boxY = 30;
    const boxW = 555;
    const boxH = 781;

    const rotations = [0, 90, 180, 270] as const;
    for (const rot of rotations) {
      const b = computeRotatedPageDrawBox(600, 400, rot, boxX, boxY, boxW, boxH);
      const rad = (b.pdfRotateDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      // Verify all 4 transformed corners lie inside [boxX, boxX + boxW] x [boxY, boxY + boxH]
      const corners = [
        [0, 0],
        [b.width, 0],
        [b.width, b.height],
        [0, b.height],
      ].map(([u, v]) => ({
        x: b.x + u * cos - v * sin,
        y: b.y + u * sin + v * cos,
      }));
      const minX = Math.min(...corners.map((c) => c.x));
      const maxX = Math.max(...corners.map((c) => c.x));
      const minY = Math.min(...corners.map((c) => c.y));
      const maxY = Math.max(...corners.map((c) => c.y));
      assert.ok(minX >= boxX - 0.01 && maxX <= boxX + boxW + 0.01, `X out of bounds for rot=${rot}`);
      assert.ok(minY >= boxY - 0.01 && maxY <= boxY + boxH + 0.01, `Y out of bounds for rot=${rot}`);
      // Check centered
      assert.ok(Math.abs((minX + maxX) / 2 - (boxX + boxW / 2)) < 0.01, `X not centered for rot=${rot}`);
      assert.ok(Math.abs((minY + maxY) / 2 - (boxY + boxH / 2)) < 0.01, `Y not centered for rot=${rot}`);
    }

    const rotatedPdf = await generateCombinedA4PdfBytes(
      rotations.map((rot, idx) => ({
        kind: 'PDF_PAGE',
        id: `rot-${idx}`,
        name: `rot-${rot}.pdf`,
        sourcePdfId: 'B',
        sourcePdfBytes: multiPdfB,
        sourcePageIndex: idx % 2,
        width: idx % 2 === 0 ? 500 : 600,
        height: idx % 2 === 0 ? 700 : 600,
        rotation: rot,
      })),
      { layoutMode: 'MULTI_PAGE', orientation: 'PORTRAIT', marginMm: 8, spacingMm: 6 },
    );
    assert.equal(rotatedPdf.pageCount, 4);
    assert.equal(rotatedPdf.vectorPdfPagesEmbedded, 4);
  });

  // 8. Android/mobile file selection & exact required UI copy in WhatsAppDocumentScanner.tsx
  await test('WhatsAppDocumentScanner.tsx includes exact requested upload copy and mobile accept attribute', () => {
    const compPath = path.resolve(process.cwd(), 'src/components/WhatsAppDocumentScanner.tsx');
    const source = fs.readFileSync(compPath, 'utf8');
    const normalized = source.replace(/&amp;/g, '&');
    assert.ok(normalized.includes('Upload WhatsApp Images & PDF Documents'), 'Missing required heading');
    assert.ok(
      source.includes('Select multiple WhatsApp photos or PDF documents from your mobile gallery or file manager.'),
      'Missing required helper text',
    );
    assert.ok(source.includes('Select WhatsApp Images / PDF'), 'Missing required button label');
    assert.ok(
      source.includes('accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"'),
      'Missing mobile-compatible accept attribute',
    );
  });

  // 9. Existing image scanner helpers remain intact and functional
  await test('Existing image scanner exports (layout, quad detection, filter, ZIP) remain functional', () => {
    const layout = computeA4OnePageLayout(
      [
        { width: 1000, height: 630, isIdCardSide: 'FRONT' },
        { width: 1000, height: 630, isIdCardSide: 'BACK' },
      ],
      { orientation: 'PORTRAIT', marginMm: 8, spacingMm: 6, idCardFrontBackMode: true },
    );
    assert.equal(layout.slots.length, 2);
    assert.equal(layout.legibilityWarning, false);

    const w = 80;
    const h = 80;
    const rgba = new Uint8ClampedArray(w * h * 4);
    rgba.fill(240);
    const det = detectDocumentQuadFromRgba(rgba, w, h);
    assert.equal(typeof det.confidenceScore, 'number');

    const filtered = applyScanFilterToRgba(rgba, w, h, 'BW');
    assert.equal(filtered.length, rgba.length);

    const zip = createStoredZipBytes([{ filename: 'scan_1.jpg', bytes: jpgBytes }]);
    assert.ok(zip.length > jpgBytes.length);
    assert.equal(zip[0], 0x50); // 'P'
    assert.equal(zip[1], 0x4b); // 'K'
  });

  console.log(`\nALL ${passed} WHATSAPP PDF UPLOAD TESTS PASSED.`);
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
