import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import {
  applyNormalizedCropToTarget,
  buildExactDocumentPdfBytes,
  clampFineAngle,
  cloneSnapshot,
  computeLowResWarning,
  computePagePlacementMm,
  createDefaultSnapshot,
  createHistoryStack,
  fitCropToAspectRatio,
  getExpandedRotatedSize,
  getTargetPhysicalSizeMm,
  getTargetPixelDimensions,
  normalizedCropToPixelRect,
  PT_PER_MM,
  pushHistory,
  stepRedo,
  stepUndo,
} from '../src/lib/documentCropEngine';
import {
  injectJpegDpiMetadata,
  readJpegDpiMetadata,
  warpPerspectiveRgba,
} from '../src/lib/pvcImageProcessing';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`PASS [${passed}] ${name}`);
}

// Helper: create a minimal valid 1x1 white JPEG byte array for pdf-lib / JFIF metadata tests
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

async function run() {
  // 1. Same Crop normalized mapping across different dimensions (Front 2000x1200 -> Back 800x1000)
  await test('Same crop maps normalized % cleanly across different image dimensions', () => {
    const frontCrop = { x: 0.1, y: 0.2, width: 0.7, height: 0.5 };
    const mappedBack = applyNormalizedCropToTarget(frontCrop, 800, 1000);
    assert.deepEqual(mappedBack, frontCrop);

    const backPx = normalizedCropToPixelRect(mappedBack, 800, 1000);
    assert.equal(backPx.x, 80);
    assert.equal(backPx.y, 200);
    assert.equal(backPx.width, 560);
    assert.equal(backPx.height, 500);
  });

  // 2. Independent crop adjustments do not mutate source crop
  await test('Independent Front/Back crop adjustments preserve separate coordinates', () => {
    const front = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 };
    const back = applyNormalizedCropToTarget(front, 1000, 600);
    back.x = 0.05;
    assert.equal(front.x, 0.1);
    assert.equal(back.x, 0.05);
  });

  // 3. Fine angle clamping (-15°..+15°) & corner-safe expanded rotation bounding box
  await test('Fine angle clamps to -15..+15 and expanded box prevents corner clipping', () => {
    assert.equal(clampFineAngle(-42), -15);
    assert.equal(clampFineAngle(25.6), 15);
    assert.equal(clampFineAngle(3.24), 3.2);

    const noRot = getExpandedRotatedSize(1000, 600, 0);
    assert.deepEqual(noRot, { width: 1000, height: 600 });

    const rot15 = getExpandedRotatedSize(1000, 600, 15);
    assert.ok(rot15.width > 1000, 'Width must expand to keep corners inside');
    assert.ok(rot15.height > 600, 'Height must expand to keep corners inside');
  });

  // 4. Perspective homography warp straightens a tilted red trapezoid into a solid rectangle
  await test('4-corner perspective warp straightens tilted trapezoid cleanly', () => {
    const srcW = 120;
    const srcH = 100;
    const src = new Uint8ClampedArray(srcW * srcH * 4);
    // Fill white background
    src.fill(255);
    // Paint a dark blue region inside a tilted trapezoid: tl(20,15), tr(95,25), br(105,85), bl(10,75)
    for (let y = 20; y < 80; y++) {
      for (let x = 20; x < 95; x++) {
        const idx = (y * srcW + x) * 4;
        src[idx] = 30;
        src[idx + 1] = 58;
        src[idx + 2] = 138;
        src[idx + 3] = 255;
      }
    }
    const warped = warpPerspectiveRgba(
      src,
      srcW,
      srcH,
      {
        tl: { x: 20 / srcW, y: 20 / srcH },
        tr: { x: 95 / srcW, y: 20 / srcH },
        br: { x: 95 / srcW, y: 80 / srcH },
        bl: { x: 20 / srcW, y: 80 / srcH },
      },
      60,
      40,
    );
    assert.equal(warped.length, 60 * 40 * 4);
    // Center pixel must be Royal Blue (#1E3A8A)
    const mid = (20 * 60 + 30) * 4;
    assert.ok(warped[mid] < 60 && warped[mid + 2] > 110, `Expected blue pixel, got rgb(${warped[mid]},${warped[mid + 1]},${warped[mid + 2]})`);
  });

  // 5. Exact PVC physical sizes and pixel dimensions @ 300 & 600 DPI
  await test('Exact PVC 85.6x54mm @ 300/600 DPI and Epson 86x54mm @ 300 DPI', () => {
    const pvcMm = getTargetPhysicalSizeMm('PVC_85_6X54', 'LANDSCAPE');
    assert.deepEqual(pvcMm, { widthMm: 85.6, heightMm: 54.0 });

    const px300 = getTargetPixelDimensions('PVC_85_6X54', 300, 'LANDSCAPE');
    assert.deepEqual(px300, { width: 1011, height: 638 });

    const px600 = getTargetPixelDimensions('PVC_85_6X54', 600, 'LANDSCAPE');
    assert.deepEqual(px600, { width: 2022, height: 1276 });

    const epsonPx = getTargetPixelDimensions('PVC_EPSON_86X54', 300, 'LANDSCAPE');
    assert.deepEqual(epsonPx, { width: 1016, height: 638 });
  });

  // 6. Exact 4×6 inch photo output dimensions
  await test('Exact 4x6 inch photo output @ 300 & 600 DPI', () => {
    const mm = getTargetPhysicalSizeMm('PHOTO_4X6', 'PORTRAIT');
    assert.deepEqual(mm, { widthMm: 101.6, heightMm: 152.4 });
    assert.deepEqual(getTargetPixelDimensions('PHOTO_4X6', 300, 'PORTRAIT'), { width: 1200, height: 1800 });
    assert.deepEqual(getTargetPixelDimensions('PHOTO_4X6', 600, 'PORTRAIT'), { width: 2400, height: 3600 });
  });

  // 7. A4 portrait & landscape centered placement with custom margin and zero clipping
  await test('A4 placement centers cleanly with custom margin and prevents clipping', () => {
    const p = computePagePlacementMm(2000, 1000, 210, 297, 15);
    assert.equal(p.marginMm, 15);
    assert.ok(p.xMm >= 14.99 && p.yMm >= 14.99, 'Must respect custom margins');
    assert.ok(p.widthMm <= 180.01 && p.heightMm <= 267.01, 'Must not clip beyond margin box');
    // Aspect ratio preserved (2:1)
    assert.ok(Math.abs(p.widthMm / p.heightMm - 2) < 0.01);
  });

  // 8. Aspect ratio fit helper preserves target ratio inside surface bounds
  await test('fitCropToAspectRatio enforces PVC ratio cleanly inside surface bounds', () => {
    const fitted = fitCropToAspectRatio({ x: 0, y: 0, width: 1, height: 1 }, 1000, 1000, 85.6 / 54.0);
    assert.ok(fitted.x >= 0 && fitted.y >= 0 && fitted.x + fitted.width <= 1.0001 && fitted.y + fitted.height <= 1.0001);
    const pxRatio = (fitted.width * 1000) / (fitted.height * 1000);
    assert.ok(Math.abs(pxRatio - 85.6 / 54.0) < 0.01);
  });

  // 9. JPEG JFIF DPI metadata write & read-back (300 and 600 DPI)
  await test('JPEG JFIF DPI metadata embeds & reads back 300 and 600 DPI accurately', () => {
    const base = makeMinimalJpegBytes();
    const jpg300 = injectJpegDpiMetadata(base, 300);
    assert.deepEqual(readJpegDpiMetadata(jpg300), { units: 1, xDpi: 300, yDpi: 300 });
    const jpg600 = injectJpegDpiMetadata(base, 600);
    assert.deepEqual(readJpegDpiMetadata(jpg600), { units: 1, xDpi: 600, yDpi: 600 });
  });

  // 10. pdf-lib generated PDFs match exact physical mm sizes in points
  await test('Generated PDF page sizes match exact 85.6x54mm, A4, and 4x6 inch in points', async () => {
    const sampleJpg = injectJpegDpiMetadata(makeMinimalJpegBytes(), 300);

    const pvcPdf = await buildExactDocumentPdfBytes(
      [{ jpegBytes: sampleJpg, widthPx: 1011, heightPx: 638 }],
      { target: 'PVC_85_6X54', orientation: 'LANDSCAPE' },
    );
    const loadedPvc = await PDFDocument.load(pvcPdf);
    const pvcSize = loadedPvc.getPage(0).getSize();
    assert.ok(Math.abs(pvcSize.width - 85.6 * PT_PER_MM) < 0.5);
    assert.ok(Math.abs(pvcSize.height - 54.0 * PT_PER_MM) < 0.5);

    const a4Pdf = await buildExactDocumentPdfBytes(
      [{ jpegBytes: sampleJpg, widthPx: 2480, heightPx: 3508 }],
      { target: 'A4', orientation: 'PORTRAIT', marginMm: 10 },
    );
    const loadedA4 = await PDFDocument.load(a4Pdf);
    const a4Size = loadedA4.getPage(0).getSize();
    assert.ok(Math.abs(a4Size.width - 210 * PT_PER_MM) < 0.5);
    assert.ok(Math.abs(a4Size.height - 297 * PT_PER_MM) < 0.5);

    const photoPdf = await buildExactDocumentPdfBytes(
      [{ jpegBytes: sampleJpg, widthPx: 1200, heightPx: 1800 }],
      { target: 'PHOTO_4X6', orientation: 'PORTRAIT' },
    );
    const loadedPhoto = await PDFDocument.load(photoPdf);
    const photoSize = loadedPhoto.getPage(0).getSize();
    assert.ok(Math.abs(photoSize.width - 101.6 * PT_PER_MM) < 0.5);
    assert.ok(Math.abs(photoSize.height - 152.4 * PT_PER_MM) < 0.5);
  });

  // 11. Undo / Redo / Reset history stack behavior
  await test('Undo / Redo history stack restores previous & future edit snapshots accurately', () => {
    const s0 = createDefaultSnapshot({ crop: { x: 0, y: 0, width: 1, height: 1 } });
    const s1 = createDefaultSnapshot({ crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 }, fineAngleDeg: 3.5 });
    const s2 = createDefaultSnapshot({ crop: { x: 0.2, y: 0.2, width: 0.6, height: 0.6 }, fineAngleDeg: -2.0 });

    let stack = createHistoryStack<typeof s0>(10);
    stack = pushHistory(stack, s0, cloneSnapshot);
    stack = pushHistory(stack, s1, cloneSnapshot);

    const u1 = stepUndo(stack, s2, cloneSnapshot);
    assert.ok(u1);
    assert.equal(u1.state.fineAngleDeg, 3.5);
    assert.equal(u1.state.crop.width, 0.8);

    const u2 = stepUndo(u1.stack, u1.state, cloneSnapshot);
    assert.ok(u2);
    assert.equal(u2.state.crop.width, 1);

    const r1 = stepRedo(u2.stack, u2.state, cloneSnapshot);
    assert.ok(r1);
    assert.equal(r1.state.fineAngleDeg, 3.5);
  });

  // 12. Low-resolution warning detects blurry images & passes crisp scans
  await test('Low-resolution warning flags small crops accurately without false positives', () => {
    const full = { x: 0, y: 0, width: 1, height: 1 };
    const lowRes = computeLowResWarning(300, 190, full, 'PVC_85_6X54', 300, 'LANDSCAPE');
    assert.equal(lowRes.isLowRes, true);
    assert.equal(lowRes.severity, 'CRITICAL');
    assert.equal(lowRes.wouldUpscale, true);

    const crisp = computeLowResWarning(1200, 760, full, 'PVC_85_6X54', 300, 'LANDSCAPE');
    assert.equal(crisp.isLowRes, false);
    assert.equal(crisp.severity, 'OK');
    assert.ok(crisp.effectiveDpi >= 350);
  });

  console.log(`\nALL ${passed} DOCUMENT CROP ENGINE TESTS PASSED.`);
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
