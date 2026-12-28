import { describe, expect, it } from 'vitest';
import { getInvoiceDaysOverdue, getInvoiceStatusMeta, isInvoiceOverdue } from './invoiceStatus';

describe('invoiceStatus', () => {
  it('marks INV-PEP-1001 as Overdue with exact days late when due date is in the past', () => {
    const inv = {
      dueDate: '2026-12-01',
      status: 'sent' as const,
      balanceDue: 5400,
      isSalesReceipt: false,
    };
    expect(isInvoiceOverdue(inv, '2026-12-28')).toBe(true);
    expect(getInvoiceDaysOverdue(inv, '2026-12-28')).toBe(27);
    const meta = getInvoiceStatusMeta(inv, '2026-12-28');
    expect(meta.code).toBe('overdue');
    expect(meta.label).toBe('Overdue');
    expect(meta.tone).toBe('danger');
  });

  it('keeps future open invoices as Open', () => {
    const inv = {
      dueDate: '2027-01-15',
      status: 'sent' as const,
      balanceDue: 1200,
      isSalesReceipt: false,
    };
    expect(isInvoiceOverdue(inv, '2026-12-28')).toBe(false);
    expect(getInvoiceStatusMeta(inv, '2026-12-28').label).toBe('Open');
  });

  it('keeps paid, receipt, voided, and zero-balance invoices out of overdue', () => {
    expect(
      getInvoiceStatusMeta(
        { dueDate: '2026-12-01', status: 'paid', balanceDue: 0, isSalesReceipt: false },
        '2026-12-28'
      ).label
    ).toBe('Paid');
    expect(
      getInvoiceStatusMeta(
        { dueDate: '2026-12-01', status: 'voided', balanceDue: 5400, isSalesReceipt: false },
        '2026-12-28'
      ).label
    ).toBe('Voided');
    expect(
      getInvoiceStatusMeta(
        { dueDate: '2026-12-01', status: 'paid', balanceDue: 0, isSalesReceipt: true },
        '2026-12-28'
      ).label
    ).toBe('Receipt');
  });
});
