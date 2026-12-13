import React from 'react';
import { Printer, X } from 'lucide-react';
import type { CustomerOrderSummary, OrderItemPublic } from '../types';
import { formatRupees, formatStatusLabel } from '../lib/api';

interface ReceiptModalProps {
  order: CustomerOrderSummary;
  items: OrderItemPublic[];
  onClose: () => void;
}

export const ReceiptModal: React.FC<ReceiptModalProps> = ({ order, items, onClose }) => {
  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Customer Print Receipt"
    >
      <div className="bg-white rounded-xl max-w-md w-full border border-slate-200 shadow-xl overflow-hidden print-only-container">
        <div className="no-print flex items-center justify-between px-5 py-3.5 bg-royalblue text-white">
          <span className="font-semibold text-sm">Customer Receipt / प्रिंट रसीद</span>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 hover:bg-white/15 rounded-lg transition-colors cursor-pointer"
            aria-label="Close receipt"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 text-sm space-y-5">
          <div className="text-center border-b border-dashed border-slate-300 pb-4">
            <h2 className="text-lg font-extrabold text-royalblue tracking-tight">AVIRAJ GYAN SETU</h2>
            <p className="text-xs font-semibold text-saffron mt-0.5">
              ज्ञान • सेवा • सफलता | One Stop Solution
            </p>
            <p className="text-xs text-slate-500 mt-1.5">
              Official Counter Print &amp; Payment Receipt
            </p>
          </div>

          <dl className="space-y-2 text-xs sm:text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-slate-500">Order ID</dt>
              <dd className="font-mono font-bold text-royalblue tabular-nums">{order.order_code}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-slate-500">Date &amp; Time</dt>
              <dd className="tabular-nums text-slate-800">{new Date(order.created_at).toLocaleString('en-IN')}</dd>
            </div>
            {order.customer_name && (
              <div className="flex justify-between gap-4">
                <dt className="text-slate-500">Customer Name</dt>
                <dd className="font-medium text-slate-900">{order.customer_name}</dd>
              </div>
            )}
          </dl>

          <div className="border-t border-b border-slate-200 py-3">
            <p className="text-xs font-semibold text-slate-500 mb-2">Document Summary / दस्तावेज़ विवरण</p>
            <ul className="space-y-1.5 text-xs sm:text-sm">
              {items.map((it, idx) => (
                <li key={idx} className="flex justify-between gap-3">
                  <span className="truncate text-slate-800">
                    {it.doc_category === 'AADHAAR_PAIR' ? 'Aadhaar Card (Front + Back)' : it.display_name}
                  </span>
                  <span className="font-mono tabular-nums font-medium text-slate-700 shrink-0">
                    {it.actual_a4_sheets} A4
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <dl className="space-y-2 text-xs sm:text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-slate-500">A4 Sheets × Copies</dt>
              <dd className="font-mono tabular-nums text-slate-900">
                {order.total_a4_sheets} × {order.copies} = {order.total_a4_sheets * order.copies}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-slate-500">Rate Per A4 Sheet</dt>
              <dd className="font-mono tabular-nums text-slate-900">{formatRupees(order.rate_per_sheet_paise)}</dd>
            </div>
            <div className="flex justify-between gap-4 text-base font-bold text-royalblue border-t border-slate-200 pt-2.5">
              <dt>Total Amount / कुल राशि</dt>
              <dd className="font-mono tabular-nums text-saffron">{formatRupees(order.total_amount_paise)}</dd>
            </div>
            <div className="flex justify-between gap-4 pt-1">
              <dt className="text-slate-500">Payment Mode</dt>
              <dd className="font-semibold text-slate-900">
                {order.payment_mode === 'UPI_QR' ? 'UPI QR (Free)' : order.payment_mode === 'CASH' ? 'Cash at Counter' : 'Pending'}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-slate-500">Payment Status</dt>
              <dd className="font-semibold text-slate-900">{formatStatusLabel(order.payment_status)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-slate-500">Print Status</dt>
              <dd className="font-semibold text-slate-900">{formatStatusLabel(order.print_status)}</dd>
            </div>
          </dl>

          <div className="text-center border-t border-dashed border-slate-300 pt-4 text-xs text-slate-600 space-y-1">
            <p>Website: https://avirajgyansetu.com · WhatsApp: 8875131557</p>
            <p className="text-slate-400">धन्यवाद! Thank you for visiting AVIRAJ GYAN SETU.</p>
          </div>
        </div>

        <div className="no-print px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center gap-3">
          <button
            type="button"
            onClick={() => window.print()}
            className="flex-1 inline-flex items-center justify-center gap-2 bg-royalblue hover:bg-royalblue-dark text-white text-sm font-semibold py-2.5 px-4 rounded-lg transition-colors cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            Print / Save PDF Receipt
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
