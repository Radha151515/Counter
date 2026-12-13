import React, { useEffect, useState } from 'react';
import { Printer, Copy, Check } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import type { PublicSettings } from '../types';
import { apiRequest, formatRupees } from '../lib/api';

export const CounterQrPosterPage: React.FC = () => {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const counterUrl = typeof window !== 'undefined' ? window.location.origin : 'https://counter.avirajgyansetu.com';

  useEffect(() => {
    apiRequest<PublicSettings>('/api/counter/settings')
      .then(setSettings)
      .catch(() => {});
  }, []);

  const handleCopyLink = async () => {
    await navigator.clipboard.writeText(counterUrl);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2000);
  };

  return (
    <main className="max-w-3xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-extrabold text-royalblue">Counter Scan QR Standee</h1>
          <p className="text-sm text-slate-600">
            Print and place this QR code at your counter desk so walk-in customers can upload documents directly from their mobile phone.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleCopyLink}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
          >
            {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedUrl ? 'Link Copied' : 'Copy Link'}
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

      <section className="print-only-container bg-white border border-slate-200 rounded-xl p-8 sm:p-10 text-center space-y-6">
        <div className="space-y-1.5 border-b border-slate-200 pb-6">
          <h2 className="text-2xl sm:text-3xl font-extrabold text-royalblue tracking-tight">
            AVIRAJ GYAN SETU
          </h2>
          <p className="text-sm font-semibold text-saffron">
            ज्ञान • सेवा • सफलता | One Stop Solution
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

        <div className="inline-block bg-white p-5 rounded-xl border-2 border-royalblue">
          <QRCodeSVG value={counterUrl} size={240} level="H" includeMargin={false} />
        </div>

        <div className="max-w-md mx-auto text-left text-xs sm:text-sm text-slate-700 space-y-1.5 border-t border-slate-200 pt-5">
          <p>1. मोबाइल कैमरे या QR Scanner से ऊपर दिया कोड स्कैन करें।</p>
          <p>2. अपने दस्तावेज़ (PDF/फ़ोटो/आधार Front+Back) अपलोड करें और बिल देखें।</p>
          <p>3. UPI QR से भुगतान कर Screenshot जमा करें या काउंटर पर नकद दें।</p>
        </div>

        <div className="border-t border-slate-200 pt-4 text-xs text-slate-500">
          Website: https://avirajgyansetu.com · WhatsApp: 8875131557
        </div>
      </section>
    </main>
  );
};
