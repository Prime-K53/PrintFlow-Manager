import { SqlExecutor } from '../../../db/migrator.ts';
import { AccountingError } from './accountingEngine.ts';
import { writeAuditLog } from '../audit.ts';

export interface CompanyBranchRecord {
  id: number;
  companyId: number;
  branchCode: string;
  name: string;
  isHeadOffice: boolean;
  isActive: boolean;
  address: string | null;
  cityStateZip: string | null;
  phone: string | null;
  email: string | null;
  managerUserId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CompanyBranchAccessScope {
  restricted: boolean;
  allowedBranchIds: number[];
}

export interface InterBranchTransferRecord {
  id: number;
  companyId: number;
  transferNumber: string;
  fromBranchId: number;
  fromBranchName: string;
  fromBranchCode: string;
  toBranchId: number;
  toBranchName: string;
  toBranchCode: string;
  amount: number;
  currencyCode: string;
  transferDate: string;
  memo: string | null;
  status: 'posted' | 'reversed';
  journalEntryId: number | null;
  reversalJournalEntryId: number | null;
  createdBy: number | null;
  createdAt: string;
}

export interface BranchFinancialRow {
  branchId: number | null;
  branchCode: string;
  branchName: string;
  isHeadOffice: boolean;
  isActive: boolean;
  revenue: number;
  cogs: number;
  operatingExpenses: number;
  netIncome: number;
  assetsExclInterBranch: number;
  liabilities: number;
  equity: number;
  interBranchClearingBalance: number;
}

export interface CompanyBranchFinancialReport {
  companyId: number;
  currencyCode: string;
  currencySymbol: string;
  startDate: string | null;
  endDate: string | null;
  branches: BranchFinancialRow[];
  unassignedHistorical: BranchFinancialRow;
  consolidated: {
    revenue: number;
    cogs: number;
    operatingExpenses: number;
    netIncome: number;
    assetsExclInterBranch: number;
    liabilities: number;
    equity: number;
    interBranchClearingBalance: number;
  };
  reconciliation: {
    revenueVariance: number;
    expensesVariance: number;
    netIncomeVariance: number;
    interBranchEliminationNet: number;
    isReconciled: boolean;
  };
}

/** Exact integer scaling to 1e4 (matches NUMERIC(19,4) without binary float drift). */
function toMicros(raw: unknown): bigint {
  const s = String(raw ?? '0').trim();
  if (!s) return 0n;
  const neg = s.startsWith('-');
  const unsigned = neg ? s.slice(1) : s;
  const [intPart = '0', fracPart = ''] = unsigned.split('.');
  const padded = (fracPart + '0000').slice(0, 4);
  const abs = BigInt(intPart.replace(/[^0-9]/g, '') || '0') * 10000n + BigInt(padded.replace(/[^0-9]/g, '') || '0');
  return neg ? -abs : abs;
}

function fromMicros(val: bigint): number {
  return Number(val) / 10000;
}

function formatMicros(val: bigint): string {
  const neg = val < 0n;
  const abs = neg ? -val : val;
  const intPart = abs / 10000n;
  const fracPart = String(abs % 10000n).padStart(4, '0');
  return `${neg ? '-' : ''}${intPart.toString()}.${fracPart}`;
}

function mapBranchRow(r: any): CompanyBranchRecord {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    branchCode: String(r.branch_code),
    name: String(r.name),
    isHeadOffice: Boolean(r.is_head_office),
    isActive: Boolean(r.is_active),
    address: r.address ?? null,
    cityStateZip: r.city_state_zip ?? null,
    phone: r.phone ?? null,
    email: r.email ?? null,
    managerUserId: r.manager_user_id !== null && r.manager_user_id !== undefined ? Number(r.manager_user_id) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export async function ensureHeadOfficeBranch(tx: SqlExecutor, companyId: number): Promise<CompanyBranchRecord> {
  await tx.query(
    `INSERT INTO company_branches (company_id, branch_code, name, is_head_office, is_active)
     VALUES ($1, 'HO', 'Head Office', TRUE, TRUE)
     ON CONFLICT (company_id, branch_code) DO NOTHING`,
    [companyId]
  );
  const res = await tx.query(
    `SELECT * FROM company_branches
      WHERE company_id = $1 AND is_head_office = TRUE
      ORDER BY id ASC
      LIMIT 1`,
    [companyId]
  );
  return mapBranchRow(res.rows[0]);
}

export async function ensureInterBranchClearingAccount(tx: SqlExecutor, companyId: number): Promise<number> {
  const existing = await tx.query<{ id: number }>(
    `SELECT id FROM accounts WHERE company_id = $1 AND LOWER(code) = '1350' LIMIT 1`,
    [companyId]
  );
  if (existing.rows[0]) return Number(existing.rows[0].id);

  const inserted = await tx.query<{ id: number }>(
    `INSERT INTO accounts (
       company_id, code, name, account_type, detail_type, bank_kind,
       normal_balance, is_system, is_control, is_contra, balance
     ) VALUES (
       $1, '1350', 'Inter-Branch Clearing', 'OtherCurrentAsset', 'other_current_asset', NULL,
       'debit', true, false, false, 0.0000
     )
     RETURNING id`,
    [companyId]
  );
  return Number(inserted.rows[0].id);
}

export async function getUserCompanyBranchScope(
  tx: SqlExecutor,
  companyId: number,
  userId: number
): Promise<CompanyBranchAccessScope> {
  const mem = await tx.query<{ restrict_company_branches: boolean }>(
    `SELECT COALESCE(restrict_company_branches, FALSE) AS restrict_company_branches
       FROM company_memberships
      WHERE company_id = $1 AND user_id = $2
      LIMIT 1`,
    [companyId, userId]
  );
  const restricted = Boolean(mem.rows[0]?.restrict_company_branches);
  if (!restricted) {
    return { restricted: false, allowedBranchIds: [] };
  }
  const rows = await tx.query<{ company_branch_id: number }>(
    `SELECT company_branch_id
       FROM user_company_branch_access
      WHERE company_id = $1 AND user_id = $2
      ORDER BY company_branch_id ASC`,
    [companyId, userId]
  );
  return {
    restricted: true,
    allowedBranchIds: rows.rows.map(r => Number(r.company_branch_id)),
  };
}

export async function assertBranchAccess(
  tx: SqlExecutor,
  companyId: number,
  userId: number,
  companyBranchId: number
): Promise<CompanyBranchRecord> {
  const res = await tx.query(
    `SELECT * FROM company_branches WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, companyBranchId]
  );
  if (!res.rows[0]) {
    throw new AccountingError(404, 'Company branch not found', 'BRANCH_NOT_FOUND');
  }
  const scope = await getUserCompanyBranchScope(tx, companyId, userId);
  if (scope.restricted && !scope.allowedBranchIds.includes(companyBranchId)) {
    throw new AccountingError(403, 'You do not have access to this company branch', 'BRANCH_ACCESS_DENIED');
  }
  return mapBranchRow(res.rows[0]);
}

export async function listCompanyBranches(
  tx: SqlExecutor,
  companyId: number,
  userId: number,
  options?: { includeInactive?: boolean }
): Promise<{ branches: CompanyBranchRecord[]; scope: CompanyBranchAccessScope }> {
  await ensureHeadOfficeBranch(tx, companyId);
  const scope = await getUserCompanyBranchScope(tx, companyId, userId);
  const includeInactive = options?.includeInactive !== false;
  const params: unknown[] = [companyId];
  let where = `WHERE company_id = $1`;
  if (!includeInactive) {
    where += ` AND is_active = TRUE`;
  }
  if (scope.restricted) {
    if (scope.allowedBranchIds.length === 0) {
      return { branches: [], scope };
    }
    params.push(scope.allowedBranchIds);
    where += ` AND id = ANY($${params.length}::BIGINT[])`;
  }
  const res = await tx.query(
    `SELECT * FROM company_branches ${where} ORDER BY is_head_office DESC, name ASC, id ASC`,
    params
  );
  return { branches: res.rows.map(mapBranchRow), scope };
}

export async function createCompanyBranch(
  tx: SqlExecutor,
  companyId: number,
  actor: { userId: number; username: string },
  input: {
    branchCode: string;
    name: string;
    address?: string | null;
    cityStateZip?: string | null;
    phone?: string | null;
    email?: string | null;
    managerUserId?: number | null;
  }
): Promise<CompanyBranchRecord> {
  const code = String(input.branchCode || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const name = String(input.name || '').trim();
  if (!code || code.length < 2 || code.length > 32) {
    throw new AccountingError(400, 'Branch code must be 2 to 32 letters/numbers (e.g. LLW, BTZ)', 'INVALID_BRANCH_CODE');
  }
  if (!name || name.length < 2 || name.length > 160) {
    throw new AccountingError(400, 'Branch name must be 2 to 160 characters', 'INVALID_BRANCH_NAME');
  }
  const dup = await tx.query<{ id: number }>(
    `SELECT id FROM company_branches WHERE company_id = $1 AND UPPER(branch_code) = $2 LIMIT 1`,
    [companyId, code]
  );
  if (dup.rows[0]) {
    throw new AccountingError(409, `Branch code "${code}" already exists in this company`, 'DUPLICATE_BRANCH_CODE');
  }
  const res = await tx.query(
    `INSERT INTO company_branches (
       company_id, branch_code, name, is_head_office, is_active,
       address, city_state_zip, phone, email, manager_user_id
     ) VALUES ($1, $2, $3, FALSE, TRUE, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      companyId,
      code,
      name,
      input.address?.trim() || null,
      input.cityStateZip?.trim() || null,
      input.phone?.trim() || null,
      input.email?.trim() || null,
      input.managerUserId ?? null,
    ]
  );
  const branch = mapBranchRow(res.rows[0]);
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'COMPANY_BRANCH_CREATED',
    tableName: 'company_branches',
    recordId: branch.id,
    newValues: { branchCode: branch.branchCode, name: branch.name },
  });
  return branch;
}

