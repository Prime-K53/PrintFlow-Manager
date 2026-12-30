import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware, filterHistoricalRows, isRecordHistorical } from '../services/entitlements.ts';
import { AccountingError, ActorContext } from '../services/accountingEngine.ts';
import {
  ApprovalStatus,
  approveApprovalRequest,
  cancelApprovalRequest,
  getApprovalRequest,
  listApprovalPolicies,
  listApprovalRequests,
  rejectApprovalRequest,
  updateApprovalPolicy,
} from '../services/approvalService.ts';

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return { userId: auth.userId, username: auth.username, role: auth.role };
}

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const pgCode = (err as any)?.code;
  const msg = (err as any)?.message || 'Approval operation failed';
  if (pgCode === '23505' || pgCode === '23514') {
    return res.status(409).json({ error: msg, code: pgCode });
  }
  console.error('[Approval Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

const VALID_STATUSES: ApprovalStatus[] = ['pending', 'approved', 'rejected', 'cancelled'];

export function createApprovalRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlementOrHistoricalRead } = createEntitlementMiddleware(db);
  router.use(requireAuth, csrfProtection, rejectCrossCompanyParams);
  router.use('/approvals/policies', requireEntitlementOrHistoricalRead('finance.journal_approvals'));
  router.use('/approvals', requireEntitlementOrHistoricalRead('finance.budgets'));

  router.get('/approvals/policies', requirePermission('approvals:read'), async (req: Request, res: Response) => {
    try {
      const policies = await db.withCompanyDb(req.auth!.companyId, tx => {
        if (req.historicalAccess?.active) {
          // Do NOT insert/ensure missing policies during historical read-only mode.
          return tx
            .query<Record<string, unknown>>(
              `SELECT id, company_id, action_type, threshold_amount::text AS threshold_amount,
                      is_enabled, require_note, created_at::text AS created_at, updated_at::text AS updated_at
                 FROM approval_policies
                WHERE company_id = $1
                  AND created_at <= $2::TIMESTAMPTZ
                ORDER BY action_type ASC`,
              [req.auth!.companyId, req.historicalAccess.downgradedAt]
            )
            .then(r =>
              r.rows.map(row => ({
                id: Number(row.id),
                company_id: Number(row.company_id),
                action_type: row.action_type,
                threshold_amount: String(row.threshold_amount ?? '0.0000'),
                is_enabled: Boolean(row.is_enabled),
                require_note: Boolean(row.require_note),
                created_at: String(row.created_at),
                updated_at: String(row.updated_at),
              }))
            );
        }
        return listApprovalPolicies(tx, req.auth!.companyId);
      });
      return res.json({
        companyId: req.auth!.companyId,
        policies,
        historicalReadOnly: Boolean(req.historicalAccess?.active),
        downgradedAt: req.historicalAccess?.downgradedAt ?? null,
        previousPlanSlug: req.historicalAccess?.previousPlanSlug ?? null,
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.put('/approvals/policies', requirePermission('approvals:configure'), async (req: Request, res: Response) => {
    try {
      const policy = await db.withCompanyDb(req.auth!.companyId, tx =>
        updateApprovalPolicy(tx, req.auth!.companyId, toActor(req), {
          actionType: req.body?.actionType,
          thresholdAmount: req.body?.thresholdAmount ?? req.body?.threshold,
          isEnabled: req.body?.isEnabled,
          requireNote: req.body?.requireNote,
        })
      );
      return res.json({ policy });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/approvals', requirePermission('approvals:read'), async (req: Request, res: Response) => {
    try {
      const rawStatus = req.query.status ? String(req.query.status) : 'pending';
      const status = VALID_STATUSES.includes(rawStatus as ApprovalStatus)
        ? (rawStatus as ApprovalStatus)
        : 'pending';
      const rawRequests = await db.withCompanyDb(req.auth!.companyId, tx =>
        listApprovalRequests(tx, req.auth!.companyId, status === 'pending' ? 'pending' : status)
      );
      const requests = filterHistoricalRows(rawRequests, req.historicalAccess, ['requested_at', 'created_at']);
      return res.json({
        companyId: req.auth!.companyId,
        status,
        requests,
        historicalReadOnly: Boolean(req.historicalAccess?.active),
        downgradedAt: req.historicalAccess?.downgradedAt ?? null,
        previousPlanSlug: req.historicalAccess?.previousPlanSlug ?? null,
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/approvals/:id', requirePermission('approvals:read'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid approval request id' });
      }
      const request = await db.withCompanyDb(req.auth!.companyId, tx =>
        getApprovalRequest(tx, req.auth!.companyId, id)
      );
      if (
        req.historicalAccess?.active &&
        !isRecordHistorical(request.requested_at || request.created_at, req.historicalAccess.downgradedAt)
      ) {
        return res.status(403).json({
          error: 'This approval record was created after your subscription downgrade and is not accessible on your current plan.',
          code: 'ENTITLEMENT_REQUIRED',
          feature: req.historicalAccess.feature,
        });
      }
      return res.json({
        request,
        historicalReadOnly: Boolean(req.historicalAccess?.active),
        downgradedAt: req.historicalAccess?.downgradedAt ?? null,
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/approvals/:id/approve', requirePermission('approvals:decide'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid approval request id' });
      }
      const request = await db.withCompanyDb(req.auth!.companyId, tx =>
        approveApprovalRequest(tx, req.auth!.companyId, toActor(req), id, req.body?.note)
      );
      return res.json({ request });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/approvals/:id/reject', requirePermission('approvals:decide'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid approval request id' });
      }
      const request = await db.withCompanyDb(req.auth!.companyId, tx =>
        rejectApprovalRequest(tx, req.auth!.companyId, toActor(req), id, String(req.body?.note || ''))
      );
      return res.json({ request });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/approvals/:id/cancel', requirePermission('approvals:read'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid approval request id' });
      }
      const request = await db.withCompanyDb(req.auth!.companyId, tx =>
        cancelApprovalRequest(tx, req.auth!.companyId, toActor(req), id)
      );
      return res.json({ request });
    } catch (err) {
      return handleError(res, err);
    }
  });

  return router;
}