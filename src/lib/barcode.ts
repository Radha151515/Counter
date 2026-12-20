// Zero-dependency Code 128B barcode encoder + dynamic UPI QR URI builder
// Produces standards-compliant Code 128B bar patterns readable by USB 1D laser/CCD scanners.

export const OFFICIAL_FALLBACK_UPI_ID = 'avirajgyansetu@ptyes';
export const OFFICIAL_FALLBACK_UPI_NAME = 'Narendra Singh Rathore';
export const OFFICIAL_FALLBACK_UPI_QR_PATH =
  '/assets/aistudio/WhatsApp_Image_2026-12-20_at_3.23.21_PM__1__4445b7bd.jpeg';
export const AVIRAJ_WHATSAPP = '8875131557';

// Standard Code 128 bar/space width patterns for codes 0..106
const CODE128_PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

export interface BarcodeBar {
  x: number;
  width: number;
}

export interface EncodedCode128 {
  text: string;
  bars: BarcodeBar[];
  totalModules: number;
  quietZone: number;
}

/**
 * Encodes printable ASCII text (codes 32..126) into Code 128B module bars.
 */
export function encodeCode128B(rawValue: string): EncodedCode128 {
  const sanitized = String(rawValue || '')
    .trim()
    .replace(/[^\x20-\x7E]/g, '');
  const text = sanitized || 'INVALID';
  const START_B = 104;
  const STOP = 106;

  const codes: number[] = [START_B];
  let checksum = START_B;
  for (let i = 0; i < text.length; i += 1) {
    const val = text.charCodeAt(i) - 32;
    codes.push(val);
    checksum += val * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(STOP);

  const quietZone = 10;
  let cursor = quietZone;
  const bars: BarcodeBar[] = [];

  for (const code of codes) {
    const pattern = CODE128_PATTERNS[code];
    for (let i = 0; i < pattern.length; i += 1) {
      const w = Number(pattern[i]);
      if (i % 2 === 0) {
        bars.push({ x: cursor, width: w });
      }
      cursor += w;
    }
  }

  return {
    text,
    bars,
    totalModules: cursor + quietZone,
    quietZone,
  };
}

/**
 * Builds an NPCI-compliant dynamic UPI payment URI for QR generation.
 * Note: UPI apps automatically prefill payee, amount & invoice reference;
 * this does NOT connect to a bank API or verify payment automatically.
 */
export function buildUpiPaymentUri(params: {
  upiId: string;
  payeeName: string;
  amountPaise: number;
  invoiceNumber: string;
  note?: string;
}): string {
  const pa = (params.upiId || OFFICIAL_FALLBACK_UPI_ID).trim();
  const pn = (params.payeeName || OFFICIAL_FALLBACK_UPI_NAME).trim().slice(0, 60);
  const am = (Math.max(0, Math.round(params.amountPaise)) / 100).toFixed(2);
  const tr = params.invoiceNumber.replace(/[^A-Za-z0-9\-_]/g, '').slice(0, 35);
  const tn = (params.note || `AVIRAJ Bill ${params.invoiceNumber}`).trim().slice(0, 60);

  const qs = new URLSearchParams();
  qs.set('pa', pa);
  qs.set('pn', pn);
  if (params.amountPaise > 0) qs.set('am', am);
  qs.set('cu', 'INR');
  if (tr) qs.set('tr', tr);
  if (tn) qs.set('tn', tn);
  return `upi://pay?${qs.toString()}`;
}