export async function updateCompanyBranch(
  tx: SqlExecutor,
  companyId: number,
  branchId: number,
  actor: { userId: number; username: string },
  patch: {
    name?: string;
    branchCode?: string;
    address?: string | null;
    cityStateZip?: string | null;
    phone?: string | null;
    email?: string | null;
    managerUserId?: number | null;
  }
): Promise<CompanyBranchRecord> {
  const existingRes = await tx.query(
    `SELECT * FROM company_branches WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, branchId]
  );
  if (!existingRes.rows[0]) {
    throw new AccountingError(404, 'Company branch not found', 'BRANCH_NOT_FOUND');
  }
  const before = mapBranchRow(existingRes.rows[0]);

  let nextCode: string | null = null;
  if (patch.branchCode !== undefined) {
    nextCode = String(patch.branchCode).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!nextCode || nextCode.length < 2 || nextCode.length > 32) {
      throw new AccountingError(400, 'Branch code must be 2 to 32 letters/numbers', 'INVALID_BRANCH_CODE');
    }
    const dup = await tx.query<{ id: number }>(
      `SELECT id FROM company_branches WHERE company_id = $1 AND UPPER(branch_code) = $2 AND id <> $3 LIMIT 1`,
      [companyId, nextCode, branchId]
    );
    if (dup.rows[0]) {
      throw new AccountingError(409, `Branch code "${nextCode}" already exists in this company`, 'DUPLICATE_BRANCH_CODE');
    }
  }
  if (patch.name !== undefined && patch.name.trim().length < 2) {
    throw new AccountingError(400, 'Branch name must be at least 2 characters', 'INVALID_BRANCH_NAME');
  }

  const res = await tx.query(
    `UPDATE company_branches
        SET branch_code = COALESCE($3, branch_code),
            name = COALESCE($4, name),
            address = CASE WHEN $5 THEN $6 ELSE address END,
            city_state_zip = CASE WHEN $7 THEN $8 ELSE city_state_zip END,
            phone = CASE WHEN $9 THEN $10 ELSE phone END,
            email = CASE WHEN $11 THEN $12 ELSE email END,
            manager_user_id = CASE WHEN $13 THEN $14 ELSE manager_user_id END,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2
      RETURNING *`,
    [
      companyId,
      branchId,
      nextCode,
      patch.name !== undefined ? patch.name.trim() : null,
      patch.address !== undefined,
      patch.address?.trim() || null,
      patch.cityStateZip !== undefined,
      patch.cityStateZip?.trim() || null,
      patch.phone !== undefined,
      patch.phone?.trim() || null,
      patch.email !== undefined,
      patch.email?.trim() || null,
      patch.managerUserId !== undefined,
      patch.managerUserId ?? null,
    ]
  );
  const after = mapBranchRow(res.rows[0]);
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'COMPANY_BRANCH_UPDATED',
    tableName: 'company_branches',
    recordId: branchId,
    oldValues: before,
    newValues: after,
  });
  return after;
}

export async function setCompanyBranchActive(
  tx: SqlExecutor,
  companyId: number,
  branchId: number,
  isActive: boolean,
  actor: { userId: number; username: string }
): Promise<CompanyBranchRecord> {
  const existingRes = await tx.query(
    `SELECT * FROM company_branches WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, branchId]
  );
  if (!existingRes.rows[0]) {
    throw new AccountingError(404, 'Company branch not found', 'BRANCH_NOT_FOUND');
  }
  const before = mapBranchRow(existingRes.rows[0]);

  if (!isActive && before.isHeadOffice) {
    throw new AccountingError(
      400,
      'Head Office cannot be deactivated. Deactivate secondary branches instead.',
      'CANNOT_DEACTIVATE_HEAD_OFFICE'
    );
  }
  if (!isActive) {
    const activeCnt = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM company_branches WHERE company_id = $1 AND is_active = TRUE AND id <> $2`,
      [companyId, branchId]
    );
    if (Number(activeCnt.rows[0]?.cnt ?? 0) === 0) {
      throw new AccountingError(400, 'At least one company branch must remain active.', 'LAST_ACTIVE_BRANCH');
    }
  }

  const res = await tx.query(
    `UPDATE company_branches
        SET is_active = $3, updated_at = NOW()
      WHERE company_id = $1 AND id = $2
      RETURNING *`,
    [companyId, branchId, isActive]
  );
  const after = mapBranchRow(res.rows[0]);
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: isActive ? 'COMPANY_BRANCH_ACTIVATED' : 'COMPANY_BRANCH_DEACTIVATED',
    tableName: 'company_branches',
    recordId: branchId,
    oldValues: { isActive: before.isActive },
    newValues: { isActive: after.isActive },
  });
  return after;
}

export async function setUserCompanyBranchAccess(
  tx: SqlExecutor,
  companyId: number,
  targetUserId: number,
  input: { restrict: boolean; branchIds: number[] },
  actor: { userId: number; username: string }
): Promise<CompanyBranchAccessScope> {
  const mem = await tx.query<{ id: number }>(
    `SELECT id FROM company_memberships WHERE company_id = $1 AND user_id = $2 LIMIT 1`,
    [companyId, targetUserId]
  );
  if (!mem.rows[0]) {
    throw new AccountingError(404, 'User is not a member of this company', 'MEMBER_NOT_FOUND');
  }

  const uniqueIds = Array.from(new Set(input.branchIds.map(Number).filter(n => Number.isInteger(n) && n > 0)));
  if (uniqueIds.length > 0) {
    const valid = await tx.query<{ id: number }>(
      `SELECT id FROM company_branches WHERE company_id = $1 AND id = ANY($2::BIGINT[])`,
      [companyId, uniqueIds]
    );
    if (valid.rows.length !== uniqueIds.length) {
      throw new AccountingError(400, 'One or more branch IDs do not belong to this company', 'INVALID_BRANCH_ID');
    }
  }

  await tx.query(
    `UPDATE company_memberships
        SET restrict_company_branches = $3
      WHERE company_id = $1 AND user_id = $2`,
    [companyId, targetUserId, Boolean(input.restrict)]
  );
  await tx.query(
    `DELETE FROM user_company_branch_access WHERE company_id = $1 AND user_id = $2`,
    [companyId, targetUserId]
  );
  for (const branchId of uniqueIds) {
    await tx.query(
      `INSERT INTO user_company_branch_access (company_id, user_id, company_branch_id)
       VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [companyId, targetUserId, branchId]
    );
  }
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'USER_COMPANY_BRANCH_ACCESS_UPDATED',
    tableName: 'user_company_branch_access',
    recordId: targetUserId,
    newValues: { restrict: Boolean(input.restrict), branchIds: uniqueIds },
  });
  return { restricted: Boolean(input.restrict), allowedBranchIds: uniqueIds };
}

