import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, CheckCircle2, Copy, Download, Printer } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import type { PublicSettings } from '../types';
import { apiRequest, formatRupees } from '../lib/api';

export const CounterQrPosterPage: React.FC = () => {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [downloadingPng, setDownloadingPng] = useState(false);
  const qrContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    apiRequest<PublicSettings>('/api/counter/settings')
      .then(setSettings)
      .catch(() => {});
  }, []);

  const configuredBase = (settings?.public_counter_url || '').trim().replace(/\/+$/, '');
  const runtimeOrigin =
    typeof window !== 'undefined' ? window.location.origin.replace(/\/+$/, '') : 'https://counter.avirajgyansetu.com';
  const effectiveBase = configuredBase || runtimeOrigin;
  const counterUrl = `${effectiveBase}/?source=counter-qr`;

  const isLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?/i.test(effectiveBase);
  const isHttps = /^https:\/\//i.test(effectiveBase);
  const isMobileReady = isHttps && !isLocalhost;

  const handleCopyLink = async () => {
    await navigator.clipboard.writeText(counterUrl);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2000);
  };

  const handleDownloadQrPng = async () => {
    const svgEl = qrContainerRef.current?.querySelector('svg');
    if (!svgEl) return;

    setDownloadingPng(true);
    try {
      const serializer = new XMLSerializer();
      const svgMarkup = serializer.serializeToString(svgEl);
      const svgBlob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
      const svgObjectUrl = URL.createObjectURL(svgBlob);

      const img = new Image();
      img.decoding = 'async';
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Failed to render QR SVG'));
        img.src = svgObjectUrl;
      });
      URL.revokeObjectURL(svgObjectUrl);

      const canvas = document.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 1520;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      // Pure white background
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Subtle royal-blue outer frame
      ctx.strokeStyle = '#1E3A8A';
      ctx.lineWidth = 10;
      ctx.strokeRect(36, 36, canvas.width - 72, canvas.height - 72);

      // Header branding
      ctx.fillStyle = '#1E3A8A';
      ctx.font = '800 58px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('AVIRAJ GYAN SETU', canvas.width / 2, 138);

      ctx.fillStyle = '#EA580C';
      ctx.font = '700 28px sans-serif';
      ctx.fillText('One Stop Solution  ·  DOCUMENT UPLOAD COUNTER QR', canvas.width / 2, 192);

      ctx.fillStyle = '#0F172A';
      ctx.font = '700 38px sans-serif';
      ctx.fillText('Scan to Upload Documents & Print', canvas.width / 2, 276);

      ctx.fillStyle = '#475569';
      ctx.font = '500 26px sans-serif';
      ctx.fillText(
        `PDF / JPG / PNG / Aadhaar Front+Back  ·  ${formatRupees(settings?.price_per_sheet_paise ?? 1000)} per A4 sheet`,
        canvas.width / 2,
        326,
      );

      // Crisp QR frame with generous quiet zone
      const qrSize = 680;
      const qrX = (canvas.width - qrSize) / 2;
      const qrY = 385;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(qrX - 36, qrY - 36, qrSize + 72, qrSize + 72);
      ctx.strokeStyle = '#1E3A8A';
      ctx.lineWidth = 6;
      ctx.strokeRect(qrX - 36, qrY - 36, qrSize + 72, qrSize + 72);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, qrX, qrY, qrSize, qrSize);

      // Instructions & permanent URL footer
      ctx.fillStyle = '#1E293B';
      ctx.font = '600 27px sans-serif';
      ctx.fillText('1. Scan with Android or iPhone Camera / QR Scanner', canvas.width / 2, 1185);
      ctx.fillText('2. Upload PDF/Photo & get Order ID + Exact A4 Bill', canvas.width / 2, 1235);
      ctx.fillText('3. Pay via Official UPI QR or Cash at Counter to Print', canvas.width / 2, 1285);

      ctx.fillStyle = '#1E3A8A';
      ctx.font = '600 22px monospace';
      ctx.fillText(counterUrl, canvas.width / 2, 1365);

      ctx.fillStyle = '#64748B';
      ctx.font = '500 22px sans-serif';
      ctx.fillText('NOTE: Document Upload QR Only (Separate from UPI Payment QR)  ·  WhatsApp: 8875131557', canvas.width / 2, 1435);

      const pngUrl = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.href = pngUrl;
      link.download = 'AVIRAJ-Counter-Document-Upload-QR.png';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } finally {
      setDownloadingPng(false);
    }
  };

  return (
    <main className="max-w-3xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-extrabold text-royalblue">Permanent Counter Document Upload QR</h1>
          <p className="text-sm text-slate-600">
            Dedicated scan QR for walk-in customers to upload PDF/JPG/PNG files. Kept strictly separate from your Business UPI Payment QR.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopyLink}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
          >
            {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedUrl ? 'Link Copied' : 'Copy Upload Link'}
          </button>
          <button
            type="button"
            disabled={downloadingPng}
            onClick={handleDownloadQrPng}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-royalblue bg-white border border-royalblue/40 hover:bg-slate-50 rounded-lg cursor-pointer disabled:opacity-60"
          >
            <Download className="w-3.5 h-3.5" />
            {downloadingPng ? 'Exporting PNG...' : 'Download QR (PNG)'}
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-royalblue hover:bg-royalblue-dark rounded-lg cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Counter Poster
          </button>
        </div>
      </div>

      {/* Mobile / HTTPS Readiness Banner */}
      <div
        className={`no-print rounded-xl border px-4 py-3 text-xs flex flex-wrap items-start justify-between gap-3 ${
          isMobileReady
            ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
            : 'bg-amber-50 border-amber-300 text-amber-950'
        }`}
      >
        <div className="flex items-start gap-2.5">
          {isMobileReady ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          )}
          <div className="space-y-1">
            <p className="font-bold">
              {isMobileReady
                ? 'Mobile Camera Ready (Android & iPhone HTTPS Verified)'
                : 'Warning: Localhost or Non-HTTPS URL Detected — Mobile Phones Cannot Scan Localhost'}
            </p>
            <p className="font-mono break-all text-[11px] opacity-90">Target URL: {counterUrl}</p>
            {!isMobileReady && (
              <p>
                Open <strong>Admin Dashboard → Printers &amp; Diagnostics</strong> to save your permanent public HTTPS domain (for example{' '}
                <code className="font-mono">https://counter.avirajgyansetu.com</code>) before printing this standee.
              </p>
            )}
          </div>
        </div>
      </div>

      <section className="print-only-container bg-white border border-slate-200 rounded-xl p-8 sm:p-10 text-center space-y-6">
        <div className="space-y-1.5 border-b border-slate-200 pb-6">
          <h2 className="text-2xl sm:text-3xl font-extrabold text-royalblue tracking-tight">
            AVIRAJ GYAN SETU
          </h2>
          <p className="text-sm font-semibold text-saffron">
            ज्ञान • सेवा • सफलता | One Stop Solution
          </p>
          <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Document Upload QR Only · Not a UPI Payment QR
          </p>
        </div>

        <div className="space-y-2">
          <h3 className="text-lg sm:text-xl font-bold text-slate-900">
            दस्तावेज़ प्रिंट करने के लिए स्कैन करें / Scan to Upload &amp; Print
          </h3>
          <p className="text-sm text-slate-600">
            PDF, JPG, PNG · आधार कार्ड (Front + Back एक A4 शीट पर) ·{' '}
            <strong className="font-mono tabular-nums text-royalblue">
              {formatRupees(settings?.price_per_sheet_paise ?? 1000)}
            </strong>{' '}
            प्रति A4 शीट
          </p>
        </div>

        <div ref={qrContainerRef} className="inline-block bg-white p-6 rounded-xl border-2 border-royalblue">
          <QRCodeSVG value={counterUrl} size={256} level="H" includeMargin={true} />
        </div>

        <p className="text-xs font-mono text-royalblue break-all">{counterUrl}</p>

        <div className="max-w-md mx-auto text-left text-xs sm:text-sm text-slate-700 space-y-1.5 border-t border-slate-200 pt-5">
          <p>1. मोबाइल कैमरे (Android / iPhone) से ऊपर दिया Document Upload QR स्कैन करें।</p>
          <p>2. अपने दस्तावेज़ (PDF/फ़ोटो/आधार Front+Back) अपलोड करें और अपना Order ID व बिल देखें।</p>
          <p>3. Official UPI QR से भुगतान कर Screenshot जमा करें या काउंटर पर नकद दें — Admin पुष्टि के बाद ही प्रिंट होगा।</p>
        </div>

        <div className="border-t border-slate-200 pt-4 text-xs text-slate-500">
          Website: https://avirajgyansetu.com · WhatsApp: 8875131557
        </div>
      </section>
    </main>
  );
};
