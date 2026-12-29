/**
 * Phase 7A — Subscription Engineering Hardening Regression Suite (PGlite).
 *
 * Covers Findings C, D, E, F, G, H (reject-path symmetry), I, and K:
 *   1. Finding C: Rejected invoice KPI alignment + reject-path atomicity/rollback
 *   2. Finding D: Platform lifecycle actions evaluate derived effective status
 *   3. Finding E: Entitlement preview plan respects derived.status === 'trial'
 *   4. Finding F: Override expiry helper boundary semantics & overview counting
 *   5. Finding G: Billing admin grant -> revoke -> re-grant audit attribution
 *   6. Finding I: PAYMENT_EVIDENCE_INTEGRITY_FAILED audit events (tenant & platform, checksum & missing file)
 *   7. Finding K: Effective status filtering, sorting, plan counts & SQL/JS derivation parity
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import { seedTestSellerProfile } from '../helpers/testSellerProfile.ts';
import { resolveCompanyEntitlements } from '../../src/server/services/entitlements.ts';
import { deleteCompanyFile, storeCompanyFile } from '../../src/server/services/fileVault.ts';
import {
  countActiveSubscribersByPlan,
  countActiveSubscribersForPlan,
  createSubscriptionInvoice,
  deriveEffectiveStatusSql,
  deriveEffectiveSubscriptionStatus,
  getPlanBySlug,
  getPlatformSubscriptionOverview,
  grantPlatformAdmin,
  isAdminOverrideEffective,
  isAdminOverrideExpired,
  platformActivateSubscription,
  platformAssignSubscriptionPlan,
  platformCancelSubscription,
  platformReactivateSubscription,
  platformRenewSubscription,
  platformSuspendSubscription,
  setBillingAdmin,
  submitManualPayment,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';

function wrapClient(client: CookieClient, initialCsrf: string | null = null) {
  let csrf: string | null = initialCsrf;
  const req = async (
    method: string,
    pathname: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {}
  ) => {
    const headers: Record<string, string> = { ...extraHeaders };
    if (csrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
    const r = await client.request(method, pathname, { body, headers });
    if (pathname === '/api/auth/login' && r.status === 200) {
      const csrfRes = await client.request('GET', '/api/auth/csrf-token');
      csrf = csrfRes.json?.csrfToken ?? null;
    }
    return { status: r.status, text: r.text, data: r.json };
  };
  return {
    get: (p: string) => req('GET', p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
  };
}

async function createCompanyWithUser(
  db: any,
  opts: {
    slug: string;
    name: string;
    username: string;
    role?: string;
    planId: number;
    status: string;
    trialEndsAt?: string | null;
    currentPeriodStart?: string | null;
    currentPeriodEnd?: string | null;
    graceEndsAt?: string | null;
    cancelAtPeriodEnd?: boolean;
    trialPreviewPlanId?: number | null;
    adminOverrideActive?: boolean;
    adminOverrideExpiresAt?: string | null;
  }
) {
  return db.withSystemDb(async (tx: any) => {
    const comp = await tx.query(
      `INSERT INTO companies (slug, name, legal_name, account_classification)
       VALUES ($1, $2, $2, 'production') RETURNING id`,
      [opts.slug, opts.name]
    );
    const companyId = Number(comp.rows[0].id);
    const user = await tx.query(
      `INSERT INTO users (username, email, display_name, password_hash, is_active)
       VALUES ($1, $2, $3, 'not-used-in-direct-test', TRUE) RETURNING id`,
      [opts.username, `${opts.username}@example.test`, opts.username]
    );
    const userId = Number(user.rows[0].id);
    await tx.query(
      `INSERT INTO company_memberships (company_id, user_id, role, is_active)
       VALUES ($1, $2, $3, TRUE)`,
      [companyId, userId, opts.role || 'Administrator']
    );
    const sub = await tx.query(
      `INSERT INTO subscriptions (
         company_id, plan_id, owner_user_id, status, billing_cycle,
         trial_ends_at, current_period_start, current_period_end, grace_ends_at,
         cancel_at_period_end, trial_preview_plan_id,
         admin_override_active, admin_override_expires_at
       ) VALUES ($1,$2,$3,$4,'monthly',$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING id`,
      [
        companyId,
        opts.planId,
        userId,
        opts.status,
        opts.trialEndsAt ?? null,
        opts.currentPeriodStart ?? null,
        opts.currentPeriodEnd ?? null,
        opts.graceEndsAt ?? null,
        Boolean(opts.cancelAtPeriodEnd),
        opts.trialPreviewPlanId ?? null,
        Boolean(opts.adminOverrideActive),
        opts.adminOverrideExpiresAt ?? null,
      ]
    );
    return { companyId, userId, subscriptionId: Number(sub.rows[0].id) };
  });
}

async function main() {
  console.log('Running Phase 7A Subscription Engineering Hardening Suite...');
  const srv = await startTestServer();
  const db = srv.db;

  try {
    const adminAuth = await loginAdmin(srv.baseUrl);
    const admin = wrapClient(adminAuth.client, adminAuth.csrfToken);

    const { adminId, silver, gold } = await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      const id = Number(u.rows[0].id);
      await grantPlatformAdmin(tx, { userId: id, username: 'admin' }, id, 'Phase 7A hardening');
      await seedTestSellerProfile(tx, id);
      await tx.query(`
        UPDATE subscription_plans
           SET monthly_price = CASE slug WHEN 'silver' THEN 50000.00 WHEN 'gold' THEN 100000.00 WHEN 'diamond' THEN 250000.00 END,
               annual_price  = CASE slug WHEN 'silver' THEN 500000.00 WHEN 'gold' THEN 1000000.00 WHEN 'diamond' THEN 2500000.00 END
         WHERE slug IN ('silver', 'gold', 'diamond')
      `);
      const s = await getPlanBySlug(tx, 'silver');
      const g = await getPlanBySlug(tx, 'gold');
      assert.ok(s && g, 'silver and gold plans must exist');
      return { adminId: id, silver: s!, gold: g! };
    });

    const now = new Date('2026-12-29T12:00:00.000Z');
    const past10d = new Date(now.getTime() - 10 * 86_400_000).toISOString();
    const past2d = new Date(now.getTime() - 2 * 86_400_000).toISOString();
    const past1ms = new Date(now.getTime() - 1).toISOString();
    const future5d = new Date(now.getTime() + 5 * 86_400_000).toISOString();
    const future20d = new Date(now.getTime() + 20 * 86_400_000).toISOString();

    // ─────────────────────────────────────────────────────────────────────────
    // 1. Finding F — Pure boundary semantics for override expiration
    // ─────────────────────────────────────────────────────────────────────────
    {
      assert.equal(isAdminOverrideExpired(null, now), false);
      assert.equal(isAdminOverrideExpired(undefined, now), false);
      assert.equal(isAdminOverrideExpired('', now), false);
      assert.equal(isAdminOverrideExpired(future5d, now), false);
      assert.equal(isAdminOverrideExpired(now.toISOString(), now), true, 'expiresAt === now must be expired');
      assert.equal(isAdminOverrideExpired(past1ms, now), true);
      assert.equal(isAdminOverrideExpired('not-a-timestamp', now), true, 'malformed expiry fails closed');

      assert.equal(isAdminOverrideEffective(true, null, now), true);
      assert.equal(isAdminOverrideEffective(true, future5d, now), true);
      assert.equal(isAdminOverrideEffective(true, now.toISOString(), now), false);
      assert.equal(isAdminOverrideEffective(true, past2d, now), false);
      assert.equal(isAdminOverrideEffective(false, future5d, now), false);
      console.log('  PASS  1. Finding F: isAdminOverrideExpired/Effective boundary semantics');
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 2. Finding C & H — Rejected invoice KPI alignment + reject-path rollback
    // ─────────────────────────────────────────────────────────────────────────
    {
      const c = await createCompanyWithUser(db, {
        slug: 'p7a-finding-c',
        name: 'Finding C Press',
        username: 'p7a_c_owner',
        planId: silver.id,
        status: 'trial',
        trialEndsAt: future20d,
      });

      const invOpen = await db.withSystemDb(tx =>
        createSubscriptionInvoice(tx, {
          companyId: c.companyId,
          subscriptionId: c.subscriptionId,
          planId: silver.id,
          billingCycle: 'monthly',
          invoiceType: 'new',
          subtotal: silver.monthlyPrice,
        })
      );
      const invRej = await db.withSystemDb(tx =>
        createSubscriptionInvoice(tx, {
          companyId: c.companyId,
          subscriptionId: c.subscriptionId,
          planId: gold.id,
          billingCycle: 'monthly',
          invoiceType: 'new',
          subtotal: gold.monthlyPrice,
        })
      );
      const subRes = await db.withSystemDb(tx =>
        submitManualPayment(tx, {
          companyId: c.companyId,
          invoiceId: invRej.id,
          paymentMethod: 'bank_transfer',
          paymentReference: 'P7A-REJ-REF-001',
          amountPaid: invRej.total_amount,
          paidOn: '2026-12-29',
          actor: { userId: c.userId, username: 'p7a_c_owner', scope: 'owner' },
        })
      );

      const submissionId = Number(subRes.id);

      // Force invoice into 'open' to verify reject path fails closed & rolls back payment submission
      await db.withSystemDb(tx =>
        tx.query(`UPDATE subscription_invoices SET status = 'open' WHERE id = $1`, [invRej.id])
      );
      await assert.rejects(
        () =>
          db.withSystemDb(tx =>
            verifyManualPayment(tx, {
              submissionId,
              decision: 'reject',
              rejectionReason: 'Test conflict',
              actor: { userId: adminId, username: 'admin' },
            })
          ),
        (err: any) => err.code === 'INVOICE_STATE_CONFLICT'
      );

      await db.withSystemDb(async tx => {
        // Verify atomic rollback: submission must still be pending_verification
        const check = await tx.query<{ status: string }>(
          `SELECT status FROM subscription_payment_submissions WHERE id = $1`,
          [submissionId]
        );
        assert.equal(check.rows[0].status, 'pending_verification');

        // Restore invoice to pending_verification and reject cleanly
        await tx.query(`UPDATE subscription_invoices SET status = 'pending_verification' WHERE id = $1`, [invRej.id]);
        const rejOut = await verifyManualPayment(tx, {
          submissionId,
          decision: 'reject',
          rejectionReason: 'Slip unreadable',
          actor: { userId: adminId, username: 'admin' },
        });
        assert.equal(rejOut.status, 'rejected');

        const invAfter = await tx.query<{ status: string }>(
          `SELECT status FROM subscription_invoices WHERE id = $1`,
          [invRej.id]
        );
        assert.equal(invAfter.rows[0].status, 'rejected');

        const audit = await tx.query<{ new_state: any }>(
          `SELECT new_state FROM subscription_audit_events
            WHERE company_id = $1 AND event_type = 'PAYMENT_REJECTED' AND entity_id = $2`,
          [c.companyId, submissionId]
        );
        assert.equal(audit.rows.length, 1);
        assert.equal(audit.rows[0].new_state.invoiceStatus, 'rejected');

        // Check void invoice cannot be rejected against
        await tx.query(`UPDATE subscription_invoices SET status = 'void' WHERE id = $1`, [invOpen.id]);
        const overview = await getPlatformSubscriptionOverview(tx, {}, now);
        assert.equal(overview.outstandingInvoices.rejectedCount, 1);
        assert.equal(overview.outstandingInvoices.rejectedAmount, '100000.00');
        assert.equal(
          overview.outstandingInvoices.totalCount,
          overview.outstandingInvoices.openCount +
            overview.outstandingInvoices.pendingVerificationCount +
            overview.outstandingInvoices.rejectedCount
        );
        assert.equal(overview.outstandingInvoices.outstandingAmount, '100000.00');
        // Clean up voided invoice status note
        await tx.query(`UPDATE subscription_invoices SET status = 'void' WHERE id = $1`, [invRej.id]);
      });

      console.log('  PASS  2. Finding C & H: Rejected invoice KPI alignment + reject-path rollback');
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 3. Finding D — Platform lifecycle operations use derived effective status
    // ─────────────────────────────────────────────────────────────────────────
    {
      // Case A: Unsynced active subscription past grace period -> effectively read_only
      const readOnlyCo = await createCompanyWithUser(db, {
        slug: 'p7a-d-readonly',
        name: 'Unsynced ReadOnly Press',
        username: 'p7a_d_ro',
        planId: silver.id,
        status: 'active',
        currentPeriodStart: past10d,
        currentPeriodEnd: past10d,
        graceEndsAt: past2d,
      });

      // Case B: Unsynced active with cancel_at_period_end past period end -> effectively cancelled
      const cancelledCo = await createCompanyWithUser(db, {
        slug: 'p7a-d-cancelled',
        name: 'Unsynced Cancelled Press',
        username: 'p7a_d_cn',
        planId: silver.id,
        status: 'active',
        currentPeriodStart: past10d,
        currentPeriodEnd: past2d,
        cancelAtPeriodEnd: true,
      });

      // Case C: Unsynced expired trial -> effectively read_only (must not overwrite preview plan on assign)
      const expiredTrialCo = await createCompanyWithUser(db, {
        slug: 'p7a-d-exptrial',
        name: 'Unsynced Expired Trial',
        username: 'p7a_d_et',
        planId: silver.id,
        status: 'trial',
        trialEndsAt: past10d,
        graceEndsAt: past2d,
        trialPreviewPlanId: gold.id,
      });

      await db.withSystemDb(async tx => {
        // Effectively cancelled rows reject cancel, suspend, renew, assign-plan
        await assert.rejects(
          () =>
            platformCancelSubscription(tx, {
              companyId: cancelledCo.companyId,
              immediate: true,
              reason: 'Double cancel test',
              actor: { userId: adminId, username: 'admin' },
              now,
            }),
          (e: any) => e.code === 'ALREADY_CANCELLED'
        );
        await assert.rejects(
          () =>
            platformSuspendSubscription(tx, {
              companyId: cancelledCo.companyId,
              reason: 'Suspend cancelled test',
              actor: { userId: adminId, username: 'admin' },
              now,
            }),
          (e: any) => e.code === 'SUBSCRIPTION_CANCELLED'
        );
        await assert.rejects(
          () =>
            platformRenewSubscription(tx, {
              companyId: cancelledCo.companyId,
              reason: 'Renew cancelled test',
              actor: { userId: adminId, username: 'admin' },
              now,
            }),
          (e: any) => e.code === 'SUBSCRIPTION_CANCELLED'
        );
        await assert.rejects(
          () =>
            platformAssignSubscriptionPlan(tx, {
              companyId: cancelledCo.companyId,
              planSlug: 'gold',
              reason: 'Assign cancelled test',
              actor: { userId: adminId, username: 'admin' },
              now,
            }),
          (e: any) => e.code === 'SUBSCRIPTION_CANCELLED'
        );

        // Effectively read_only (still stored 'active') can be reactivated with billingCycle
        const reactivated = await platformReactivateSubscription(tx, {
          companyId: readOnlyCo.companyId,
          billingCycle: 'monthly',
          reason: 'Reactivate unsynced read_only',
          actor: { userId: adminId, username: 'admin' },
          now,
        });
        assert.equal(reactivated.status, 'active');
        const reactAudit = await tx.query<{ previous_state: any }>(
          `SELECT previous_state FROM subscription_audit_events
            WHERE company_id = $1 AND event_type = 'PLATFORM_SUBSCRIPTION_REACTIVATED'`,
          [readOnlyCo.companyId]
        );
        assert.equal(reactAudit.rows[0].previous_state.status, 'read_only');
        assert.equal(reactAudit.rows[0].previous_state.storedStatus, 'active');

        // Effectively read_only (still stored 'trial') can be activated directly
        const activated = await platformActivateSubscription(tx, {
          companyId: cancelledCo.companyId,
          planSlug: 'silver',
          billingCycle: 'monthly',
          reason: 'Activate unsynced cancelled',
          actor: { userId: adminId, username: 'admin' },
          now,
        });
        assert.equal(activated.status, 'active');

        // Assigning plan on an expired unsynced trial must NOT overwrite trial_preview_plan_id
        await platformAssignSubscriptionPlan(tx, {
          companyId: expiredTrialCo.companyId,
          planSlug: 'silver',
          reason: 'Assign on expired trial',
          actor: { userId: adminId, username: 'admin' },
          now,
        });
        const previewCheck = await tx.query<{ trial_preview_plan_id: number }>(
          `SELECT trial_preview_plan_id FROM subscriptions WHERE company_id = $1`,
          [expiredTrialCo.companyId]
        );
        assert.equal(Number(previewCheck.rows[0].trial_preview_plan_id), gold.id);

        // Check active sub past period end (stored 'active', derived 'read_only') can be activated (no false ALREADY_ACTIVE)
        await tx.query(
          `UPDATE subscriptions SET status = 'active', current_period_end = $2, grace_ends_at = $3 WHERE company_id = $1`,
          [expiredTrialCo.companyId, past10d, past2d]
        );
        const reAct = await platformActivateSubscription(tx, {
          companyId: expiredTrialCo.companyId,
          planSlug: 'silver',
          billingCycle: 'monthly',
          reason: 'Activate unsynced expired active',
          actor: { userId: adminId, username: 'admin' },
          now,
        });
        assert.equal(reAct.status, 'active');
      });

      console.log('  PASS  3. Finding D: Platform lifecycle operations honor derived effective status');
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 4. Finding E — Entitlement preview respects derived.status === 'trial'
    // ─────────────────────────────────────────────────────────────────────────
    {
      // Active trial with Gold preview -> gets Gold
      const activeTrial = await createCompanyWithUser(db, {
        slug: 'p7a-e-active',
        name: 'Active Trial Preview',
        username: 'p7a_e_act',
        planId: silver.id,
        status: 'trial',
        trialEndsAt: future5d,
        trialPreviewPlanId: gold.id,
      });
      // Unsynced expired trial in grace -> must drop Gold preview and revert to Silver
      const graceTrial = await createCompanyWithUser(db, {
        slug: 'p7a-e-grace',
        name: 'Grace Trial Preview',
        username: 'p7a_e_grace',
        planId: silver.id,
        status: 'trial',
        trialEndsAt: past2d,
        graceEndsAt: future5d,
        trialPreviewPlanId: gold.id,
      });
      // Unsynced expired trial in read_only -> must drop Gold preview and revert to Silver
      const roTrial = await createCompanyWithUser(db, {
        slug: 'p7a-e-ro',
        name: 'ReadOnly Trial Preview',
        username: 'p7a_e_ro',
        planId: silver.id,
        status: 'trial',
        trialEndsAt: past10d,
        graceEndsAt: past2d,
        trialPreviewPlanId: gold.id,
      });

      await db.withSystemDb(async tx => {
        const entActive = await resolveCompanyEntitlements(tx, activeTrial.companyId, now);
        assert.equal(entActive.status, 'trial');
        assert.equal(entActive.planSlug, 'gold');

        const entGrace = await resolveCompanyEntitlements(tx, graceTrial.companyId, now);
        assert.equal(entGrace.status, 'grace');
        assert.equal(entGrace.planSlug, 'silver', 'Expired trial in grace must not retain Gold preview plan');

        const entRo = await resolveCompanyEntitlements(tx, roTrial.companyId, now);
        assert.equal(entRo.status, 'read_only');
        assert.equal(entRo.planSlug, 'silver', 'Expired trial in read_only must not retain Gold preview plan');

        // Confirm Gold-only feature is dropped when preview ends
        const goldOnly = Object.keys(gold.features).find(
          k => gold.features[k] === true && silver.features[k] !== true
        );
        if (goldOnly) {
          assert.equal(entActive.features.has(goldOnly), true);
          assert.equal(entGrace.features.has(goldOnly), false);
          assert.equal(entRo.features.has(goldOnly), false);
        }
      });

      console.log('  PASS  4. Finding E: Expired unsynced trials drop preview plan entitlements');
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 5. Finding G — Billing admin grant -> revoke -> re-grant audit attribution
    // ─────────────────────────────────────────────────────────────────────────
    {
      const co = await createCompanyWithUser(db, {
        slug: 'p7a-finding-g',
        name: 'Finding G Press',
        username: 'p7a_g_owner_a',
        planId: silver.id,
        status: 'active',
        currentPeriodEnd: future20d,
      });

      const { ownerBId, revokerId, targetId } = await db.withSystemDb(async tx => {
        const insertUser = async (uname: string) => {
          const r = await tx.query<{ id: number }>(
            `INSERT INTO users (username, email, display_name, password_hash, is_active)
             VALUES ($1, $2, $1, 'unused', TRUE) RETURNING id`,
            [uname, `${uname}@example.test`]
          );
          const uid = Number(r.rows[0].id);
          await tx.query(
            `INSERT INTO company_memberships (company_id, user_id, role, is_active)
             VALUES ($1, $2, 'Administrator', TRUE)`,
            [co.companyId, uid]
          );
          return uid;
        };
        const [b, rv, tgt] = await Promise.all([
          insertUser('p7a_g_owner_b'),
          insertUser('p7a_g_revoker'),
          insertUser('p7a_g_target'),
        ]);
        return { ownerBId: b, revokerId: rv, targetId: tgt };
      });

      await db.withSystemDb(async tx => {
        // 1. Initial grant by Owner A
        const g1 = await setBillingAdmin(tx, {
          companyId: co.companyId,
          targetUserId: targetId,
          active: true,
          actor: { userId: co.userId, username: 'p7a_g_owner_a', scope: 'owner' },
        });
        assert.equal(Number(g1.granted_by), co.userId);
        assert.equal(g1.is_active, true);

        // 2. Revoke by Revoker (granted_by stays Owner A, revoked_by = Revoker)
        const r1 = await setBillingAdmin(tx, {
          companyId: co.companyId,
          targetUserId: targetId,
          active: false,
          actor: { userId: revokerId, username: 'p7a_g_revoker', scope: 'platform_admin' },
        });
        assert.equal(Number(r1.granted_by), co.userId);
        assert.equal(Number(r1.revoked_by), revokerId);
        assert.equal(r1.is_active, false);

        // 3. Re-grant by Owner B (granted_by MUST update to Owner B, revoked fields cleared)
        const g2 = await setBillingAdmin(tx, {
          companyId: co.companyId,
          targetUserId: targetId,
          active: true,
          actor: { userId: ownerBId, username: 'p7a_g_owner_b', scope: 'platform_admin' },
        });
        assert.equal(Number(g2.granted_by), ownerBId, 're-grant must update granted_by to new actor');
        assert.equal(g2.revoked_by, null);
        assert.equal(g2.revoked_at, null);
        assert.equal(g2.is_active, true);

        const audits = await tx.query<any>(
          `SELECT actor_user_id, actor_username, event_type, previous_state, new_state
             FROM subscription_audit_events
            WHERE company_id = $1 AND entity_type = 'company_billing_admins'
            ORDER BY id ASC`,
          [co.companyId]
        );
        assert.equal(audits.rows.length, 3);
        assert.equal(audits.rows[0].event_type, 'BILLING_ADMIN_GRANTED');
        assert.equal(Number(audits.rows[0].actor_user_id), co.userId);
        assert.equal(audits.rows[0].new_state.isRegrant, false);
        assert.equal(audits.rows[0].new_state.grantedBy, co.userId);

        assert.equal(audits.rows[1].event_type, 'BILLING_ADMIN_REVOKED');
        assert.equal(Number(audits.rows[1].actor_user_id), revokerId);
        assert.equal(audits.rows[1].previous_state.grantedBy, co.userId);
        assert.equal(audits.rows[1].new_state.revokedBy, revokerId);

        assert.equal(audits.rows[2].event_type, 'BILLING_ADMIN_GRANTED');
        assert.equal(Number(audits.rows[2].actor_user_id), ownerBId);
        assert.equal(audits.rows[2].previous_state.isActive, false);
        assert.equal(audits.rows[2].previous_state.grantedBy, co.userId);
        assert.equal(audits.rows[2].previous_state.revokedBy, revokerId);
        assert.equal(audits.rows[2].new_state.grantedBy, ownerBId);
        assert.equal(audits.rows[2].new_state.isRegrant, true);
      });

      console.log('  PASS  5. Finding G: Billing admin grant/revoke/re-grant audit attribution');
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 6. Finding I — PAYMENT_EVIDENCE_INTEGRITY_FAILED audit event (platform + tenant)
    // ─────────────────────────────────────────────────────────────────────────
    {
      const evCo = await db.withSystemDb(async tx => {
        const comp = await tx.query<{ id: number }>(
          `INSERT INTO companies (slug, name, legal_name, account_classification)
           VALUES ('p7a-finding-i', 'Finding I Press', 'Finding I Press Ltd', 'production') RETURNING id`
        );
        const companyId = Number(comp.rows[0].id);
        const uRes = await tx.query<{ id: number }>(
          `INSERT INTO users (username, email, display_name, password_hash, is_active)
           VALUES ('p7a_i_owner', 'p7a_i_owner@example.test', 'I Owner', 'unused', TRUE) RETURNING id`
        );
        const userId = Number(uRes.rows[0].id);
        await tx.query(
          `INSERT INTO company_memberships (company_id, user_id, role, is_active) VALUES ($1, $2, 'Administrator', TRUE)`,
          [companyId, userId]
        );
        const subIns = await tx.query<{ id: number }>(
          `INSERT INTO subscriptions (company_id, plan_id, owner_user_id, status, billing_cycle, trial_ends_at)
           VALUES ($1, $2, $3, 'trial', 'monthly', $4) RETURNING id`,
          [companyId, silver.id, userId, future20d]
        );
        const inv = await createSubscriptionInvoice(tx, {
          companyId,
          subscriptionId: Number(subIns.rows[0].id),
          planId: silver.id,
          billingCycle: 'monthly',
          invoiceType: 'new',
          subtotal: silver.monthlyPrice,
        });
        // Write real file into local attachment vault
        const content = Buffer.from('phase-7a-payment-evidence-bytes');
        const sha = crypto.createHash('sha256').update(content).digest('hex');
        const storageKey = 'p7a-evidence-test.pdf';
        const stored = await storeCompanyFile({
          config: db.config,
          companyId,
          storageKey,
          buffer: content,
          contentType: 'application/pdf',
          upsert: true,
        });

        const fileRes = await tx.query<{ id: number }>(
          `INSERT INTO stored_files (company_id, storage_key, storage_kind, original_name, content_type, size_bytes, sha256_hex, created_by)
           VALUES ($1, $2, $3, 'secret-bank-slip-pii.pdf', 'application/pdf', $4, $5, $6)
           RETURNING id`,
          [companyId, storageKey, stored.storageKind, content.length, sha, userId]
        );
        const fileId = Number(fileRes.rows[0].id);
        const sub = await submitManualPayment(tx, {
          companyId,
          invoiceId: inv.id,
          paymentMethod: 'bank_transfer',
          paymentReference: 'P7A-EVID-001',
          amountPaid: inv.total_amount,
          paidOn: '2026-12-29',
          evidenceStoredFileId: fileId,
          actor: { userId, username: 'p7a_i_owner', scope: 'owner' },
        });
        return { companyId, userId, fileId, storageKey, storageKind: stored.storageKind, sha, submissionId: Number(sub.id) };
      });

      // Also grant platform admin access to test tenant route via superuser admin switched? Simpler: register real user for tenant route test!
      const tenantClient = createCookieClient(srv.baseUrl);
      const regRes = await tenantClient.request('POST', '/api/auth/register', {
        body: {
          username: 'p7a_i_tenant',
          password: 'StrongPassword!123',
          email: 'p7a_i_tenant@example.test',
          displayName: 'Tenant I',
          companyName: 'Tenant I Press',
        },
      });
      assert.equal(regRes.status, 201, regRes.text);
      const loginRes = await tenantClient.request('POST', '/api/auth/login', {
        body: { identifier: 'p7a_i_tenant', password: 'StrongPassword!123' },
      });
      assert.equal(loginRes.status, 200, loginRes.text);
      const csrfRes = await tenantClient.request('GET', '/api/auth/csrf-token');
      const tenant = wrapClient(tenantClient, csrfRes.json.csrfToken);

      const tenantSub = await db.withSystemDb(async tx => {
        const cm = await tx.query<{ company_id: number; user_id: number }>(
          `SELECT cm.company_id, cm.user_id FROM company_memberships cm JOIN users u ON u.id = cm.user_id
            WHERE u.username = 'p7a_i_tenant' LIMIT 1`
        );
        const companyId = Number(cm.rows[0].company_id);
        const userId = Number(cm.rows[0].user_id);
        const subRow = await tx.query<{ id: number }>(
          `SELECT id FROM subscriptions WHERE company_id = $1 LIMIT 1`,
          [companyId]
        );
        const inv = await createSubscriptionInvoice(tx, {
          companyId,
          subscriptionId: Number(subRow.rows[0].id),
          planId: silver.id,
          billingCycle: 'monthly',
          invoiceType: 'new',
          subtotal: silver.monthlyPrice,
        });
        const bytes = Buffer.from('tenant-evidence-bytes-7a');
        const sha = crypto.createHash('sha256').update(bytes).digest('hex');
        const storageKey = 'p7a-tenant-slip.pdf';
        const stored = await storeCompanyFile({
          config: db.config,
          companyId,
          storageKey,
          buffer: bytes,
          contentType: 'application/pdf',
          upsert: true,
        });
        const fileRes = await tx.query<{ id: number }>(
          `INSERT INTO stored_files (company_id, storage_key, storage_kind, original_name, content_type, size_bytes, sha256_hex, created_by)
           VALUES ($1, $2, $3, 'tenant-private-name.pdf', 'application/pdf', $4, $5, $6)
           RETURNING id`,
          [companyId, storageKey, stored.storageKind, bytes.length, sha, userId]
        );
        const fileId = Number(fileRes.rows[0].id);
        const sub = await submitManualPayment(tx, {
          companyId,
          invoiceId: inv.id,
          paymentMethod: 'bank_transfer',
          paymentReference: 'P7A-T-EVID-001',
          amountPaid: inv.total_amount,
          paidOn: '2026-12-29',
          evidenceStoredFileId: fileId,
          actor: { userId, username: 'p7a_i_tenant', scope: 'owner' },
        });
        // Tamper expected sha256
        await tx.query(`UPDATE stored_files SET sha256_hex = $2 WHERE id = $1`, [fileId, 'a'.repeat(64)]);
        return { companyId, fileId, submissionId: Number(sub.id) };
      });

      // A. Tenant checksum mismatch
      const tRes = await tenant.get(`/api/subscriptions/payments/${tenantSub.submissionId}/evidence`);
      assert.equal(tRes.status, 409, tRes.text);
      assert.equal(tRes.data.code, 'EVIDENCE_INTEGRITY_FAILURE');

      // B. Platform checksum mismatch
      await db.withSystemDb(tx =>
        tx.query(`UPDATE stored_files SET sha256_hex = $2 WHERE id = $1`, [evCo.fileId, 'b'.repeat(64)])
      );
      const pTamper = await admin.get(`/api/platform/payments/${evCo.submissionId}/evidence`);
      assert.equal(pTamper.status, 409, pTamper.text);
      assert.equal(pTamper.data.code, 'EVIDENCE_INTEGRITY_FAILURE');

      // C. Platform missing file
      const delRes = await deleteCompanyFile({
        config: db.config,
        attachmentsDir: db.config.attachmentsDir,
        companyId: evCo.companyId,
        storageKey: evCo.storageKey,
        storageKind: evCo.storageKind,
      });
      assert.equal(delRes.deleted, true);
      const pMissing = await admin.get(`/api/platform/payments/${evCo.submissionId}/evidence`);
      assert.equal(pMissing.status, 409, pMissing.text);
      assert.equal(pMissing.data.code, 'EVIDENCE_INTEGRITY_FAILURE');

      await db.withSystemDb(async tx => {
        const tenantAudit = await tx.query<any>(
          `SELECT actor_scope, event_type, entity_id, new_state
             FROM subscription_audit_events
            WHERE company_id = $1 AND event_type = 'PAYMENT_EVIDENCE_INTEGRITY_FAILED'`,
          [tenantSub.companyId]
        );
        assert.equal(tenantAudit.rows.length, 1);
        assert.equal(tenantAudit.rows[0].actor_scope, 'owner');
        assert.equal(tenantAudit.rows[0].new_state.failureCategory, 'checksum_mismatch');
        assert.equal(tenantAudit.rows[0].new_state.operation, 'tenant_evidence_download');
        assert.equal(tenantAudit.rows[0].new_state.expectedSha256Prefix, 'a'.repeat(12));
        const tenantJson = JSON.stringify(tenantAudit.rows[0].new_state);
        assert.ok(!tenantJson.includes('tenant-private-name.pdf'), 'must not leak filename');
        assert.ok(!tenantJson.includes('p7a-tenant-slip.pdf'), 'must not leak storage path');

        const platAudits = await tx.query<any>(
          `SELECT actor_scope, event_type, new_state
             FROM subscription_audit_events
            WHERE company_id = $1 AND event_type = 'PAYMENT_EVIDENCE_INTEGRITY_FAILED'
            ORDER BY id ASC`,
          [evCo.companyId]
        );
        assert.equal(platAudits.rows.length, 2);
        assert.equal(platAudits.rows[0].actor_scope, 'platform_admin');
        assert.equal(platAudits.rows[0].new_state.failureCategory, 'checksum_mismatch');
        assert.equal(platAudits.rows[0].new_state.operation, 'platform_evidence_download');
        assert.equal(platAudits.rows[1].new_state.failureCategory, 'missing_file');
        assert.equal(platAudits.rows[1].new_state.actualSha256Prefix, null);
        const platJson = JSON.stringify(platAudits.rows.map(r => r.new_state));
        assert.ok(!platJson.includes('secret-bank-slip-pii.pdf'), 'must not leak filename');
        assert.ok(!platJson.includes('p7a-evidence-test.pdf'), 'must not leak storage path');

        const viewCount = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events
            WHERE company_id = $1 AND event_type = 'PAYMENT_EVIDENCE_VIEWED'`,
          [evCo.companyId]
        );
        assert.equal(viewCount.rows[0].cnt, '0');
      });

      console.log('  PASS  6. Finding I: PAYMENT_EVIDENCE_INTEGRITY_FAILED emitted safely on tamper & missing file');
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 7. Finding F + K — Effective status filtering, sorting, counting & SQL/JS parity
    // ─────────────────────────────────────────────────────────────────────────
    {
      const kOverrideActive = await createCompanyWithUser(db, {
        slug: 'p7a-k-ovr-active',
        name: 'Override Active Co',
        username: 'p7a_k_oa',
        planId: silver.id,
        status: 'active',
        currentPeriodEnd: future20d,
        adminOverrideActive: true,
        adminOverrideExpiresAt: future5d,
      });
      const kOverrideExpired = await createCompanyWithUser(db, {
        slug: 'p7a-k-ovr-expired',
        name: 'Override Expired Co',
        username: 'p7a_k_oe',
        planId: silver.id,
        status: 'active',
        currentPeriodEnd: future20d,
        adminOverrideActive: true,
        adminOverrideExpiresAt: past2d,
      });
      const kExpiredTrial = await createCompanyWithUser(db, {
        slug: 'p7a-k-exp-trial',
        name: 'K Expired Trial Co',
        username: 'p7a_k_et',
        planId: gold.id,
        status: 'trial',
        trialEndsAt: past10d,
        graceEndsAt: past2d,
      });
      const kCancelledActive = await createCompanyWithUser(db, {
        slug: 'p7a-k-canc-act',
        name: 'K Cancelled Active Co',
        username: 'p7a_k_ca',
        planId: gold.id,
        status: 'active',
        currentPeriodEnd: past2d,
        cancelAtPeriodEnd: true,
      });

      await db.withSystemDb(async tx => {
        const overview = await getPlatformSubscriptionOverview(tx, {}, now);
        assert.equal(overview.totals.overrideActiveCount, 1, 'only unexpired override should count as active');
        assert.equal(overview.totals.overrideExpiredCount, 1, 'expired override should count separately');

        const sumPlanActive = overview.planDistribution.reduce((a, p) => a + p.activeCount, 0);
        const sumPlanTrial = overview.planDistribution.reduce((a, p) => a + p.trialCount, 0);
        assert.equal(sumPlanActive, overview.totals.activeSubscriptions, 'planDistribution activeCount matches totals');
        assert.equal(sumPlanTrial, overview.totals.trialSubscriptions, 'planDistribution trialCount matches totals');

        const goldCount = await countActiveSubscribersForPlan(tx, gold.id, now);
        const byPlan = await countActiveSubscribersByPlan(tx, now);
        assert.equal(goldCount, byPlan.get(gold.id) ?? 0);

        // Verify SQL mirror parity across all seeded subscription rows
        const sqlExpr = deriveEffectiveStatusSql('s', '$1');
        const parityRes = await tx.query<any>(
          `SELECT s.id, s.status, s.trial_ends_at, s.current_period_end, s.grace_ends_at, s.cancel_at_period_end,
                  ${sqlExpr} AS sql_effective_status
             FROM subscriptions s`,
          [now.toISOString()]
        );
        assert.ok(parityRes.rows.length > 0);
        for (const r of parityRes.rows) {
          const jsDerived = deriveEffectiveSubscriptionStatus(
            {
              status: r.status,
              trialEndsAt: r.trial_ends_at ? new Date(r.trial_ends_at).toISOString() : null,
              currentPeriodEnd: r.current_period_end ? new Date(r.current_period_end).toISOString() : null,
              graceEndsAt: r.grace_ends_at ? new Date(r.grace_ends_at).toISOString() : null,
              cancelAtPeriodEnd: Boolean(r.cancel_at_period_end),
            },
            now
          );
          assert.equal(
            r.sql_effective_status,
            jsDerived.status,
            `SQL/JS mismatch for sub #${r.id} (stored=${r.status})`
          );
        }
      });

      // Route-level checks using real wall-clock `now`
      const roList = await admin.get('/api/platform/companies?status=read_only&limit=100');
      assert.equal(roList.status, 200, roList.text);
      const foundRo = roList.data.companies.find((x: any) => x.id === kExpiredTrial.companyId);
      assert.ok(foundRo, 'unsynced expired trial must appear under ?status=read_only');
      assert.equal(foundRo.subscription_status, 'trial');
      assert.equal(foundRo.effective_status, 'read_only');

      const cancList = await admin.get('/api/platform/companies?status=cancelled&limit=100');
      assert.equal(cancList.status, 200, cancList.text);
      const foundCanc = cancList.data.companies.find((x: any) => x.id === kCancelledActive.companyId);
      assert.ok(foundCanc, 'unsynced cancel_at_period_end active must appear under ?status=cancelled');
      assert.equal(foundCanc.effective_status, 'cancelled');

      const trialList = await admin.get('/api/platform/companies?status=trial&limit=100');
      assert.equal(trialList.status, 200, trialList.text);
      assert.ok(
        !trialList.data.companies.some((x: any) => x.id === kExpiredTrial.companyId),
        'expired trial must NOT appear under ?status=trial'
      );

      const ovrList = await admin.get('/api/platform/companies?sortBy=status&sortDir=asc&limit=100');
      assert.equal(ovrList.status, 200, ovrList.text);
      const oaRow = ovrList.data.companies.find((x: any) => x.id === kOverrideActive.companyId);
      const oeRow = ovrList.data.companies.find((x: any) => x.id === kOverrideExpired.companyId);
      assert.equal(oaRow.admin_override_is_effective, true);
      assert.equal(oeRow.admin_override_is_effective, false);

      // GET /api/platform/plans activeSubscriberCount matches helper
      const plansApi = await admin.get('/api/platform/plans');
      assert.equal(plansApi.status, 200, plansApi.text);
      const apiGold = plansApi.data.plans.find((p: any) => p.slug === 'gold');
      const helperGold = await db.withSystemDb(tx => countActiveSubscribersForPlan(tx, gold.id));
      assert.equal(apiGold.activeSubscriberCount, helperGold);

      console.log('  PASS  7. Finding F & K: Overview override counts, SQL/JS parity, company filters/sort, plan counts');
    }

    console.log('PASS Phase 7A Subscription Engineering Hardening Suite');
  } finally {
    await srv.close();
  }
}

main()
  .then(() => process.exit(0))
  .catch(err => {
    console.error(err);
    process.exit(1);
  });
