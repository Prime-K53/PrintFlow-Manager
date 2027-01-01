/**
 * PrintFlow Manager — Exceptional Closed Accounting Period Controls
 *
 * Policy:
 *   - Closed accounting periods remain locked by default.
 *   - Tenant administrators must NEVER receive platform-level approval or reopen privileges.
 *   - Exceptional reopening (and explicit reclosure) is restricted strictly to the
 *     single verified platform superuser (`platform_admins` table).
 *   - Every reopen and reclose requires:
 *       1. A selected accounting period (company-scoped).
 *       2. Mandatory written justification (>= 20 chars, >= 3 alphanumeric).
 *       3. Explicit confirmation checkbox/flag (`confirmReopen` / `confirmReclose` === true).
 *       4. Before-and-after state snapshots stored in append-only `accounting_period_reopen_audit`.
 *       5. Financial reconciliation snapshot (posted GL debits = credits, counts — never alters/deletes transactions).
 *   - Zero monetary auto-reopening thresholds exist.
 */

import { AccountingError, closeFiscalPeriod, reopenFiscalPeriod } from './accountingEngine.ts';
import { isPlatformAdmin, writeSubscriptionAuditEvent, type Queryable } from './subscriptionService.ts';
import { formatDecimal4, parseDecimal4 } from '../lib/decimal.ts';
import type { Transaction } from '@electric-sql/pglite';
import type { CompanyRole } from '../permissions.ts';

export const MIN_PERIOD_JUSTIFICATION_LENGTH = 20;

export interface PeriodReconciliationSnapshot {
  periodStart: string;
  periodEnd: string;
  transactionCount: number;
  postedLineCount: number;
  totalDebits: string;
  totalCredits: string;
  difference: string;
  isBalanced: boolean;
  capturedAt: string;
}

export interface PlatformAccountingPeriodRow {
  id: number;
  companyId: number;
  companyName: string;
  periodName: string;
  startDate: string;
  endDate: string;
  status: 'open' | 'soft_closed' | 'closed';
  closedBy: number | null;
  closedAt: string | null;
  closingTxnId: number | null;
  reopenedBy: number | null;
  reopenedAt: string | null;
  notes: string | null;
}

export interface PeriodReopenAuditRecord {
  id: number;
  companyId: number;
  companyName: string | null;
  periodId: number | null;
  financialYearId: number | null;
  entityType: 'fiscal_period' | 'financial_year' | 'closing_date_lock';
  periodLabel: string;
  action: 'reopen' | 'reclose';
  superuserUserId: number;
  superuserUsername: string;
  justification: string;
  confirmed: boolean;
  beforeState: Record<string, unknown>;
  afterState: Record<string, unknown>;
  reconciliationSnapshot: PeriodReconciliationSnapshot;
  createdAt: string;
}

export function validateSuperuserPeriodJustification(raw: unknown): string {
  const clean = String(raw ?? '').trim();
  const alnumCount = (clean.match(/[a-zA-Z0-9]/g) || []).length;
  if (clean.length < MIN_PERIOD_JUSTIFICATION_LENGTH || alnumCount < 3) {
    throw new AccountingError(
      400,
      `A written justification of at least ${MIN_PERIOD_JUSTIFICATION_LENGTH} characters is required for exceptional closed-period actions.`,
      'PERIOD_JUSTIFICATION_REQUIRED'
    );
  }
  return clean.slice(0, 2000);
}

export function assertSuperuserPeriodConfirmation(confirmed: unknown, action: 'reopen' | 'reclose'): void {
  if (confirmed !== true) {
    throw new AccountingError(
      400,
      `Explicit confirmation is required before you can ${action} a closed accounting period.`,
      'PERIOD_CONFIRMATION_REQUIRED'
    );
  }
}