export async function createInterBranchTransfer(
  tx: SqlExecutor,
  companyId: number,
  actor: { userId: number; username: string },
  input: {
    fromBranchId: number;
    toBranchId: number;
    amount: number;
    transferDate: string;
    memo?: string | null;
    sourceAccountId?: number | null;
    destinationAccountId?: number | null;
  }
): Promise<InterBranchTransferRecord> {
  const fromBranchId = Number(input.fromBranchId);
  const toBranchId = Number(input.toBranchId);
  if (!Number.isInteger(fromBranchId) || !Number.isInteger(toBranchId)) {
    throw new AccountingError(400, 'Valid source and destination branches are required', 'INVALID_BRANCH_ID');
  }
  if (fromBranchId === toBranchId) {
    throw new AccountingError(400, 'Source and destination branches must be different', 'SAME_BRANCH_TRANSFER');
  }
  const amountMicros = toMicros(input.amount);
  if (amountMicros <= 0n) {
    throw new AccountingError(400, 'Transfer amount must be greater than zero', 'INVALID_AMOUNT');
  }
  const transferDate = String(input.transferDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(transferDate)) {
    throw new AccountingError(400, 'transferDate must be YYYY-MM-DD', 'INVALID_DATE');
  }

  const fromBranch = await assertBranchAccess(tx, companyId, actor.userId, fromBranchId);
  const toBranch = await assertBranchAccess(tx, companyId, actor.userId, toBranchId);
  if (!fromBranch.isActive || !toBranch.isActive) {
    throw new AccountingError(400, 'Both branches must be active for new transfers', 'INACTIVE_BRANCH');
  }

  const compRes = await tx.query<{ base_currency: string }>(
    `SELECT base_currency FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  const currencyCode = compRes.rows[0]?.base_currency || 'MWK';

  const clearingAccountId = await ensureInterBranchClearingAccount(tx, companyId);
  const debitAccountId = input.destinationAccountId ? Number(input.destinationAccountId) : clearingAccountId;
  const creditAccountId = input.sourceAccountId ? Number(input.sourceAccountId) : clearingAccountId;

  // Verify supplied GL accounts belong strictly to this company
  if (debitAccountId !== clearingAccountId || creditAccountId !== clearingAccountId) {
    const accCheck = await tx.query<{ id: number }>(
      `SELECT id FROM accounts WHERE company_id = $1 AND id = ANY($2::BIGINT[])`,
      [companyId, Array.from(new Set([debitAccountId, creditAccountId]))]
    );
    const validSet = new Set(accCheck.rows.map(r => Number(r.id)));
    if (!validSet.has(debitAccountId) || !validSet.has(creditAccountId)) {
      throw new AccountingError(400, 'Selected GL account does not belong to this company', 'INVALID_ACCOUNT');
    }
  }

  const seqRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM inter_branch_transfers WHERE company_id = $1`,
    [companyId]
  );
  const nextSeq = Number(seqRes.rows[0]?.cnt ?? 0) + 1;
  const transferNumber = `IBT-${transferDate.replace(/-/g, '')}-${String(nextSeq).padStart(4, '0')}`;
  const entryNumber = `JE-${transferNumber}`;
  const amountText = formatMicros(amountMicros);

  const memoText =
    input.memo?.trim() ||
    `Inter-branch transfer from ${fromBranch.branchCode} (${fromBranch.name}) to ${toBranch.branchCode} (${toBranch.name})`;

  const jeRes = await tx.query<{ id: number }>(
    `INSERT INTO journal_transactions (
       company_id, entry_number, txn_date, reference, description, memo,
       source_type, source_ref, source_kind, status, is_posted, posted_at, posted_by, created_by, company_branch_id
     ) VALUES (
       $1, $2, $3::date, $4, $5, $6,
       'manual', $4, 'inter_branch_transfer', 'posted', TRUE, NOW(), $7, $7, $8
     )
     RETURNING id`,
    [companyId, entryNumber, transferDate, transferNumber, memoText, memoText, actor.userId, fromBranchId]
  );
  const journalEntryId = Number(jeRes.rows[0].id);

  // Balanced double-entry across branches:
  //   Line 1 (To Branch):   Dr Destination / Inter-Branch Clearing (1350)
  //   Line 2 (From Branch): Cr Source / Inter-Branch Clearing (1350)
  // Consolidated net impact on Inter-Branch Clearing (1350) = 0.0000.
  await tx.query(
    `INSERT INTO journal_lines (
       company_id, transaction_id, line_order, account_id, basis, description, debit, credit, company_branch_id
     ) VALUES
       ($1, $2, 1, $3, 'both', $4, $5::numeric, 0.0000, $6),
       ($1, $2, 2, $7, 'both', $8, 0.0000, $5::numeric, $9)`,
    [
      companyId,
      journalEntryId,
      debitAccountId,
      `Transfer received at ${toBranch.name} from ${fromBranch.name}`,
      amountText,
      toBranchId,
      creditAccountId,
      `Transfer sent from ${fromBranch.name} to ${toBranch.name}`,
      fromBranchId,
    ]
  );

  const trRes = await tx.query(
    `INSERT INTO inter_branch_transfers (
       company_id, transfer_number, from_branch_id, to_branch_id,
       amount, currency_code, transfer_date, memo, status, journal_entry_id, created_by
     ) VALUES ($1, $2, $3, $4, $5::numeric, $6, $7::date, $8, 'posted', $9, $10)
     RETURNING *`,
    [
      companyId,
      transferNumber,
      fromBranchId,
      toBranchId,
      amountText,
      currencyCode,
      transferDate,
      memoText,
      journalEntryId,
      actor.userId,
    ]
  );
  const transferRow = trRes.rows[0];

  await tx.query(
    `UPDATE journal_transactions SET source_id = $2 WHERE company_id = $1 AND id = $3`,
    [companyId, Number(transferRow.id), journalEntryId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'INTER_BRANCH_TRANSFER_POSTED',
    tableName: 'inter_branch_transfers',
    recordId: Number(transferRow.id),
    newValues: {
      transferNumber,
      fromBranchId,
      toBranchId,
      amount: fromMicros(amountMicros),
      journalEntryId,
    },
  });

  return {
    id: Number(transferRow.id),
    companyId,
    transferNumber,
    fromBranchId,
    fromBranchName: fromBranch.name,
    fromBranchCode: fromBranch.branchCode,
    toBranchId,
    toBranchName: toBranch.name,
    toBranchCode: toBranch.branchCode,
    amount: fromMicros(amountMicros),
    currencyCode,
    transferDate: String(transferRow.transfer_date).slice(0, 10),
    memo: transferRow.memo ?? null,
    status: 'posted',
    journalEntryId,
    reversalJournalEntryId: null,
    createdBy: actor.userId,
    createdAt: String(transferRow.created_at),
  };
}

