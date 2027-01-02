import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware, getClientIp } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { writeAuditLog } from '../audit.ts';
import {
  LEGAL_CURRENT_VERSIONS,
  LEGAL_DOCUMENT_LIST,
  LEGAL_OPERATOR_DETAILS,
  LEGAL_REVIEW_STATUS,
  LegalDocumentType,
  MALAWI_DPA_2024_OPEN_QUESTIONS,
} from '../../shared/legalDocuments.ts';

const VALID_DOC_TYPES = new Set([
  'terms',
  'privacy',
  'refund',
  'dpa',
  'marketing_consent',
  'other',
]);

const DEFAULT_CLOSURE_WINDOW_DAYS = 30;

function parseRetentionDaysFromEnv(): number {
  const raw = (process.env.PRIVACY_DELETION_GRACE_DAYS || '').trim();
  if (!raw) return DEFAULT_CLOSURE_WINDOW_DAYS;
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n < 1 || n > 3650) return DEFAULT_CLOSURE_WINDOW_DAYS;
  return n;
}

function parseExportWindowDaysFromEnv(): number {
  const raw = (process.env.PRIVACY_EXPORT_WINDOW_DAYS || '').trim();
  if (!raw) return DEFAULT_CLOSURE_WINDOW_DAYS;
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n < 1 || n > 365) return DEFAULT_CLOSURE_WINDOW_DAYS;
  return n;
}

function getResolvedLegalOperatorDetails() {
  const pick = (envKey: string, fallback: string) => {
    const val = (process.env[envKey] || '').trim();
    return val || fallback;
  };
  const retentionDays = parseRetentionDaysFromEnv();
  return {
    ...LEGAL_OPERATOR_DETAILS,
    tradingName: pick('LEGAL_TRADING_NAME', LEGAL_OPERATOR_DETAILS.tradingName),
    legalEntityName: pick('LEGAL_ENTITY_NAME', LEGAL_OPERATOR_DETAILS.legalEntityName),
    registrationNumber: pick('LEGAL_REGISTRATION_NUMBER', LEGAL_OPERATOR_DETAILS.registrationNumber),
    tpin: pick('LEGAL_TPIN', LEGAL_OPERATOR_DETAILS.tpin),
    registeredAddress: pick('LEGAL_REGISTERED_ADDRESS', LEGAL_OPERATOR_DETAILS.registeredAddress),
    supportEmail: pick('LEGAL_SUPPORT_EMAIL', LEGAL_OPERATOR_DETAILS.supportEmail),
    privacyEmail: pick('LEGAL_PRIVACY_EMAIL', LEGAL_OPERATOR_DETAILS.privacyEmail),
    phone: pick('LEGAL_PHONE', LEGAL_OPERATOR_DETAILS.phone),
    dpoName: pick('LEGAL_DPO_NAME', LEGAL_OPERATOR_DETAILS.dpoName),
    hostingRegion: pick('LEGAL_HOSTING_REGION', LEGAL_OPERATOR_DETAILS.hostingRegion),
    retentionPeriodDays: `${retentionDays} days post-closure export and grace window (final deletion subject to manual Super Admin review, unless longer statutory hold applies)`,
  };
}

async function resolveDefaultAccounts(tx: any, companyId: number) {
  const accts = await tx.query(
    `SELECT id, code, account_type FROM accounts WHERE company_id = $1 AND is_active = TRUE`,
    [companyId]
  );
  const byCode = new Map<string, number>();
  const byType = new Map<string, number>();
  for (const a of accts.rows as Array<{ id: number; code: string | null; account_type: string }>) {
    if (a.code) byCode.set(String(a.code), Number(a.id));
    if (!byType.has(a.account_type)) byType.set(a.account_type, Number(a.id));
  }
  const assetAccountId = byCode.get('1200') || byType.get('Inventory') || byType.get('Asset') || null;
  const cogsAccountId = byCode.get('5000') || byType.get('CostOfGoodsSold') || byType.get('Expense') || null;
  const incomeAccountId = byCode.get('4000') || byType.get('Income') || null;
  return { assetAccountId, cogsAccountId, incomeAccountId };
}

let spSeq = 0;
async function safeSelectRows(
  tx: any,
  sql: string,
  params: unknown[]
): Promise<Array<Record<string, unknown>>> {
  const sp = `sp_priv_${(++spSeq) % 100000}`;
  try {
    await tx.query(`SAVEPOINT ${sp}`);
    const r = await tx.query(sql, params);
    await tx.query(`RELEASE SAVEPOINT ${sp}`);
    return (r.rows || []) as Array<Record<string, unknown>>;
  } catch {
    try {
      await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
      await tx.query(`RELEASE SAVEPOINT ${sp}`);
    } catch {
      // ignore rollback failure if not inside tx
    }
    return [];
  }
}

