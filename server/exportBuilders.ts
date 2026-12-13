import zlib from 'zlib';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { SERVICE_LABELS, type AccountingOverviewReport } from './accounting.ts';

function formatInr(paise: number): string {
  return (paise / 100).toFixed(2);
}

/**
 * Neutralize CSV / Excel spreadsheet formula injection (=, +, -, @, \t, \r)
 */
export function sanitizeSpreadsheetCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return str;
}

function escapeCsvField(value: unknown): string {
  const safe = sanitizeSpreadsheetCell(value);
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildAccountingCsv(report: AccountingOverviewReport, scope: 'ALL' | 'DAILY' | 'MONTHLY' | 'YEARLY' = 'ALL'): Buffer {
  const lines: string[] = [];

  lines.push(
    [
      'AVIRAJ GYAN SETU - PRINTING & PHOTOCOPY ACCOUNTING REPORT',
      `Scope: ${scope}`,
      `Period: ${report.filters.date_from} to ${report.filters.date_to}`,
    ]
      .map(escapeCsvField)
      .join(','),
  );
  lines.push('');

  if (scope === 'DAILY') {
    lines.push(
      [
        'Date',
        'Brother Opening Counter',
        'Brother Closing Counter',
        'Epson Opening Counter',
        'Epson Closing Counter',
        'Total Print Jobs',
        'Total Printed Pages',
        'Total A4 Sheets',
        'Photocopy Pages',
        'Photocopy Sheets',
        'Passport 4x6 Sheets',
        'PVC Cards',
        'Total Revenue (INR)',
        'Cash Collection (INR)',
        'UPI Collection (INR)',
      ]
        .map(escapeCsvField)
        .join(','),
    );
    const rows =
      report.daily_report.rows.length > 0 ? report.daily_report.rows : [report.daily_report.selected_day];
    for (const r of rows) {
      lines.push(
        [
          r.date,
          r.brother_opening_counter ?? 'N/A',
          r.brother_closing_counter ?? 'N/A',
          r.epson_opening_counter ?? 'N/A',
          r.epson_closing_counter ?? 'N/A',
          r.total_print_jobs,
          r.total_printed_pages,
          r.total_a4_sheets,
          r.total_photocopy_pages,
          r.total_photocopy_sheets,
          r.total_passport_photo_sheets,
          r.total_pvc_cards,
          formatInr(r.total_revenue_paise),
          formatInr(r.cash_collection_paise),
          formatInr(r.upi_collection_paise),
        ]
          .map(escapeCsvField)
          .join(','),
      );
    }
  } else if (scope === 'MONTHLY') {
    lines.push(['Month', report.monthly_report.label].map(escapeCsvField).join(','));
    lines.push(
      [
        'Date',
        'Printed Pages',
        'Photocopy Pages',
        'Passport 4x6 Sheets',
        'PVC Cards',
        'Revenue (INR)',
        'Cash (INR)',
        'UPI (INR)',
      ]
        .map(escapeCsvField)
        .join(','),
    );
    for (const d of report.monthly_report.daily_series) {
      lines.push(
        [
          d.date,
          d.printed_pages,
          d.photocopy_pages,
          d.passport_sheets,
          d.pvc_cards,
          formatInr(d.revenue_paise),
          formatInr(d.cash_paise),
          formatInr(d.upi_paise),
        ]
          .map(escapeCsvField)
          .join(','),
      );
    }
  } else if (scope === 'YEARLY') {
    lines.push(['Yearly Report', report.yearly_report.label].map(escapeCsvField).join(','));
    lines.push(
      [
        'Month',
        'Print Jobs',
        'A4 Pages',
        'A4 Sheets',
        'Photocopy Pages',
        'Photocopy Sheets',
        'Passport Photos',
        '4x6 Sheets',
        'PVC Cards',
        'Brother Pages',
        'Brother Revenue (INR)',
        'Epson Jobs',
        'Epson Revenue (INR)',
        'Total Revenue (INR)',
        'Cash (INR)',
        'UPI (INR)',
      ]
        .map(escapeCsvField)
        .join(','),
    );
    for (const m of report.yearly_report.months) {
      lines.push(
        [
          m.label,
          m.print_jobs,
          m.a4_pages,
          m.a4_sheets,
          m.photocopy_pages,
          m.photocopy_sheets,
          m.passport_photos,
          m.photo_4x6_sheets,
          m.pvc_cards,
          m.brother_pages,
          formatInr(m.brother_revenue_paise),
          m.epson_jobs,
          formatInr(m.epson_revenue_paise),
          formatInr(m.revenue_paise),
          formatInr(m.cash_paise),
          formatInr(m.upi_paise),
        ]
          .map(escapeCsvField)
          .join(','),
      );
    }
  } else {
    // Full Transactions Ledger
    lines.push(
      [
        'Date',
        'Timestamp (UTC)',
        'Entry ID',
        'Order / Job Ref',
        'Service Type',
        'Printer Name',
        'Paper Size',
        'Mode',
        'Copies',
        'Pages Per Copy',
        'Total Printed Pages',
        'Actual Sheets Used',
        'Passport Photos',
        'PVC Cards',
        '4x6 Photo Sheets',
        'Print Status',
        'Verification Level',
        'Amount (INR)',
        'Payment Mode',
        'Notes',
      ]
        .map(escapeCsvField)
        .join(','),
    );
    for (const tx of report.transactions) {
      lines.push(
        [
          tx.entry_date,
          tx.created_at,
          tx.entry_code,
          tx.source_ref_id || tx.entry_code,
          SERVICE_LABELS[tx.service_type].en,
          tx.printer_name,
          tx.paper_size,
          tx.duplex_mode,
          tx.copies,
          tx.pages_per_copy,
          tx.total_printed_pages,
          tx.actual_sheets_used,
          tx.passport_photos_count,
          tx.pvc_cards_count,
          tx.photo_4x6_sheets_count,
          tx.print_status,
          tx.verification_level,
          formatInr(tx.amount_paise),
          tx.payment_mode,
          tx.notes || '',
        ]
          .map(escapeCsvField)
          .join(','),
      );
    }
  }

  return Buffer.from('\uFEFF' + lines.join('\r\n'), 'utf8');
}

// ============================================================
// ZERO-DEPENDENCY OOXML (.xlsx) MULTI-SHEET WORKBOOK BUILDER
// Produces genuine ZIP-compressed OpenXML Excel 2007+ workbooks
// ============================================================

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createZipBuffer(files: Array<{ name: string; content: Buffer }>): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const uncompressed = f.content;
    const compressed = zlib.deflateRawSync(uncompressed);
    const checksum = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(index0: number): string {
  let col = '';
  let n = index0 + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    col = String.fromCharCode(65 + rem) + col;
    n = Math.floor((n - 1) / 26);
  }
  return col;
}

