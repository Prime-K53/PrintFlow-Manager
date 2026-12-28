import type { ApiInvoice } from '../services/commercialApi';

export type CanonicalInvoiceStatus =
  | 'voided'
  | 'written_off'
  | 'disputed'
  | 'receipt'
  | 'paid'
  | 'overdue'
  | 'partial'
  | 'open';

export interface InvoiceStatusMeta {
  code: CanonicalInvoiceStatus;
  label: string;
  daysOverdue: number;
  isSettled: boolean;
  isOverdue: boolean;
  tone: 'neutral' | 'success' | 'warning' | 'danger' | 'purple';
  textClassName: string;
}

export function getTodayIsoDate(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getInvoiceDaysOverdue(
  inv: Pick<ApiInvoice, 'dueDate' | 'status' | 'balanceDue' | 'isSalesReceipt'> & {
    daysOverdue?: number;
    isOverdue?: boolean;
    writeOffAmount?: number;
    disputedAt?: string | null;
  },
  todayIso: string = getTodayIsoDate()
): number {
  const isVoided = inv.status === 'voided';
  const isWriteOff = Boolean(inv.writeOffAmount && Number(inv.writeOffAmount) > 0);
  const balance = Number(inv.balanceDue ?? 0);
  if (isVoided || isWriteOff || inv.isSalesReceipt || inv.status === 'paid' || balance <= 0) {
    return 0;
  }
  if (typeof inv.daysOverdue === 'number' && inv.daysOverdue > 0) {
    return Math.floor(inv.daysOverdue);
  }
  const dueStr = String(inv.dueDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueStr)) {
    return inv.isOverdue ? 1 : 0;
  }
  if (dueStr >= todayIso) {
    return 0;
  }
  const dueMs = Date.parse(`${dueStr}T00:00:00Z`);
  const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
  if (!Number.isFinite(dueMs) || !Number.isFinite(todayMs)) {
    return inv.isOverdue ? 1 : 0;
  }
  return Math.max(0, Math.round((todayMs - dueMs) / 86_400_000));
}

export function isInvoiceOverdue(
  inv: Pick<ApiInvoice, 'dueDate' | 'status' | 'balanceDue' | 'isSalesReceipt'> & {
    daysOverdue?: number;
    isOverdue?: boolean;
    writeOffAmount?: number;
    disputedAt?: string | null;
  },
  todayIso: string = getTodayIsoDate()
): boolean {
  const isVoided = inv.status === 'voided';
  const isWriteOff = Boolean(inv.writeOffAmount && Number(inv.writeOffAmount) > 0);
  const isDisputed = Boolean(inv.disputedAt);
  const balance = Number(inv.balanceDue ?? 0);
  if (isVoided || isWriteOff || isDisputed || inv.isSalesReceipt || inv.status === 'paid' || balance <= 0) {
    return false;
  }
  if (inv.status === 'overdue' || inv.isOverdue) {
    return true;
  }
  return getInvoiceDaysOverdue(inv, todayIso) > 0;
}

export function getInvoiceStatusMeta(
  inv: Pick<ApiInvoice, 'dueDate' | 'status' | 'balanceDue' | 'isSalesReceipt'> & {
    daysOverdue?: number;
    isOverdue?: boolean;
    writeOffAmount?: number;
    disputedAt?: string | null;
  },
  todayIso: string = getTodayIsoDate()
): InvoiceStatusMeta {
  const isVoided = inv.status === 'voided';
  const isWriteOff = Boolean(inv.writeOffAmount && Number(inv.writeOffAmount) > 0);
  const isDisputed = Boolean(inv.disputedAt);
  const balance = Number(inv.balanceDue ?? 0);

  if (isVoided) {
    return {
      code: 'voided',
      label: 'Voided',
      daysOverdue: 0,
      isSettled: true,
      isOverdue: false,
      tone: 'neutral',
      textClassName: 'font-medium text-slate-500 dark:text-slate-400',
    };
  }
  if (isWriteOff) {
    return {
      code: 'written_off',
      label: 'Written Off',
      daysOverdue: 0,
      isSettled: true,
      isOverdue: false,
      tone: 'neutral',
      textClassName: 'font-medium text-slate-500 dark:text-slate-400',
    };
  }
  if (isDisputed) {
    return {
      code: 'disputed',
      label: 'Disputed',
      daysOverdue: 0,
      isSettled: false,
      isOverdue: false,
      tone: 'warning',
      textClassName: 'font-medium text-amber-700 dark:text-amber-400',
    };
  }
  if (inv.isSalesReceipt || inv.status === 'paid' || balance === 0) {
    return {
      code: inv.isSalesReceipt ? 'receipt' : 'paid',
      label: inv.isSalesReceipt ? 'Receipt' : 'Paid',
      daysOverdue: 0,
      isSettled: true,
      isOverdue: false,
      tone: 'success',
      textClassName: 'font-medium text-emerald-700 dark:text-emerald-400',
    };
  }
  if (isInvoiceOverdue(inv, todayIso)) {
    const daysOverdue = getInvoiceDaysOverdue(inv, todayIso);
    return {
      code: 'overdue',
      label: 'Overdue',
      daysOverdue,
      isSettled: false,
      isOverdue: true,
      tone: 'danger',
      textClassName: 'font-medium text-rose-600 dark:text-rose-400',
    };
  }
  if (inv.status === 'partial') {
    return {
      code: 'partial',
      label: 'Partial',
      daysOverdue: 0,
      isSettled: false,
      isOverdue: false,
      tone: 'purple',
      textClassName: 'font-medium text-amber-700 dark:text-amber-400',
    };
  }
  return {
    code: 'open',
    label: 'Open',
    daysOverdue: 0,
    isSettled: false,
    isOverdue: false,
    tone: 'warning',
    textClassName: 'font-medium text-brand-700 dark:text-brand-400',
  };
}