export async function assertActivePlatformSuperuser(
  tx: Queryable,
  userId: number,
  actionDescription = 'reopen closed accounting periods'
): Promise<void> {
  const ok = await isPlatformAdmin(tx, userId);
  if (!ok) {
    throw new AccountingError(
      403,
      `Closed accounting periods are locked by default. Prefer posting a correcting entry in the current open period. Only the platform superuser may ${actionDescription}.`,
      'PLATFORM_ADMIN_REQUIRED'
    );
  }
}

export async function buildPeriodReconciliationSnapshot(
  tx: Queryable,
  companyId: number,
  startDate: string,
  endDate: string
): Promise<PeriodReconciliationSnapshot> {
  const res = await tx.query<{
    txn_count: string;
    line_count: string;
    total_debit: string;
    total_credit: string;
  }>(
    `SELECT COUNT(DISTINCT jt.id)::text AS txn_count,
            COUNT(jl.id)::text AS line_count,
            COALESCE(SUM(jl.debit), 0)::NUMERIC(19,4)::text AS total_debit,
            COALESCE(SUM(jl.credit), 0)::NUMERIC(19,4)::text AS total_credit
       FROM journal_transactions jt
       LEFT JOIN journal_lines jl
              ON jl.company_id = jt.company_id
             AND jl.transaction_id = jt.id
      WHERE jt.company_id = $1
        AND jt.status = 'posted'
        AND jt.txn_date BETWEEN $2::DATE AND $3::DATE`,
    [companyId, startDate, endDate]
  );

  const row = res.rows[0];
  const debit4 = parseDecimal4(row?.total_debit ?? '0');
  const credit4 = parseDecimal4(row?.total_credit ?? '0');
  const diff4 = debit4 - credit4;

  return {
    periodStart: startDate,
    periodEnd: endDate,
    transactionCount: Number(row?.txn_count ?? 0),
    postedLineCount: Number(row?.line_count ?? 0),
    totalDebits: formatDecimal4(debit4),
    totalCredits: formatDecimal4(credit4),
    difference: formatDecimal4(diff4),
    isBalanced: diff4 === 0n,
    capturedAt: new Date().toISOString(),
  };
}

export async function writePeriodReopenAudit(
  tx: Queryable,
  entry: {
    companyId: number;
    periodId?: number | null;
    financialYearId?: number | null;
    entityType: 'fiscal_period' | 'financial_year' | 'closing_date_lock';
    periodLabel: string;
    action: 'reopen' | 'reclose';
    superuserUserId: number;
    superuserUsername: string;
    justification: string;
    confirmed: true;
    beforeState: Record<string, unknown>;
    afterState: Record<string, unknown>;
    reconciliationSnapshot: PeriodReconciliationSnapshot;
  }
): Promise<PeriodReopenAuditRecord> {
  const ins = await tx.query<any>(
    `INSERT INTO accounting_period_reopen_audit (
       company_id, period_id, financial_year_id, entity_type, period_label,
       action, superuser_user_id, superuser_username, justification, confirmed,
       before_state, after_state, reconciliation_snapshot
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::JSONB, $12::JSONB, $13::JSONB)
     RETURNING *`,
    [
      entry.companyId,
      entry.periodId ?? null,
      entry.financialYearId ?? null,
      entry.entityType,
      entry.periodLabel.slice(0, 160),
      entry.action,
      entry.superuserUserId,
      entry.superuserUsername.slice(0, 160),
      entry.justification,
      entry.confirmed,
      JSON.stringify(entry.beforeState),
      JSON.stringify(entry.afterState),
      JSON.stringify(entry.reconciliationSnapshot),
    ]
  );
  return mapAuditRow(ins.rows[0]);
}