type CellValue = string | number | null | undefined;

function buildWorksheetXml(rows: CellValue[][]): string {
  const rowXmls: string[] = [];
  for (let r = 0; r < rows.length; r++) {
    const cells = rows[r];
    const cellXmls: string[] = [];
    for (let c = 0; c < cells.length; c++) {
      const val = cells[c];
      if (val === null || val === undefined) continue;
      const ref = `${colLetter(c)}${r + 1}`;
      if (typeof val === 'number' && Number.isFinite(val)) {
        cellXmls.push(`<c r="${ref}"><v>${val}</v></c>`);
      } else {
        const safe = escapeXml(sanitizeSpreadsheetCell(val));
        cellXmls.push(`<c r="${ref}" t="inlineStr"><is><t>${safe}</t></is></c>`);
      }
    }
    rowXmls.push(`<row r="${r + 1}">${cellXmls.join('')}</row>`);
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetData>${rowXmls.join('')}</sheetData>
</worksheet>`;
}

export function buildAccountingXlsx(report: AccountingOverviewReport): Buffer {
  const summaryRows: CellValue[][] = [
    ['AVIRAJ GYAN SETU - PRINTING & PHOTOCOPY ACCOUNTING'],
    ['Report Period', `${report.filters.date_from} to ${report.filters.date_to}`, 'Preset', report.filters.preset],
    [],
    ['Metric', 'Value'],
    ['Total Print Jobs', report.summary.total_print_jobs],
    ['Total Printed Pages', report.summary.total_printed_pages],
    ['Total A4 Sheets', report.summary.total_a4_sheets],
    ['Total Photocopy Pages', report.summary.total_photocopy_pages],
    ['Total Photocopy Sheets', report.summary.total_photocopy_sheets],
    ['Total Passport Photos', report.summary.total_passport_photos],
    ['Total PVC Cards', report.summary.total_pvc_cards],
    ['Total 4x6 Photo Sheets', report.summary.total_photo_4x6_sheets],
    ['Total Failed Print Jobs', report.summary.total_failed_print_jobs],
    ['Total Printing Revenue (INR)', Number(formatInr(report.summary.total_revenue_paise))],
    ['Cash Collection (INR)', Number(formatInr(report.summary.cash_collection_paise))],
    ['UPI Collection (INR)', Number(formatInr(report.summary.upi_collection_paise))],
    [],
    ['Printer Breakdown', 'Jobs', 'Pages', 'A4 Sheets / Cards', 'Revenue (INR)', 'Cash (INR)', 'UPI (INR)'],
    [
      report.by_printer.brother.printer_name,
      report.by_printer.brother.total_jobs,
      report.by_printer.brother.printed_pages,
      report.by_printer.brother.a4_sheets,
      Number(formatInr(report.by_printer.brother.revenue_paise)),
      Number(formatInr(report.by_printer.brother.cash_paise)),
      Number(formatInr(report.by_printer.brother.upi_paise)),
    ],
    [
      report.by_printer.epson.printer_name,
      report.by_printer.epson.total_jobs,
      report.by_printer.epson.printed_pages,
      report.by_printer.epson.pvc_cards + report.by_printer.epson.photo_4x6_sheets,
      Number(formatInr(report.by_printer.epson.revenue_paise)),
      Number(formatInr(report.by_printer.epson.cash_paise)),
      Number(formatInr(report.by_printer.epson.upi_paise)),
    ],
    [],
    ['Verification Integrity', 'Count'],
    ['Jobs Submitted (Software)', report.verification_breakdown.jobs_submitted],
    ['Pages Spooled (Windows Spooler)', report.verification_breakdown.pages_spooled],
    ['Printer-Reported Pages (Hardware Verified)', report.verification_breakdown.printer_reported_pages ?? 'Not Available'],
    ['Confirmed Manual Photocopies', report.verification_breakdown.confirmed_manual_photocopies],
    [],
    ['Service Category', 'Jobs', 'Printed Pages', 'Actual Sheets', 'Passport Photos', 'PVC Cards', 'Revenue (INR)'],
    ...report.category_breakdown.map((c) => [
      c.label_en,
      c.jobs,
      c.printed_pages,
      c.actual_sheets,
      c.passport_photos,
      c.pvc_cards,
      Number(formatInr(c.revenue_paise)),
    ]),
  ];

  const dailyRows: CellValue[][] = [
    [
      'Date',
      'Brother Opening Counter',
      'Brother Closing Counter',
      'Epson Opening Counter',
      'Epson Closing Counter',
      'Total Jobs',
      'Printed Pages',
      'A4 Sheets',
      'Photocopy Pages',
      'Photocopy Sheets',
      'Passport 4x6 Sheets',
      'PVC Cards',
      'Revenue (INR)',
      'Cash (INR)',
      'UPI (INR)',
    ],
    ...(report.daily_report.rows.length > 0 ? report.daily_report.rows : [report.daily_report.selected_day]).map((r) => [
      r.date,
      r.brother_opening_counter ?? 'N/A',
      r.brother_closing_counter ?? 'N/A',
      r.epson_opening_counter ?? 'N/A',
      r.epson_closing_counter ?? 'N/A',
      r.total_print_jobs,
      r.total_printed_pages,
      r.total_a4_sheets,
      r.total_photocopy_pages,
      r.total_photocopy_sheets,
      r.total_passport_photo_sheets,
      r.total_pvc_cards,
      Number(formatInr(r.total_revenue_paise)),
      Number(formatInr(r.cash_collection_paise)),
      Number(formatInr(r.upi_collection_paise)),
    ]),
  ];

  const yearlyRows: CellValue[][] = [
    [report.yearly_report.label],
    [
      'Month',
      'Jobs',
      'A4 Pages',
      'A4 Sheets',
      'Photocopy Pages',
      'Photocopy Sheets',
      'Passport Photos',
      '4x6 Sheets',
      'PVC Cards',
      'Brother Pages',
      'Brother Revenue (INR)',
      'Epson Jobs',
      'Epson Revenue (INR)',
      'Total Revenue (INR)',
      'Cash (INR)',
      'UPI (INR)',
    ],
    ...report.yearly_report.months.map((m) => [
      m.label,
      m.print_jobs,
      m.a4_pages,
      m.a4_sheets,
      m.photocopy_pages,
      m.photocopy_sheets,
      m.passport_photos,
      m.photo_4x6_sheets,
      m.pvc_cards,
      m.brother_pages,
      Number(formatInr(m.brother_revenue_paise)),
      m.epson_jobs,
      Number(formatInr(m.epson_revenue_paise)),
      Number(formatInr(m.revenue_paise)),
      Number(formatInr(m.cash_paise)),
      Number(formatInr(m.upi_paise)),
    ]),
  ];

  const txRows: CellValue[][] = [
    [
      'Date',
      'Timestamp',
      'Entry ID',
      'Order / Job Ref',
      'Service Type',
      'Printer Name',
      'Paper Size',
      'Duplex',
      'Copies',
      'Pages/Copy',
      'Total Pages',
      'Actual Sheets',
      'Passport Photos',
      'PVC Cards',
      '4x6 Sheets',
      'Status',
      'Verification',
      'Amount (INR)',
      'Payment Mode',
      'Notes',
    ],
    ...report.transactions.map((t) => [
      t.entry_date,
      t.created_at,
      t.entry_code,
      t.source_ref_id || t.entry_code,
      SERVICE_LABELS[t.service_type].en,
      t.printer_name,
      t.paper_size,
      t.duplex_mode,
      t.copies,
      t.pages_per_copy,
      t.total_printed_pages,
      t.actual_sheets_used,
      t.passport_photos_count,
      t.pvc_cards_count,
      t.photo_4x6_sheets_count,
      t.print_status,
      t.verification_level,
      Number(formatInr(t.amount_paise)),
      t.payment_mode,
      t.notes || '',
    ]),
  ];

  const sheets = [
    { name: 'Summary', xml: buildWorksheetXml(summaryRows) },
    { name: 'Daily Report', xml: buildWorksheetXml(dailyRows) },
    { name: 'Monthly & Yearly', xml: buildWorksheetXml(yearlyRows) },
    { name: 'Transactions', xml: buildWorksheetXml(txRows) },
  ];

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${sheets
  .map(
    (_, i) =>
      `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
  )
  .join('\n')}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>
${sheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('\n')}
</sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheets
  .map(
    (_, i) =>
      `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
  )
  .join('\n')}
</Relationships>`;

  return createZipBuffer([
    { name: '[Content_Types].xml', content: Buffer.from(contentTypesXml, 'utf8') },
    { name: '_rels/.rels', content: Buffer.from(rootRelsXml, 'utf8') },
    { name: 'xl/workbook.xml', content: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(workbookRelsXml, 'utf8') },
    ...sheets.map((s, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      content: Buffer.from(s.xml, 'utf8'),
    })),
  ]);
}

// ============================================================
// A4 PDF ACCOUNTING REPORT BUILDER (pdf-lib)
// ============================================================

function asciiSafe(str: string): string {
  return str.replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim();
}

export async function buildAccountingPdf(report: AccountingOverviewReport, scope: 'ALL' | 'DAILY' | 'MONTHLY' | 'YEARLY' = 'ALL'): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const royalBlue = rgb(0.118, 0.227, 0.541); // #1E3A8A
  const saffron = rgb(1, 0.42, 0); // #FF6B00
  const slate900 = rgb(0.06, 0.09, 0.16);
  const slate600 = rgb(0.35, 0.4, 0.48);
  const lightBg = rgb(0.96, 0.97, 0.99);
  const borderGray = rgb(0.84, 0.87, 0.92);

  let page = pdfDoc.addPage([595.28, 841.89]); // A4 Portrait
  let y = 805;

  const drawHeader = () => {
    page.drawRectangle({ x: 32, y: 778, width: 531, height: 42, color: royalBlue });
    page.drawRectangle({ x: 32, y: 774, width: 531, height: 4, color: saffron });
    page.drawText('AVIRAJ GYAN SETU - PRINTING & PHOTOCOPY ACCOUNTING', {
      x: 44,
      y: 801,
      size: 13,
      font: fontBold,
      color: rgb(1, 1, 1),
    });
    page.drawText(
      asciiSafe(
        `Scope: ${scope} | Period: ${report.filters.date_from} to ${report.filters.date_to} | Generated: ${new Date().toISOString().slice(0, 16)} UTC`,
      ),
      { x: 44, y: 786, size: 8.5, font: fontRegular, color: rgb(0.88, 0.92, 1) },
    );
    y = 756;
  };

  const ensureSpace = (needed: number) => {
    if (y - needed < 44) {
      page = pdfDoc.addPage([595.28, 841.89]);
      drawHeader();
    }
  };

  drawHeader();

  // KPI Grid
  const kpis = [
    ['Total Print Jobs', String(report.summary.total_print_jobs)],
    ['Printed Pages', String(report.summary.total_printed_pages)],
    ['A4 Sheets Used', String(report.summary.total_a4_sheets)],
    ['Photocopy Pages / Sheets', `${report.summary.total_photocopy_pages} / ${report.summary.total_photocopy_sheets}`],
    ['Passport Photos / 4x6', `${report.summary.total_passport_photos} / ${report.summary.total_photo_4x6_sheets}`],
    ['PVC Cards', String(report.summary.total_pvc_cards)],
    ['Total Revenue', `Rs. ${formatInr(report.summary.total_revenue_paise)}`],
    ['Cash / UPI', `Rs. ${formatInr(report.summary.cash_collection_paise)} / Rs. ${formatInr(report.summary.upi_collection_paise)}`],
  ];

  const colW = 129;
  for (let i = 0; i < kpis.length; i++) {
    const col = i % 4;
    const row = Math.floor(i / 4);
    const bx = 32 + col * (colW + 5);
    const by = y - row * 40 - 34;
    page.drawRectangle({ x: bx, y: by, width: colW, height: 34, color: lightBg, borderColor: borderGray, borderWidth: 0.7 });
    page.drawText(kpis[i][0], { x: bx + 6, y: by + 22, size: 7.5, font: fontRegular, color: slate600 });
    page.drawText(kpis[i][1], { x: bx + 6, y: by + 8, size: 9.5, font: fontBold, color: slate900 });
  }
  y -= 92;

  // Printer Comparison
  page.drawText('Printer-Wise Summary & Hardware Verification', { x: 32, y, size: 10.5, font: fontBold, color: royalBlue });
  y -= 15;
  const printerLines = [
    `Brother (${asciiSafe(report.by_printer.brother.printer_name)}): ${report.by_printer.brother.total_jobs} jobs | ${report.by_printer.brother.printed_pages} pages | ${report.by_printer.brother.a4_sheets} A4 sheets | Rs. ${formatInr(report.by_printer.brother.revenue_paise)}`,
    `Epson (${asciiSafe(report.by_printer.epson.printer_name)}): ${report.by_printer.epson.total_jobs} jobs | ${report.by_printer.epson.pvc_cards} PVC cards | ${report.by_printer.epson.photo_4x6_sheets} 4x6 sheets | Rs. ${formatInr(report.by_printer.epson.revenue_paise)}`,
    `Verification: Submitted=${report.verification_breakdown.jobs_submitted} | Spooled Pages=${report.verification_breakdown.pages_spooled} | Hardware-Reported Pages=${report.verification_breakdown.printer_reported_pages ?? 'Not Available'} | Confirmed Manual Photocopies=${report.verification_breakdown.confirmed_manual_photocopies}`,
  ];
  for (const line of printerLines) {
    page.drawText(asciiSafe(line), { x: 32, y, size: 8.2, font: fontRegular, color: slate900 });
    y -= 13;
  }
  y -= 8;

  // Category Breakdown
  page.drawText('Service Category Breakdown (Strictly Separated)', { x: 32, y, size: 10.5, font: fontBold, color: royalBlue });
  y -= 16;
  page.drawRectangle({ x: 32, y: y - 4, width: 531, height: 16, color: lightBg });
  page.drawText('Category', { x: 36, y, size: 8, font: fontBold, color: slate900 });
  page.drawText('Jobs', { x: 230, y, size: 8, font: fontBold, color: slate900 });
  page.drawText('Pages', { x: 270, y, size: 8, font: fontBold, color: slate900 });
  page.drawText('Sheets', { x: 320, y, size: 8, font: fontBold, color: slate900 });
  page.drawText('Cash (Rs)', { x: 380, y, size: 8, font: fontBold, color: slate900 });
  page.drawText('UPI (Rs)', { x: 440, y, size: 8, font: fontBold, color: slate900 });
  page.drawText('Total (Rs)', { x: 500, y, size: 8, font: fontBold, color: slate900 });
  y -= 15;

  for (const c of report.category_breakdown) {
    ensureSpace(16);
    page.drawText(asciiSafe(c.label_en), { x: 36, y, size: 8, font: fontRegular, color: slate900 });
    page.drawText(String(c.jobs), { x: 230, y, size: 8, font: fontRegular, color: slate900 });
    page.drawText(String(c.printed_pages), { x: 270, y, size: 8, font: fontRegular, color: slate900 });
    page.drawText(String(c.actual_sheets), { x: 320, y, size: 8, font: fontRegular, color: slate900 });
    page.drawText(formatInr(c.cash_paise), { x: 380, y, size: 8, font: fontRegular, color: slate900 });
    page.drawText(formatInr(c.upi_paise), { x: 440, y, size: 8, font: fontRegular, color: slate900 });
    page.drawText(formatInr(c.revenue_paise), { x: 500, y, size: 8, font: fontBold, color: slate900 });
    y -= 13;
  }
  y -= 10;

  // Scope-Specific Table (Yearly Monthly Comparison OR Transactions Ledger)
  if (scope === 'YEARLY') {
    ensureSpace(40);
    page.drawText(`Yearly Monthly Comparison - ${asciiSafe(report.yearly_report.label)}`, {
      x: 32,
      y,
      size: 10.5,
      font: fontBold,
      color: royalBlue,
    });
    y -= 16;
    page.drawRectangle({ x: 32, y: y - 4, width: 531, height: 16, color: lightBg });
    page.drawText('Month', { x: 36, y, size: 7.8, font: fontBold, color: slate900 });
    page.drawText('A4 Pages', { x: 110, y, size: 7.8, font: fontBold, color: slate900 });
    page.drawText('Copy Pgs', { x: 170, y, size: 7.8, font: fontBold, color: slate900 });
    page.drawText('Photos', { x: 230, y, size: 7.8, font: fontBold, color: slate900 });
    page.drawText('PVC', { x: 280, y, size: 7.8, font: fontBold, color: slate900 });
    page.drawText('Brother Rs', { x: 325, y, size: 7.8, font: fontBold, color: slate900 });
    page.drawText('Epson Rs', { x: 400, y, size: 7.8, font: fontBold, color: slate900 });
    page.drawText('Total Rs', { x: 480, y, size: 7.8, font: fontBold, color: slate900 });
    y -= 15;

    for (const m of report.yearly_report.months) {
      ensureSpace(15);
      page.drawText(m.label, { x: 36, y, size: 7.8, font: fontRegular, color: slate900 });
      page.drawText(String(m.a4_pages), { x: 110, y, size: 7.8, font: fontRegular, color: slate900 });
      page.drawText(String(m.photocopy_pages), { x: 170, y, size: 7.8, font: fontRegular, color: slate900 });
      page.drawText(String(m.passport_photos + m.other_photos), { x: 230, y, size: 7.8, font: fontRegular, color: slate900 });
      page.drawText(String(m.pvc_cards), { x: 280, y, size: 7.8, font: fontRegular, color: slate900 });
      page.drawText(formatInr(m.brother_revenue_paise), { x: 325, y, size: 7.8, font: fontRegular, color: slate900 });
      page.drawText(formatInr(m.epson_revenue_paise), { x: 400, y, size: 7.8, font: fontRegular, color: slate900 });
      page.drawText(formatInr(m.revenue_paise), { x: 480, y, size: 7.8, font: fontBold, color: slate900 });
      y -= 13;
    }
  } else {
    ensureSpace(40);
    page.drawText(`Transactions Ledger (${report.transactions.length} records)`, {
      x: 32,
      y,
      size: 10.5,
      font: fontBold,
      color: royalBlue,
    });
    y -= 16;
    page.drawRectangle({ x: 32, y: y - 4, width: 531, height: 16, color: lightBg });
    page.drawText('Date', { x: 36, y, size: 7.5, font: fontBold, color: slate900 });
    page.drawText('Ref ID', { x: 92, y, size: 7.5, font: fontBold, color: slate900 });
    page.drawText('Service', { x: 172, y, size: 7.5, font: fontBold, color: slate900 });
    page.drawText('Printer', { x: 280, y, size: 7.5, font: fontBold, color: slate900 });
    page.drawText('Pgs/Sht', { x: 368, y, size: 7.5, font: fontBold, color: slate900 });
    page.drawText('Status', { x: 418, y, size: 7.5, font: fontBold, color: slate900 });
    page.drawText('Pay', { x: 472, y, size: 7.5, font: fontBold, color: slate900 });
    page.drawText('Amt (Rs)', { x: 512, y, size: 7.5, font: fontBold, color: slate900 });
    y -= 15;

    for (const tx of report.transactions.slice(0, 250)) {
      ensureSpace(15);
      page.drawText(tx.entry_date, { x: 36, y, size: 7.3, font: fontRegular, color: slate900 });
      page.drawText(asciiSafe((tx.source_ref_id || tx.entry_code).slice(0, 15)), {
        x: 92,
        y,
        size: 7.3,
        font: fontRegular,
        color: slate900,
      });
      page.drawText(asciiSafe(SERVICE_LABELS[tx.service_type].en.slice(0, 21)), {
        x: 172,
        y,
        size: 7.3,
        font: fontRegular,
        color: slate900,
      });
      page.drawText(asciiSafe(tx.printer_name.slice(0, 16)), {
        x: 280,
        y,
        size: 7.3,
        font: fontRegular,
        color: slate900,
      });
      page.drawText(`${tx.total_printed_pages}/${tx.actual_sheets_used}`, {
        x: 368,
        y,
        size: 7.3,
        font: fontRegular,
        color: slate900,
      });
      page.drawText(tx.print_status.slice(0, 9), { x: 418, y, size: 7.3, font: fontRegular, color: slate900 });
      page.drawText(tx.payment_mode === 'UPI_QR' ? 'UPI' : tx.payment_mode.slice(0, 6), {
        x: 472,
        y,
        size: 7.3,
        font: fontRegular,
        color: slate900,
      });
      page.drawText(formatInr(tx.amount_paise), { x: 512, y, size: 7.3, font: fontBold, color: slate900 });
      y -= 12.5;
    }
  }

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}
