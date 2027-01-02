// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { migrateUp } from '../../../db/migrator.ts';
import { createCompanyInTx } from '../db.ts';
import {
  assertBranchAccess,
  createCompanyBranch,
  createInterBranchTransfer,
  getCompanyBranchFinancialReport,
  listCompanyBranches,
  setCompanyBranchActive,
  setUserCompanyBranchAccess,
} from './companyBranchService.ts';

async function createIsolatedDb() {
  const db = new PGlite();
  await migrateUp(
    {
      exec: async (sql: string) => {
        await db.exec(sql);
      },
      query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {
        const res = await db.query<T>(sql, params);
        return { rows: res.rows };
      },
    },
    undefined
  );
  return db;
}

describe('First-Time Customer Provisioning & Company Branches (Isolated PGlite)', () => {
  it('provisions production companies with Head Office, zero fabricated banks/TPINs, and preserves customer_branches separation', async () => {
    const db = await createIsolatedDb();
    try {
      await db.exec(`BEGIN; SET LOCAL app.bypass_rls = 'on';`);
      const u1 = await db.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active, email_verified)
         VALUES ('owner_prod', 'owner@lilongweprint.mw', 'Chisomo Banda', 'hash_unused', TRUE, TRUE)
         RETURNING id`
      );
      const userId = Number(u1.rows[0].id);

      const comp = await createCompanyInTx(db as any, {
        name: 'Lilongwe Print Studio',
        ownerUserId: userId,
        ownerUsername: 'owner_prod',
        makeDefault: true,
        accountClassification: 'production',
        baseCurrency: 'MWK',
        currencySymbol: 'K',
        fiscalYearStartMonth: 7,
      });

      // 1. Default Head Office company branch automatically established
      const branches = await listCompanyBranches(db as any, comp.companyId, userId);
      expect(branches.branches).toHaveLength(1);
      expect(branches.branches[0].branchCode).toBe('HO');
      expect(branches.branches[0].isHeadOffice).toBe(true);
      expect(branches.branches[0].isActive).toBe(true);

      // 2. Zero fabricated bank accounts or placeholder TPINs
      const banks = await db.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM bank_accounts WHERE company_id = $1`,
        [comp.companyId]
      );
      expect(Number(banks.rows[0].cnt)).toBe(0);

      const compRow = await db.query<{ tax_id_ein: string | null; base_currency: string; fiscal_year_start_month: number }>(
        `SELECT tax_id_ein, base_currency, fiscal_year_start_month FROM companies WHERE id = $1`,
        [comp.companyId]
      );
      expect(compRow.rows[0].tax_id_ein).toBeNull();
      expect(compRow.rows[0].base_currency).toBe('MWK');
      expect(Number(compRow.rows[0].fiscal_year_start_month)).toBe(7);

      // 3. Create additional branches without hardcoded limits, enforce tenant & branch isolation
      const btz = await createCompanyBranch(
        db as any,
        comp.companyId,
        { userId, username: 'owner_prod' },
        { branchCode: 'BTZ', name: 'Blantyre Branch', cityStateZip: 'Blantyre' }
      );
      const mzz = await createCompanyBranch(
        db as any,
        comp.companyId,
        { userId, username: 'owner_prod' },
        { branchCode: 'MZZ', name: 'Mzuzu Branch', cityStateZip: 'Mzuzu' }
      );
      expect(btz.isHeadOffice).toBe(false);
      expect(mzz.isHeadOffice).toBe(false);

      // Cannot deactivate Head Office
      await expect(
        setCompanyBranchActive(db as any, comp.companyId, branches.branches[0].id, false, {
          userId,
          username: 'owner_prod',
        })
      ).rejects.toThrow(/Head Office cannot be deactivated/i);

      // Second isolated company cannot access Company A branches
      const u2 = await db.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active, email_verified)
         VALUES ('owner_b', 'owner@otherpress.mw', 'Other Owner', 'hash_unused', TRUE, TRUE)
         RETURNING id`
      );
      const compB = await createCompanyInTx(db as any, {
        name: 'Other Press Ltd',
        ownerUserId: Number(u2.rows[0].id),
        ownerUsername: 'owner_b',
        makeDefault: true,
        accountClassification: 'production',
      });
      await expect(
        assertBranchAccess(db as any, compB.companyId, Number(u2.rows[0].id), btz.id)
      ).rejects.toThrow(/not found/i);

      // Branch-level access control for restricted staff member
      const staff = await db.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active, email_verified)
         VALUES ('btz_clerk', 'btz@lilongweprint.mw', 'BTZ Clerk', 'hash_unused', TRUE, TRUE)
         RETURNING id`
      );
      const staffId = Number(staff.rows[0].id);
      await db.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active)
         VALUES ($1, $2, 'Bookkeeper', TRUE, TRUE)`,
        [comp.companyId, staffId]
      );
      await setUserCompanyBranchAccess(
        db as any,
        comp.companyId,
        staffId,
        { restrict: true, branchIds: [btz.id] },
        { userId, username: 'owner_prod' }
      );
      const scopedList = await listCompanyBranches(db as any, comp.companyId, staffId);
      expect(scopedList.branches.map(b => b.id)).toEqual([btz.id]);
      await expect(assertBranchAccess(db as any, comp.companyId, staffId, mzz.id)).rejects.toThrow(
        /do not have access/i
      );

      // Inter-branch transfer reconciles to zero on Inter-Branch Clearing (1350)
      const transfer = await createInterBranchTransfer(
        db as any,
        comp.companyId,
        { userId, username: 'owner_prod' },
        {
          fromBranchId: branches.branches[0].id,
          toBranchId: btz.id,
          amount: 250000,
          transferDate: '2026-12-01',
          memo: 'Float to Blantyre branch',
        }
      );
      expect(transfer.status).toBe('posted');

      // Post revenue to BTZ branch and verify consolidated reconciliation
      const jeRes = await db.query<{ id: number }>(
        `INSERT INTO journal_transactions (
           company_id, entry_number, txn_date, description, source_type, status, is_posted, created_by, company_branch_id
         ) VALUES ($1, 'JE-TEST-REV-1', '2026-12-05', 'BTZ print sales', 'manual', 'posted', TRUE, $2, $3)
         RETURNING id`,
        [comp.companyId, userId, btz.id]
      );
      await db.query(
        `INSERT INTO journal_lines (company_id, transaction_id, line_order, account_id, basis, description, debit, credit, company_branch_id)
         VALUES
           ($1, $2, 1, $3, 'both', 'Cash received', 100000, 0, $5),
           ($1, $2, 2, $4, 'both', 'Sales revenue', 0, 100000, $5)`,
        [comp.companyId, Number(jeRes.rows[0].id), comp.accountsByCode['1000'], comp.accountsByCode['4000'], btz.id]
      );

      const report = await getCompanyBranchFinancialReport(db as any, comp.companyId, userId);
      expect(report.reconciliation.isReconciled).toBe(true);
      expect(report.reconciliation.interBranchEliminationNet).toBe(0);
      expect(report.consolidated.revenue).toBe(100000);
      expect(report.branches.find(b => b.branchId === btz.id)?.revenue).toBe(100000);

      // Deactivating a branch preserves historical GL transactions & reconciliation
      const deactivated = await setCompanyBranchActive(db as any, comp.companyId, btz.id, false, {
        userId,
        username: 'owner_prod',
      });
      expect(deactivated.isActive).toBe(false);
      const afterReport = await getCompanyBranchFinancialReport(db as any, comp.companyId, userId);
      expect(afterReport.reconciliation.isReconciled).toBe(true);
      expect(afterReport.consolidated.revenue).toBe(100000);

      await db.exec(`ROLLBACK;`);
    } finally {
      await db.close();
    }
  }, 60_000);
});
