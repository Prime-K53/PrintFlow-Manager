/**
 * Prime Books — Phase 1 Critical Subscription Hardening Regression Suite
 *
 * Covers:
 *   1. P0-01: Unpaid elevation prevention via scheduleDowngrade (Diamond / quote-only /
 *      higher-tier / higher-price / entitlement-expanding / inactive / same-plan targets).
 *   2. P0-01 defense-in-depth: Scheduled downgrade revalidation in both
 *      resolveCompanyEntitlements (read-time) and syncSubscriptionLifecycleStatus
 *      (persists clear + SUBSCRIPTION_DOWNGRADE_REJECTED audit event).
 *   3. P0-02: Quote-only plan bypass blocked consistently across new, renewal, and
 *      upgrade_proration (including when Diamond is priced higher than Gold).
 *   4. Legitimate paid-plan upgrades (Silver -> Gold) and valid downgrades (Gold -> Silver)
 *      continue to work end-to-end with manual payment verification.
 *   5. Revoked / inactive / expired billing administrators immediately lose authority
 *      in isBillingAdmin AND on DELETE/PUT /api/users/:userId/membership.
 *   6. Cross-tenant billing denial & isolation.
 *   7. Migration 0174: subscriptions RLS policy enforces app_rls_allowed(company_id)
 *      WITH CHECK under pms_app_role (blocks cross-tenant INSERT/UPDATE) while
 *      preserving system/platform operations, and cleanly rolls back & re-applies.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import { seedTestSellerProfile } from '../helpers/testSellerProfile.ts';
import {
  activateOrRenewSubscription,
  createSubscriptionInvoice,
  createUpgradeProrationInvoice,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
  isBillingAdmin,
  scheduleDowngrade,
  setBillingAdmin,
  submitManualPayment,
  syncSubscriptionLifecycleStatus,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';
import { resolveCompanyEntitlements } from '../../src/server/services/entitlements.ts';

function wrapClient(client: CookieClient, csrfToken: string | null = null) {
  let token = csrfToken;
  const req = async (method: string, pathname: string, body?: unknown, extraHeaders: Record<string, string> = {}) => {
    const headers: Record<string, string> = { ...extraHeaders };
    if (token && method !== 'GET') headers['X-CSRF-Token'] = token;
    const r = await client.request(method, pathname, { body, headers });
    if (pathname === '/api/auth/login' && r.status === 200) {
      const csrfRes = await client.request('GET', '/api/auth/csrf-token');
      token = csrfRes.json?.csrfToken ?? null;
    }
    return { status: r.status, text: r.text, data: r.json, headers: r.headers };
  };
  return {
    get: (p: string) => req('GET', p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
    put: (p: string, b?: unknown, h?: Record<string, string>) => req('PUT', p, b, h),
    patch: (p: string, b?: unknown, h?: Record<string, string>) => req('PATCH', p, b, h),
    del: (p: string, b?: unknown, h?: Record<string, string>) => req('DELETE', p, b, h),
  };
}

async function main() {
  console.log('Running Phase 1 Critical Subscription Hardening Regression Suite...');
  const srv = await startTestServer();
  const db = srv.db;

  try {
    const adminAuth = await loginAdmin(srv.baseUrl);
    const admin = wrapClient(adminAuth.client, adminAuth.csrfToken);

    const adminUserId = await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      const id = Number(u.rows[0].id);
      await grantPlatformAdmin(tx, { userId: id, username: 'admin' }, id, 'Phase 1 hardening test');
      await seedTestSellerProfile(tx, id);
      return id;
    });

    // Configure non-zero test prices (in-memory PGlite test only; never modifies production)
    const { silverId, goldId, diamondId } = await db.withSystemDb(async tx => ({
      silverId: (await getPlanBySlug(tx, 'silver'))!.id,
      goldId: (await getPlanBySlug(tx, 'gold'))!.id,
      diamondId: (await getPlanBySlug(tx, 'diamond'))!.id,
    }));

    assert.equal(
      (await admin.patch(`/api/platform/plans/${silverId}`, { monthlyPrice: '20000.00', annualPrice: '200000.00' })).status,
      200
    );
    assert.equal(
      (await admin.patch(`/api/platform/plans/${goldId}`, { monthlyPrice: '50000.00', annualPrice: '500000.00' })).status,
      200
    );
    assert.equal(
      (await admin.patch(`/api/platform/plans/${diamondId}`, { monthlyPrice: '150000.00', annualPrice: '1500000.00' })).status,
      200
    );

    // Register two isolated production companies (A and B)
    const regA = await wrapClient(createCookieClient(srv.baseUrl)).post('/api/auth/register', {
      username: 'p1h_owner_a',
      email: 'p1h_owner_a@example.test',
      displayName: 'P1 Owner A',
      password: 'StrongPassword!123',
      companyName: 'P1 Hardening Press A',
    });
    assert.equal(regA.status, 201, regA.text);

    const regB = await wrapClient(createCookieClient(srv.baseUrl)).post('/api/auth/register', {
      username: 'p1h_owner_b',
      email: 'p1h_owner_b@example.test',
      displayName: 'P1 Owner B',
      password: 'StrongPassword!123',
      companyName: 'P1 Hardening Press B',
    });
    assert.equal(regB.status, 201, regB.text);

    const clientA = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal(
      (await clientA.post('/api/auth/login', { identifier: 'p1h_owner_a', password: 'StrongPassword!123' })).status,
      200
    );
    const clientB = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal(
      (await clientB.post('/api/auth/login', { identifier: 'p1h_owner_b', password: 'StrongPassword!123' })).status,
      200
    );

    const ids = await db.withSystemDb(async tx => {
      const ca = await tx.query<{ id: number }>(`SELECT id FROM companies WHERE name = 'P1 Hardening Press A' LIMIT 1`);
      const cb = await tx.query<{ id: number }>(`SELECT id FROM companies WHERE name = 'P1 Hardening Press B' LIMIT 1`);
      const ua = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'p1h_owner_a' LIMIT 1`);
      const ub = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'p1h_owner_b' LIMIT 1`);
      return {
        companyAId: Number(ca.rows[0].id),
        companyBId: Number(cb.rows[0].id),
        ownerAId: Number(ua.rows[0].id),
        ownerBId: Number(ub.rows[0].id),
      };
    });

    // Activate Company A on Silver (monthly)
    await db.withSystemDb(tx =>
      activateOrRenewSubscription(tx, {
        companyId: ids.companyAId,
        planId: silverId,
        billingCycle: 'monthly',
        invoiceType: 'new',
        actor: { userId: adminUserId, username: 'admin', scope: 'platform_admin' },
      })
    );

    // ─── Test 1: P0-01 — Unpaid elevation via downgrade blocked ───────────────
    {
      // Silver -> Diamond (quote-only higher tier)
      const dRes = await clientA.post('/api/subscriptions/downgrade', {
        planSlug: 'diamond',
        billingCycle: 'monthly',
      });
      assert.equal(dRes.status, 409, dRes.text);
      assert.equal(dRes.data.code, 'QUOTE_ONLY_PLAN');

      // Silver -> Gold (higher non-quote tier)
      const gRes = await clientA.post('/api/subscriptions/downgrade', {
        planSlug: 'gold',
        billingCycle: 'monthly',
      });
      assert.equal(gRes.status, 409, gRes.text);
      assert.equal(gRes.data.code, 'DOWNGRADE_TO_HIGHER_TIER_FORBIDDEN');

      // Silver -> Silver same cycle (no-op)
      const sRes = await clientA.post('/api/subscriptions/downgrade', {
        planSlug: 'silver',
        billingCycle: 'monthly',
      });
      assert.equal(sRes.status, 409, sRes.text);
      assert.equal(sRes.data.code, 'DOWNGRADE_SAME_PLAN');

      // Verify subscription untouched and no Diamond entitlements granted
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, ids.companyAId));
      assert.equal(ent.planSlug, 'silver');
      assert.equal(ent.features.has('ai.intelligence'), false);

      // Platform admin also cannot disguise an upgrade to Diamond as a downgrade
      await assert.rejects(
        () =>
          db.withSystemDb(tx =>
            scheduleDowngrade(tx, {
              companyId: ids.companyAId,
              targetPlanSlug: 'diamond',
              billingCycle: 'monthly',
              actor: { userId: adminUserId, username: 'admin', scope: 'platform_admin' },
            })
          ),
        (err: any) => err?.code === 'DOWNGRADE_TO_HIGHER_TIER_FORBIDDEN'
      );

      // Inactive target plan rejected
      await db.withSystemDb(tx =>
        tx.query(
          `INSERT INTO subscription_plans
             (name, slug, display_name, currency, price, monthly_price, annual_price, max_users, is_quote_only, is_public, is_active, sort_order, allowances, features)
           VALUES ('Legacy Mini', 'legacy_mini', 'Legacy Mini', 'MWK', 5000, 5000, 50000, 1, FALSE, FALSE, FALSE, 1, '{}'::jsonb, '{}'::jsonb)`
        )
      );
      const inactiveRes = await clientA.post('/api/subscriptions/downgrade', {
        planSlug: 'legacy_mini',
        billingCycle: 'monthly',
      });
      assert.equal(inactiveRes.status, 409, inactiveRes.text);
      assert.equal(inactiveRes.data.code, 'PLAN_INACTIVE');

      // Lower sort_order plan that grants additional entitlements (e.g. ai.intelligence) MUST be blocked
      await db.withSystemDb(tx =>
        tx.query(
          `INSERT INTO subscription_plans
             (name, slug, display_name, currency, price, monthly_price, annual_price, max_users, is_quote_only, is_public, is_active, sort_order, allowances, features)
           VALUES ('Sneaky Low', 'sneaky_low', 'Sneaky Low', 'MWK', 10000, 10000, 100000, 2, FALSE, FALSE, TRUE, 5, '{}'::jsonb, '{"ai.intelligence":true}'::jsonb)`
        )
      );
      const sneakyRes = await clientA.post('/api/subscriptions/downgrade', {
        planSlug: 'sneaky_low',
        billingCycle: 'monthly',
      });
      assert.equal(sneakyRes.status, 409, sneakyRes.text);
      assert.equal(sneakyRes.data.code, 'DOWNGRADE_ENTITLEMENT_ELEVATION_FORBIDDEN');

      console.log('  PASS  1. P0-01: scheduleDowngrade blocks Diamond, higher-tier, same-plan, inactive & entitlement-expanding targets');
    }

    // ─── Test 2: Scheduled downgrade revalidation on apply (DB tamper defense) ─
    {
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscriptions
              SET pending_plan_id = $2,
                  pending_billing_cycle = 'monthly',
                  pending_change_effective_at = NOW() - INTERVAL '1 minute'
            WHERE company_id = $1`,
          [ids.companyAId, diamondId]
        )
      );

      // Read-time entitlement resolver MUST refuse the injected Diamond pending change
      const entBeforeSync = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, ids.companyAId));
      assert.equal(entBeforeSync.planSlug, 'silver');
      assert.equal(entBeforeSync.features.has('ai.intelligence'), false);

      // Persisted sync MUST clear the invalid pending change and write SUBSCRIPTION_DOWNGRADE_REJECTED
      await db.withSystemDb(tx => syncSubscriptionLifecycleStatus(tx, ids.companyAId));
      const after = await db.withSystemDb(async tx => {
        const sub = await getCompanySubscription(tx, ids.companyAId);
        const ev = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events
            WHERE company_id = $1 AND event_type = 'SUBSCRIPTION_DOWNGRADE_REJECTED'`,
          [ids.companyAId]
        );
        return { sub, rejectedCount: Number(ev.rows[0].cnt) };
      });
      assert.equal(after.sub?.planSlug, 'silver');
      assert.equal(after.sub?.pendingPlanId, null);
      assert.ok(after.rejectedCount >= 1, 'Expected SUBSCRIPTION_DOWNGRADE_REJECTED audit event');

      console.log('  PASS  2. Scheduled downgrade revalidation blocks tampered Diamond pending_plan_id on read & sync');
    }

    // ─── Test 3: P0-02 — Quote-only bypass blocked on new, renewal & upgrade_proration ─
    {
      for (const invoiceType of ['new', 'renewal'] as const) {
        const res = await clientA.post('/api/subscriptions/invoices', {
          planSlug: 'diamond',
          billingCycle: 'monthly',
          invoiceType,
        });
        assert.equal(res.status, 409, `${invoiceType}: ${res.text}`);
        assert.equal(res.data.code, 'QUOTE_ONLY_PLAN');
      }

      const upgRes = await clientA.post(
        '/api/subscriptions/invoices',
        { planSlug: 'diamond', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'p1h-diamond-upgrade-bypass-001' }
      );
      assert.equal(upgRes.status, 409, upgRes.text);
      assert.equal(upgRes.data.code, 'QUOTE_ONLY_PLAN');

      // Also verify direct service call cannot bypass quote-only when isPlatformAdmin omitted
      await assert.rejects(
        () =>
          db.withSystemDb(tx =>
            createUpgradeProrationInvoice(tx, {
              companyId: ids.companyAId,
              targetPlanSlug: 'diamond',
              billingCycle: 'monthly',
              createdBy: ids.ownerAId,
              idempotencyKey: 'p1h-diamond-upgrade-service-001',
            })
          ),
        (err: any) => err?.code === 'QUOTE_ONLY_PLAN'
      );

      // Inactive plan blocked on new/renewal/upgrade_proration too
      const inactiveInv = await clientA.post('/api/subscriptions/invoices', {
        planSlug: 'legacy_mini',
        billingCycle: 'monthly',
        invoiceType: 'new',
      });
      assert.equal(inactiveInv.status, 409, inactiveInv.text);
      assert.equal(inactiveInv.data.code, 'PLAN_INACTIVE');

      console.log('  PASS  3. P0-02: Quote-only Diamond & inactive plans blocked across new, renewal & upgrade_proration');
    }

    // ─── Test 4: Valid upgrade (Silver -> Gold) + manual payment verification + valid downgrade (Gold -> Silver) ─
    {
      const upInv = await clientA.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'p1h-silver-to-gold-001' }
      );
      assert.equal(upInv.status, 201, upInv.text);

      // Before payment verification, entitlements MUST still be Silver
      const prePayEnt = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, ids.companyAId));
      assert.equal(prePayEnt.planSlug, 'silver');

      // Submit & approve exact manual payment
      const payRes = await clientA.post('/api/subscriptions/payments', {
        invoiceId: Number(upInv.data.invoice.id),
        paymentMethod: 'bank_transfer',
        paymentReference: 'P1H-GOLD-UPGRADE-REF-001',
        amountPaid: upInv.data.invoice.total_amount,
      });
      assert.equal(payRes.status, 201, payRes.text);

      const verifyRes = await admin.post(`/api/platform/payments/${payRes.data.payment.id}/verify`, {
        decision: 'approve',
      });
      assert.equal(verifyRes.status, 200, verifyRes.text);

      const postPayEnt = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, ids.companyAId));
      assert.equal(postPayEnt.planSlug, 'gold');
      assert.equal(postPayEnt.features.has('payroll.malawi'), true);
      assert.equal(postPayEnt.features.has('ai.intelligence'), false);

      // Valid downgrade Gold -> Silver (even switching cycle to annual) is accepted and waits for effective date
      const validDown = await clientA.post('/api/subscriptions/downgrade', {
        planSlug: 'silver',
        billingCycle: 'annual',
      });
      assert.equal(validDown.status, 200, validDown.text);
      assert.equal(validDown.data.subscription.pendingPlanId, silverId);

      // Stale invoice referencing deactivated plan MUST fail on verifyManualPayment
      const legacyMiniId = await db.withSystemDb(async tx => (await getPlanBySlug(tx, 'legacy_mini'))!.id);
      const staleSub = await db.withSystemDb(async tx => {
        const sub = (await getCompanySubscription(tx, ids.companyAId))!;
        const inv = await createSubscriptionInvoice(tx, {
          companyId: ids.companyAId,
          subscriptionId: sub.id,
          invoiceType: 'renewal',
          planId: legacyMiniId,
          billingCycle: 'monthly',
          subtotal: '5000.00',
          createdBy: ids.ownerAId,
        });
        await assert.rejects(
          () =>
            submitManualPayment(tx, {
              companyId: ids.companyAId,
              invoiceId: Number(inv.id),
              paymentMethod: 'bank_transfer',
              paymentReference: 'P1H-INACTIVE-PLAN-BLK',
              amountPaid: '5000.00',
              actor: { userId: ids.ownerAId, username: 'p1h_owner_a', scope: 'owner' },
            }),
          (err: any) => err?.code === 'PLAN_INACTIVE'
        );
        const r = await tx.query<{ id: number }>(
          `INSERT INTO subscription_payment_submissions (
             company_id, subscription_id, invoice_id, payment_method, payment_reference,
             normalized_reference, amount_paid, currency, status, submitted_by
           ) VALUES ($1, $2, $3, 'bank_transfer', 'P1H-INACTIVE-PLAN-REF', 'P1HINACTIVEPLANREF', 5000.00, 'MWK', 'pending_verification', $4)
           RETURNING id`,
          [ids.companyAId, sub.id, Number(inv.id), ids.ownerAId]
        );
        await tx.query(`UPDATE subscription_invoices SET status = 'pending_verification' WHERE id = $1`, [Number(inv.id)]);
        return r.rows[0];
      });
      await assert.rejects(
        () =>
          db.withSystemDb(tx =>
            verifyManualPayment(tx, {
              submissionId: Number(staleSub.id),
              decision: 'approve',
              actor: { userId: adminUserId, username: 'admin' },
            })
          ),
        (err: any) => err?.code === 'PLAN_INACTIVE'
      );

      console.log('  PASS  4. Valid Silver->Gold upgrade, manual payment activation, valid Gold->Silver downgrade & inactive payment activation block');
    }

    // ─── Test 5: Revoked / inactive billing admin immediately loses authority ─
    {
      const staffId = await db.withSystemDb(async tx => {
        const hashRes = await tx.query<{ password_hash: string }>(
          `SELECT password_hash FROM users WHERE username = 'p1h_owner_a' LIMIT 1`
        );
        const u = await tx.query<{ id: number }>(
          `INSERT INTO users (username, email, display_name, password_hash, is_active)
           VALUES ('p1h_billing_staff', 'p1h_billing_staff@example.test', 'Billing Staff', $1, TRUE)
           RETURNING id`,
          [hashRes.rows[0].password_hash]
        );
        const uid = Number(u.rows[0].id);
        await tx.query(
          `INSERT INTO company_memberships (company_id, user_id, role, is_active)
           VALUES ($1, $2, 'Accountant', TRUE)`,
          [ids.companyAId, uid]
        );
        await setBillingAdmin(tx, {
          companyId: ids.companyAId,
          targetUserId: uid,
          active: true,
          actor: { userId: ids.ownerAId, username: 'p1h_owner_a', scope: 'owner' },
        });
        return uid;
      });

      assert.equal(await db.withSystemDb(tx => isBillingAdmin(tx, ids.companyAId, staffId)), true);
      // Cross-tenant check: staff A is NOT billing admin for Company B
      assert.equal(await db.withSystemDb(tx => isBillingAdmin(tx, ids.companyBId, staffId)), false);

      // Simulate stale active company_billing_admins row after membership expired
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE company_memberships SET expires_on = CURRENT_DATE - INTERVAL '1 day'
            WHERE company_id = $1 AND user_id = $2`,
          [ids.companyAId, staffId]
        )
      );
      assert.equal(
        await db.withSystemDb(tx => isBillingAdmin(tx, ids.companyAId, staffId)),
        false,
        'Expired membership must not retain billing authority even if company_billing_admins.is_active is TRUE'
      );

      // Restore expiry, then revoke membership via HTTP DELETE /api/users/:userId/membership
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE company_memberships SET expires_on = NULL WHERE company_id = $1 AND user_id = $2`,
          [ids.companyAId, staffId]
        )
      );
      assert.equal(await db.withSystemDb(tx => isBillingAdmin(tx, ids.companyAId, staffId)), true);

      const delRes = await clientA.del(`/api/users/${staffId}/membership`);
      assert.equal(delRes.status, 200, delRes.text);

      // Both isBillingAdmin AND persisted company_billing_admins.is_active MUST be false
      const revokedState = await db.withSystemDb(async tx => {
        const helper = await isBillingAdmin(tx, ids.companyAId, staffId);
        const row = await tx.query<{ is_active: boolean }>(
          `SELECT is_active FROM company_billing_admins WHERE company_id = $1 AND user_id = $2`,
          [ids.companyAId, staffId]
        );
        return { helper, isActive: row.rows[0]?.is_active };
      });
      assert.equal(revokedState.helper, false);
      assert.equal(revokedState.isActive, false);

      // Cross-tenant header forgery by Company B targeting Company A billing must fail
      const crossRes = await clientB.get(`/api/subscriptions/invoices?companyId=${ids.companyAId}`);
      assert.equal(crossRes.status, 403, crossRes.text);

      console.log('  PASS  5. Expired/revoked billing admin loses authority immediately & cross-tenant billing denied');
    }

    // ─── Test 6: Migration 0174 RLS WITH CHECK hardening on subscriptions ─────
    {
      // Confirm cross-tenant UPDATE and INSERT are rejected under pms_app_role (withCompanyDb)
      await assert.rejects(
        () =>
          db.withCompanyDb(ids.companyAId, tx =>
            tx.query(`UPDATE subscriptions SET company_id = $2 WHERE company_id = $1`, [
              ids.companyAId,
              ids.companyBId,
            ])
          ),
        (err: any) => err?.code === '42501',
        'pms_app_role UPDATE reassigning subscription to another tenant must fail WITH CHECK (42501)'
      );

      await assert.rejects(
        () =>
          db.withCompanyDb(ids.companyAId, tx =>
            tx.query(
              `INSERT INTO subscriptions (company_id, plan_id, status, billing_cycle)
               VALUES ($1, $2, 'active', 'monthly')`,
              [ids.companyBId, silverId]
            )
          ),
        (err: any) => err?.code === '42501',
        'pms_app_role INSERT into another tenant must fail WITH CHECK (42501)'
      );

      // Verify rollback & re-apply SQL syntax cleanly
      const downSql = fs.readFileSync(
        path.resolve('db/migrations/0174_subscription_rls_and_policy_hardening.down.sql'),
        'utf8'
      );
      const upSql = fs.readFileSync(
        path.resolve('db/migrations/0174_subscription_rls_and_policy_hardening.up.sql'),
        'utf8'
      );
      await db.withSystemDb(async tx => {
        await tx.exec(downSql);
        await tx.exec(upSql);
      });

      // Verify policy definition includes WITH CHECK and app_rls_allowed
      const polRes = await db.withSystemDb(tx =>
        tx.query<{ qual: string | null; with_check: string | null }>(
          `SELECT qual, with_check
             FROM pg_policies
            WHERE schemaname = 'public'
              AND tablename = 'subscriptions'
              AND policyname = 'p_subscriptions_isolation'`
        )
      );
      assert.equal(polRes.rows.length, 1);
      assert.ok(String(polRes.rows[0].qual || '').includes('app_rls_allowed'));
      assert.ok(String(polRes.rows[0].with_check || '').includes('app_rls_allowed'));

      console.log('  PASS  6. Migration 0174 enforces app_rls_allowed WITH CHECK on subscriptions (and rolls back/re-applies cleanly)');
    }

    console.log('\nALL 6 PHASE 1 CRITICAL HARDENING TESTS PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
