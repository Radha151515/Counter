import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  FileUp,
  HeartPulse,
  IdCard,
  Info,
  Link2,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { PVC_DOCUMENT_LABELS, PvcDocumentType } from '../lib/aadhaarPvcEngine';

interface GovDocumentServicesProps {
  onImportToPvcStudio: (docType: PvcDocumentType, file?: File, sourceNote?: string) => void;
}

type ServiceTab = 'AADHAAR' | 'PAN' | 'PAN_LINK' | 'ABHA' | 'OTHER_IDS';

interface MaskedSessionEntry {
  id: number;
  time: string;
  service: string;
  maskedRef: string;
  consentConfirmed: boolean;
}

const UIDAI_DOWNLOAD_URL = 'https://myaadhaar.uidai.gov.in/genricDownloadAadhaar/en';
const INCOME_TAX_PORTAL_URL = 'https://www.incometax.gov.in/';
const ABHA_PORTAL_URL = 'https://abha.abdm.gov.in/abha/v3';

export function maskAadhaarNumber(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 12);
  if (digits.length === 0) return 'Not entered';
  if (digits.length <= 4) return `XXXX-XXXX-${digits.padStart(4, 'X')}`;
  return `XXXX-XXXX-${digits.slice(-4)}`;
}

export function maskPanNumber(raw: string): string {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
  if (clean.length === 0) return 'Not entered';
  if (clean.length <= 4) return `XXXXXX${clean}`;
  return `XXXXX${clean.slice(5)}`;
}

const WORKFLOW_STEPS = [
  'Open Official Service',
  'Customer Authentication (OTP)',
  'Download Official Document',
  'Import into PVC Studio',
  'Auto Detect & Crop',
  'Front/Back Preview',
  'Admin Approval',
  'High-Quality JPG / PDF',
];