export async function listInterBranchTransfers(
  tx: SqlExecutor,
  companyId: number,
  userId: number
): Promise<InterBranchTransferRecord[]> {
  const scope = await getUserCompanyBranchScope(tx, companyId, userId);
  const params: unknown[] = [companyId];
  let where = `WHERE t.company_id = $1`;
  if (scope.restricted) {
    if (scope.allowedBranchIds.length === 0) return [];
    params.push(scope.allowedBranchIds);
    where += ` AND (t.from_branch_id = ANY($${params.length}::BIGINT[]) OR t.to_branch_id = ANY($${params.length}::BIGINT[]))`;
  }
  const res = await tx.query(
    `SELECT t.*,
            fb.name AS from_branch_name, fb.branch_code AS from_branch_code,
            tb.name AS to_branch_name, tb.branch_code AS to_branch_code
       FROM inter_branch_transfers t
       JOIN company_branches fb ON fb.company_id = t.company_id AND fb.id = t.from_branch_id
       JOIN company_branches tb ON tb.company_id = t.company_id AND tb.id = t.to_branch_id
      ${where}
      ORDER BY t.transfer_date DESC, t.id DESC
      LIMIT 200`,
    params
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    companyId: Number(r.company_id),
    transferNumber: String(r.transfer_number),
    fromBranchId: Number(r.from_branch_id),
    fromBranchName: String(r.from_branch_name),
    fromBranchCode: String(r.from_branch_code),
    toBranchId: Number(r.to_branch_id),
    toBranchName: String(r.to_branch_name),
    toBranchCode: String(r.to_branch_code),
    amount: fromMicros(toMicros(r.amount)),
    currencyCode: String(r.currency_code),
    transferDate: String(r.transfer_date).slice(0, 10),
    memo: r.memo ?? null,
    status: r.status === 'reversed' ? 'reversed' : 'posted',
    journalEntryId: r.journal_entry_id !== null ? Number(r.journal_entry_id) : null,
    reversalJournalEntryId: r.reversal_journal_entry_id !== null ? Number(r.reversal_journal_entry_id) : null,
    createdBy: r.created_by !== null ? Number(r.created_by) : null,
    createdAt: String(r.created_at),
  }));
}

