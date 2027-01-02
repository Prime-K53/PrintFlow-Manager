import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import {
  createCompanyBranch,
  createInterBranchTransfer,
  getCompanyBranchFinancialReport,
  getUserCompanyBranchScope,
  listCompanyBranches,
  listInterBranchTransfers,
  setCompanyBranchActive,
  setUserCompanyBranchAccess,
  updateCompanyBranch,
} from '../services/companyBranchService.ts';

function handleErr(res: Response, err: unknown) {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const message = err instanceof Error ? err.message : String(err);
  return res.status(500).json({ error: message || 'Company branch request failed' });
}

export function createCompanyBranchRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requirePermission, rejectCrossCompanyParams } = createAuthMiddleware(db);

  // GET /api/company-branches — list company branches scoped to user access
  router.get('/company-branches', requireAuth, rejectCrossCompanyParams, async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const includeInactive = req.query.includeInactive !== 'false';
      const data = await db.withCompanyDb(auth.companyId, tx =>
        listCompanyBranches(tx, auth.companyId, auth.userId, { includeInactive })
      );
      return res.json(data);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // POST /api/company-branches — Administrator creates a new branch (no hardcoded limit)
  router.post(
    '/company-branches',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const branch = await db.withCompanyDb(auth.companyId, tx =>
          createCompanyBranch(
            tx,
            auth.companyId,
            { userId: auth.userId, username: auth.username },
            {
              branchCode: String(req.body?.branchCode || ''),
              name: String(req.body?.name || ''),
              address: req.body?.address ?? null,
              cityStateZip: req.body?.cityStateZip ?? null,
              phone: req.body?.phone ?? null,
              email: req.body?.email ?? null,
              managerUserId: req.body?.managerUserId ? Number(req.body.managerUserId) : null,
            }
          )
        );
        return res.status(201).json({ branch });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // PATCH /api/company-branches/:id — edit branch details
  router.patch(
    '/company-branches/:id',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const branchId = Number(req.params.id);
        if (!Number.isInteger(branchId) || branchId <= 0) {
          return res.status(400).json({ error: 'Invalid branch id' });
        }
        const branch = await db.withCompanyDb(auth.companyId, tx =>
          updateCompanyBranch(
            tx,
            auth.companyId,
            branchId,
            { userId: auth.userId, username: auth.username },
            {
              branchCode: req.body?.branchCode,
              name: req.body?.name,
              address: req.body?.address,
              cityStateZip: req.body?.cityStateZip,
              phone: req.body?.phone,
              email: req.body?.email,
              managerUserId: req.body?.managerUserId !== undefined
                ? (req.body.managerUserId ? Number(req.body.managerUserId) : null)
                : undefined,
            }
          )
        );
        return res.json({ branch });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // POST /api/company-branches/:id/deactivate — soft-deactivate while preserving history
  router.post(
    '/company-branches/:id/deactivate',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const branchId = Number(req.params.id);
        const branch = await db.withCompanyDb(auth.companyId, tx =>
          setCompanyBranchActive(tx, auth.companyId, branchId, false, {
            userId: auth.userId,
            username: auth.username,
          })
        );
        return res.json({ branch });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // POST /api/company-branches/:id/activate — reactivate branch
  router.post(
    '/company-branches/:id/activate',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const branchId = Number(req.params.id);
        const branch = await db.withCompanyDb(auth.companyId, tx =>
          setCompanyBranchActive(tx, auth.companyId, branchId, true, {
            userId: auth.userId,
            username: auth.username,
          })
        );
        return res.json({ branch });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // GET /api/company-branches/access/:userId — inspect user's branch access scope
  router.get(
    '/company-branches/access/:userId',
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission('users:list'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const userId = Number(req.params.userId);
        const scope = await db.withCompanyDb(auth.companyId, tx =>
          getUserCompanyBranchScope(tx, auth.companyId, userId)
        );
        return res.json({ userId, scope });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // PUT /api/company-branches/access/:userId — assign branch-level access restrictions
  router.put(
    '/company-branches/access/:userId',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('users:manage'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const userId = Number(req.params.userId);
        const restrict = Boolean(req.body?.restrict);
        const branchIds = Array.isArray(req.body?.branchIds) ? req.body.branchIds.map(Number) : [];
        const scope = await db.withCompanyDb(auth.companyId, tx =>
          setUserCompanyBranchAccess(
            tx,
            auth.companyId,
            userId,
            { restrict, branchIds },
            { userId: auth.userId, username: auth.username }
          )
        );
        return res.json({ userId, scope });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // GET /api/company-branches/transfers — list inter-branch transfers
  router.get(
    '/company-branches/transfers',
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission('reports:read'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const transfers = await db.withCompanyDb(auth.companyId, tx =>
          listInterBranchTransfers(tx, auth.companyId, auth.userId)
        );
        return res.json({ transfers });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // POST /api/company-branches/transfers — post balanced inter-branch transfer JE
  router.post(
    '/company-branches/transfers',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('journals:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const transfer = await db.withCompanyDb(auth.companyId, tx =>
          createInterBranchTransfer(
            tx,
            auth.companyId,
            { userId: auth.userId, username: auth.username },
            {
              fromBranchId: Number(req.body?.fromBranchId),
              toBranchId: Number(req.body?.toBranchId),
              amount: Number(req.body?.amount),
              transferDate: String(req.body?.transferDate || new Date().toISOString().slice(0, 10)),
              memo: req.body?.memo ?? null,
              sourceAccountId: req.body?.sourceAccountId ? Number(req.body.sourceAccountId) : null,
              destinationAccountId: req.body?.destinationAccountId ? Number(req.body.destinationAccountId) : null,
            }
          )
        );
        return res.status(201).json({ transfer });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // GET /api/company-branches/reports/financials — branch & consolidated GL-reconciled report
  router.get(
    '/company-branches/reports/financials',
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission('reports:read'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const startDate = req.query.startDate ? String(req.query.startDate) : null;
        const endDate = req.query.endDate ? String(req.query.endDate) : null;
        const branchId = req.query.branchId ? Number(req.query.branchId) : null;
        const report = await db.withCompanyDb(auth.companyId, tx =>
          getCompanyBranchFinancialReport(tx, auth.companyId, auth.userId, {
            startDate,
            endDate,
            branchId: branchId && Number.isInteger(branchId) ? branchId : null,
          })
        );
        return res.json(report);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  return router;
}