export const GovDocumentServices: React.FC<GovDocumentServicesProps> = ({ onImportToPvcStudio }) => {
  const [activeService, setActiveService] = useState<ServiceTab>('AADHAAR');

  // 1. Aadhaar Direct Download state (strictly local memory, cleared on reset/unmount)
  const [aadhaarInput, setAadhaarInput] = useState('');
  const [aadhaarConsent, setAadhaarConsent] = useState(false);

  // 2. PAN Direct Services state (A: Existing e-PAN, B: New Instant e-PAN)
  const [panExistingConsent, setPanExistingConsent] = useState(false);
  const [panNewConsent, setPanNewConsent] = useState(false);
  const [eligNoExistingPan, setEligNoExistingPan] = useState(false);
  const [eligValidAadhaarMobile, setEligValidAadhaarMobile] = useState(false);
  const [eligAdultIndividual, setEligAdultIndividual] = useState(false);

  // 3. PAN / Aadhaar Link Verification state
  const [panLinkConsent, setPanLinkConsent] = useState(false);
  const [panLinkInput, setPanLinkInput] = useState('');

  // 4. ABHA Direct Services state
  const [abhaConsent, setAbhaConsent] = useState(false);
  const [abhaActionMode, setAbhaActionMode] = useState<'CREATE' | 'LOGIN' | 'RECOVER' | 'DOWNLOAD'>('DOWNLOAD');

  // 5. Other IDs quick handoff state
  const [otherDocType, setOtherDocType] = useState<PvcDocumentType>('JAN_AADHAAR');

  // Masked in-memory session activity log (zero full PII, zero OTP, zero DB persistence)
  const [sessionLog, setSessionLog] = useState<MaskedSessionEntry[]>([]);

  // Automatic memory cleanup on unmount
  useEffect(() => {
    return () => {
      setAadhaarInput('');
      setPanLinkInput('');
      setSessionLog([]);
    };
  }, []);

  const appendMaskedLog = (service: string, maskedRef: string) => {
    setSessionLog((prev) => [
      {
        id: Date.now() + Math.floor(Math.random() * 1000),
        time: new Date().toLocaleTimeString('en-IN'),
        service,
        maskedRef,
        consentConfirmed: true,
      },
      ...prev.slice(0, 14),
    ]);
  };

  const resetAllInputs = () => {
    setAadhaarInput('');
    setAadhaarConsent(false);
    setPanExistingConsent(false);
    setPanNewConsent(false);
    setEligNoExistingPan(false);
    setEligValidAadhaarMobile(false);
    setEligAdultIndividual(false);
    setPanLinkConsent(false);
    setPanLinkInput('');
    setAbhaConsent(false);
    setSessionLog([]);
  };

  const handleFileImport = (docType: PvcDocumentType, serviceLabel: string, maskedRef: string, file?: File) => {
    if (!file) return;
    appendMaskedLog(`${serviceLabel} → Imported to PVC Studio`, maskedRef);
    onImportToPvcStudio(
      docType,
      file,
      `Imported official ${PVC_DOCUMENT_LABELS[docType].label} locally. Unlock PDF if protected, then review Auto-Crop.`,
    );
  };

  const aadhaarDigits = aadhaarInput.replace(/\D/g, '').slice(0, 12);
  const aadhaarReady = aadhaarConsent && (aadhaarDigits.length === 0 || aadhaarDigits.length === 12);
  const panNewEligible = eligNoExistingPan && eligValidAadhaarMobile && eligAdultIndividual && panNewConsent;

  return (
    <section className="space-y-6">
      {/* Module Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-semibold text-saffron">
            Admin-Only Compliant Official Portal Handoff · Consent-Based · Zero OTP Storage
          </p>
          <h2 className="text-lg sm:text-xl font-extrabold text-royalblue tracking-tight">
            Direct Government Document Services / सरकारी दस्तावेज़ सेवाएँ
          </h2>
          <p className="text-xs sm:text-sm text-slate-600">
            ग्राहक की सहमति से आधिकारिक UIDAI, Income Tax और ABHA पोर्टल खोलें, OTP सत्यापन पोर्टल पर पूरा करवाएँ और डाउनलोड दस्तावेज़ सीधे PVC Auto-Crop Studio में इम्पोर्ट करें।
          </p>
        </div>

        <button
          type="button"
          onClick={resetAllInputs}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm font-semibold text-red-700 bg-white border border-slate-300 hover:bg-red-50 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Trash2 className="w-4 h-4" />
          Clear Session Data
        </button>
      </div>

      {/* Unified Document Workflow Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-bold text-royalblue">Unified Official Document Workflow</span>
          <span className="text-slate-500">
            Supports Aadhaar · PAN · ABHA · Jan Aadhaar · RC · DL · Farmer ID · Other IDs
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-slate-700">
          {WORKFLOW_STEPS.map((step, idx) => (
            <React.Fragment key={step}>
              <span className="px-2 py-1 bg-slate-100 rounded text-slate-800 whitespace-nowrap">
                {idx + 1}. {step}
              </span>
              {idx < WORKFLOW_STEPS.length - 1 && (
                <ArrowRight className="w-3 h-3 text-slate-400 shrink-0" />
              )}
            </React.Fragment>
          ))}
        </div>
      </div>

      {/* Compliance Guardrail Banner */}
      <div className="bg-blue-50/60 border border-blue-200 rounded-xl px-4 py-3 flex items-start gap-2.5 text-xs text-royalblue">
        <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          <strong>Strict Official Portal Compliance:</strong> Customer OTP, CAPTCHA, login, and DigiLocker verification occur exclusively on the official Government of India portals. AVIRAJ Counter never collects OTPs, never saves PDF passwords, never scrapes portals, and masks sensitive IDs in local session memory.
        </p>
      </div>

      {/* Service Selector Tabs */}
      <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-xl text-xs font-semibold">
        {(
          [
            ['AADHAAR', 'Aadhaar Direct Download'],
            ['PAN', 'PAN Direct Services'],
            ['PAN_LINK', 'PAN / Aadhaar Link Verification'],
            ['ABHA', 'ABHA Direct Services'],
            ['OTHER_IDS', 'Jan Aadhaar · RC · DL · Farmer ID'],
          ] as Array<[ServiceTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setActiveService(key)}
            className={`px-3.5 py-2 rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              activeService === key ? 'bg-white text-royalblue shadow-xs' : 'text-slate-700 hover:text-royalblue'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Main Service Panel (8 cols) */}
        <div className="lg:col-span-8 space-y-6">
          {/* 1. AADHAAR DIRECT DOWNLOAD */}
          {activeService === 'AADHAAR' && (
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
              <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
                <div>
                  <h3 className="text-base font-bold text-royalblue flex items-center gap-2">
                    <IdCard className="w-5 h-5 text-saffron" />
                    Aadhaar Direct Download / आधार सीधे डाउनलोड करें
                  </h3>
                  <p className="text-xs text-slate-600 mt-1">
                    Official UIDAI Portal → Customer completes OTP on UIDAI → Download e-Aadhaar PDF → Import into PVC Studio for local unlock &amp; auto-crop.
                  </p>
                </div>
              </div>

              <div className="space-y-4 text-sm">
                <div>
                  <label htmlFor="gov-aadhaar-num" className="block text-xs font-semibold text-slate-700 mb-1">
                    Customer 12-Digit Aadhaar Number (Optional Reference · Masked Locally, Never Saved)
                  </label>
                  <input
                    id="gov-aadhaar-num"
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={14}
                    value={aadhaarInput}
                    onChange={(e) => setAadhaarInput(e.target.value.replace(/[^\d\s-]/g, '').slice(0, 14))}
                    placeholder="Enter 12-digit Aadhaar (optional for masked log)"
                    className="w-full sm:w-80 border border-slate-300 rounded-lg px-3.5 py-2 text-sm font-mono focus:outline-none focus:border-royalblue"
                  />
                  <p className="text-[11px] text-slate-500 mt-1 font-mono">
                    Masked Preview: <strong>{maskAadhaarNumber(aadhaarInput)}</strong>
                    {aadhaarDigits.length > 0 && aadhaarDigits.length !== 12 && (
                      <span className="text-amber-700 ml-2">Enter full 12 digits or leave blank</span>
                    )}
                  </p>
                </div>

                <label className="flex items-start gap-2.5 p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={aadhaarConsent}
                    onChange={(e) => setAadhaarConsent(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    <strong>Customer Consent Confirmed / ग्राहक सहमति:</strong> Customer is physically present and consents to downloading their own e-Aadhaar via official UIDAI OTP verification for printing at AVIRAJ GYAN SETU. No OTP will be saved in AVIRAJ Counter.
                  </span>
                </label>

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  {aadhaarReady ? (
                    <a
                      href={UIDAI_DOWNLOAD_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => appendMaskedLog('Opened Official UIDAI e-Aadhaar Portal', maskAadhaarNumber(aadhaarInput))}
                      className="inline-flex items-center gap-2 bg-royalblue hover:bg-royalblue-dark text-white text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg transition-colors"
                    >
                      <ExternalLink className="w-4 h-4" />
                      Open Official UIDAI Download Aadhaar
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled
                      className="inline-flex items-center gap-2 bg-slate-300 text-slate-600 text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg cursor-not-allowed"
                    >
                      <Lock className="w-4 h-4" />
                      Confirm Consent to Open UIDAI Portal
                    </button>
                  )}

                  <label className="inline-flex items-center gap-2 bg-saffron hover:bg-saffron-dark text-white text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg cursor-pointer transition-colors">
                    <FileUp className="w-4 h-4" />
                    Import Downloaded e-Aadhaar PDF into PVC Studio
                    <input
                      type="file"
                      accept=".pdf,.jpg,.jpeg,.png"
                      className="hidden"
                      onChange={(e) => {
                        handleFileImport('AADHAAR', 'Aadhaar e-PDF', maskAadhaarNumber(aadhaarInput), e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>

                <div className="border-t border-slate-200 pt-3 text-xs text-slate-600 space-y-1">
                  <p className="font-semibold text-slate-800">Step-by-Step Counter Checklist:</p>
                  <ol className="list-decimal list-inside space-y-0.5">
                    <li>Open official UIDAI link (`myaadhaar.uidai.gov.in`) and let customer enter Aadhaar/VID + Captcha + UIDAI OTP.</li>
                    <li>Download the official e-Aadhaar PDF onto this PC.</li>
                    <li>Click <strong>Import Downloaded e-Aadhaar PDF into PVC Studio</strong> above to unlock locally, auto-strip extra borders, and export 600 DPI JPG &amp; print-ready PDF.</li>
                  </ol>
                </div>
              </div>
            </div>
          )}

          {/* 2. PAN DIRECT SERVICES (A: Existing e-PAN + B: New Instant e-PAN) */}
          {activeService === 'PAN' && (
            <div className="space-y-5">
              {/* Option A: Existing e-PAN */}
              <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                <div className="border-b border-slate-200 pb-3">
                  <h3 className="text-base font-bold text-royalblue">
                    A. Existing e-PAN Status &amp; Download / मौजूदा ई-पैन डाउनलोड
                  </h3>
                  <p className="text-xs text-slate-600 mt-1">
                    Use the official Income Tax e-Filing portal for Aadhaar-based Instant e-PAN status &amp; download (where supported), then import into PVC Studio.
                  </p>
                </div>

                <label className="flex items-start gap-2.5 p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={panExistingConsent}
                    onChange={(e) => setPanExistingConsent(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    <strong>Customer Consent Confirmed:</strong> Customer consents to check/download their existing e-PAN directly on the official Income Tax portal using their own Aadhaar/OTP authentication.
                  </span>
                </label>

                <div className="flex flex-wrap items-center gap-3">
                  {panExistingConsent ? (
                    <a
                      href={INCOME_TAX_PORTAL_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => appendMaskedLog('Opened Official Income Tax Portal (Existing e-PAN)', 'PAN-PORTAL')}
                      className="inline-flex items-center gap-2 bg-royalblue hover:bg-royalblue-dark text-white text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg"
                    >
                      <ExternalLink className="w-4 h-4" />
                      Open Official Income Tax Portal
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled
                      className="inline-flex items-center gap-2 bg-slate-300 text-slate-600 text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg cursor-not-allowed"
                    >
                      <Lock className="w-4 h-4" />
                      Confirm Consent to Open Portal
                    </button>
                  )}

                  <label className="inline-flex items-center gap-2 bg-saffron hover:bg-saffron-dark text-white text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg cursor-pointer">
                    <FileUp className="w-4 h-4" />
                    Import Downloaded e-PAN into PVC Studio
                    <input
                      type="file"
                      accept=".pdf,.jpg,.jpeg,.png"
                      className="hidden"
                      onChange={(e) => {
                        handleFileImport('PAN', 'Existing e-PAN', 'e-PAN-PDF', e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>
              </div>

              {/* Option B: New Instant e-PAN with Official Eligibility Check */}
              <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                <div className="border-b border-slate-200 pb-3">
                  <h3 className="text-base font-bold text-royalblue flex items-center gap-2">
                    <UserCheck className="w-5 h-5 text-saffron" />
                    B. New Instant e-PAN Application (Eligibility Gate) / नया इंस्टेंट ई-पैन
                  </h3>
                  <p className="text-xs text-slate-600 mt-1">
                    Only eligible individuals who have never been allotted a PAN before may apply for Instant e-PAN via Aadhaar OTP &amp; required DigiLocker verification on the official portal.
                  </p>
                </div>

                <div className="space-y-2.5 text-xs bg-slate-50 border border-slate-200 rounded-lg p-4">
                  <p className="font-bold text-slate-800">Official Eligibility Verification Checklist (All Required):</p>
                  <label className="flex items-start gap-2 cursor-pointer text-slate-700">
                    <input
                      type="checkbox"
                      checked={eligNoExistingPan}
                      onChange={(e) => setEligNoExistingPan(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>Applicant has <strong>NOT</strong> already been allotted a PAN previously (holding two PANs is an offense under Section 272B of the Income-tax Act).</span>
                  </label>
                  <label className="flex items-start gap-2 cursor-pointer text-slate-700">
                    <input
                      type="checkbox"
                      checked={eligValidAadhaarMobile}
                      onChange={(e) => setEligValidAadhaarMobile(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>Applicant holds a valid Aadhaar with up-to-date details and an active mobile number linked to Aadhaar for UIDAI OTP &amp; DigiLocker verification.</span>
                  </label>
                  <label className="flex items-start gap-2 cursor-pointer text-slate-700">
                    <input
                      type="checkbox"
                      checked={eligAdultIndividual}
                      onChange={(e) => setEligAdultIndividual(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>Applicant is an adult individual taxpayer (not a minor or excluded entity) satisfying official Income Tax Instant e-PAN rules.</span>
                  </label>
                  <label className="flex items-start gap-2 cursor-pointer text-slate-800 pt-1 border-t border-slate-200">
                    <input
                      type="checkbox"
                      checked={panNewConsent}
                      onChange={(e) => setPanNewConsent(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span><strong>Customer Consent Confirmed:</strong> Customer consents to apply for New Instant e-PAN on `incometax.gov.in` with their own OTP/DigiLocker verification.</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  {panNewEligible ? (
                    <a
                      href={INCOME_TAX_PORTAL_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => appendMaskedLog('Opened Official Income Tax Portal (New Instant e-PAN)', 'ELIGIBLE-VERIFIED')}
                      className="inline-flex items-center gap-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      Eligibility Met — Open Official Income Tax Portal
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled
                      className="inline-flex items-center gap-2 bg-slate-300 text-slate-600 text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg cursor-not-allowed"
                    >
                      <Lock className="w-4 h-4" />
                      Complete Eligibility Checklist &amp; Consent First
                    </button>
                  )}

                  <label className="inline-flex items-center gap-2 bg-saffron hover:bg-saffron-dark text-white text-xs sm:text-sm font-bold px-4 py-2.5 rounded-lg cursor-pointer">
                    <FileUp className="w-4 h-4" />
                    Import Generated e-PAN into PVC Studio
                    <input
                      type="file"
                      accept=".pdf,.jpg,.jpeg,.png"
                      className="hidden"
                      onChange={(e) => {
                        handleFileImport('PAN', 'New Instant e-PAN', 'NEW-ePAN-PDF', e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* 3. PAN / AADHAAR LINK VERIFICATION */}
          {activeService === 'PAN_LINK' && (
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
              <div className="border-b border-slate-200 pb-3">
                <h3 className="text-base font-bold text-royalblue flex items-center gap-2">
                  <Link2 className="w-5 h-5 text-saffron" />
                  PAN / Aadhaar Link Verification / पैन-आधार लिंक जाँच
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  Check permitted PAN-Aadhaar linking status directly on the official Income Tax portal (`Link Aadhaar Status`).
                </p>
              </div>

              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3.5 flex items-start gap-2.5 text-xs text-amber-950">
                <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-bold">Important Legal &amp; Privacy Notice:</p>
                  <p>
                    This service checks <strong>permitted PAN-Aadhaar link status only</strong> on the official Income Tax portal. It does <strong>not</strong> promise to reveal or retrieve an unknown PAN number from Aadhaar alone, never scrapes government databases, and never calls unauthorized third-party databases.
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <div>
                  <label htmlFor="pan-link-ref" className="block text-xs font-semibold text-slate-700 mb-1">
                    Optional PAN Reference (Masked Locally for Session Log Only)
                  </label>
                  <input
                    id="pan-link-ref"
                    type="password"
                    autoComplete="off"
                    maxLength={10}
                    value={panLinkInput}
                    onChange={(e) => setPanLinkInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10))}
                    placeholder="Optional 10-char PAN"
                    className="w-full sm:w-64 border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:border-royalblue"
                  />
                  <p className="text-[11px] text-slate-500 mt-1 font-mono">
                    Masked Ref: <strong>{maskPanNumber(panLinkInput)}</strong>
                  </p>
                </div>

                <label className="flex items-start gap-2.5 p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={panLinkConsent}
                    onChange={(e) => setPanLinkConsent(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    <strong>Customer Consent Confirmed:</strong> Customer consents to check PAN-Aadhaar linking status on the official Income Tax Department portal.
                  </span>
                </label>

                <div className="flex flex-wrap items-center gap-3">
                  {panLinkConsent ? (
                    <a
                      href={INCOME_TAX_PORTAL_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => appendMaskedLog('Opened Official Income Tax PAN-Aadhaar Link Service', maskPanNumber(panLinkInput))}
                      className="inline-flex items-center gap-2 bg-royalblue hover:bg-royalblue-dark text-white text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg"
                    >
                      <ExternalLink className="w-4 h-4" />
                      Open Official PAN-Aadhaar Link Services
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled
                      className="inline-flex items-center gap-2 bg-slate-300 text-slate-600 text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg cursor-not-allowed"
                    >
                      <Lock className="w-4 h-4" />
                      Confirm Consent to Open Official Service
                    </button>
                  )}
                </div>
              </div>

              {/* Authorized API Status Panel (Disabled until authorized provider credentials exist) */}
              <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/70 space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-800 flex items-center gap-1.5">
                    <Info className="w-4 h-4 text-royalblue" />
                    Authorized Verification API Status
                  </span>
                  <span className="font-mono font-semibold text-amber-800">
                    DISABLED · Official Portal Handoff Active
                  </span>
                </div>
                <p className="text-slate-600 leading-relaxed">
                  Direct API verification remains intentionally disabled until an authorized government/Protean/NSDL provider agreement and verified API credentials are configured on the server. Official portal handoff above is active and compliant.
                </p>
              </div>
            </div>
          )}

          {/* 4. ABHA DIRECT SERVICES */}
          {activeService === 'ABHA' && (
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
              <div className="border-b border-slate-200 pb-3">
                <h3 className="text-base font-bold text-royalblue flex items-center gap-2">
                  <HeartPulse className="w-5 h-5 text-saffron" />
                  ABHA Direct Services (ABDM) / आभा हेल्थ कार्ड सेवाएँ
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  Create ABHA, Login, Search/Recover ABHA using official ABDM portal (`abha.abdm.gov.in/abha/v3`), download ABHA Card, and import into PVC Studio.
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-semibold">
                {(
                  [
                    ['CREATE', 'Create ABHA'],
                    ['LOGIN', 'Existing ABHA Login'],
                    ['RECOVER', 'Search / Recover ABHA'],
                    ['DOWNLOAD', 'Download ABHA Card'],
                  ] as const
                ).map(([code, label]) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setAbhaActionMode(code)}
                    className={`px-3 py-2.5 rounded-lg border text-center transition-colors cursor-pointer ${
                      abhaActionMode === code
                        ? 'bg-royalblue text-white border-royalblue'
                        : 'bg-white text-slate-700 border-slate-300 hover:border-royalblue'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <label className="flex items-start gap-2.5 p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={abhaConsent}
                  onChange={(e) => setAbhaConsent(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  <strong>Customer Consent Confirmed:</strong> Customer consents to authenticate on the official ABDM ABHA portal using Aadhaar/Mobile OTP to {abhaActionMode.toLowerCase()} their ABHA account and download their ABHA card for printing.
                </span>
              </label>

              <div className="flex flex-wrap items-center gap-3">
                {abhaConsent ? (
                  <a
                    href={ABHA_PORTAL_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => appendMaskedLog(`Opened Official ABHA Portal (${abhaActionMode})`, 'ABDM-V3')}
                    className="inline-flex items-center gap-2 bg-royalblue hover:bg-royalblue-dark text-white text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg"
                  >
                    <ExternalLink className="w-4 h-4" />
                    Open Official ABHA Portal ({abhaActionMode === 'CREATE' ? 'Create ABHA' : abhaActionMode === 'LOGIN' ? 'ABHA Login' : abhaActionMode === 'RECOVER' ? 'Recover ABHA' : 'Download ABHA Card'})
                  </a>
                ) : (
                  <button
                    type="button"
                    disabled
                    className="inline-flex items-center gap-2 bg-slate-300 text-slate-600 text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg cursor-not-allowed"
                  >
                    <Lock className="w-4 h-4" />
                    Confirm Consent to Open ABHA Portal
                  </button>
                )}

                <label className="inline-flex items-center gap-2 bg-saffron hover:bg-saffron-dark text-white text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg cursor-pointer">
                  <FileUp className="w-4 h-4" />
                  Import ABHA Card into PVC Studio
                  <input
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png"
                    className="hidden"
                    onChange={(e) => {
                      handleFileImport('ABHA', 'ABHA Card', 'ABHA-CARD', e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            </div>
          )}

          {/* 5. OTHER OFFICIAL IDs (JAN AADHAAR, RC, DL, FARMER ID, OTHER) */}
          {activeService === 'OTHER_IDS' && (
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
              <div className="border-b border-slate-200 pb-3">
                <h3 className="text-base font-bold text-royalblue">
                  Other Official ID Cards → Direct PVC Auto-Crop Import
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  Import downloaded official Jan Aadhaar, Vehicle RC, Driving Licence (DL), Farmer ID, or any other ID card PDF/image directly into the PVC Auto-Crop Studio.
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs font-semibold">
                {(['JAN_AADHAAR', 'RC', 'DL', 'FARMER_ID', 'OTHER_ID'] as PvcDocumentType[]).map((dt) => (
                  <button
                    key={dt}
                    type="button"
                    onClick={() => setOtherDocType(dt)}
                    className={`p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                      otherDocType === dt
                        ? 'bg-royalblue text-white border-royalblue'
                        : 'bg-white text-slate-800 border-slate-300 hover:border-royalblue'
                    }`}
                  >
                    <div>{PVC_DOCUMENT_LABELS[dt].label}</div>
                    <div className={`text-[11px] mt-0.5 ${otherDocType === dt ? 'text-blue-100' : 'text-slate-500'}`}>
                      {PVC_DOCUMENT_LABELS[dt].hi}
                    </div>
                  </button>
                ))}
              </div>

              <label className="inline-flex items-center gap-2 bg-saffron hover:bg-saffron-dark text-white text-xs sm:text-sm font-bold px-5 py-2.5 rounded-lg cursor-pointer">
                <FileUp className="w-4 h-4" />
                Import {PVC_DOCUMENT_LABELS[otherDocType].label} into PVC Auto-Crop Studio
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png"
                  className="hidden"
                  onChange={(e) => {
                    handleFileImport(
                      otherDocType,
                      PVC_DOCUMENT_LABELS[otherDocType].label,
                      PVC_DOCUMENT_LABELS[otherDocType].slug.toUpperCase(),
                      e.target.files?.[0],
                    );
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
          )}
        </div>

        {/* Right Column (4 cols): Masked Local Session Log & Compliance Summary */}
        <div className="lg:col-span-4 space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <h3 className="text-sm font-bold text-royalblue">Masked Session Activity</h3>
              <span className="text-[11px] font-mono text-slate-500">Memory-Only</span>
            </div>

            {sessionLog.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">
                No portal launches or imports in this session yet. Full IDs, OTPs, and PDF passwords are never recorded.
              </p>
            ) : (
              <ul className="divide-y divide-slate-200 text-xs">
                {sessionLog.map((entry) => (
                  <li key={entry.id} className="py-2.5 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">{entry.service}</span>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">{entry.time}</span>
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      Ref: {entry.maskedRef} · Consent: Confirmed
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2.5 text-xs text-slate-600">
            <h3 className="text-sm font-bold text-royalblue">Official Portal Links</h3>
            <ul className="space-y-1.5 font-mono text-[11px]">
              <li>
                UIDAI: <span className="text-royalblue break-all">myaadhaar.uidai.gov.in</span>
              </li>
              <li>
                Income Tax: <span className="text-royalblue break-all">www.incometax.gov.in</span>
              </li>
              <li>
                ABHA (ABDM): <span className="text-royalblue break-all">abha.abdm.gov.in/abha/v3</span>
              </li>
            </ul>
            <p className="pt-1 text-slate-500 leading-relaxed">
              Need to prepare a downloaded PDF right away? Use any orange <strong>Import into PVC Studio</strong> button above to auto-detect borders and export 600 DPI JPG or A4 Print PDF.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
};
