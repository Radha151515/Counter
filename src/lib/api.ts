async function parseResponse<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  auth?: { adminToken?: string; customerToken?: string },
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (auth?.adminToken) {
    headers.set('Authorization', `Bearer ${auth.adminToken}`);
  }
  if (auth?.customerToken) {
    headers.set('x-customer-token', auth.customerToken);
  }
  const res = await fetch(path, { ...options, headers });
  return parseResponse<T>(res);
}

export function formatRupees(paise: number): string {
  const rupees = paise / 100;
  return `₹${Number.isInteger(rupees) ? rupees : rupees.toFixed(2)}`;
}

export function formatStatusLabel(status: string): string {
  const map: Record<string, string> = {
    PENDING: 'Pending',
    PAID: 'Paid',
    REJECTED: 'Rejected',
    WAITING_FOR_PAYMENT: 'Waiting for Payment',
    WAITING_FOR_PAYMENT_CONFIRMATION: 'Waiting for Payment Confirmation',
    PRINTED: 'Printed',
    PAYMENT_PENDING: 'Payment Pending',
    SCREENSHOT_SUBMITTED: 'Screenshot Submitted',
    ADMIN_VERIFICATION_PENDING: 'Verification Pending',
    PAYMENT_APPROVED: 'Payment Approved',
    PAYMENT_REJECTED: 'Payment Rejected',
    CASH_PENDING: 'Cash Pending',
    CASH_RECEIVED: 'Cash Received',
    EXPIRED: 'Expired / Cancelled',
    REFUNDED: 'Refunded',
    AWAITING_PAYMENT: 'Awaiting Payment',
    QUEUED: 'Queued',
    PRINT_QUEUED: 'Print Queued',
    DISPATCHED: 'Dispatched to Agent',
    PRINTING: 'Printing',
    SPOOLER_SUBMITTED: 'Spooler Submitted',
    SPOOLER_DELIVERED: 'Spooler Delivered',
    COMPLETED: 'Completed',
    FAILED: 'Print Failed',
    CANCELLED: 'Cancelled',
  };
  return map[status] || status;
}

export function getStatusColorClass(status: string): string {
  if (['PAID', 'PRINTED', 'PAYMENT_APPROVED', 'CASH_RECEIVED', 'COMPLETED', 'SPOOLER_DELIVERED'].includes(status)) {
    return 'text-emerald-700 font-semibold';
  }
  if (
    [
      'PENDING',
      'WAITING_FOR_PAYMENT',
      'WAITING_FOR_PAYMENT_CONFIRMATION',
      'ADMIN_VERIFICATION_PENDING',
      'SCREENSHOT_SUBMITTED',
      'CASH_PENDING',
      'QUEUED',
      'PRINT_QUEUED',
      'DISPATCHED',
      'PRINTING',
      'SPOOLER_SUBMITTED',
    ].includes(status)
  ) {
    return 'text-amber-700 font-semibold';
  }
  if (['REJECTED', 'PAYMENT_REJECTED', 'FAILED', 'EXPIRED', 'CANCELLED'].includes(status)) {
    return 'text-red-700 font-semibold';
  }
  return 'text-slate-600 font-medium';
}
