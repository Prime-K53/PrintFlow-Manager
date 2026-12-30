import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { createEntitlementMiddleware, hasEntitlement, resolveCompanyEntitlements } from '../services/entitlements.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { writeAuditLog } from '../audit.ts';
import { hasPermission } from '../permissions.ts';
import { getJournalEntryWorkspace } from '../services/extendedDocumentWorkspaceService.ts';
import {
  AccountingError,
  AccountType,
  ActorContext,
  closeFiscalPeriod,
  createAccount,
  createFiscalPeriod,
  getJournalEntryById,
  isYearEndFiscalPeriod,
  listAccounts,
  listFiscalPeriods,
  listJournalEntries,
  postJournalEntry,
  postOpeningBalances,
  rebuildStoredBalances,
  reopenFiscalPeriod,
  reverseJournalEntry,
  softCloseFiscalPeriod,
  updateAccount,
  validateReopenReason,
} from '../services/accountingEngine.ts';
import {
  formatBalanceSheetCsv,
  formatCashFlowCsv,
  formatProfitAndLossCsv,
  formatTrialBalanceCsv,
  getBalanceSheet,
  getCashFlowStatement,
  getGeneralLedger,
  getProfitAndLoss,
  getTrialBalance,
  ReportBasis,
} from '../services/financialReports.ts';
import { formatDecimal2, parseDecimal4, toMoneyNumber } from '../lib/decimal.ts';
import {
  consumeApprovalRequest,
  evaluateApprovalGate,
  sumAmountField4,
} from '../services/approvalService.ts';
import {
  completePeriodChecklistTask,
  enforcePeriodCloseChecklist,
  getPeriodChecklist,
  setPeriodCloseChecklistPolicy,
} from '../services/periodCloseService.ts';
import {
  createFinancialYear,
  deleteFinancialYear,
  getFinancialYearById,
  listFinancialYears,
  setCurrentFinancialYear,
  updateFinancialYear,
} from '../services/financialYearService.ts';

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return {
    userId: auth.userId,
    username: auth.username,
    role: auth.role,
  };
}

