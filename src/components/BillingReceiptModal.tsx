import React, { useMemo, useState } from 'react';
import { Printer, X } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { BarcodeSvg } from './BarcodeSvg';
import {
  AVIRAJ_WHATSAPP,
  buildUpiPaymentUri,
  OFFICIAL_FALLBACK_UPI_ID,
  OFFICIAL_FALLBACK_UPI_NAME,
} from '../lib/barcode';

export interface ReceiptInvoice {
  id: number;
  invoice_number: string;
  barcode_code: string;
  customer_name: string;
  customer_mobile?: string | null;
  subtotal_paise: number;
  discount_paise: number;
  discount_reason?: string | null;
  tax_paise: number;
  total_amount_paise: number;
  paid_verified_paise: number;
  pending_verify_paise: number;
  balance_due_paise: number;
  payment_state: 'UNPAID' | 'PENDING_VERIFICATION' | 'PARTIAL' | 'PAID';
  upi_id_snapshot?: string;
  upi_payee_name_snapshot?: string;
  reprint_count: number;
  invoice_date: string;
  created_at: string;
}

export interface ReceiptLineItem {
  id?: number;
  item_name: string;
  quantity: number;
  unit_label?: string;
  unit_rate_paise: number;
  tax_rate_bps?: number;
  line_subtotal_paise: number;
  line_tax_paise: number;
  line_total_paise: number;
}

export interface ReceiptPayment {
  id: number;
  payment_code: string;
  payment_mode: 'CASH' | 'UPI_QR';
  amount_paise: number;
  utr_reference?: string | null;
  verification_status: 'PENDING_VERIFICATION' | 'CASH_CONFIRMED' | 'UPI_VERIFIED' | 'REJECTED';
  created_at: string;
}

interface BillingReceiptModalProps {
  invoice: ReceiptInvoice;
  items: ReceiptLineItem[];
  payments: ReceiptPayment[];
  upiConfig?: { upi_id: string; payee_name: string; static_qr_url: string };
  token: string;
  onReprinted?: (reprintCount: number) => void;
  onClose: () => void;
}

