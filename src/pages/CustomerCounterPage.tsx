import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileText,
  IdCard,
  Loader2,
  Plus,
  QrCode,
  Receipt,
  RefreshCw,
  Trash2,
  Upload,
  Wallet,
} from 'lucide-react';
import type { ActiveCustomerOrderSession, PublicSettings } from '../types';
import { apiRequest, formatRupees, formatStatusLabel, getStatusColorClass } from '../lib/api';
import { ReceiptModal } from '../components/ReceiptModal';

interface RegularDocDraft {
  id: string;
  file: File;
  docCategory: 'GENERAL' | 'PAN' | 'CERTIFICATE' | 'MARKSHEET';
  previewUrl: string | null;
}

interface AadhaarPairDraft {
  id: string;
  frontFile: File | null;
  backFile: File | null;
  frontPreview: string | null;
  backPreview: string | null;
}

interface CustomerCounterPageProps {
  activeSession: ActiveCustomerOrderSession | null;
  onSessionChange: (session: ActiveCustomerOrderSession | null) => void;
}

export const CustomerCounterPage: React.FC<CustomerCounterPageProps> = ({
  activeSession,
  onSessionChange,
}) => {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [regularDocs, setRegularDocs] = useState<RegularDocDraft[]>([]);
  const [aadhaarPairs, setAadhaarPairs] = useState<AadhaarPairDraft[]>([]);
  const [copies, setCopies] = useState(1);
  const [printMode, setPrintMode] = useState<'SIMPLEX' | 'DUPLEX'>('SIMPLEX');
  const [customerName, setCustomerName] = useState('');
  const [customerMobile, setCustomerMobile] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');

  const [proofFile, setProofFile] = useState<File | null>(null);
  const [utrRef, setUtrRef] = useState('');
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);

  useEffect(() => {
    apiRequest<PublicSettings>('/api/counter/settings')
      .then((data) => {
        setSettings(data);
        setPrintMode(data.default_print_mode);
      })
      .catch((err) => setErrorMsg(err instanceof Error ? err.message : 'Unable to load counter settings'));
  }, []);

  // Poll live order status every 5 seconds while order is open
  useEffect(() => {
    if (!activeSession) return;
    if (['COMPLETED', 'EXPIRED'].includes(activeSession.order.print_status)) return;

    const timer = setInterval(async () => {
      try {
        const latest = await apiRequest<{
          order: ActiveCustomerOrderSession['order'];
          items: ActiveCustomerOrderSession['items'];
        }>(`/api/counter/orders/${encodeURIComponent(activeSession.order.order_code)}`, {}, {
          customerToken: activeSession.token,
        });
        onSessionChange({
          token: activeSession.token,
          order: latest.order,
          items: latest.items,
        });
      } catch {
        // Transient network hiccup ignored on background poll
      }
    }, 5000);

    return () => clearInterval(timer);
  }, [activeSession?.order.order_code, activeSession?.order.print_status, activeSession?.token, onSessionChange]);

  // Clean up object URLs on unmount
  useEffect(() => {
    return () => {
      regularDocs.forEach((d) => {
        if (d.previewUrl) URL.revokeObjectURL(d.previewUrl);
      });
      aadhaarPairs.forEach((p) => {
        if (p.frontPreview) URL.revokeObjectURL(p.frontPreview);
        if (p.backPreview) URL.revokeObjectURL(p.backPreview);
      });
    };
  }, []);

  const handleAddFiles = (fileList: FileList | null) => {
    if (!fileList) return;
    setErrorMsg('');
    const maxBytes = (settings?.max_file_size_mb ?? 5) * 1024 * 1024;
    const added: RegularDocDraft[] = [];

    for (const file of Array.from(fileList)) {
      if (file.size > maxBytes) {
        setErrorMsg(`"${file.name}" exceeds the ${settings?.max_file_size_mb ?? 5} MB limit.`);
        continue;
      }
      const isImg = file.type.startsWith('image/');
      added.push({
        id: crypto.randomUUID(),
        file,
        docCategory: 'GENERAL',
        previewUrl: isImg ? URL.createObjectURL(file) : null,
      });
    }
    setRegularDocs((prev) => [...prev, ...added]);
  };

  const handleRemoveRegularDoc = (id: string) => {
    setRegularDocs((prev) => {
      const target = prev.find((d) => d.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((d) => d.id !== id);
    });
  };

  const handleAddAadhaarPair = () => {
    setAadhaarPairs((prev) => [
      ...prev,
      { id: crypto.randomUUID(), frontFile: null, backFile: null, frontPreview: null, backPreview: null },
    ]);
  };

  const handleUpdateAadhaarSide = (id: string, side: 'front' | 'back', file: File | null) => {
    setAadhaarPairs((prev) =>
      prev.map((pair) => {
        if (pair.id !== id) return pair;
        if (side === 'front') {
          if (pair.frontPreview) URL.revokeObjectURL(pair.frontPreview);
          return { ...pair, frontFile: file, frontPreview: file ? URL.createObjectURL(file) : null };
        }
        if (pair.backPreview) URL.revokeObjectURL(pair.backPreview);
        return { ...pair, backFile: file, backPreview: file ? URL.createObjectURL(file) : null };
      }),
    );
  };

  const handleRemoveAadhaarPair = (id: string) => {
    setAadhaarPairs((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target?.frontPreview) URL.revokeObjectURL(target.frontPreview);
      if (target?.backPreview) URL.revokeObjectURL(target.backPreview);
      return prev.filter((p) => p.id !== id);
    });
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setInfoMsg('');

    if (regularDocs.length === 0 && aadhaarPairs.length === 0) {
      setErrorMsg('कृपया कम से कम एक दस्तावेज़ अपलोड करें / Please upload at least one document.');
      return;
    }

    for (const pair of aadhaarPairs) {
      if (!pair.frontFile || !pair.backFile) {
        setErrorMsg('आधार कार्ड के लिए Front और Back दोनों फ़ोटो चुनें / Please attach both Front & Back images for Aadhaar.');
        return;
      }
    }

    setSubmitting(true);
    setUploadProgressText('Generating print-ready A4 PDF & counting actual sheets...');

    try {
      const form = new FormData();
      form.append('copies', String(copies));
      form.append('print_mode', printMode);
      if (customerName.trim()) form.append('customer_name', customerName.trim());
      if (customerMobile.trim()) form.append('customer_mobile', customerMobile.trim());

      const manifest: unknown[] = [];
      aadhaarPairs.forEach((pair, idx) => {
        const fKey = `aadhaar_f_${idx}`;
        const bKey = `aadhaar_b_${idx}`;
        form.append(fKey, pair.frontFile!);
        form.append(bKey, pair.backFile!);
        manifest.push({
          kind: 'AADHAAR_PAIR',
          docCategory: 'AADHAAR_PAIR',
          displayName: 'Aadhaar Card (Front + Back)',
          frontField: fKey,
          backField: bKey,
        });
      });

      regularDocs.forEach((doc, idx) => {
        const key = `doc_${idx}`;
        form.append(key, doc.file);
        manifest.push({
          kind: 'SINGLE',
          docCategory: doc.docCategory,
          displayName: doc.file.name,
          fileField: key,
        });
      });

      form.append('manifest', JSON.stringify(manifest));

      const res = await apiRequest<{
        customer_token: string;
        order: ActiveCustomerOrderSession['order'];
        items: ActiveCustomerOrderSession['items'];
      }>('/api/counter/orders', { method: 'POST', body: form });

      onSessionChange({
        token: res.customer_token,
        order: res.order,
        items: res.items,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Document processing failed');
    } finally {
      setSubmitting(false);
      setUploadProgressText('');
    }
  };

  const handleSelectPayment = async (mode: 'UPI_QR' | 'CASH') => {
    if (!activeSession) return;
    setSubmitting(true);
    setErrorMsg('');
    setInfoMsg('');
    try {
      const res = await apiRequest<{
        order: ActiveCustomerOrderSession['order'];
        message: string;
      }>(
        `/api/counter/orders/${encodeURIComponent(activeSession.order.order_code)}/select-payment`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ payment_mode: mode }),
        },
        { customerToken: activeSession.token },
      );
      onSessionChange({ ...activeSession, order: res.order });
      setInfoMsg(res.message);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to select payment mode');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitProof = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession || !proofFile) {
      setErrorMsg('कृपया Payment Screenshot चुनें / Please attach your payment screenshot.');
      return;
    }

    setSubmitting(true);
    setErrorMsg('');
    setInfoMsg('');
    try {
      const form = new FormData();
      form.append('screenshot', proofFile);
      if (utrRef.trim()) form.append('upi_utr_reference', utrRef.trim());

      const res = await apiRequest<{
        order: ActiveCustomerOrderSession['order'];
        message: string;
      }>(
        `/api/counter/orders/${encodeURIComponent(activeSession.order.order_code)}/payment-proof`,
        { method: 'POST', body: form },
        { customerToken: activeSession.token },
      );
      onSessionChange({ ...activeSession, order: res.order });
      setInfoMsg(res.message);
      setProofFile(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Screenshot submission failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyUpi = async () => {
    if (!settings?.business_upi_id) return;
    await navigator.clipboard.writeText(settings.business_upi_id);
    setCopiedUpi(true);
    setTimeout(() => setCopiedUpi(false), 2000);
  };

  const handleResetOrder = () => {
    onSessionChange(null);
    setRegularDocs([]);
    setAadhaarPairs([]);
    setCopies(1);
    setProofFile(null);
    setUtrRef('');
    setErrorMsg('');
    setInfoMsg('');
  };

  const ratePerSheet = settings?.price_per_sheet_paise ?? 1000;
  const order = activeSession?.order ?? null;
  const items = activeSession?.items ?? [];

  return (
    <main className="max-w-5xl mx-auto px-4 sm:px-6 py-8 space-y-8">
      {/* Editorial Brand Header Banner */}
      <section className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 pb-6">
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-saffron tracking-wide">
            ज्ञान • सेवा • सफलता | One Stop Solution
          </p>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-royalblue tracking-tight text-balance">
            QR Document Print Counter / दस्तावेज़ प्रिंट काउंटर
          </h1>
          <p className="text-sm text-slate-600">
            PDF, JPG, PNG या आधार कार्ड अपलोड करें · स्वचालित A4 पेज गणना · 100% Free UPI QR या काउंटर पर नकद भुगतान
          </p>
        </div>

        <div className="text-left md:text-right shrink-0">
          <p className="text-xs text-slate-500">Standard A4 Print Rate / प्रति A4 शीट दर</p>
          <p className="text-2xl font-extrabold font-mono tabular-nums text-royalblue">
            {formatRupees(ratePerSheet)}
            <span className="text-xs font-sans font-medium text-slate-500"> / sheet</span>
          </p>
          <p className="text-xs text-slate-500">Aadhaar Front + Back = 1 A4 sheet</p>
        </div>
      </section>

      {errorMsg && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-lg text-sm font-medium">
          {errorMsg}
        </div>
      )}

      {infoMsg && (
        <div role="status" className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-4 py-3.5 rounded-lg text-sm font-semibold">
          {infoMsg}
        </div>
      )}

      {/* STEP 1: DOCUMENT UPLOAD FORM */}
      {!order && (
        <form onSubmit={handleCreateOrder} className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left 7 cols: Files & Aadhaar Upload */}
          <div className="lg:col-span-7 space-y-6">
            <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-bold text-royalblue">
                  01. दस्तावेज़ अपलोड करें / Upload Documents
                </h2>
                <span className="text-xs text-slate-500 tabular-nums">
                  PDF, JPG, PNG · Max {settings?.max_file_size_mb ?? 5} MB
                </span>
              </div>

              <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-300 hover:border-saffron bg-slate-50/70 rounded-xl p-8 text-center cursor-pointer transition-colors">
                <Upload className="w-7 h-7 text-saffron mb-2.5" />
                <span className="text-sm font-semibold text-royalblue">
                  फ़ाइल चुनें या यहाँ ड्रॉप करें / Select PDF, JPG, or PNG Files
                </span>
                <span className="text-xs text-slate-500 mt-1">
                  PAN Card, Marksheets, Certificates, Multi-page PDFs &amp; Photos
                </span>
                <input
                  type="file"
                  multiple
                  accept=".pdf,.jpg,.jpeg,.png"
                  className="hidden"
                  onChange={(e) => {
                    handleAddFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>

              {regularDocs.length > 0 && (
                <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                  {regularDocs.map((doc) => (
                    <div key={doc.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white">
                      <div className="flex items-center gap-3 min-w-0">
                        {doc.previewUrl ? (
                          <img
                            src={doc.previewUrl}
                            alt={doc.file.name}
                            className="w-10 h-10 object-cover rounded border border-slate-200 shrink-0"
                          />
                        ) : (
                          <div className="w-10 h-10 rounded bg-slate-100 flex items-center justify-center shrink-0">
                            <FileText className="w-5 h-5 text-royalblue" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-slate-900 truncate">{doc.file.name}</p>
                          <p className="text-xs text-slate-500 font-mono tabular-nums">
                            {(doc.file.size / 1024).toFixed(0)} KB
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <select
                          aria-label="Document category"
                          value={doc.docCategory}
                          onChange={(e) =>
                            setRegularDocs((prev) =>
                              prev.map((d) =>
                                d.id === doc.id
                                  ? { ...d, docCategory: e.target.value as RegularDocDraft['docCategory'] }
                                  : d,
                              ),
                            )
                          }
                          className="text-xs border border-slate-200 rounded-md px-2 py-1.5 bg-white text-slate-700"
                        >
                          <option value="GENERAL">General Document (A4)</option>
                          <option value="CERTIFICATE">Govt Application / Certificate</option>
                          <option value="PAN">PAN Card (A4 Copy)</option>
                          <option value="MARKSHEET">Marksheet / Result</option>
                        </select>
                        <button
                          type="button"
                          onClick={() => handleRemoveRegularDoc(doc.id)}
                          className="p-1.5 text-slate-500 hover:text-red-600 rounded-md transition-colors cursor-pointer"
                          aria-label={`Remove ${doc.file.name}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Aadhaar Front + Back Single-Sheet Section */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <h2 className="text-base font-bold text-royalblue flex items-center gap-2">
                    <IdCard className="w-4 h-4 text-saffron" />
                    02. आधार कार्ड (Front + Back एक A4 शीट पर)
                  </h2>
                  <p className="text-xs text-slate-500">
                    दोनों तरफ़ सही अनुपात में एक ही A4 पेज पर सेट होंगे · केवल 1 शीट ({formatRupees(ratePerSheet)}) का शुल्क
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleAddAadhaarPair}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-saffron hover:bg-saffron-dark px-3.5 py-2 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Aadhaar Pair
                </button>
              </div>

              {aadhaarPairs.length === 0 ? (
                <p className="text-xs text-slate-500">
                  आधार कार्ड प्रिंट करने के लिए &quot;Add Aadhaar Pair&quot; पर क्लिक करें और आगे-पीछे की फ़ोटो जोड़ें।
                </p>
              ) : (
                <div className="space-y-4">
                  {aadhaarPairs.map((pair, idx) => (
                    <div key={pair.id} className="border border-slate-200 rounded-lg p-4 space-y-3 bg-slate-50/50">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-royalblue">
                          Aadhaar Card Pair #{idx + 1} · Counts as 1 A4 Sheet
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveAadhaarPair(pair.id)}
                          className="text-xs font-medium text-red-600 hover:underline cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <label className="block bg-white border border-slate-200 rounded-lg p-3 cursor-pointer hover:border-royalblue transition-colors">
                          <span className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Aadhaar Front (JPG / PNG)
                          </span>
                          {pair.frontPreview && (
                            <img
                              src={pair.frontPreview}
                              alt="Aadhaar Front preview"
                              className="w-full h-24 object-contain bg-slate-50 rounded mb-2"
                            />
                          )}
                          <input
                            type="file"
                            accept=".jpg,.jpeg,.png"
                            className="block w-full text-xs text-slate-600"
                            onChange={(e) => handleUpdateAadhaarSide(pair.id, 'front', e.target.files?.[0] || null)}
                          />
                        </label>

                        <label className="block bg-white border border-slate-200 rounded-lg p-3 cursor-pointer hover:border-royalblue transition-colors">
                          <span className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Aadhaar Back (JPG / PNG)
                          </span>
                          {pair.backPreview && (
                            <img
                              src={pair.backPreview}
                              alt="Aadhaar Back preview"
                              className="w-full h-24 object-contain bg-slate-50 rounded mb-2"
                            />
                          )}
                          <input
                            type="file"
                            accept=".jpg,.jpeg,.png"
                            className="block w-full text-xs text-slate-600"
                            onChange={(e) => handleUpdateAadhaarSide(pair.id, 'back', e.target.files?.[0] || null)}
                          />
                        </label>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right 5 cols: Print Options & Submit */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
            <h2 className="text-base font-bold text-royalblue">
              03. प्रिंट विवरण / Print Settings &amp; Details
            </h2>

            <div className="space-y-4 text-sm">
              <div>
                <label htmlFor="copies-input" className="block font-medium text-slate-700 mb-1">
                  Copies / प्रतियाँ (Max {settings?.max_copies ?? 50})
                </label>
                <input
                  id="copies-input"
                  type="number"
                  min={1}
                  max={settings?.max_copies ?? 50}
                  value={copies}
                  onChange={(e) => setCopies(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full border border-slate-300 rounded-lg px-3.5 py-2 font-mono tabular-nums focus:outline-none focus:border-royalblue"
                />
              </div>

              <div>
                <label htmlFor="print-mode-select" className="block font-medium text-slate-700 mb-1">
                  Print Mode / प्रिंट प्रकार
                </label>
                <select
                  id="print-mode-select"
                  value={printMode}
                  onChange={(e) => setPrintMode(e.target.value as 'SIMPLEX' | 'DUPLEX')}
                  className="w-full border border-slate-300 rounded-lg px-3.5 py-2 bg-white focus:outline-none focus:border-royalblue"
                >
                  <option value="SIMPLEX">Single-Sided / एक तरफ़ (Simplex)</option>
                  <option value="DUPLEX">Double-Sided / दोनों तरफ़ (Duplex)</option>
                </select>
              </div>

              <div className="border-t border-slate-200 pt-4 space-y-3">
                <div>
                  <label htmlFor="cust-name" className="block font-medium text-slate-700 mb-1">
                    Customer Name (Optional / वैकल्पिक)
                  </label>
                  <input
                    id="cust-name"
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="आपका नाम लिखें"
                    className="w-full border border-slate-300 rounded-lg px-3.5 py-2 focus:outline-none focus:border-royalblue"
                  />
                </div>
                <div>
                  <label htmlFor="cust-mobile" className="block font-medium text-slate-700 mb-1">
                    Mobile Number (Optional / वैकल्पिक)
                  </label>
                  <input
                    id="cust-mobile"
                    type="tel"
                    value={customerMobile}
                    onChange={(e) => setCustomerMobile(e.target.value)}
                    placeholder="10-digit mobile number"
                    className="w-full border border-slate-300 rounded-lg px-3.5 py-2 font-mono tabular-nums focus:outline-none focus:border-royalblue"
                  />
                </div>
              </div>
            </div>

            <div className="border-t border-slate-200 pt-4 space-y-2 text-xs text-slate-600">
              <div className="flex justify-between">
                <span>Selected files</span>
                <span className="font-mono tabular-nums font-semibold text-slate-900">
                  {regularDocs.length} doc(s) · {aadhaarPairs.length} Aadhaar pair(s)
                </span>
              </div>
              <p className="text-slate-500 leading-relaxed">
                अंतिम बिल सर्वर द्वारा वास्तविक A4 प्रिंट PDF पेज गिनकर तय किया जाएगा ({formatRupees(ratePerSheet)} × शीट × कॉपी)।
              </p>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full bg-royalblue hover:bg-royalblue-dark disabled:opacity-60 text-white font-semibold py-3 px-4 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{uploadProgressText || 'Processing...'}</span>
                </>
              ) : (
                <span>पेज गिनें और बिल देखें / Calculate Bill &amp; Continue</span>
              )}
            </button>
          </div>
        </form>
      )}

      {/* STEP 2 & 3: TRANSPARENT BILL + PAYMENT OPTIONS + LIVE TRACKING */}
      {order && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left 5 cols: Server-Authoritative Transparent Bill & Live Status */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-4">
              <div>
                <p className="text-xs text-slate-500">Order ID / ऑर्डर नंबर</p>
                <p className="text-lg font-mono font-bold text-royalblue tabular-nums">{order.order_code}</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowReceipt(true)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-royalblue border border-slate-300 hover:bg-slate-50 px-3 py-1.5 rounded-lg cursor-pointer"
                >
                  <Receipt className="w-3.5 h-3.5" />
                  Receipt
                </button>
                <button
                  type="button"
                  onClick={handleResetOrder}
                  className="text-xs font-medium text-slate-500 hover:text-red-600 px-2 py-1.5 cursor-pointer"
                >
                  New
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-500">Documents &amp; Actual A4 Sheets</p>
              <ul className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-sm">
                {items.map((it, idx) => (
                  <li key={idx} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="truncate text-slate-800">
                      {it.doc_category === 'AADHAAR_PAIR' ? 'Aadhaar Card (Front + Back)' : it.display_name}
                    </span>
                    <span className="font-mono tabular-nums text-xs font-semibold text-royalblue shrink-0">
                      {it.actual_a4_sheets} A4
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <dl className="space-y-2 text-sm border-t border-slate-200 pt-4">
              <div className="flex justify-between">
                <dt className="text-slate-500">Actual A4 Sheets</dt>
                <dd className="font-mono tabular-nums font-medium">{order.total_a4_sheets}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Copies</dt>
                <dd className="font-mono tabular-nums font-medium">{order.copies}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Rate Per A4 Sheet</dt>
                <dd className="font-mono tabular-nums font-medium">{formatRupees(order.rate_per_sheet_paise)}</dd>
              </div>
              <div className="flex justify-between text-lg font-extrabold text-royalblue border-t border-slate-200 pt-3">
                <dt>कुल राशि / Total Payable</dt>
                <dd className="font-mono tabular-nums text-saffron">{formatRupees(order.total_amount_paise)}</dd>
              </div>
            </dl>

            <div className="border-t border-slate-200 pt-4 space-y-2 text-sm">
              <div className="flex justify-between items-center">
                <span className="text-slate-500">Payment Status</span>
                <span className={getStatusColorClass(order.payment_status)}>
                  {formatStatusLabel(order.payment_status)}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-500">Print Status</span>
                <span className={getStatusColorClass(order.print_status)}>
                  {formatStatusLabel(order.print_status)}
                </span>
              </div>
            </div>

            {order.payment_status === 'PAYMENT_REJECTED' && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3.5 text-sm text-red-900 space-y-1">
                <p className="font-bold">Payment Rejected / भुगतान अस्वीकृत</p>
                <p>{order.payment_rejection_reason}</p>
                <p className="text-xs text-red-700">कृपया सही Payment Screenshot दोबारा अपलोड करें।</p>
              </div>
            )}
          </div>

          {/* Right 7 cols: Payment Mode & Screenshot Proof */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-6">
            {['PAYMENT_APPROVED', 'CASH_RECEIVED'].includes(order.payment_status) ? (
              <div className="py-6 text-center space-y-4">
                <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
                  <Check className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-xl font-bold text-royalblue">
                    भुगतान पुष्टि हो गई / Payment Confirmed
                  </h2>
                  <p className="text-sm text-slate-600">
                    Current Print Status:{' '}
                    <strong className={getStatusColorClass(order.print_status)}>
                      {formatStatusLabel(order.print_status)}
                    </strong>
                  </p>
                </div>
                <div className="flex flex-wrap justify-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowReceipt(true)}
                    className="inline-flex items-center gap-2 bg-royalblue hover:bg-royalblue-dark text-white text-sm font-semibold px-5 py-2.5 rounded-lg cursor-pointer"
                  >
                    <Receipt className="w-4 h-4" />
                    Print / Download Receipt
                  </button>
                  <button
                    type="button"
                    onClick={handleResetOrder}
                    className="text-sm font-semibold text-slate-700 border border-slate-300 hover:bg-slate-50 px-5 py-2.5 rounded-lg cursor-pointer"
                  >
                    Start Another Print Order
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="space-y-1">
                  <h2 className="text-base font-bold text-royalblue">
                    भुगतान का विकल्प चुनें / Select Payment Option (100% Free)
                  </h2>
                  <p className="text-xs text-slate-500">
                    कोई अतिरिक्त शुल्क नहीं · UPI QR भुगतान (Screenshot सत्यापन) या काउंटर पर नकद
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {settings?.upi_enabled && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleSelectPayment('UPI_QR')}
                      className={`py-3.5 px-4 rounded-lg border-2 text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                        order.payment_mode === 'UPI_QR'
                          ? 'bg-royalblue border-royalblue text-white'
                          : 'bg-white border-royalblue/30 text-royalblue hover:bg-slate-50'
                      }`}
                    >
                      <QrCode className="w-4 h-4" />
                      UPI QR PAYMENT
                    </button>
                  )}

                  {settings?.cash_enabled && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleSelectPayment('CASH')}
                      className={`py-3.5 px-4 rounded-lg border-2 text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                        order.payment_mode === 'CASH'
                          ? 'bg-saffron border-saffron text-white'
                          : 'bg-white border-saffron/40 text-saffron hover:bg-orange-50/40'
                      }`}
                    >
                      <Wallet className="w-4 h-4" />
                      CASH AT COUNTER
                    </button>
                  )}
                </div>

                {/* Cash Pending View */}
                {order.payment_mode === 'CASH' && order.payment_status === 'CASH_PENDING' && (
                  <div className="bg-orange-50/70 border border-orange-200 rounded-xl p-6 text-center space-y-2">
                    <p className="text-lg font-extrabold text-saffron">
                      कृपया काउंटर पर नकद भुगतान करें।
                    </p>
                    <p className="text-sm text-slate-700">
                      Order ID: <strong className="font-mono tabular-nums">{order.order_code}</strong> · Amount Due:{' '}
                      <strong className="font-mono tabular-nums">{formatRupees(order.total_amount_paise)}</strong>
                    </p>
                    <p className="text-xs text-slate-600 pt-1">
                      काउंटर पर नकद जमा करने के बाद Admin एक क्लिक में आपका प्रिंट शुरू कर देंगे।
                    </p>
                  </div>
                )}

                {/* Free Static Business UPI QR + Screenshot Upload */}
                {order.payment_mode === 'UPI_QR' && (
                  <div className="border-t border-slate-200 pt-5 space-y-6">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
                      <div className="border border-slate-200 rounded-xl p-4 text-center space-y-3 bg-slate-50/60">
                        {settings?.has_business_qr && settings.business_qr_url ? (
                          <>
                            <img
                              src={settings.business_qr_url}
                              alt="AVIRAJ GYAN SETU Official Business UPI QR"
                              referrerPolicy="no-referrer"
                              className="w-52 h-52 object-contain mx-auto bg-white p-2 rounded-lg border border-slate-200"
                            />
                            <a
                              href={settings.business_qr_url}
                              download="AVIRAJ-GYAN-SETU-UPI-QR.png"
                              className="inline-flex items-center gap-1.5 text-xs font-semibold text-royalblue hover:underline"
                            >
                              <Download className="w-3.5 h-3.5" />
                              Download Official UPI QR
                            </a>
                          </>
                        ) : (
                          <div className="py-10 px-3 text-xs text-amber-800 space-y-1">
                            <p className="font-semibold">Business UPI QR Image Not Uploaded Yet</p>
                            <p className="text-slate-600">
                              Admin can upload the official static UPI QR inside Admin Dashboard → Settings, or you may pay via Cash at Counter.
                            </p>
                          </div>
                        )}
                      </div>

                      <div className="space-y-3.5 text-sm">
                        <div>
                          <p className="text-xs text-slate-500">Exact Payable Amount / सटीक राशि</p>
                          <p className="text-2xl font-extrabold font-mono tabular-nums text-saffron">
                            {formatRupees(order.total_amount_paise)}
                          </p>
                        </div>

                        <div className="border border-slate-200 rounded-lg p-3 bg-slate-50">
                          <p className="text-xs text-slate-500 mb-1">Business UPI ID</p>
                          <div className="flex items-center justify-between gap-2">
                            <code className="font-mono text-xs sm:text-sm font-bold text-royalblue break-all">
                              {settings?.business_upi_id || 'Admin has not set UPI ID yet'}
                            </code>
                            {settings?.business_upi_id && (
                              <button
                                type="button"
                                onClick={handleCopyUpi}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-white bg-royalblue hover:bg-royalblue-dark px-2.5 py-1.5 rounded-md shrink-0 cursor-pointer"
                              >
                                <Copy className="w-3.5 h-3.5" />
                                {copiedUpi ? 'Copied' : 'Copy UPI ID'}
                              </button>
                            )}
                          </div>
                        </div>

                        <ol className="text-xs text-slate-600 space-y-1 list-decimal list-inside leading-relaxed">
                          <li>GPay, PhonePe, Paytm या किसी भी UPI ऐप से भुगतान करें।</li>
                          <li>नीचे भुगतान का Screenshot अपलोड करें।</li>
                          <li>Admin द्वारा बैंक में भुगतान की पुष्टि के बाद Printing शुरू होगी।</li>
                        </ol>
                      </div>
                    </div>

                    {order.payment_status === 'ADMIN_VERIFICATION_PENDING' ? (
                      <div className="bg-amber-50 border border-amber-200 rounded-xl p-5 text-center space-y-2">
                        <p className="font-bold text-amber-950 text-sm sm:text-base">
                          आपका Payment Screenshot प्राप्त हो गया है। Admin द्वारा भुगतान की पुष्टि होने के बाद ही Printing शुरू होगी।
                        </p>
                        <p className="text-xs text-amber-800 inline-flex items-center justify-center gap-1.5">
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          Waiting for manual Admin verification · Page updates automatically
                        </p>
                      </div>
                    ) : (
                      <form onSubmit={handleSubmitProof} className="border-t border-slate-200 pt-5 space-y-4">
                        <h3 className="text-sm font-bold text-royalblue">
                          Upload Payment Screenshot (JPG, JPEG, PNG, PDF · Max 5 MB)
                        </h3>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label htmlFor="proof-file" className="block text-xs font-medium text-slate-600 mb-1">
                              Payment Screenshot / Receipt *
                            </label>
                            <input
                              id="proof-file"
                              type="file"
                              accept=".jpg,.jpeg,.png,.pdf"
                              required
                              onChange={(e) => setProofFile(e.target.files?.[0] || null)}
                              className="block w-full text-xs text-slate-700 border border-slate-300 rounded-lg p-2 bg-white"
                            />
                          </div>

                          <div>
                            <label htmlFor="utr-input" className="block text-xs font-medium text-slate-600 mb-1">
                              UPI Transaction / UTR Reference ID (Optional)
                            </label>
                            <input
                              id="utr-input"
                              type="text"
                              value={utrRef}
                              onChange={(e) => setUtrRef(e.target.value)}
                              placeholder="e.g. 434812345678"
                              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:border-royalblue"
                            />
                          </div>
                        </div>

                        <button
                          type="submit"
                          disabled={submitting}
                          className="w-full sm:w-auto inline-flex items-center justify-center gap-2 bg-saffron hover:bg-saffron-dark disabled:opacity-60 text-white font-semibold text-sm px-6 py-2.5 rounded-lg transition-colors cursor-pointer"
                        >
                          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                          Submit Payment Proof / स्क्रीनशॉट जमा करें
                        </button>
                      </form>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {showReceipt && order && (
        <ReceiptModal order={order} items={items} onClose={() => setShowReceipt(false)} />
      )}
    </main>
  );
};