function handleAccountingError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const pgCode = (err as any)?.code;
  const msg = (err as any)?.message || 'Accounting operation failed';
  if (pgCode === '23505' || pgCode === '23514' || pgCode === '23001') {
    return res.status(409).json({ error: msg, code: pgCode });
  }
  console.error('[Accounting Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

function parseBasisQuery(val: unknown): ReportBasis | undefined {
  if (val === 'cash' || val === 'accrual') return val;
  return undefined;
}

function parseBoolQuery(val: unknown): boolean {
  return val === 'true' || val === '1' || val === true;
}

export function createAccountingRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement, requireEntitlementOrHistoricalRead } = createEntitlementMiddleware(db);

  router.use(requireAuth, csrfProtection, rejectCrossCompanyParams);
  router.use(
    ['/periods/:id/checklist', '/periods/checklist-policy'],
    requireEntitlementOrHistoricalRead('finance.journal_approvals')
  );
  router.use(
    ['/periods/:id/soft-close', '/periods/:id/reopen'],
    requireEntitlement('finance.period_close')
  );

  // ============================================================================
  // CHART OF ACCOUNTS
  // ============================================================================

  router.get('/accounts', requirePermission('accounts:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const includeInactive = parseBoolQuery(req.query.includeInactive);
      const sort = req.query.sort === 'name' ? 'name' : 'code';

      const rows = await db.withCompanyDb(auth.companyId, tx =>
        listAccounts(tx, auth.companyId, { includeInactive, sort })
      );

      return res.json({
        companyId: auth.companyId,
        accounts: rows.map(r => {
          const bal4 = parseDecimal4(r.balance);
          return {
            id: r.id,
            company_id: r.company_id,
            code: r.code,
            name: r.name,
            account_type: r.account_type,
            detail_type: r.detail_type,
            bank_kind: r.bank_kind,
            description: r.description,
            parent_id: r.parent_id,
            normal_balance: r.normal_balance,
            is_system: r.is_system,
            is_control: r.is_control,
            is_contra: r.is_contra,
            is_active: r.is_active,
            balance: formatDecimal2(bal4),
            balanceExact: r.balance,
            balanceNum: toMoneyNumber(bal4),
          };
        }),
      });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.post('/accounts', requirePermission('accounts:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const created = await db.withCompanyDb(auth.companyId, tx =>
        createAccount(tx, auth.companyId, toActor(req), {
          code: req.body?.code ?? null,
          name: String(req.body?.name || ''),
          accountType: req.body?.accountType as AccountType,
          detailType: req.body?.detailType ?? null,
          bankKind: req.body?.bankKind ?? null,
          description: req.body?.description ?? null,
          parentId: req.body?.parentId ? Number(req.body.parentId) : null,
        })
      );
      return res.status(201).json({
        companyId: auth.companyId,
        account: {
          ...created,
          balanceNum: toMoneyNumber(parseDecimal4(created.balance)),
        },
      });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.patch('/accounts/:id', requirePermission('accounts:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const accountId = Number(req.params.id);
      if (!Number.isInteger(accountId) || accountId <= 0) {
        return res.status(400).json({ error: 'Invalid account id' });
      }
      const updated = await db.withCompanyDb(auth.companyId, tx =>
        updateAccount(tx, auth.companyId, toActor(req), accountId, {
          code: req.body?.code,
          name: req.body?.name,
          description: req.body?.description,
          parentId: req.body?.parentId,
          detailType: req.body?.detailType,
          bankKind: req.body?.bankKind,
          isActive: req.body?.isActive,
        })
      );
      return res.json({
        companyId: auth.companyId,
        account: {
          ...updated,
          balanceNum: toMoneyNumber(parseDecimal4(updated.balance)),
        },
      });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.post('/accounts/rebuild-balances', requirePermission('accounts:rebuild'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const result = await db.withCompanyDb(auth.companyId, tx =>
        rebuildStoredBalances(tx, auth.companyId, toActor(req))
      );
      return res.json({ companyId: auth.companyId, ...result });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  // ============================================================================
  // JOURNAL ENTRIES & REVERSALS
  // ============================================================================

  router.get('/journals', requirePermission('journals:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const entries = await db.withCompanyDb(auth.companyId, tx =>
        listJournalEntries(tx, auth.companyId, {
          startDate: req.query.startDate ? String(req.query.startDate) : undefined,
          endDate: req.query.endDate ? String(req.query.endDate) : undefined,
          sourceType: req.query.sourceType ? String(req.query.sourceType) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : 100,
          offset: req.query.offset ? Number(req.query.offset) : 0,
        })
      );
      return res.json({ companyId: auth.companyId, entries });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.get('/journals/:id/workspace', requirePermission('journals:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid journal transaction id' });
      }
      const workspace = await db.withCompanyDb(auth.companyId, tx =>
        getJournalEntryWorkspace(tx, auth.companyId, id, {
          canWrite: hasPermission(auth.role, 'journals:write'),
          canReadAudit: hasPermission(auth.role, 'audit:read'),
        })
      );
      return res.json({ workspace });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.get('/journals/:id', requirePermission('journals:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid journal transaction id' });
      }
      const entry = await db.withCompanyDb(auth.companyId, tx => getJournalEntryById(tx, auth.companyId, id));
      if (!entry) {
        return res.status(404).json({ error: 'Journal entry not found in active company' });
      }
      return res.json({ companyId: auth.companyId, entry });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.post('/journals', requirePermission('journals:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || undefined;

      const result = await db.withCompanyDb(auth.companyId, async tx => {
        const idempotencyKey =
          (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || undefined;
        const amount4 = sumAmountField4(req.body?.lines, 'debit');
        const gate = await evaluateApprovalGate(tx, auth.companyId, toActor(req), {
          actionType: 'journal_entry',
          entityType: 'journal_entry',
          amount: amount4,
          businessDate: req.body?.txnDate || req.body?.date,
          payload: req.body || {},
          approvalRequestId: req.body?.approvalRequestId ? Number(req.body.approvalRequestId) : null,
          idempotencyKey,
        });
        if (gate.requiresApproval) {
          return { gate, posted: null as null | Awaited<ReturnType<typeof postJournalEntry>> };
        }
        const posted = await postJournalEntry(tx, auth.companyId, toActor(req), {
          txnDate: String(req.body?.txnDate || req.body?.date || ''),
          description: String(req.body?.description || req.body?.memo || ''),
          memo: req.body?.memo ?? null,
          reference: req.body?.reference ?? null,
          sourceType: req.body?.sourceType || 'manual',
          sourceId: req.body?.sourceId ? Number(req.body.sourceId) : null,
          isAdjusting: Boolean(req.body?.isAdjusting),
          idempotencyKey,
          lines: Array.isArray(req.body?.lines) ? req.body.lines : [],
        });
        if (gate.request) {
          await consumeApprovalRequest(
            tx,
            auth.companyId,
            toActor(req),
            gate.request.id,
            'journal_entry',
            posted.transaction.id
          );
        }
        return { gate, posted };
      });

      if (result.gate.requiresApproval) {
        return res.status(202).json({
          approvalRequired: true,
          approvalRequest: result.gate.request,
          message: 'Journal entry requires maker-checker approval before posting.',
        });
      }

      return res.status(result.posted!.idempotentReplay ? 200 : 201).json({
        companyId: auth.companyId,
        idempotentReplay: result.posted!.idempotentReplay,
        entry: result.posted!.transaction,
      });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.post('/journals/:id/reverse', requirePermission('journals:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid journal transaction id' });
      }
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || undefined;

      const result = await db.withCompanyDb(auth.companyId, tx =>
        reverseJournalEntry(tx, auth.companyId, toActor(req), id, {
          reversalDate: req.body?.reversalDate,
          reason: req.body?.reason,
          idempotencyKey,
        })
      );

      return res.status(result.idempotentReplay ? 200 : 201).json({
        companyId: auth.companyId,
        idempotentReplay: result.idempotentReplay,
        original: result.original,
        reversal: result.reversal,
      });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  // ============================================================================
  // OPENING BALANCES WIZARD
  // ============================================================================

  router.get('/opening-balances/status', requirePermission('accounts:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const status = await db.withCompanyDb(auth.companyId, async tx => {
        const obRes = await tx.query<{
          id: number;
          entry_number: string;
          txn_date: string;
          status: string;
          description: string | null;
        }>(
          `SELECT id, entry_number, txn_date::text, status, description
             FROM journal_transactions
            WHERE company_id = $1 AND source_type = 'opening_balance'
            ORDER BY id DESC`,
          [auth.companyId]
        );
        const accounts = await listAccounts(tx, auth.companyId, { includeInactive: false, sort: 'code' });
        return {
          hasOpeningBalances: obRes.rows.some(r => r.status === 'posted'),
          entries: obRes.rows.map(r => ({
            id: Number(r.id),
            entryNumber: r.entry_number,
            txnDate: r.txn_date,
            status: r.status,
            description: r.description,
          })),
          equityAccounts: accounts.filter(a => a.account_type === 'Equity'),
        };
      });
      return res.json({ companyId: auth.companyId, ...status });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.post('/opening-balances', requirePermission('journals:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || undefined;

      const result = await db.withCompanyDb(auth.companyId, tx =>
        postOpeningBalances(tx, auth.companyId, toActor(req), {
          txnDate: String(req.body?.txnDate || ''),
          description: req.body?.description,
          reference: req.body?.reference,
          autoBalanceAccountId: req.body?.autoBalanceAccountId ? Number(req.body.autoBalanceAccountId) : null,
          idempotencyKey,
          lines: Array.isArray(req.body?.lines) ? req.body.lines : [],
        })
      );

      return res.status(result.idempotentReplay ? 200 : 201).json({
        companyId: auth.companyId,
        autoBalanced: result.autoBalanced,
        idempotentReplay: result.idempotentReplay,
        entry: result.transaction,
      });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  // ============================================================================
  // FISCAL PERIODS & CLOSING LOCKS
  // ============================================================================

  router.get('/periods/capabilities', requirePermission('periods:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, auth.companyId));
      const historicalChecklist = ent.historicalFeatures.get('finance.journal_approvals') || null;
      const reopenApprovalPolicy = await db.withCompanyDb(auth.companyId, async tx => {
        if (!hasEntitlement(ent, 'finance.journal_approvals')) return null;
        const r = await tx.query<{ is_enabled: boolean; threshold_amount: string; require_note: boolean }>(
          `SELECT is_enabled, threshold_amount::text AS threshold_amount, require_note
             FROM approval_policies
            WHERE company_id = $1 AND action_type = 'period_reopen'
            LIMIT 1`,
          [auth.companyId]
        );
        if (r.rows.length === 0) return { isEnabled: false, thresholdAmount: '0.0000', requireNote: true };
        return {
          isEnabled: Boolean(r.rows[0].is_enabled),
          thresholdAmount: String(r.rows[0].threshold_amount ?? '0.0000'),
          requireNote: Boolean(r.rows[0].require_note),
        };
      });
      return res.json({
        companyId: auth.companyId,
        planSlug: ent.planSlug,
        planDisplayName: ent.planDisplayName,
        capabilities: ent.periodCloseCapabilities,
        historicalChecklist,
        reopenApprovalPolicy,
        permissions: {
          canRead: hasPermission(auth.role, 'periods:read'),
          canClose: hasPermission(auth.role, 'periods:close'),
          canReopen: hasPermission(auth.role, 'periods:reopen'),
        },
      });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.get('/periods', requirePermission('periods:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const periods = await db.withCompanyDb(auth.companyId, tx => listFiscalPeriods(tx, auth.companyId));
      return res.json({ companyId: auth.companyId, periods });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.post('/periods', requirePermission('periods:close'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const startDate = String(req.body?.startDate || '').trim();
      const endDate = String(req.body?.endDate || '').trim();
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, auth.companyId));
      if (!hasEntitlement(ent, 'finance.period_close')) {
        const yearEnd = await db.withCompanyDb(auth.companyId, tx =>
          isYearEndFiscalPeriod(tx, auth.companyId, startDate, endDate)
        );
        if (!yearEnd) {
          return res.status(403).json({
            error:
              'Your current subscription plan supports year-end accounting period locks only. Monthly or partial fiscal periods require finance.period_close.',
            code: 'ENTITLEMENT_REQUIRED',
            feature: 'finance.period_close',
            planSlug: ent.planSlug,
          });
        }
      }
      const period = await db.withCompanyDb(auth.companyId, tx =>
        createFiscalPeriod(tx, auth.companyId, toActor(req), {
          periodName: String(req.body?.periodName || ''),
          startDate,
          endDate,
          notes: req.body?.notes ?? null,
        })
      );
      return res.status(201).json({ companyId: auth.companyId, period });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.get('/periods/:id/checklist', requirePermission('periods:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const periodId = Number(req.params.id);
      if (!Number.isInteger(periodId) || periodId <= 0) {
        return res.status(400).json({ error: 'Invalid fiscal period id' });
      }
      const checklist = await db.withCompanyDb(auth.companyId, async tx => {
        if (req.historicalAccess?.active) {
          // Read-only view of persisted pre-downgrade checklist tasks — do NOT insert/mutate tasks.
          const pRes = await tx.query<{
            id: number;
            company_id: number;
            period_name: string;
            start_date: string;
            end_date: string;
            status: string;
          }>(
            `SELECT id, company_id, period_name, start_date::text AS start_date, end_date::text AS end_date, status
               FROM fiscal_periods
              WHERE company_id = $1 AND id = $2
              LIMIT 1`,
            [auth.companyId, periodId]
          );
          if (pRes.rows.length === 0) {
            throw new AccountingError(404, 'Fiscal period not found', 'PERIOD_NOT_FOUND');
          }
          const tRes = await tx.query<Record<string, unknown>>(
            `SELECT t.*, u.display_name AS completed_by_name
               FROM fiscal_period_close_tasks t
               LEFT JOIN users u ON u.id = t.completed_by
              WHERE t.company_id = $1 AND t.period_id = $2
                AND t.created_at <= $3::TIMESTAMPTZ
              ORDER BY t.sort_order ASC, t.id ASC`,
            [auth.companyId, periodId, req.historicalAccess.downgradedAt]
          );
          const tasks = tRes.rows.map(row => ({
            id: Number(row.id),
            company_id: Number(row.company_id),
            period_id: Number(row.period_id),
            task_key: String(row.task_key),
            label: String(row.label),
            category: String(row.category),
            is_required: Boolean(row.is_required),
            is_manual: Boolean(row.is_manual),
            status: row.status as 'pending' | 'complete' | 'waived',
            evidence_json: (row.evidence_json as Record<string, unknown>) ?? {},
            notes: row.notes ? String(row.notes) : null,
            completed_by: row.completed_by === null || row.completed_by === undefined ? null : Number(row.completed_by),
            completed_at: row.completed_at ? String(row.completed_at) : null,
            sort_order: Number(row.sort_order ?? 100),
          }));
          return {
            period: pRes.rows[0],
            tasks,
            allRequiredComplete: tasks.filter(t => t.is_required).every(t => t.status !== 'pending'),
            canClose: false,
            enforced: false,
          };
        }
        return getPeriodChecklist(tx, auth.companyId, periodId, toActor(req));
      });
      return res.json({
        companyId: auth.companyId,
        ...checklist,
        historicalReadOnly: Boolean(req.historicalAccess?.active),
        downgradedAt: req.historicalAccess?.downgradedAt ?? null,
        previousPlanSlug: req.historicalAccess?.previousPlanSlug ?? null,
      });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.post(
    '/periods/:id/checklist/:taskKey/complete',
    requirePermission('periods:close'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const periodId = Number(req.params.id);
        if (!Number.isInteger(periodId) || periodId <= 0) {
          return res.status(400).json({ error: 'Invalid fiscal period id' });
        }
        const task = await db.withCompanyDb(auth.companyId, tx =>
          completePeriodChecklistTask(tx, auth.companyId, periodId, toActor(req), {
            taskKey: String(req.params.taskKey || ''),
            status: req.body?.status === 'waived' ? 'waived' : 'complete',
            notes: req.body?.notes ?? null,
          })
        );
        return res.json({ companyId: auth.companyId, task });
      } catch (err) {
        return handleAccountingError(res, err);
      }
    }
  );

  router.put('/periods/checklist-policy', requirePermission('periods:close'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const policy = await db.withCompanyDb(auth.companyId, tx =>
        setPeriodCloseChecklistPolicy(tx, auth.companyId, toActor(req), Boolean(req.body?.enabled))
      );
      return res.json({ companyId: auth.companyId, policy });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.post('/periods/:id/soft-close', requirePermission('periods:close'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const periodId = Number(req.params.id);
      if (!Number.isInteger(periodId) || periodId <= 0) {
        return res.status(400).json({ error: 'Invalid fiscal period id' });
      }
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, auth.companyId));
      const useAdvancedChecklist = hasEntitlement(ent, 'finance.journal_approvals');
      const period = await db.withCompanyDb(auth.companyId, async tx => {
        if (useAdvancedChecklist) {
          await enforcePeriodCloseChecklist(tx, auth.companyId, periodId);
        }
        return softCloseFiscalPeriod(tx, auth.companyId, toActor(req), periodId);
      });
      return res.json({ companyId: auth.companyId, period });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.post('/periods/:id/close', requirePermission('periods:close'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const periodId = Number(req.params.id);
      if (!Number.isInteger(periodId) || periodId <= 0) {
        return res.status(400).json({ error: 'Invalid fiscal period id' });
      }
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, auth.companyId));
      const canMonthlyClose = hasEntitlement(ent, 'finance.period_close');
      const useAdvancedChecklist = hasEntitlement(ent, 'finance.journal_approvals');
      const result = await db.withCompanyDb(auth.companyId, async tx => {
        const pRes = await tx.query<{ start_date: string; end_date: string }>(
          `SELECT start_date::text AS start_date, end_date::text AS end_date
             FROM fiscal_periods
            WHERE company_id = $1 AND id = $2
            LIMIT 1`,
          [auth.companyId, periodId]
        );
        if (pRes.rows.length === 0) {
          throw new AccountingError(404, 'Fiscal period not found', 'PERIOD_NOT_FOUND');
        }
        if (!canMonthlyClose) {
          const yearEnd = await isYearEndFiscalPeriod(
            tx,
            auth.companyId,
            pRes.rows[0].start_date,
            pRes.rows[0].end_date
          );
          if (!yearEnd) {
            throw new AccountingError(
              403,
              'Your current subscription plan supports year-end accounting period locks only. Monthly or partial period close requires finance.period_close.',
              'ENTITLEMENT_REQUIRED'
            );
          }
        }
        if (useAdvancedChecklist) {
          await enforcePeriodCloseChecklist(tx, auth.companyId, periodId);
        }
        return closeFiscalPeriod(tx, auth.companyId, toActor(req), periodId, {
          generateClosingEntry: Boolean(req.body?.generateClosingEntry),
          retainedEarningsAccountId: req.body?.retainedEarningsAccountId
            ? Number(req.body.retainedEarningsAccountId)
            : undefined,
          notes: req.body?.notes,
        });
      });
      return res.json({ companyId: auth.companyId, ...result });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.post('/periods/:id/reopen', requirePermission('periods:reopen'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const periodId = Number(req.params.id);
      if (!Number.isInteger(periodId) || periodId <= 0) {
        return res.status(400).json({ error: 'Invalid fiscal period id' });
      }
      const cleanReason = validateReopenReason(req.body?.reason);
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || undefined;
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, auth.companyId));
      const useApprovalWorkflow = hasEntitlement(ent, 'finance.journal_approvals');

      const outcome = await db.withCompanyDb(auth.companyId, async tx => {
        const pRes = await tx.query<{
          id: number;
          period_name: string;
          start_date: string;
          end_date: string;
          status: string;
        }>(
          `SELECT id, period_name, start_date::text AS start_date, end_date::text AS end_date, status
             FROM fiscal_periods
            WHERE company_id = $1 AND id = $2
            LIMIT 1`,
          [auth.companyId, periodId]
        );
        if (pRes.rows.length === 0) {
          throw new AccountingError(404, 'Fiscal period not found', 'PERIOD_NOT_FOUND');
        }
        if (pRes.rows[0].status === 'open') {
          throw new AccountingError(409, 'Fiscal period is already open', 'PERIOD_ALREADY_OPEN');
        }

        let approvalRequestId: number | null = null;
        if (useApprovalWorkflow) {
          const gate = await evaluateApprovalGate(tx, auth.companyId, toActor(req), {
            actionType: 'period_reopen',
            entityType: 'fiscal_period',
            amount: 0n,
            businessDate: pRes.rows[0].end_date,
            payload: { periodId, reason: cleanReason },
            approvalRequestId: req.body?.approvalRequestId ? Number(req.body.approvalRequestId) : null,
            idempotencyKey,
          });
          if (gate.requiresApproval) {
            return { gate, period: null };
          }
          approvalRequestId = gate.request?.id ?? null;
        }

        const period = await reopenFiscalPeriod(tx, auth.companyId, toActor(req), periodId, cleanReason, {
          approvalRequestId,
        });
        if (approvalRequestId) {
          await consumeApprovalRequest(tx, auth.companyId, toActor(req), approvalRequestId, 'fiscal_period', periodId);
        }
        return { gate: null, period };
      });

      if (outcome.gate?.requiresApproval) {
        return res.status(202).json({
          approvalRequired: true,
          approvalRequest: outcome.gate.request,
          message: 'Period reopening requires maker-checker approval before taking effect.',
        });
      }

      return res.json({ companyId: auth.companyId, period: outcome.period });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  // ============================================================================
  // FINANCIAL YEARS (MULTI-YEAR SWITCHING & FULL CRUD LIFECYCLE)
  // ============================================================================

  router.get('/financial-years', requirePermission('periods:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const financialYears = await db.withCompanyDb(auth.companyId, tx =>
        listFinancialYears(tx, auth.companyId)
      );
      return res.json({ companyId: auth.companyId, financialYears });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.get('/financial-years/:id', requirePermission('periods:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const fyId = Number(req.params.id);
      if (!Number.isInteger(fyId) || fyId <= 0) {
        return res.status(400).json({ error: 'Invalid financial year id' });
      }
      const financialYear = await db.withCompanyDb(auth.companyId, tx =>
        getFinancialYearById(tx, auth.companyId, fyId)
      );
      return res.json({ companyId: auth.companyId, financialYear });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.post('/financial-years', requirePermission('periods:close'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const body = req.body || {};
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, auth.companyId));
      if (body.status === 'soft_closed' && !hasEntitlement(ent, 'finance.period_close')) {
        return res.status(403).json({
          error: 'Soft-closing a financial year requires finance.period_close.',
          code: 'ENTITLEMENT_REQUIRED',
          feature: 'finance.period_close',
          planSlug: ent.planSlug,
        });
      }
      if (body.autoCreatePeriods && !hasEntitlement(ent, 'finance.period_close')) {
        return res.status(403).json({
          error: 'Auto-creating monthly accounting periods requires finance.period_close.',
          code: 'ENTITLEMENT_REQUIRED',
          feature: 'finance.period_close',
          planSlug: ent.planSlug,
        });
      }
      const financialYear = await db.withCompanyDb(auth.companyId, tx =>
        createFinancialYear(tx, auth.companyId, toActor(req), {
          code: String(body.code || ''),
          label: String(body.label || ''),
          yearNumber: body.yearNumber !== undefined ? Number(body.yearNumber) : undefined,
          startDate: String(body.startDate || ''),
          endDate: String(body.endDate || ''),
          status: body.status,
          isCurrent: body.isCurrent !== undefined ? Boolean(body.isCurrent) : undefined,
          notes: body.notes ?? null,
          autoCreatePeriods: Boolean(body.autoCreatePeriods),
        })
      );
      return res.status(201).json({ companyId: auth.companyId, financialYear });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  const handleUpdateFinancialYear = async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const fyId = Number(req.params.id);
      if (!Number.isInteger(fyId) || fyId <= 0) {
        return res.status(400).json({ error: 'Invalid financial year id' });
      }
      const body = req.body || {};
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, auth.companyId));
      const useApprovalWorkflow = hasEntitlement(ent, 'finance.journal_approvals');
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || body?.idempotencyKey || undefined;

      const outcome = await db.withCompanyDb(auth.companyId, async tx => {
        const currentFy = await getFinancialYearById(tx, auth.companyId, fyId);
        const nextStatus = body.status !== undefined ? String(body.status) : currentFy.status;
        const isReopening =
          nextStatus === 'open' && (currentFy.status === 'closed' || currentFy.status === 'soft_closed');
        const isSoftClosing = nextStatus === 'soft_closed' && currentFy.status !== 'soft_closed';

        if (isSoftClosing && !hasEntitlement(ent, 'finance.period_close')) {
          throw new AccountingError(
            403,
            'Soft-closing a financial year requires finance.period_close.',
            'ENTITLEMENT_REQUIRED'
          );
        }

        let approvalRequestId: number | null = null;
        if (isReopening) {
          if (!hasPermission(auth.role, 'periods:reopen')) {
            throw new AccountingError(
              403,
              'Reopening a locked financial year requires the periods:reopen permission.',
              'FORBIDDEN'
            );
          }
          if (!hasEntitlement(ent, 'finance.period_close')) {
            throw new AccountingError(
              403,
              'Controlled reopening of a locked financial year requires finance.period_close.',
              'ENTITLEMENT_REQUIRED'
            );
          }
          const cleanReason = validateReopenReason(body.reason);
          if (useApprovalWorkflow) {
            const gate = await evaluateApprovalGate(tx, auth.companyId, toActor(req), {
              actionType: 'period_reopen',
              entityType: 'financial_year',
              amount: 0n,
              businessDate: currentFy.endDate,
              payload: { financialYearId: fyId, reason: cleanReason },
              approvalRequestId: body.approvalRequestId ? Number(body.approvalRequestId) : null,
              idempotencyKey,
            });
            if (gate.requiresApproval) {
              return { gate, financialYear: null };
            }
            approvalRequestId = gate.request?.id ?? null;
          }
        }

        const financialYear = await updateFinancialYear(tx, auth.companyId, toActor(req), fyId, {
          code: body.code,
          label: body.label,
          yearNumber: body.yearNumber !== undefined ? Number(body.yearNumber) : undefined,
          startDate: body.startDate,
          endDate: body.endDate,
          status: body.status,
          isCurrent: body.isCurrent !== undefined ? Boolean(body.isCurrent) : undefined,
          notes: body.notes,
          reason: body.reason,
          approvalRequestId,
        });
        if (approvalRequestId) {
          await consumeApprovalRequest(tx, auth.companyId, toActor(req), approvalRequestId, 'financial_year', fyId);
        }
        return { gate: null, financialYear };
      });

      if (outcome.gate?.requiresApproval) {
        return res.status(202).json({
          approvalRequired: true,
          approvalRequest: outcome.gate.request,
          message: 'Financial year reopening requires maker-checker approval before taking effect.',
        });
      }

      return res.json({ companyId: auth.companyId, financialYear: outcome.financialYear });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  };

  router.put('/financial-years/:id', requirePermission('periods:close'), handleUpdateFinancialYear);
  router.patch('/financial-years/:id', requirePermission('periods:close'), handleUpdateFinancialYear);

  router.post(
    '/financial-years/:id/set-current',
    requirePermission('periods:close'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const fyId = Number(req.params.id);
        if (!Number.isInteger(fyId) || fyId <= 0) {
          return res.status(400).json({ error: 'Invalid financial year id' });
        }
        const financialYear = await db.withCompanyDb(auth.companyId, tx =>
          setCurrentFinancialYear(tx, auth.companyId, toActor(req), fyId)
        );
        return res.json({ companyId: auth.companyId, financialYear });
      } catch (err) {
        return handleAccountingError(res, err);
      }
    }
  );

  router.delete('/financial-years/:id', requirePermission('periods:close'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const fyId = Number(req.params.id);
      if (!Number.isInteger(fyId) || fyId <= 0) {
        return res.status(400).json({ error: 'Invalid financial year id' });
      }
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, auth.companyId));
      const result = await db.withCompanyDb(auth.companyId, async tx => {
        const fy = await getFinancialYearById(tx, auth.companyId, fyId);
        if (fy.status === 'soft_closed' && !hasEntitlement(ent, 'finance.period_close')) {
          throw new AccountingError(
            403,
            'Deleting a soft-closed financial year requires finance.period_close.',
            'ENTITLEMENT_REQUIRED'
          );
        }
        return deleteFinancialYear(tx, auth.companyId, toActor(req), fyId);
      });
      return res.json({ companyId: auth.companyId, ...result });
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  // ============================================================================
  // FINANCIAL STATEMENTS & GENERAL LEDGER REPORTS
  // ============================================================================

  router.get('/reports/general-ledger', requirePermission('reports:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const accountId = req.query.accountId ? Number(req.query.accountId) : null;
      const report = await db.withCompanyDb(auth.companyId, tx =>
        getGeneralLedger(tx, auth.companyId, {
          startDate: req.query.startDate ? String(req.query.startDate) : undefined,
          endDate: req.query.endDate ? String(req.query.endDate) : undefined,
          accountId,
          basis: parseBasisQuery(req.query.basis),
          excludeAdjusting: parseBoolQuery(req.query.excludeAdjusting),
        })
      );
      return res.json(report);
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.get('/reports/trial-balance', requirePermission('reports:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const report = await db.withCompanyDb(auth.companyId, tx =>
        getTrialBalance(tx, auth.companyId, {
          startDate: req.query.startDate ? String(req.query.startDate) : undefined,
          endDate: req.query.endDate ? String(req.query.endDate) : undefined,
          asOfDate: req.query.asOfDate ? String(req.query.asOfDate) : undefined,
          basis: parseBasisQuery(req.query.basis),
          excludeAdjusting: parseBoolQuery(req.query.excludeAdjusting),
          hideZero: parseBoolQuery(req.query.hideZero),
        })
      );
      return res.json(report);
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.get('/reports/trial-balance/csv', requirePermission('reports:export'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const report = await db.withCompanyDb(auth.companyId, async tx => {
        const tb = await getTrialBalance(tx, auth.companyId, {
          startDate: req.query.startDate ? String(req.query.startDate) : undefined,
          endDate: req.query.endDate ? String(req.query.endDate) : undefined,
          asOfDate: req.query.asOfDate ? String(req.query.asOfDate) : undefined,
          basis: parseBasisQuery(req.query.basis),
          excludeAdjusting: parseBoolQuery(req.query.excludeAdjusting),
          hideZero: parseBoolQuery(req.query.hideZero),
        });
        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'REPORT_EXPORTED',
          tableName: 'journal_lines',
          recordId: auth.companyId,
          newValues: { report: 'trial_balance', format: 'csv', startDate: tb.startDate, endDate: tb.endDate },
        });
        return tb;
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="trial-balance_${report.startDate}_${report.endDate}.csv"`
      );
      return res.send(formatTrialBalanceCsv(report));
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.get('/reports/profit-and-loss', requirePermission('reports:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const report = await db.withCompanyDb(auth.companyId, tx =>
        getProfitAndLoss(tx, auth.companyId, {
          startDate: req.query.startDate ? String(req.query.startDate) : undefined,
          endDate: req.query.endDate ? String(req.query.endDate) : undefined,
          basis: parseBasisQuery(req.query.basis),
          excludeAdjusting: parseBoolQuery(req.query.excludeAdjusting),
          hideZero: parseBoolQuery(req.query.hideZero),
        })
      );
      return res.json(report);
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.get('/reports/profit-and-loss/csv', requirePermission('reports:export'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const report = await db.withCompanyDb(auth.companyId, async tx => {
        const pl = await getProfitAndLoss(tx, auth.companyId, {
          startDate: req.query.startDate ? String(req.query.startDate) : undefined,
          endDate: req.query.endDate ? String(req.query.endDate) : undefined,
          basis: parseBasisQuery(req.query.basis),
          excludeAdjusting: parseBoolQuery(req.query.excludeAdjusting),
          hideZero: parseBoolQuery(req.query.hideZero),
        });
        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'REPORT_EXPORTED',
          tableName: 'journal_lines',
          recordId: auth.companyId,
          newValues: { report: 'profit_and_loss', format: 'csv', startDate: pl.startDate, endDate: pl.endDate },
        });
        return pl;
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="profit-and-loss_${report.startDate}_${report.endDate}.csv"`
      );
      return res.send(formatProfitAndLossCsv(report));
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.get('/reports/balance-sheet', requirePermission('reports:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const report = await db.withCompanyDb(auth.companyId, tx =>
        getBalanceSheet(tx, auth.companyId, {
          asOfDate: req.query.asOfDate ? String(req.query.asOfDate) : undefined,
          basis: parseBasisQuery(req.query.basis),
          excludeAdjusting: parseBoolQuery(req.query.excludeAdjusting),
          hideZero: parseBoolQuery(req.query.hideZero),
        })
      );
      return res.json(report);
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.get('/reports/balance-sheet/csv', requirePermission('reports:export'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const report = await db.withCompanyDb(auth.companyId, async tx => {
        const bs = await getBalanceSheet(tx, auth.companyId, {
          asOfDate: req.query.asOfDate ? String(req.query.asOfDate) : undefined,
          basis: parseBasisQuery(req.query.basis),
          excludeAdjusting: parseBoolQuery(req.query.excludeAdjusting),
          hideZero: parseBoolQuery(req.query.hideZero),
        });
        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'REPORT_EXPORTED',
          tableName: 'journal_lines',
          recordId: auth.companyId,
          newValues: { report: 'balance_sheet', format: 'csv', asOfDate: bs.asOfDate },
        });
        return bs;
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="balance-sheet_${report.asOfDate}.csv"`);
      return res.send(formatBalanceSheetCsv(report));
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.get('/reports/cash-flow', requirePermission('reports:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const report = await db.withCompanyDb(auth.companyId, tx =>
        getCashFlowStatement(tx, auth.companyId, {
          startDate: req.query.startDate ? String(req.query.startDate) : undefined,
          endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        })
      );
      return res.json(report);
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  router.get('/reports/cash-flow/csv', requirePermission('reports:export'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const report = await db.withCompanyDb(auth.companyId, async tx => {
        const cf = await getCashFlowStatement(tx, auth.companyId, {
          startDate: req.query.startDate ? String(req.query.startDate) : undefined,
          endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        });
        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'REPORT_EXPORTED',
          tableName: 'journal_lines',
          recordId: auth.companyId,
          newValues: { report: 'cash_flow', format: 'csv', startDate: cf.startDate, endDate: cf.endDate },
        });
        return cf;
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="cash-flow_${report.startDate}_${report.endDate}.csv"`);
      return res.send(formatCashFlowCsv(report));
    } catch (err) {
      return handleAccountingError(res, err);
    }
  });

  return router;
}