/**
 * Branch-specific and consolidated financial report sourced directly from posted
 * `journal_lines` + `journal_transactions`.
 * Historical/untagged rows (`company_branch_id IS NULL`) appear explicitly in
 * `unassignedHistorical` so `Sum(branches) + unassignedHistorical === consolidated`.
 */
export async function getCompanyBranchFinancialReport(
  tx: SqlExecutor,
  companyId: number,
  userId: number,
  options?: { startDate?: string | null; endDate?: string | null; branchId?: number | null }
): Promise<CompanyBranchFinancialReport> {
  await ensureHeadOfficeBranch(tx, companyId);
  const scope = await getUserCompanyBranchScope(tx, companyId, userId);

  const compRes = await tx.query<{ base_currency: string; currency_symbol: string }>(
    `SELECT base_currency, currency_symbol FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  const currencyCode = compRes.rows[0]?.base_currency || 'MWK';
  const currencySymbol = compRes.rows[0]?.currency_symbol || 'K';

  if (options?.branchId !== undefined && options?.branchId !== null) {
    await assertBranchAccess(tx, companyId, userId, Number(options.branchId));
  }

  const branchRes = await tx.query(
    `SELECT * FROM company_branches WHERE company_id = $1 ORDER BY is_head_office DESC, name ASC, id ASC`,
    [companyId]
  );
  const allBranches = branchRes.rows.map(mapBranchRow);
  const visibleBranches = scope.restricted
    ? allBranches.filter(b => scope.allowedBranchIds.includes(b.id))
    : allBranches;
  const filteredBranches =
    options?.branchId != null ? visibleBranches.filter(b => b.id === Number(options.branchId)) : visibleBranches;

  const params: unknown[] = [companyId];
  let dateWhere = '';
  if (options?.startDate) {
    params.push(options.startDate.slice(0, 10));
    dateWhere += ` AND jt.txn_date >= $${params.length}::date`;
  }
  if (options?.endDate) {
    params.push(options.endDate.slice(0, 10));
    dateWhere += ` AND jt.txn_date <= $${params.length}::date`;
  }

  const glRes = await tx.query<{
    eff_branch_id: string | null;
    account_type: string;
    account_code: string;
    sum_debit: string;
    sum_credit: string;
  }>(
    `SELECT COALESCE(jl.company_branch_id, jt.company_branch_id)::text AS eff_branch_id,
            a.account_type,
            a.code AS account_code,
            COALESCE(SUM(jl.debit), 0)::text AS sum_debit,
            COALESCE(SUM(jl.credit), 0)::text AS sum_credit
       FROM journal_lines jl
       JOIN journal_transactions jt
         ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
       JOIN accounts a
         ON a.company_id = jl.company_id AND a.id = jl.account_id
      WHERE jl.company_id = $1
        AND jt.status = 'posted'
        AND jt.is_posted = TRUE
        ${dateWhere}
      GROUP BY 1, 2, 3`,
    params
  );

  type Accum = {
    rev: bigint;
    cogs: bigint;
    opex: bigint;
    assetsExclIb: bigint;
    liabilities: bigint;
    equity: bigint;
    ibClearing: bigint;
  };
  const emptyAccum = (): Accum => ({
    rev: 0n,
    cogs: 0n,
    opex: 0n,
    assetsExclIb: 0n,
    liabilities: 0n,
    equity: 0n,
    ibClearing: 0n,
  });

  const byBranch = new Map<number | null, Accum>();
  const consolidated = emptyAccum();

  for (const row of glRes.rows) {
    const key = row.eff_branch_id !== null ? Number(row.eff_branch_id) : null;
    const dr = toMicros(row.sum_debit);
    const cr = toMicros(row.sum_credit);
    const target = byBranch.get(key) ?? emptyAccum();
    const isIb = row.account_code === '1350';

    const applyTo = (acc: Accum) => {
      if (isIb) {
        acc.ibClearing += dr - cr;
      } else if (row.account_type === 'Income') {
        acc.rev += cr - dr;
      } else if (row.account_type === 'CostOfGoodsSold') {
        acc.cogs += dr - cr;
      } else if (row.account_type === 'Expense' || row.account_type === 'OtherExpense') {
        acc.opex += dr - cr;
      } else if (
        row.account_type === 'Bank' ||
        row.account_type === 'AccountsReceivable' ||
        row.account_type === 'Inventory' ||
        row.account_type === 'OtherCurrentAsset' ||
        row.account_type === 'FixedAsset' ||
        row.account_type === 'OtherAsset'
      ) {
        acc.assetsExclIb += dr - cr;
      } else if (
        row.account_type === 'AccountsPayable' ||
        row.account_type === 'CreditCard' ||
        row.account_type === 'PayrollLiability' ||
        row.account_type === 'OtherCurrentLiability' ||
        row.account_type === 'LongTermLiability'
      ) {
        acc.liabilities += cr - dr;
      } else if (row.account_type === 'Equity') {
        acc.equity += cr - dr;
      }
    };

    applyTo(target);
    byBranch.set(key, target);
    applyTo(consolidated);
  }

  const toRow = (
    branchId: number | null,
    branchCode: string,
    branchName: string,
    isHeadOffice: boolean,
    isActive: boolean
  ): BranchFinancialRow => {
    const a = byBranch.get(branchId) ?? emptyAccum();
    return {
      branchId,
      branchCode,
      branchName,
      isHeadOffice,
      isActive,
      revenue: fromMicros(a.rev),
      cogs: fromMicros(a.cogs),
      operatingExpenses: fromMicros(a.opex),
      netIncome: fromMicros(a.rev - a.cogs - a.opex),
      assetsExclInterBranch: fromMicros(a.assetsExclIb),
      liabilities: fromMicros(a.liabilities),
      equity: fromMicros(a.equity),
      interBranchClearingBalance: fromMicros(a.ibClearing),
    };
  };

  const branchRows = filteredBranches.map(b =>
    toRow(b.id, b.branchCode, b.name, b.isHeadOffice, b.isActive)
  );
  const unassigned = toRow(null, 'UNASSIGNED', 'Unassigned / Historical', false, true);

  // Check reconciliation across ALL company branches + unassigned vs consolidated GL
  let sumRev = 0n;
  let sumExp = 0n;
  for (const [, a] of byBranch) {
    sumRev += a.rev;
    sumExp += a.cogs + a.opex;
  }
  const consRev = consolidated.rev;
  const consExp = consolidated.cogs + consolidated.opex;
  const consNet = consRev - consExp;
  const sumNet = sumRev - sumExp;

  return {
    companyId,
    currencyCode,
    currencySymbol,
    startDate: options?.startDate ? options.startDate.slice(0, 10) : null,
    endDate: options?.endDate ? options.endDate.slice(0, 10) : null,
    branches: branchRows,
    unassignedHistorical: scope.restricted ? toRow(null, 'UNASSIGNED', 'Unassigned / Historical', false, true) : unassigned,
    consolidated: scope.restricted
      ? (() => {
          // Restricted users only see totals across their permitted branches (no cross-branch leakage)
          let r = 0n, c = 0n, o = 0n, as = 0n, li = 0n, eq = 0n, ib = 0n;
          for (const b of filteredBranches) {
            const a = byBranch.get(b.id) ?? emptyAccum();
            r += a.rev; c += a.cogs; o += a.opex; as += a.assetsExclIb; li += a.liabilities; eq += a.equity; ib += a.ibClearing;
          }
          return {
            revenue: fromMicros(r),
            cogs: fromMicros(c),
            operatingExpenses: fromMicros(o),
            netIncome: fromMicros(r - c - o),
            assetsExclInterBranch: fromMicros(as),
            liabilities: fromMicros(li),
            equity: fromMicros(eq),
            interBranchClearingBalance: fromMicros(ib),
          };
        })()
      : {
          revenue: fromMicros(consRev),
          cogs: fromMicros(consolidated.cogs),
          operatingExpenses: fromMicros(consolidated.opex),
          netIncome: fromMicros(consNet),
          assetsExclInterBranch: fromMicros(consolidated.assetsExclIb),
          liabilities: fromMicros(consolidated.liabilities),
          equity: fromMicros(consolidated.equity),
          interBranchClearingBalance: fromMicros(consolidated.ibClearing),
        },
    reconciliation: {
      revenueVariance: fromMicros(sumRev - consRev),
      expensesVariance: fromMicros(sumExp - consExp),
      netIncomeVariance: fromMicros(sumNet - consNet),
      interBranchEliminationNet: fromMicros(consolidated.ibClearing),
      isReconciled:
        sumRev === consRev &&
        sumExp === consExp &&
        sumNet === consNet &&
        consolidated.ibClearing === 0n,
    },
  };
}