function mapAuditRow(row: any): PeriodReopenAuditRecord {
  return {
    id: Number(row.id),
    companyId: Number(row.company_id),
    companyName: row.company_name ? String(row.company_name) : null,
    periodId: row.period_id !== null && row.period_id !== undefined ? Number(row.period_id) : null,
    financialYearId:
      row.financial_year_id !== null && row.financial_year_id !== undefined
        ? Number(row.financial_year_id)
        : null,
    entityType: String(row.entity_type) as PeriodReopenAuditRecord['entityType'],
    periodLabel: String(row.period_label),
    action: String(row.action) as 'reopen' | 'reclose',
    superuserUserId: Number(row.superuser_user_id),
    superuserUsername: String(row.superuser_username),
    justification: String(row.justification),
    confirmed: Boolean(row.confirmed),
    beforeState: (row.before_state ?? {}) as Record<string, unknown>,
    afterState: (row.after_state ?? {}) as Record<string, unknown>,
    reconciliationSnapshot: (row.reconciliation_snapshot ?? {}) as PeriodReconciliationSnapshot,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function listPlatformAccountingPeriods(
  tx: Queryable,
  filter?: { companyId?: number | null; status?: string | null }
): Promise<PlatformAccountingPeriodRow[]> {
  const conds: string[] = [];
  const args: unknown[] = [];
  if (filter?.companyId) {
    args.push(Number(filter.companyId));
    conds.push(`fp.company_id = $${args.length}`);
  }
  if (filter?.status) {
    args.push(String(filter.status));
    conds.push(`fp.status = $${args.length}`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const res = await tx.query<any>(
    `SELECT fp.id, fp.company_id, c.name AS company_name, fp.period_name,
            fp.start_date::text, fp.end_date::text, fp.status,
            fp.closed_by, fp.closed_at::text, fp.closing_txn_id,
            fp.reopened_by, fp.reopened_at::text, fp.notes
       FROM fiscal_periods fp
       JOIN companies c ON c.id = fp.company_id
       ${where}
      ORDER BY CASE fp.status WHEN 'closed' THEN 0 WHEN 'soft_closed' THEN 1 ELSE 2 END ASC,
               fp.end_date DESC, fp.id DESC
      LIMIT 300`,
    args
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    companyId: Number(r.company_id),
    companyName: String(r.company_name),
    periodName: String(r.period_name),
    startDate: String(r.start_date),
    endDate: String(r.end_date),
    status: String(r.status) as PlatformAccountingPeriodRow['status'],
    closedBy: r.closed_by !== null && r.closed_by !== undefined ? Number(r.closed_by) : null,
    closedAt: r.closed_at ? String(r.closed_at) : null,
    closingTxnId:
      r.closing_txn_id !== null && r.closing_txn_id !== undefined ? Number(r.closing_txn_id) : null,
    reopenedBy: r.reopened_by !== null && r.reopened_by !== undefined ? Number(r.reopened_by) : null,
    reopenedAt: r.reopened_at ? String(r.reopened_at) : null,
    notes: r.notes ? String(r.notes) : null,
  }));
}

export async function listPlatformPeriodReopenAudit(
  tx: Queryable,
  filter?: { companyId?: number | null; periodId?: number | null }
): Promise<PeriodReopenAuditRecord[]> {
  const conds: string[] = [];
  const args: unknown[] = [];
  if (filter?.companyId) {
    args.push(Number(filter.companyId));
    conds.push(`a.company_id = $${args.length}`);
  }
  if (filter?.periodId) {
    args.push(Number(filter.periodId));
    conds.push(`a.period_id = $${args.length}`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const res = await tx.query<any>(
    `SELECT a.*, c.name AS company_name
       FROM accounting_period_reopen_audit a
       JOIN companies c ON c.id = a.company_id
       ${where}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT 200`,
    args
  );
  return res.rows.map(mapAuditRow);
}

export async function reopenPeriodAsPlatformSuperuser(
  tx: Transaction,
  params: {
    companyId?: number | null;
    periodId: number;
    justification: unknown;
    confirmReopen: unknown;
    actor: { userId: number; username: string; role: CompanyRole };
    approvalRequestId?: number | null;
  }
) {
  await assertActivePlatformSuperuser(tx, params.actor.userId, 'reopen closed accounting periods');
  const justification = validateSuperuserPeriodJustification(params.justification);
  assertSuperuserPeriodConfirmation(params.confirmReopen, 'reopen');

  const lookupArgs: unknown[] = [params.periodId];
  let companyClause = '';
  if (params.companyId) {
    lookupArgs.push(Number(params.companyId));
    companyClause = ` AND company_id = $${lookupArgs.length}`;
  }

  const pRes = await tx.query<any>(
    `SELECT id, company_id, period_name, start_date::text, end_date::text, status,
            closed_by, closed_at::text, closing_txn_id, reopened_by, reopened_at::text, notes
       FROM fiscal_periods
      WHERE id = $1${companyClause}
      FOR UPDATE`,
    lookupArgs
  );
  if (pRes.rows.length === 0) {
    throw new AccountingError(404, 'Fiscal period not found.', 'PERIOD_NOT_FOUND');
  }
  const before = pRes.rows[0];
  const companyId = Number(before.company_id);
  if (before.status === 'open') {
    throw new AccountingError(409, 'Fiscal period is already open.', 'PERIOD_ALREADY_OPEN');
  }

  const beforeState: Record<string, unknown> = {
    status: String(before.status),
    periodName: String(before.period_name),
    startDate: String(before.start_date),
    endDate: String(before.end_date),
    closedBy: before.closed_by !== null ? Number(before.closed_by) : null,
    closedAt: before.closed_at ? String(before.closed_at) : null,
    closingTxnId: before.closing_txn_id !== null ? Number(before.closing_txn_id) : null,
  };

  const preRecon = await buildPeriodReconciliationSnapshot(
    tx,
    companyId,
    String(before.start_date),
    String(before.end_date)
  );

  // Uses existing reopenFiscalPeriod which preserves historical transactions and posts a
  // compensating reversal for any closing entry (never deletes/silently edits transactions).
  const period = await reopenFiscalPeriod(
    tx,
    companyId,
    { userId: params.actor.userId, username: params.actor.username, role: params.actor.role },
    params.periodId,
    justification,
    { approvalRequestId: params.approvalRequestId ?? null }
  );

  const afterRecon = await buildPeriodReconciliationSnapshot(
    tx,
    companyId,
    String(before.start_date),
    String(before.end_date)
  );

  const afterState: Record<string, unknown> = {
    status: String(period.status),
    reopenedBy: period.reopened_by !== null ? Number(period.reopened_by) : params.actor.userId,
    reopenedAt: period.reopened_at ? String(period.reopened_at) : new Date().toISOString(),
    closingTxnId: period.closing_txn_id !== null ? Number(period.closing_txn_id) : null,
    preReopenReconciliation: preRecon,
  };

  const auditEntry = await writePeriodReopenAudit(tx, {
    companyId,
    periodId: params.periodId,
    entityType: 'fiscal_period',
    periodLabel: `${before.period_name} (${before.start_date} – ${before.end_date})`,
    action: 'reopen',
    superuserUserId: params.actor.userId,
    superuserUsername: params.actor.username,
    justification,
    confirmed: true,
    beforeState,
    afterState,
    reconciliationSnapshot: afterRecon,
  });

  await writeSubscriptionAuditEvent(tx, {
    companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'ACCOUNTING_PERIOD_REOPENED',
    entityType: 'fiscal_periods',
    entityId: params.periodId,
    previousState: beforeState,
    newState: { ...afterState, auditId: auditEntry.id, isBalanced: afterRecon.isBalanced },
    reason: justification,
  });

  return { period, audit: auditEntry, reconciliation: afterRecon };
}

export async function reclosePeriodAsPlatformSuperuser(
  tx: Transaction,
  params: {
    companyId?: number | null;
    periodId: number;
    justification: unknown;
    confirmReclose: unknown;
    generateClosingEntry?: boolean;
    retainedEarningsAccountId?: number;
    actor: { userId: number; username: string; role: CompanyRole };
  }
) {
  await assertActivePlatformSuperuser(tx, params.actor.userId, 'reclose accounting periods');
  const justification = validateSuperuserPeriodJustification(params.justification);
  assertSuperuserPeriodConfirmation(params.confirmReclose, 'reclose');

  const lookupArgs: unknown[] = [params.periodId];
  let companyClause = '';
  if (params.companyId) {
    lookupArgs.push(Number(params.companyId));
    companyClause = ` AND company_id = $${lookupArgs.length}`;
  }

  const pRes = await tx.query<any>(
    `SELECT id, company_id, period_name, start_date::text, end_date::text, status,
            closed_by, closed_at::text, closing_txn_id, reopened_by, reopened_at::text, notes
       FROM fiscal_periods
      WHERE id = $1${companyClause}
      FOR UPDATE`,
    lookupArgs
  );
  if (pRes.rows.length === 0) {
    throw new AccountingError(404, 'Fiscal period not found.', 'PERIOD_NOT_FOUND');
  }
  const before = pRes.rows[0];
  const companyId = Number(before.company_id);
  if (before.status === 'closed') {
    throw new AccountingError(409, 'Fiscal period is already closed.', 'PERIOD_ALREADY_CLOSED');
  }

  const preRecon = await buildPeriodReconciliationSnapshot(
    tx,
    companyId,
    String(before.start_date),
    String(before.end_date)
  );
  if (!preRecon.isBalanced) {
    throw new AccountingError(
      409,
      `Cannot reclose period "${before.period_name}" because posted debits (${preRecon.totalDebits}) do not equal credits (${preRecon.totalCredits}).`,
      'PERIOD_RECONCILIATION_UNBALANCED'
    );
  }

  const beforeState: Record<string, unknown> = {
    status: String(before.status),
    periodName: String(before.period_name),
    startDate: String(before.start_date),
    endDate: String(before.end_date),
    reopenedBy: before.reopened_by !== null ? Number(before.reopened_by) : null,
    reopenedAt: before.reopened_at ? String(before.reopened_at) : null,
    closingTxnId: before.closing_txn_id !== null ? Number(before.closing_txn_id) : null,
  };

  const closed = await closeFiscalPeriod(
    tx,
    companyId,
    { userId: params.actor.userId, username: params.actor.username, role: params.actor.role },
    params.periodId,
    {
      generateClosingEntry: Boolean(params.generateClosingEntry),
      retainedEarningsAccountId: params.retainedEarningsAccountId,
      notes: `[Reclosed ${new Date().toISOString().slice(0, 10)} by ${params.actor.username}] ${justification}`,
    }
  );

  const afterRecon = await buildPeriodReconciliationSnapshot(
    tx,
    companyId,
    String(before.start_date),
    String(before.end_date)
  );

  const afterState: Record<string, unknown> = {
    status: 'closed',
    closedBy: closed.period.closed_by !== null ? Number(closed.period.closed_by) : params.actor.userId,
    closedAt: closed.period.closed_at ? String(closed.period.closed_at) : new Date().toISOString(),
    closingTxnId: closed.closingTransactionId ?? null,
    preRecloseReconciliation: preRecon,
  };

  const auditEntry = await writePeriodReopenAudit(tx, {
    companyId,
    periodId: params.periodId,
    entityType: 'fiscal_period',
    periodLabel: `${before.period_name} (${before.start_date} – ${before.end_date})`,
    action: 'reclose',
    superuserUserId: params.actor.userId,
    superuserUsername: params.actor.username,
    justification,
    confirmed: true,
    beforeState,
    afterState,
    reconciliationSnapshot: afterRecon,
  });

  await writeSubscriptionAuditEvent(tx, {
    companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'ACCOUNTING_PERIOD_RECLOSED',
    entityType: 'fiscal_periods',
    entityId: params.periodId,
    previousState: beforeState,
    newState: { ...afterState, auditId: auditEntry.id, isBalanced: afterRecon.isBalanced },
    reason: justification,
  });

  return { period: closed.period, closingTransactionId: closed.closingTransactionId, audit: auditEntry, reconciliation: afterRecon };
}