function fmtRs(paise: number): string {
  return `₹${((paise || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const BillingReceiptModal: React.FC<BillingReceiptModalProps> = ({
  invoice,
  items,
  payments,
  upiConfig,
  token,
  onReprinted,
  onClose,
}) => {
  const [printing, setPrinting] = useState(false);
  const [reprintCount, setReprintCount] = useState(invoice.reprint_count || 0);

  const upiId = upiConfig?.upi_id || invoice.upi_id_snapshot || OFFICIAL_FALLBACK_UPI_ID;
  const payeeName = upiConfig?.payee_name || invoice.upi_payee_name_snapshot || OFFICIAL_FALLBACK_UPI_NAME;

  const upiUri = useMemo(
    () =>
      buildUpiPaymentUri({
        upiId,
        payeeName,
        amountPaise: invoice.balance_due_paise,
        invoiceNumber: invoice.invoice_number,
      }),
    [upiId, payeeName, invoice.balance_due_paise, invoice.invoice_number],
  );

  const handlePrint = async () => {
    setPrinting(true);
    try {
      const resp = await fetch(`/api/admin/billing/invoices/${invoice.id}/reprint`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.ok) {
        const json = await resp.json();
        const nextCount = Number(json.invoice?.reprint_count ?? reprintCount + 1);
        setReprintCount(nextCount);
        onReprinted?.(nextCount);
      }
    } catch {
      // Allow printing even if logging fails transiently, while never creating a payment entry
    } finally {
      setPrinting(false);
      setTimeout(() => window.print(), 80);
    }
  };

  const verifiedModes = Array.from(
    new Set(
      payments
        .filter((p) => p.verification_status === 'CASH_CONFIRMED' || p.verification_status === 'UPI_VERIFIED')
        .map((p) => (p.payment_mode === 'UPI_QR' ? 'UPI' : 'CASH')),
    ),
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Billing Invoice Receipt"
    >
      <div className="bg-white rounded-xl max-w-md w-full border border-slate-200 shadow-2xl overflow-hidden my-auto print-only-container">
        <div className="no-print flex items-center justify-between px-5 py-3 bg-[#1E3A8A] text-white">
          <span className="font-semibold text-sm">Invoice Receipt / बिल रसीद</span>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 hover:bg-white/15 rounded-lg cursor-pointer"
            aria-label="Close receipt"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 text-xs space-y-4">
          {/* Mandatory Official Header */}
          <div className="text-center border-b border-dashed border-slate-300 pb-3">
            <h2 className="text-lg font-extrabold text-[#1E3A8A] tracking-tight">AVIRAJ GYAN SETU</h2>
            <p className="text-xs font-semibold text-[#FF6B00] mt-0.5">
              ज्ञान • सेवा • सफलता | One Stop Solution
            </p>
            <p className="text-xs font-semibold text-slate-700 mt-1">
              WhatsApp: {AVIRAJ_WHATSAPP}
            </p>
            {reprintCount > 0 && (
              <div className="mt-1.5 inline-block text-[10px] font-bold px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                REPRINT #{reprintCount} (Audit Logged — No Extra Payment)
              </div>
            )}
          </div>

          <dl className="grid grid-cols-2 gap-y-1.5 gap-x-2 text-[11px]">
            <dt className="text-slate-500">Invoice No.</dt>
            <dd className="text-right font-mono font-bold text-[#1E3A8A]">{invoice.invoice_number}</dd>
            <dt className="text-slate-500">Date</dt>
            <dd className="text-right tabular-nums text-slate-800">
              {invoice.invoice_date} • {invoice.created_at.slice(11, 16)}
            </dd>
            <dt className="text-slate-500">Customer</dt>
            <dd className="text-right font-semibold text-slate-900">{invoice.customer_name}</dd>
            {invoice.customer_mobile && (
              <>
                <dt className="text-slate-500">Mobile</dt>
                <dd className="text-right font-mono text-slate-800">{invoice.customer_mobile}</dd>
              </>
            )}
          </dl>

          {/* Line Items */}
          <div className="border-t border-b border-slate-200 py-2.5">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="text-slate-500 border-b border-slate-100">
                  <th className="text-left pb-1 font-semibold">Item / Service</th>
                  <th className="text-right pb-1 font-semibold">Qty</th>
                  <th className="text-right pb-1 font-semibold">Rate</th>
                  <th className="text-right pb-1 font-semibold">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((it, idx) => (
                  <tr key={it.id || idx}>
                    <td className="py-1.5 pr-1 text-slate-900 font-medium">{it.item_name}</td>
                    <td className="py-1.5 text-right tabular-nums">{it.quantity}</td>
                    <td className="py-1.5 text-right tabular-nums">{fmtRs(it.unit_rate_paise)}</td>
                    <td className="py-1.5 text-right tabular-nums font-semibold">{fmtRs(it.line_total_paise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Totals & Payment State */}
          <dl className="space-y-1 text-[11px]">
            <div className="flex justify-between">
              <dt className="text-slate-500">Subtotal</dt>
              <dd className="font-mono tabular-nums">{fmtRs(invoice.subtotal_paise)}</dd>
            </div>
            {invoice.discount_paise > 0 && (
              <div className="flex justify-between text-emerald-700">
                <dt>Discount {invoice.discount_reason ? `(${invoice.discount_reason})` : ''}</dt>
                <dd className="font-mono tabular-nums">-{fmtRs(invoice.discount_paise)}</dd>
              </div>
            )}
            {invoice.tax_paise > 0 && (
              <div className="flex justify-between">
                <dt className="text-slate-500">Tax (GST)</dt>
                <dd className="font-mono tabular-nums">{fmtRs(invoice.tax_paise)}</dd>
              </div>
            )}
            <div className="flex justify-between text-sm font-extrabold text-[#1E3A8A] border-t border-slate-200 pt-1.5">
              <dt>Final Total</dt>
              <dd className="font-mono tabular-nums text-[#FF6B00]">{fmtRs(invoice.total_amount_paise)}</dd>
            </div>
            <div className="flex justify-between text-emerald-700 font-semibold">
              <dt>Verified Paid</dt>
              <dd className="font-mono tabular-nums">{fmtRs(invoice.paid_verified_paise)}</dd>
            </div>
            {invoice.pending_verify_paise > 0 && (
              <div className="flex justify-between text-amber-700 font-semibold">
                <dt>Pending Bank/Cash Verification</dt>
                <dd className="font-mono tabular-nums">{fmtRs(invoice.pending_verify_paise)}</dd>
              </div>
            )}
            <div className="flex justify-between font-bold text-rose-700">
              <dt>Balance Due</dt>
              <dd className="font-mono tabular-nums">{fmtRs(invoice.balance_due_paise)}</dd>
            </div>
            <div className="flex justify-between pt-1">
              <dt className="text-slate-500">Payment Mode</dt>
              <dd className="font-semibold text-slate-800">
                {verifiedModes.length > 0 ? verifiedModes.join(' + ') : payments.length > 0 ? 'Pending Verify' : 'UNPAID'}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Payment Status</dt>
              <dd className="font-bold text-slate-900">{invoice.payment_state}</dd>
            </div>
          </dl>

          {/* Invoice Code 128B Barcode */}
          <div className="flex flex-col items-center border-t border-dashed border-slate-300 pt-3">
            <BarcodeSvg value={invoice.barcode_code} height={40} barWidth={1.45} />
          </div>

          {/* Dynamic UPI QR when balance is due */}
          {invoice.balance_due_paise > 0 && (
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 flex flex-col items-center text-center space-y-1.5">
              <div className="text-[11px] font-bold text-[#1E3A8A]">
                Scan to Pay Balance: {fmtRs(invoice.balance_due_paise)}
              </div>
              <div className="bg-white p-2 rounded border border-slate-200">
                <QRCodeSVG value={upiUri} size={112} level="M" />
              </div>
              <div className="text-[10px] font-mono text-slate-700">{upiId}</div>
              <div className="text-[9px] text-slate-500">
                Verify bank/UPI credit before marking PAID (no auto bank API connected).
              </div>
            </div>
          )}

          <div className="text-center border-t border-dashed border-slate-300 pt-2.5 text-[10px] text-slate-500 space-y-0.5">
            <p>https://avirajgyansetu.com · WhatsApp: {AVIRAJ_WHATSAPP}</p>
            <p>धन्यवाद! Thank you for visiting AVIRAJ GYAN SETU.</p>
          </div>
        </div>

        <div className="no-print px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center gap-2.5">
          <button
            type="button"
            disabled={printing}
            onClick={handlePrint}
            className="flex-1 inline-flex items-center justify-center gap-2 bg-[#1E3A8A] hover:bg-[#162d6d] disabled:opacity-60 text-white text-xs font-bold py-2.5 px-4 rounded-lg cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            {reprintCount > 0 ? 'Reprint Logged Receipt' : 'Print / Save PDF Receipt'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