export function createPrivacyRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);
  const { requirePlatformAdmin } = createEntitlementMiddleware(db);

  // Public (secret-free) metadata endpoint for counsel-approved legal docs & operator metadata slots.
  router.get('/privacy/legal-documents', (_req: Request, res: Response) => {
    res.json({
      draft: LEGAL_REVIEW_STATUS.draft,
      counselApproved: LEGAL_REVIEW_STATUS.counselApproved,
      approvedAt: LEGAL_REVIEW_STATUS.approvedAt,
      notice:
        'Counsel-approved legal documents aligned with the Malawi Data Protection Act, 2024. Acceptance is versioned and timestamped during onboarding.',
      operator: getResolvedLegalOperatorDetails(),
      versions: LEGAL_CURRENT_VERSIONS,
      documents: LEGAL_DOCUMENT_LIST,
      openLegalQuestions: MALAWI_DPA_2024_OPEN_QUESTIONS,
    });
  });

  // Authenticated tenant-scoped routes
  router.get(
    '/privacy/legal-acceptances',
    requireAuth,
    rejectCrossCompanyParams,
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const isAdmin = auth.role === 'Administrator';
      const rows = await db.withCompanyDb(auth.companyId, async tx => {
        if (isAdmin) {
          const r = await tx.query(
            `SELECT la.id, la.user_id, u.username, u.display_name, la.document_type,
                    la.document_version, la.scope, la.accepted, la.accepted_at::text,
                    la.source, la.evidence_note
               FROM legal_acceptances la
               LEFT JOIN users u ON u.id = la.user_id
              WHERE la.company_id = $1
              ORDER BY la.accepted_at DESC
              LIMIT 200`,
            [auth.companyId]
          );
          return r.rows;
        }
        const r = await tx.query(
          `SELECT la.id, la.user_id, u.username, u.display_name, la.document_type,
                  la.document_version, la.scope, la.accepted, la.accepted_at::text,
                  la.source, la.evidence_note
             FROM legal_acceptances la
             LEFT JOIN users u ON u.id = la.user_id
            WHERE la.company_id = $1 AND la.user_id = $2
            ORDER BY la.accepted_at DESC
            LIMIT 100`,
          [auth.companyId, auth.userId]
        );
        return r.rows;
      });
      return res.json({ acceptances: rows, currentVersions: LEGAL_CURRENT_VERSIONS });
    }
  );

  router.post(
    '/privacy/legal-acceptances',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const body = req.body ?? {};
      const items: Array<{
        documentType: string;
        documentVersion?: string;
        scope?: string;
        accepted?: boolean;
        evidenceNote?: string;
      }> = Array.isArray(body.acceptances) ? body.acceptances : [body];

      if (items.length === 0 || items.length > 10) {
        return res.status(400).json({ error: 'Provide between 1 and 10 acceptance items' });
      }

      for (const item of items) {
        const dt = String(item?.documentType || '').trim();
        if (!VALID_DOC_TYPES.has(dt)) {
          return res.status(400).json({ error: `Invalid documentType '${dt}'` });
        }
      }

      const ip = getClientIp(req);
      const ua = String(req.headers['user-agent'] || '').slice(0, 500);
      const source = String(body.source || 'web_app').trim().slice(0, 48) || 'web_app';

      const recorded = await db.withCompanyDb(auth.companyId, async tx => {
        const out: Array<Record<string, unknown>> = [];
        for (const item of items) {
          const documentType = String(item.documentType).trim();
          const defaultVersion =
            documentType in LEGAL_CURRENT_VERSIONS
              ? LEGAL_CURRENT_VERSIONS[documentType as LegalDocumentType]
              : '1.0.0';
          const documentVersion = String(item.documentVersion || defaultVersion).trim().slice(0, 32);
          const scope = String(item.scope || 'workspace_use').trim().slice(0, 120) || 'workspace_use';
          const accepted = item.accepted !== false;
          const evidenceNote = item.evidenceNote ? String(item.evidenceNote).trim().slice(0, 1000) : null;

          const ins = await tx.query<{
            id: number;
            user_id: number;
            document_type: string;
            document_version: string;
            scope: string;
            accepted: boolean;
            accepted_at: string;
            source: string;
          }>(
            `INSERT INTO legal_acceptances (
               company_id, user_id, document_type, document_version, scope,
               accepted, ip_address, user_agent, source, evidence_note
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             RETURNING id, user_id, document_type, document_version, scope, accepted, accepted_at::text, source`,
            [
              auth.companyId,
              auth.userId,
              documentType,
              documentVersion,
              scope,
              accepted,
              ip,
              ua,
              source,
              evidenceNote,
            ]
          );
          const row = ins.rows[0];
          out.push(row);

          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: accepted ? 'LEGAL_DOCUMENT_ACCEPTED' : 'CONSENT_WITHDRAWN',
            tableName: 'legal_acceptances',
            recordId: Number(row.id),
            newValues: { documentType, documentVersion, scope, accepted, source },
          });
        }
        return out;
      });

      return res.status(201).json({ acceptances: recorded });
    }
  );

  // Tenant-scoped self-service data export (JSON). Never exports password hashes or TOTP secrets.
  router.get(
    '/privacy/export',
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission('admin:write'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const companyId = auth.companyId;

      const payload = await db.withCompanyDb(companyId, async tx => {
        const companyRows = await safeSelectRows(
          tx,
          `SELECT id, slug, name, legal_name, tax_id_ein, address, city_state_zip, phone, email, website,
                  currency_symbol, base_currency, fiscal_year_start_month, accounting_method, sales_tax_rate::text,
                  timezone, locale, date_format, postal_address, registration_number, tagline, created_at::text
             FROM companies WHERE id = $1`,
          [companyId]
        );
        const settings = await safeSelectRows(
          tx,
          `SELECT setting_key, setting_value, updated_at::text
             FROM company_settings
            WHERE company_id = $1
            ORDER BY setting_key ASC`,
          [companyId]
        );
        const members = await safeSelectRows(
          tx,
          `SELECT m.id AS membership_id, u.id AS user_id, u.username, u.email, u.display_name,
                  m.role, m.is_active, m.created_at::text
             FROM company_memberships m
             JOIN users u ON u.id = m.user_id
            WHERE m.company_id = $1
            ORDER BY m.id ASC`,
          [companyId]
        );
        const customers = await safeSelectRows(
          tx,
          `SELECT id, customer_type, name, company_name, email, phone, billing_address,
                  shipping_address, terms_label, balance::text, is_tax_exempt, notes, is_active,
                  created_at::text, updated_at::text
             FROM customers WHERE company_id = $1 ORDER BY id ASC`,
          [companyId]
        );
        const vendors = await safeSelectRows(
          tx,
          `SELECT id, name, company_name, email, phone, address, terms_label, balance::text,
                  is_active, created_at::text, updated_at::text
             FROM vendors WHERE company_id = $1 ORDER BY id ASC`,
          [companyId]
        );
        const inventoryItems = await safeSelectRows(
          tx,
          `SELECT id, sku, name, item_type, description, sales_price::text, on_hand::text,
                  purchase_unit, usage_unit, is_taxable, is_active, created_at::text
             FROM inventory_items WHERE company_id = $1 ORDER BY id ASC`,
          [companyId]
        );
        const quotes = await safeSelectRows(
          tx,
          `SELECT id, quote_number, customer_id, title, status, valid_until::text,
                  total::text, created_at::text
             FROM quotes WHERE company_id = $1 ORDER BY id ASC`,
          [companyId]
        );
        const invoices = await safeSelectRows(
          tx,
          `SELECT id, invoice_number, customer_id, status, invoice_date::text, due_date::text,
                  total::text, amount_paid::text, created_at::text
             FROM invoices WHERE company_id = $1 ORDER BY id ASC`,
          [companyId]
        );
        const bills = await safeSelectRows(
          tx,
          `SELECT id, bill_number, vendor_id, status, bill_date::text, due_date::text,
                  total::text, amount_paid::text, created_at::text
             FROM bills WHERE company_id = $1 ORDER BY id ASC`,
          [companyId]
        );
        const payments = await safeSelectRows(
          tx,
          `SELECT id, customer_id, payment_date::text, payment_method, reference_number,
                  amount::text, created_at::text
             FROM payments WHERE company_id = $1 ORDER BY id ASC`,
          [companyId]
        );
        const communicationConsents = await safeSelectRows(
          tx,
          `SELECT id, customer_id, channel, consent_type, status, source, created_at::text, updated_at::text
             FROM communication_consents WHERE company_id = $1 ORDER BY id ASC`,
          [companyId]
        );
        const legalAcceptances = await safeSelectRows(
          tx,
          `SELECT id, user_id, document_type, document_version, scope, accepted, accepted_at::text, source
             FROM legal_acceptances WHERE company_id = $1 ORDER BY id ASC`,
          [companyId]
        );
        const closureRequests = await safeSelectRows(
          tx,
          `SELECT id, requested_by_user_id, status, reason, requested_at::text,
                  export_window_ends_at::text, scheduled_deletion_at::text, retention_days_policy
             FROM account_closure_requests WHERE company_id = $1 ORDER BY id ASC`,
          [companyId]
        );
        const onboardingRows = await safeSelectRows(
          tx,
          `SELECT company_id, needs_onboarding, current_step, skipped_steps,
                  checklist_dismissed, solo_operator, sample_data_active, completed_at::text
             FROM onboarding_state WHERE company_id = $1`,
          [companyId]
        );

        await writeAuditLog(tx, {
          companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'DATA_EXPORTED',
          tableName: 'privacy_export',
          recordId: companyId,
          newValues: {
            customers: customers.length,
            vendors: vendors.length,
            inventoryItems: inventoryItems.length,
            invoices: invoices.length,
            quotes: quotes.length,
            bills: bills.length,
            payments: payments.length,
          },
        });

        return {
          exportSchemaVersion: '1.0',
          exportedAt: new Date().toISOString(),
          exportedBy: {
            userId: auth.userId,
            username: auth.username,
            role: auth.role,
          },
          companyId,
          company: companyRows[0] ?? null,
          settings: settings.filter(s => String(s.setting_key || '') !== 'branding.signature_base64'),
          members,
          customers,
          vendors,
          inventoryItems,
          quotes,
          invoices,
          bills,
          payments,
          communicationConsents,
          legalAcceptances,
          closureRequests,
          onboardingState: onboardingRows[0] ?? null,
          note: 'Password hashes, 2FA secrets, session tokens, and signature binaries are intentionally excluded for security. Full sensitive exports (employee payroll salaries, bank transactions, and full audit history) require Super Admin approval.',
        };
      });

      const dateSlug = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="printflow-company-${companyId}-export-${dateSlug}.json"`
      );
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).send(JSON.stringify(payload, null, 2));
    }
  );

  // ── Full Sensitive Export Requests (Super Admin Approval Required) ───────
  router.get(
    '/privacy/export-requests',
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission('admin:write'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const rows = await db.withCompanyDb(auth.companyId, async tx => {
        const r = await tx.query(
          `SELECT r.id, r.company_id, r.requested_by_user_id, r.scope, r.reason, r.status,
                  r.reviewed_by_user_id, r.review_note, r.requested_at::text,
                  r.reviewed_at::text, r.expires_at::text, r.downloaded_at::text,
                  u.display_name AS requested_by_name, u.username AS requested_by_username
             FROM privacy_export_requests r
             LEFT JOIN users u ON u.id = r.requested_by_user_id
            WHERE r.company_id = $1
            ORDER BY r.requested_at DESC
            LIMIT 25`,
          [auth.companyId]
        );
        return r.rows;
      });
      return res.json({ requests: rows });
    }
  );

  router.post(
    '/privacy/export-requests',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('admin:write'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const reason = String(req.body?.reason || '').trim().slice(0, 1000) || null;
      const result = await db.withCompanyDb(auth.companyId, async tx => {
        const existing = await tx.query<{ id: number }>(
          `SELECT id FROM privacy_export_requests
            WHERE company_id = $1 AND status = 'pending'
            LIMIT 1`,
          [auth.companyId]
        );
        if (existing.rows.length > 0) {
          return { conflict: true as const };
        }
        const ins = await tx.query<{
          id: number;
          company_id: number;
          requested_by_user_id: number;
          scope: string;
          reason: string | null;
          status: string;
          requested_at: string;
        }>(
          `INSERT INTO privacy_export_requests (
             company_id, requested_by_user_id, scope, reason, status
           ) VALUES ($1, $2, 'full_sensitive', $3, 'pending')
           RETURNING id, company_id, requested_by_user_id, scope, reason, status, requested_at::text`,
          [auth.companyId, auth.userId, reason]
        );
        const row = ins.rows[0];
        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'SENSITIVE_EXPORT_REQUESTED',
          tableName: 'privacy_export_requests',
          recordId: Number(row.id),
          newValues: { scope: 'full_sensitive', reason },
        });
        return { conflict: false as const, request: row };
      });
      if (result.conflict) {
        return res.status(409).json({
          error: 'A sensitive export request is already pending Super Admin review for this company.',
        });
      }
      return res.status(201).json({ request: result.request });
    }
  );

  router.get(
    '/privacy/export-requests/:id/download',
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission('admin:write'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const companyId = auth.companyId;
      const requestId = Number(req.params.id);
      if (!Number.isInteger(requestId) || requestId <= 0) {
        return res.status(400).json({ error: 'Invalid export request ID' });
      }

      const outcome = await db.withCompanyDb(companyId, async tx => {
        const reqRes = await tx.query<{
          id: number;
          status: string;
          expires_at: string | null;
          reviewed_at: string | null;
        }>(
          `SELECT id, status, expires_at::text, reviewed_at::text
             FROM privacy_export_requests
            WHERE company_id = $1 AND id = $2
            LIMIT 1`,
          [companyId, requestId]
        );
        if (reqRes.rows.length === 0) return { errorStatus: 404, error: 'Export request not found' };
        const reqRow = reqRes.rows[0];
        if (reqRow.status !== 'approved') {
          return {
            errorStatus: 403,
            error:
              reqRow.status === 'downloaded'
                ? 'This approved export link has already been used. Submit a new request if needed.'
                : 'This export requires Super Admin approval before it can be downloaded.',
          };
        }
        if (reqRow.expires_at && new Date(reqRow.expires_at).getTime() < Date.now()) {
          return {
            errorStatus: 410,
            error: 'This approved export window has expired. Please submit a new request.',
          };
        }

        const [
          companyRows,
          settings,
          members,
          customers,
          vendors,
          inventoryItems,
          quotes,
          invoices,
          bills,
          payments,
          employees,
          payRuns,
          payStubs,
          bankAccounts,
          bankTransactions,
          auditLogs,
          communicationConsents,
          legalAcceptances,
          closureRequests,
        ] = await Promise.all([
          safeSelectRows(
            tx,
            `SELECT id, slug, name, legal_name, tax_id_ein, address, city_state_zip, phone, email, website,
                    currency_symbol, base_currency, fiscal_year_start_month, accounting_method, sales_tax_rate::text,
                    timezone, locale, date_format, postal_address, registration_number, tagline, created_at::text
               FROM companies WHERE id = $1`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT setting_key, setting_value, updated_at::text FROM company_settings WHERE company_id = $1 ORDER BY setting_key ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT m.id AS membership_id, u.id AS user_id, u.username, u.email, u.display_name, m.role, m.is_active, m.created_at::text
               FROM company_memberships m JOIN users u ON u.id = m.user_id WHERE m.company_id = $1 ORDER BY m.id ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, customer_type, name, company_name, email, phone, billing_address, shipping_address, terms_label, balance::text, is_tax_exempt, notes, is_active, created_at::text, updated_at::text
               FROM customers WHERE company_id = $1 ORDER BY id ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, name, company_name, email, phone, address, terms_label, balance::text, is_active, created_at::text, updated_at::text
               FROM vendors WHERE company_id = $1 ORDER BY id ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, sku, name, item_type, description, sales_price::text, on_hand::text, purchase_unit, usage_unit, is_taxable, is_active, created_at::text
               FROM inventory_items WHERE company_id = $1 ORDER BY id ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, quote_number, customer_id, title, status, valid_until::text, total::text, created_at::text
               FROM quotes WHERE company_id = $1 ORDER BY id ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, invoice_number, customer_id, status, invoice_date::text, due_date::text, total::text, amount_paid::text, created_at::text
               FROM invoices WHERE company_id = $1 ORDER BY id ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, bill_number, vendor_id, status, bill_date::text, due_date::text, total::text, amount_paid::text, created_at::text
               FROM bills WHERE company_id = $1 ORDER BY id ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, customer_id, payment_date::text, payment_method, reference_number, amount::text, created_at::text
               FROM payments WHERE company_id = $1 ORDER BY id ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, first_name, last_name, job_title, department, email, phone, ssn_last4_masked, hire_date::text, termination_date::text, pay_type, pay_rate::text, pay_frequency, is_active, created_at::text
               FROM employees WHERE company_id = $1 ORDER BY id ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, run_number, pay_period_start::text, pay_period_end::text, pay_date::text, bank_account_id, total_gross::text, total_net::text, total_employee_taxes::text, total_employer_taxes::text, status, created_at::text
               FROM pay_runs WHERE company_id = $1 ORDER BY id ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, pay_run_id, employee_id, hours_regular::text, hours_overtime::text, gross_pay::text, federal_tax::text, state_tax::text, ss_employee::text, medicare_employee::text, net_pay::text, ss_employer::text, medicare_employer::text
               FROM pay_stubs WHERE company_id = $1 ORDER BY id ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, gl_account_id, institution_name, account_mask, feed_provider, last_synced_at::text, is_active, created_at::text
               FROM bank_accounts WHERE company_id = $1 ORDER BY id ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, account_id, bank_account_id, txn_date::text, payee, txn_type, ref_number, memo, amount::text, running_balance::text, is_cleared
               FROM bank_transactions WHERE company_id = $1 ORDER BY txn_date ASC, id ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, occurred_at::text, actor_user_id, actor_username, action, table_name, record_id, changed_fields, old_values, new_values
               FROM audit_log WHERE company_id = $1 ORDER BY id ASC LIMIT 10000`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, customer_id, channel, consent_type, status, source, created_at::text, updated_at::text
               FROM communication_consents WHERE company_id = $1 ORDER BY id ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, user_id, document_type, document_version, scope, accepted, accepted_at::text, source
               FROM legal_acceptances WHERE company_id = $1 ORDER BY id ASC`,
            [companyId]
          ),
          safeSelectRows(
            tx,
            `SELECT id, requested_by_user_id, status, reason, requested_at::text, export_window_ends_at::text, scheduled_deletion_at::text, retention_days_policy
               FROM account_closure_requests WHERE company_id = $1 ORDER BY id ASC`,
            [companyId]
          ),
        ]);

        await tx.query(
          `UPDATE privacy_export_requests
              SET status = 'downloaded', downloaded_at = NOW()
            WHERE company_id = $1 AND id = $2`,
          [companyId, requestId]
        );

        await writeAuditLog(tx, {
          companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'SENSITIVE_EXPORT_DOWNLOADED',
          tableName: 'privacy_export_requests',
          recordId: requestId,
          newValues: {
            employees: employees.length,
            payRuns: payRuns.length,
            payStubs: payStubs.length,
            bankAccounts: bankAccounts.length,
            bankTransactions: bankTransactions.length,
            auditLogs: auditLogs.length,
          },
        });

        return {
          payload: {
            exportSchemaVersion: '1.1-full-sensitive',
            approvalRequestId: requestId,
            exportedAt: new Date().toISOString(),
            exportedBy: {
              userId: auth.userId,
              username: auth.username,
              role: auth.role,
            },
            companyId,
            company: companyRows[0] ?? null,
            settings: settings.filter(s => String(s.setting_key || '') !== 'branding.signature_base64'),
            members,
            customers,
            vendors,
            inventoryItems,
            quotes,
            invoices,
            bills,
            payments,
            employees,
            payRuns,
            payStubs,
            bankAccounts,
            bankTransactions,
            auditLogs,
            communicationConsents,
            legalAcceptances,
            closureRequests,
            note: 'Approved full sensitive export. Password hashes, 2FA secrets, session tokens, and signature binaries are always excluded for security.',
          },
        };
      });

      if ('errorStatus' in outcome && outcome.errorStatus !== undefined) {
        return res.status(outcome.errorStatus).json({ error: outcome.error });
      }

      const dateSlug = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="printflow-company-${companyId}-full-sensitive-export-${dateSlug}.json"`
      );
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).send(JSON.stringify(outcome.payload, null, 2));
    }
  );

  // ── Platform Super Admin Privacy Approvals & Closure Reviews ────────────
  router.get(
    '/platform/privacy/export-requests',
    requireAuth,
    requirePlatformAdmin,
    async (_req: Request, res: Response) => {
      const rows = await db.withSystemDb(async tx => {
        const r = await tx.query(
          `SELECT r.id, r.company_id, c.name AS company_name, r.requested_by_user_id,
                  u.display_name AS requested_by_name, u.email AS requested_by_email,
                  r.scope, r.reason, r.status, r.reviewed_by_user_id,
                  ru.display_name AS reviewed_by_name, r.review_note,
                  r.requested_at::text, r.reviewed_at::text, r.expires_at::text, r.downloaded_at::text
             FROM privacy_export_requests r
             JOIN companies c ON c.id = r.company_id
             LEFT JOIN users u ON u.id = r.requested_by_user_id
             LEFT JOIN users ru ON ru.id = r.reviewed_by_user_id
            ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
                     r.requested_at DESC
            LIMIT 100`
        );
        return r.rows;
      });
      return res.json({ requests: rows });
    }
  );

  router.post(
    '/platform/privacy/export-requests/:id/approve',
    requireAuth,
    csrfProtection,
    requirePlatformAdmin,
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const requestId = Number(req.params.id);
      if (!Number.isInteger(requestId) || requestId <= 0) {
        return res.status(400).json({ error: 'Invalid export request ID' });
      }
      const reviewNote = String(req.body?.reviewNote || '').trim().slice(0, 1000) || null;
      const updated = await db.withSystemDb(async tx => {
        const r = await tx.query<{
          id: number;
          company_id: number;
          status: string;
          reviewed_at: string;
          expires_at: string;
        }>(
          `UPDATE privacy_export_requests
              SET status = 'approved',
                  reviewed_by_user_id = $2,
                  review_note = $3,
                  reviewed_at = NOW(),
                  expires_at = NOW() + INTERVAL '7 days'
            WHERE id = $1 AND status = 'pending'
            RETURNING id, company_id, status, reviewed_at::text, expires_at::text`,
          [requestId, auth.userId, reviewNote]
        );
        if (r.rows.length === 0) return null;
        const row = r.rows[0];
        await writeAuditLog(tx, {
          companyId: Number(row.company_id),
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'SENSITIVE_EXPORT_APPROVED',
          tableName: 'privacy_export_requests',
          recordId: requestId,
          newValues: { status: 'approved', reviewNote, expiresAt: row.expires_at },
        });
        return row;
      });
      if (!updated) {
        return res.status(404).json({ error: 'Pending export request not found' });
      }
      return res.json({ request: updated });
    }
  );

  router.post(
    '/platform/privacy/export-requests/:id/reject',
    requireAuth,
    csrfProtection,
    requirePlatformAdmin,
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const requestId = Number(req.params.id);
      if (!Number.isInteger(requestId) || requestId <= 0) {
        return res.status(400).json({ error: 'Invalid export request ID' });
      }
      const reviewNote = String(req.body?.reviewNote || '').trim().slice(0, 1000) || null;
      const updated = await db.withSystemDb(async tx => {
        const r = await tx.query<{
          id: number;
          company_id: number;
          status: string;
          reviewed_at: string;
        }>(
          `UPDATE privacy_export_requests
              SET status = 'rejected',
                  reviewed_by_user_id = $2,
                  review_note = $3,
                  reviewed_at = NOW()
            WHERE id = $1 AND status = 'pending'
            RETURNING id, company_id, status, reviewed_at::text`,
          [requestId, auth.userId, reviewNote]
        );
        if (r.rows.length === 0) return null;
        const row = r.rows[0];
        await writeAuditLog(tx, {
          companyId: Number(row.company_id),
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'SENSITIVE_EXPORT_REJECTED',
          tableName: 'privacy_export_requests',
          recordId: requestId,
          newValues: { status: 'rejected', reviewNote },
        });
        return row;
      });
      if (!updated) {
        return res.status(404).json({ error: 'Pending export request not found' });
      }
      return res.json({ request: updated });
    }
  );

  router.get(
    '/platform/privacy/closure-requests',
    requireAuth,
    requirePlatformAdmin,
    async (_req: Request, res: Response) => {
      const rows = await db.withSystemDb(async tx => {
        const r = await tx.query(
          `SELECT r.id, r.company_id, c.name AS company_name, r.requested_by_user_id,
                  u.display_name AS requested_by_name, u.email AS requested_by_email,
                  r.status, r.reason, r.requested_at::text, r.export_window_ends_at::text,
                  r.scheduled_deletion_at::text, r.retention_days_policy, r.legal_hold_note,
                  r.cancelled_at::text
             FROM account_closure_requests r
             JOIN companies c ON c.id = r.company_id
             LEFT JOIN users u ON u.id = r.requested_by_user_id
            ORDER BY CASE r.status WHEN 'export_window' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END,
                     r.requested_at DESC
            LIMIT 100`
        );
        return r.rows;
      });
      return res.json({
        requests: rows,
        defaultWindowDays: parseRetentionDaysFromEnv(),
      });
    }
  );

  // Anonymise PII for a single customer while preserving accounting/invoice history.
  router.post(
    '/privacy/customers/:id/anonymize',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('admin:write'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const customerId = Number(req.params.id);
      if (!Number.isInteger(customerId) || customerId <= 0) {
        return res.status(400).json({ error: 'Invalid customer ID' });
      }
      const reason = String(req.body?.reason || 'Data subject erasure / anonymisation request')
        .trim()
        .slice(0, 500);

      const updated = await db.withCompanyDb(auth.companyId, async tx => {
        const existing = await tx.query<{ id: number; name: string }>(
          `SELECT id, name FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
          [auth.companyId, customerId]
        );
        if (existing.rows.length === 0) return null;

        const redactedLabel = `Redacted Customer #${customerId}`;
        await tx.query(
          `UPDATE customers
              SET name = $3,
                  company_name = $3,
                  email = NULL,
                  phone = NULL,
                  billing_address = NULL,
                  shipping_address = NULL,
                  notes = $4,
                  is_active = FALSE,
                  updated_at = NOW()
            WHERE company_id = $1 AND id = $2`,
          [
            auth.companyId,
            customerId,
            redactedLabel,
            `Personal data anonymised on ${new Date().toISOString().slice(0, 10)}. Accounting records retained.`,
          ]
        );

        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'CUSTOMER_PERSONAL_DATA_ANONYMIZED',
          tableName: 'customers',
          recordId: customerId,
          newValues: { redactedLabel, reason },
        });

        return { id: customerId, name: redactedLabel, anonymized: true };
      });

      if (!updated) {
        return res.status(404).json({ error: 'Customer not found' });
      }
      return res.json(updated);
    }
  );

  // Account closure workflow (export window + deferred deletion request; does NOT delete data or modify billing).
  router.get(
    '/privacy/account-closure',
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission('admin:write'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const rows = await db.withCompanyDb(auth.companyId, async tx => {
        const r = await tx.query(
          `SELECT id, requested_by_user_id, status, reason, requested_at::text,
                  export_window_ends_at::text, scheduled_deletion_at::text,
                  retention_days_policy, legal_hold_note, cancelled_at::text
             FROM account_closure_requests
            WHERE company_id = $1
            ORDER BY requested_at DESC
            LIMIT 20`,
          [auth.companyId]
        );
        return r.rows;
      });
      const retentionDays = parseRetentionDaysFromEnv();
      const exportWindowDays = parseExportWindowDaysFromEnv();
      return res.json({
        requests: rows,
        configuredRetentionDays: retentionDays,
        configuredExportWindowDays: exportWindowDays,
        policyNotice: `A ${exportWindowDays}-day export and grace window applies after an account closure request. Final deletion requires manual Super Admin review after ${retentionDays} days; financial, tax, and audit records required by Malawian law may be retained longer.`,
      });
    }
  );

  router.post(
    '/privacy/account-closure',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('admin:write'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const reason = String(req.body?.reason || '').trim().slice(0, 1000) || null;
      const retentionDays = parseRetentionDaysFromEnv();
      const exportWindowDays = parseExportWindowDaysFromEnv();
      const now = Date.now();
      const exportEndsAt = exportWindowDays
        ? new Date(now + exportWindowDays * 86_400_000).toISOString()
        : null;
      const scheduledDeletionAt = retentionDays
        ? new Date(now + retentionDays * 86_400_000).toISOString()
        : null;

      const created = await db.withCompanyDb(auth.companyId, async tx => {
        const active = await tx.query<{ id: number }>(
          `SELECT id FROM account_closure_requests
            WHERE company_id = $1 AND status IN ('export_window', 'scheduled')
            LIMIT 1`,
          [auth.companyId]
        );
        if (active.rows.length > 0) {
          return { conflict: true as const };
        }
        const ins = await tx.query<{
          id: number;
          status: string;
          reason: string | null;
          requested_at: string;
          export_window_ends_at: string | null;
          scheduled_deletion_at: string | null;
          retention_days_policy: number | null;
          legal_hold_note: string | null;
        }>(
          `INSERT INTO account_closure_requests (
             company_id, requested_by_user_id, status, reason,
             export_window_ends_at, scheduled_deletion_at, retention_days_policy,
             legal_hold_note
           ) VALUES ($1, $2, 'export_window', $3, $4::timestamptz, $5::timestamptz, $6, $7)
           RETURNING id, status, reason, requested_at::text, export_window_ends_at::text,
                     scheduled_deletion_at::text, retention_days_policy, legal_hold_note`,
          [
            auth.companyId,
            auth.userId,
            reason,
            exportEndsAt,
            scheduledDeletionAt,
            retentionDays,
            '30-day export and grace window applies; final deletion requires manual Super Admin review. Statutory tax, accounting, and audit records may be preserved per applicable Malawi law.',
          ]
        );
        const row = ins.rows[0];
        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'ACCOUNT_CLOSURE_REQUESTED',
          tableName: 'account_closure_requests',
          recordId: Number(row.id),
          newValues: { status: row.status, reason, retentionDays, exportWindowDays },
        });
        return { conflict: false as const, request: row };
      });

      if (created.conflict) {
        return res.status(409).json({
          error: 'An active account closure request is already open for this company.',
        });
      }
      return res.status(201).json({ request: created.request });
    }
  );

  router.post(
    '/privacy/account-closure/:id/cancel',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('admin:write'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const requestId = Number(req.params.id);
      if (!Number.isInteger(requestId) || requestId <= 0) {
        return res.status(400).json({ error: 'Invalid closure request ID' });
      }
      const cancelled = await db.withCompanyDb(auth.companyId, async tx => {
        const r = await tx.query(
          `UPDATE account_closure_requests
              SET status = 'cancelled',
                  cancelled_at = NOW(),
                  cancelled_by_user_id = $3,
                  updated_at = NOW()
            WHERE company_id = $1 AND id = $2 AND status IN ('export_window', 'scheduled')
            RETURNING id, status, cancelled_at::text`,
          [auth.companyId, requestId, auth.userId]
        );
        if (r.rows.length === 0) return null;
        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'ACCOUNT_CLOSURE_CANCELLED',
          tableName: 'account_closure_requests',
          recordId: requestId,
          newValues: { status: 'cancelled' },
        });
        return r.rows[0];
      });
      if (!cancelled) {
        return res.status(404).json({ error: 'Active closure request not found' });
      }
      return res.json({ request: cancelled });
    }
  );

  // ── Onboarding state & real per-tenant setup checklist ───────────────────
  router.get(
    '/onboarding/state',
    requireAuth,
    rejectCrossCompanyParams,
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const isAdmin = auth.role === 'Administrator';

      const data = await db.withCompanyDb(auth.companyId, async tx => {
        const stateRes = await tx.query<{
          needs_onboarding: boolean;
          current_step: string;
          skipped_steps: unknown;
          checklist_dismissed: boolean;
          solo_operator: boolean;
          sample_data_active: boolean;
          started_at: string | null;
          completed_at: string | null;
        }>(
          `SELECT needs_onboarding, current_step, skipped_steps, checklist_dismissed,
                  solo_operator, sample_data_active, started_at::text, completed_at::text
             FROM onboarding_state
            WHERE company_id = $1`,
          [auth.companyId]
        );
        const stateRow = stateRes.rows[0] ?? null;

        const legalRes = await tx.query<{ document_type: string; document_version: string }>(
          `SELECT DISTINCT ON (document_type) document_type, document_version
             FROM legal_acceptances
            WHERE company_id = $1 AND accepted = TRUE AND document_type IN ('terms', 'privacy')
            ORDER BY document_type, accepted_at DESC`,
          [auth.companyId]
        );
        const acceptedDocs = new Map<string, string>(
          legalRes.rows.map(r => [r.document_type, r.document_version])
        );
        const termsAccepted =
          acceptedDocs.get('terms') === LEGAL_CURRENT_VERSIONS.terms &&
          acceptedDocs.get('privacy') === LEGAL_CURRENT_VERSIONS.privacy;

        const companyRes = await tx.query<{
          name: string;
          legal_name: string;
          email: string | null;
          phone: string | null;
          address: string | null;
          base_currency: string;
          currency_symbol: string;
          sales_tax_rate: string;
        }>(
          `SELECT name, legal_name, email, phone, address, base_currency, currency_symbol, sales_tax_rate::text
             FROM companies WHERE id = $1`,
          [auth.companyId]
        );
        const comp = companyRes.rows[0];

        const logoRes = await tx.query<{ setting_key: string; setting_value: string | null }>(
          `SELECT setting_key, setting_value
             FROM company_settings
            WHERE company_id = $1 AND setting_key IN ('branding.logo_base64', 'documents.default_tax_code', 'onboarding.currency_tax_confirmed')`,
          [auth.companyId]
        );
        const settingsMap = new Map(logoRes.rows.map(r => [r.setting_key, r.setting_value || '']));
        const hasLogo = Boolean(settingsMap.get('branding.logo_base64')?.trim());
        const profileComplete = Boolean(
          comp?.name?.trim() &&
            ((comp?.email && comp.email.trim()) || (comp?.phone && comp.phone.trim()))
        );
        const currencyTaxConfigured = Boolean(
          comp?.base_currency?.trim() &&
            settingsMap.get('onboarding.currency_tax_confirmed') === 'true'
        );

        const itemCountRes = await tx.query<{ real_cnt: string }>(
          `SELECT COUNT(*)::text AS real_cnt
             FROM inventory_items i
            WHERE i.company_id = $1
              AND i.is_active = TRUE
              AND NOT EXISTS (
                SELECT 1 FROM sample_data_records s
                 WHERE s.company_id = i.company_id
                   AND s.entity_type = 'inventory_item'
                   AND s.entity_id = i.id
              )`,
          [auth.companyId]
        );
        const realItemCount = Number(itemCountRes.rows[0]?.real_cnt ?? 0);

        const staffCountRes = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
             FROM company_memberships
            WHERE company_id = $1 AND is_active = TRUE AND revoked_at IS NULL`,
          [auth.companyId]
        );
        const activeMembers = Number(staffCountRes.rows[0]?.cnt ?? 0);
        const inviteCountRes = await tx
          .query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM user_invitations WHERE company_id = $1`,
            [auth.companyId]
          )
          .catch(() => ({ rows: [{ cnt: '0' }] }));
        const totalInvites = Number(inviteCountRes.rows[0]?.cnt ?? 0);

        const sampleRes = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM sample_data_records WHERE company_id = $1`,
          [auth.companyId]
        );
        const sampleRecordCount = Number(sampleRes.rows[0]?.cnt ?? 0);

        const soloOperator = Boolean(stateRow?.solo_operator);
        const staffStepDone = activeMembers > 1 || totalInvites > 0 || soloOperator;

        const checklist = [
          {
            id: 'legal',
            label: 'Accept Terms & Privacy Policy',
            required: true,
            completed: termsAccepted,
            hint: `Current version ${LEGAL_CURRENT_VERSIONS.terms}. Required before completing setup.`,
          },
          {
            id: 'profile',
            label: 'Complete business profile & contact details',
            required: false,
            completed: profileComplete,
            hint: 'Add your business email or phone so invoices and statements show complete details.',
          },
          {
            id: 'logo',
            label: 'Upload company logo',
            required: false,
            completed: hasLogo,
            hint: 'Appears on invoices, quotations, statements, and contracts.',
          },
          {
            id: 'currency_tax',
            label: 'Confirm currency & tax settings',
            required: false,
            completed: currencyTaxConfigured && Boolean(comp?.base_currency),
            hint: `Currently set to ${comp?.base_currency || 'MWK'} (${Number(comp?.sales_tax_rate ?? 0)}% default tax).`,
          },
          {
            id: 'products',
            label: 'Add your first product or printing service',
            required: false,
            completed: realItemCount > 0,
            hint: 'Helps your team create quotes and invoices faster.',
          },
          {
            id: 'staff',
            label: 'Invite staff & assign roles',
            required: false,
            completed: staffStepDone,
            hint: 'Or confirm you are currently working solo.',
          },
        ];

        const completedCount = checklist.filter(c => c.completed).length;

        // Existing tenants have NO row in onboarding_state -> grandfathered (NOT forced through setup).
        // Non-admin invited staff are NEVER forced through the owner setup wizard.
        const isBrandNewTenantPending = Boolean(stateRow?.needs_onboarding) && !stateRow?.completed_at;
        const shouldShowWizard = isAdmin && isBrandNewTenantPending;

        return {
          role: auth.role,
          roleGuidanceOnly: !isAdmin,
          isBrandNewTenant: Boolean(stateRow),
          shouldShowWizard,
          needsOnboarding: Boolean(stateRow?.needs_onboarding),
          currentStep: String(stateRow?.current_step || 'legal'),
          skippedSteps: Array.isArray(stateRow?.skipped_steps) ? stateRow.skipped_steps : [],
          checklistDismissed: Boolean(stateRow?.checklist_dismissed),
          soloOperator,
          completedAt: stateRow?.completed_at ?? null,
          sampleDataActive: sampleRecordCount > 0,
          sampleRecordCount,
          termsAccepted,
          currentLegalVersions: LEGAL_CURRENT_VERSIONS,
          checklist,
          completedCount,
          totalCount: checklist.length,
        };
      });

      return res.json(data);
    }
  );

  router.patch(
    '/onboarding/state',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const body = req.body ?? {};
      const currentStep =
        typeof body.currentStep === 'string' ? body.currentStep.trim().slice(0, 48) : undefined;
      const skippedSteps = Array.isArray(body.skippedSteps)
        ? body.skippedSteps.map((s: unknown) => String(s).trim().slice(0, 48)).filter(Boolean).slice(0, 20)
        : undefined;
      const checklistDismissed =
        typeof body.checklistDismissed === 'boolean' ? body.checklistDismissed : undefined;
      const soloOperator = typeof body.soloOperator === 'boolean' ? body.soloOperator : undefined;
      const needsOnboarding =
        typeof body.needsOnboarding === 'boolean' ? body.needsOnboarding : undefined;
      const markComplete = body.markComplete === true;

      const updated = await db.withCompanyDb(auth.companyId, async tx => {
        if (markComplete) {
          // Terms & privacy acceptance is strictly required before completing setup.
          const legalRes = await tx.query<{ document_type: string; document_version: string }>(
            `SELECT DISTINCT ON (document_type) document_type, document_version
               FROM legal_acceptances
              WHERE company_id = $1 AND accepted = TRUE AND document_type IN ('terms', 'privacy')
              ORDER BY document_type, accepted_at DESC`,
            [auth.companyId]
          );
          const acceptedMap = new Map(legalRes.rows.map(r => [r.document_type, r.document_version]));
          const ok =
            acceptedMap.get('terms') === LEGAL_CURRENT_VERSIONS.terms &&
            acceptedMap.get('privacy') === LEGAL_CURRENT_VERSIONS.privacy;
          if (!ok) {
            return { error: 'Accepting the Terms of Service and Privacy Policy is required to complete setup.' };
          }
        }

        await tx.query(
          `INSERT INTO onboarding_state (company_id, needs_onboarding, current_step, skipped_steps, started_at)
           VALUES ($1, FALSE, 'legal', '[]'::jsonb, NOW())
           ON CONFLICT (company_id) DO NOTHING`,
          [auth.companyId]
        );

        const r = await tx.query(
          `UPDATE onboarding_state
              SET current_step = COALESCE($2, current_step),
                  skipped_steps = COALESCE($3::jsonb, skipped_steps),
                  checklist_dismissed = COALESCE($4, checklist_dismissed),
                  solo_operator = COALESCE($5, solo_operator),
                  needs_onboarding = CASE WHEN $7 THEN FALSE ELSE COALESCE($6, needs_onboarding) END,
                  completed_at = CASE WHEN $7 THEN NOW() ELSE completed_at END,
                  started_at = COALESCE(started_at, NOW()),
                  updated_at = NOW()
            WHERE company_id = $1
            RETURNING company_id, needs_onboarding, current_step, skipped_steps,
                      checklist_dismissed, solo_operator, sample_data_active, completed_at::text`,
          [
            auth.companyId,
            currentStep ?? null,
            skippedSteps !== undefined ? JSON.stringify(skippedSteps) : null,
            checklistDismissed ?? null,
            soloOperator ?? null,
            needsOnboarding ?? null,
            markComplete,
          ]
        );
        return { state: r.rows[0] };
      });

      if ('error' in updated) {
        return res.status(400).json({ error: updated.error });
      }
      return res.json({ state: updated.state });
    }
  );

  // Quick helper to create a real product/service during onboarding wizard.
  router.post(
    '/onboarding/starter-item',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const name = String(req.body?.name || '').trim().slice(0, 180);
      const itemType =
        req.body?.itemType === 'printed_product' || req.body?.itemType === 'stationery'
          ? String(req.body.itemType)
          : 'printing_service';
      const salesPrice = Number(req.body?.salesPrice ?? 0);
      const isTaxable = Boolean(req.body?.isTaxable);

      if (!name || name.length < 2) {
        return res.status(400).json({ error: 'Product or service name is required' });
      }
      if (!Number.isFinite(salesPrice) || salesPrice < 0) {
        return res.status(400).json({ error: 'Price must be zero or greater' });
      }

      const created = await db.withCompanyDb(auth.companyId, async tx => {
        const accts = await resolveDefaultAccounts(tx, auth.companyId);
        if (!accts.assetAccountId || !accts.cogsAccountId || !accts.incomeAccountId) {
          return { error: 'Default Chart of Accounts entries are missing for this company.' };
        }
        const skuBase = name
          .toUpperCase()
          .replace(/[^A-Z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 16) || 'ITEM';
        const sku = `${skuBase}-${Date.now().toString(36).slice(-4).toUpperCase()}`;

        const ins = await tx.query(
          `INSERT INTO inventory_items (
             company_id, sku, name, item_type, sales_price, on_hand,
             purchase_unit, usage_unit, is_taxable,
             asset_account_id, cogs_account_id, income_account_id, is_active
           ) VALUES ($1, $2, $3, $4, $5, 0, 'Job', 'Job', $6, $7, $8, $9, TRUE)
           RETURNING id, sku, name, item_type, sales_price::text, is_taxable`,
          [
            auth.companyId,
            sku,
            name,
            itemType,
            salesPrice.toFixed(4),
            isTaxable,
            accts.assetAccountId,
            accts.cogsAccountId,
            accts.incomeAccountId,
          ]
        );
        return { item: ins.rows[0] };
      });

      if ('error' in created) {
        return res.status(400).json({ error: created.error });
      }
      return res.status(201).json(created);
    }
  );

  // Optional tenant-isolated sample data (clearly labelled [SAMPLE], removable without touching real data).
  router.post(
    '/onboarding/sample-data',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const result = await db.withCompanyDb(auth.companyId, async tx => {
        const existing = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM sample_data_records WHERE company_id = $1`,
          [auth.companyId]
        );
        if (Number(existing.rows[0]?.cnt ?? 0) > 0) {
          return { alreadyLoaded: true as const, createdCount: 0 };
        }

        const accts = await resolveDefaultAccounts(tx, auth.companyId);
        let createdCount = 0;

        const existingCust = await tx.query<{ id: number }>(
          `SELECT id FROM customers WHERE company_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1`,
          [auth.companyId, '[SAMPLE] Demo Print Client']
        );
        let sampleCustId = existingCust.rows[0]?.id ? Number(existingCust.rows[0].id) : null;
        if (!sampleCustId) {
          const custIns = await tx.query<{ id: number }>(
            `INSERT INTO customers (
               company_id, customer_type, name, company_name, terms_label, notes, is_active
             ) VALUES ($1, 'corporate', '[SAMPLE] Demo Print Client', '[SAMPLE] Demo Print Client', 'Net 30', $2, TRUE)
             RETURNING id`,
            [
              auth.companyId,
              'Optional sample customer created during onboarding. Safe to remove anytime.',
            ]
          );
          sampleCustId = custIns.rows[0]?.id ? Number(custIns.rows[0].id) : null;
        }
        if (sampleCustId) {
          await tx.query(
            `INSERT INTO sample_data_records (company_id, entity_type, entity_id, label)
             VALUES ($1, 'customer', $2, '[SAMPLE] Demo Print Client')
             ON CONFLICT (company_id, entity_type, entity_id) DO NOTHING`,
            [auth.companyId, sampleCustId]
          );
          createdCount += 1;
        }

        if (accts.assetAccountId && accts.cogsAccountId && accts.incomeAccountId) {
          const existingItem = await tx.query<{ id: number }>(
            `SELECT id FROM inventory_items WHERE company_id = $1 AND LOWER(sku) = LOWER($2) LIMIT 1`,
            [auth.companyId, 'SAMPLE-FLYER-A5']
          );
          let sampleItemId = existingItem.rows[0]?.id ? Number(existingItem.rows[0].id) : null;
          if (!sampleItemId) {
            const itemIns = await tx.query<{ id: number }>(
              `INSERT INTO inventory_items (
                 company_id, sku, name, item_type, description, sales_price, on_hand,
                 purchase_unit, usage_unit, is_taxable,
                 asset_account_id, cogs_account_id, income_account_id, is_active
               ) VALUES (
                 $1, 'SAMPLE-FLYER-A5', '[SAMPLE] A5 Colour Flyers (100 pack)', 'printing_service',
                 'Optional sample service created during onboarding. Safe to remove anytime.',
                 25000.0000, 0, 'Pack', 'Pack', FALSE, $2, $3, $4, TRUE
               )
               RETURNING id`,
              [auth.companyId, accts.assetAccountId, accts.cogsAccountId, accts.incomeAccountId]
            );
            sampleItemId = itemIns.rows[0]?.id ? Number(itemIns.rows[0].id) : null;
          }
          if (sampleItemId) {
            await tx.query(
              `INSERT INTO sample_data_records (company_id, entity_type, entity_id, label)
               VALUES ($1, 'inventory_item', $2, '[SAMPLE] A5 Colour Flyers (100 pack)')
               ON CONFLICT (company_id, entity_type, entity_id) DO NOTHING`,
              [auth.companyId, sampleItemId]
            );
            createdCount += 1;
          }
        }

        await tx.query(
          `INSERT INTO onboarding_state (company_id, needs_onboarding, sample_data_active, started_at)
           VALUES ($1, FALSE, TRUE, NOW())
           ON CONFLICT (company_id) DO UPDATE SET sample_data_active = TRUE, updated_at = NOW()`,
          [auth.companyId]
        );

        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'SAMPLE_DATA_LOADED',
          tableName: 'sample_data_records',
          recordId: auth.companyId,
          newValues: { createdCount },
        });

        return { alreadyLoaded: false as const, createdCount };
      });

      return res.status(result.alreadyLoaded ? 200 : 201).json(result);
    }
  );

  router.delete(
    '/onboarding/sample-data',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const result = await db.withCompanyDb(auth.companyId, async tx => {
        const records = await tx.query<{ id: number; entity_type: string; entity_id: number }>(
          `SELECT id, entity_type, entity_id
             FROM sample_data_records
            WHERE company_id = $1
            ORDER BY id DESC`,
          [auth.companyId]
        );
        let removedCount = 0;
        let deactivatedCount = 0;

        for (const rec of records.rows) {
          if (rec.entity_type === 'customer') {
            try {
              await tx.query(`DELETE FROM customers WHERE company_id = $1 AND id = $2`, [
                auth.companyId,
                Number(rec.entity_id),
              ]);
              removedCount += 1;
            } catch {
              await tx.query(
                `UPDATE customers SET is_active = FALSE, updated_at = NOW() WHERE company_id = $1 AND id = $2`,
                [auth.companyId, Number(rec.entity_id)]
              );
              deactivatedCount += 1;
            }
          } else if (rec.entity_type === 'inventory_item') {
            try {
              await tx.query(`DELETE FROM inventory_items WHERE company_id = $1 AND id = $2`, [
                auth.companyId,
                Number(rec.entity_id),
              ]);
              removedCount += 1;
            } catch {
              await tx.query(
                `UPDATE inventory_items SET is_active = FALSE, updated_at = NOW() WHERE company_id = $1 AND id = $2`,
                [auth.companyId, Number(rec.entity_id)]
              );
              deactivatedCount += 1;
            }
          }
          await tx.query(`DELETE FROM sample_data_records WHERE company_id = $1 AND id = $2`, [
            auth.companyId,
            Number(rec.id),
          ]);
        }

        await tx.query(
          `UPDATE onboarding_state SET sample_data_active = FALSE, updated_at = NOW() WHERE company_id = $1`,
          [auth.companyId]
        );

        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'SAMPLE_DATA_REMOVED',
          tableName: 'sample_data_records',
          recordId: auth.companyId,
          newValues: { removedCount, deactivatedCount },
        });

        return { removedCount, deactivatedCount };
      });

      return res.json(result);
    }
  );

  return router;
}
