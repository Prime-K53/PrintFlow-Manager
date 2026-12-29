/**
 * Phase 7A: platform actions, filters and preview access must follow the derived
 * subscription status, even before the scheduler has synced the stored one.
 */
import assert from 'node:assert/strict';
import { startTestServer } from '../helpers/testServer.ts';
import {
  deriveEffectiveSubscriptionStatus,
  deriveEffectiveStatusSql,
  getPlanBySlug,
  platformActivateSubscription,
  platformCancelSubscription,
  platformReactivateSubscription,
  platformSuspendSubscription,
  setBillingAdmin,
} from '../../src/server/services/subscriptionService.ts';
import { resolveCompanyEntitlements } from '../../src/server/services/entitlements.ts';

const DAY = 86_400_000;
const at = (days: number | null) => (days === null ? null : new Date(Date.now() + days * DAY).toISOString());

async function main() {
  const srv = await startTestServer();
  const db = srv.db;
  try {
    const ids = await db.withSystemDb(async tx => {
      const admin = Number((await tx.query<any>(`SELECT id FROM users WHERE username = 'admin'`)).rows[0].id);
      const company = Number(
        (await tx.query<any>(`INSERT INTO companies (slug, name, legal_name) VALUES ('p7a', 'P7A Press', 'P7A Press Ltd') RETURNING id`)).rows[0].id
      );
      const gold = (await getPlanBySlug(tx, 'gold'))!;
      await tx.query(
        `INSERT INTO subscriptions (company_id, plan_id, owner_user_id, status, billing_cycle)
         VALUES ($1, $2, $3, 'active', 'monthly')`,
        [company, gold.id, admin]
      );
      return { admin, company };
    });
    const actor = { userId: ids.admin, username: 'admin' };

    type Row = { status: string; trial: number | null; end: number | null; grace?: number | null; cancel?: boolean };
    const set = (r: Row) =>
      db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscriptions SET status = $2, trial_ends_at = $3, current_period_end = $4,
             grace_ends_at = $5, cancel_at_period_end = $6 WHERE company_id = $1`,
          [ids.company, r.status, at(r.trial), at(r.end), at(r.grace ?? null), r.cancel ?? false]
        )
      );

    // 1. The SQL expression used by filters and counts matches the TypeScript derivation.
    let checked = 0;
    for (const status of ['trial', 'active', 'grace', 'read_only', 'suspended', 'cancelled', 'pending_payment']) {
      for (const offset of [null, 3, -3, -30]) {
        for (const grace of [null, 2, -2]) {
          for (const cancel of [false, true]) {
            const row: Row = { status, trial: offset, end: offset, grace, cancel };
            await set(row);
            const sql = await db.withSystemDb(tx =>
              tx.query<any>(`SELECT ${deriveEffectiveStatusSql('s', 'NOW()')} AS st FROM subscriptions s WHERE company_id = $1`, [ids.company])
            );
            const expected = deriveEffectiveSubscriptionStatus({
              status: status as any,
              trialEndsAt: at(offset),
              currentPeriodEnd: at(offset),
              graceEndsAt: at(grace),
              cancelAtPeriodEnd: cancel,
            }).status;
            assert.equal(sql.rows[0].st, expected, JSON.stringify(row));
            checked += 1;
          }
        }
      }
    }
    console.log(`  PASS  1. SQL/TypeScript status parity (${checked} cases)`);

    // 2. A period that ended with cancel-at-period-end is already cancelled.
    const lapsed: Row = { status: 'active', trial: null, end: -30, cancel: true };
    await set(lapsed);
    await assert.rejects(
      db.withSystemDb(tx => platformCancelSubscription(tx, { companyId: ids.company, reason: 'test', actor })),
      { code: 'ALREADY_CANCELLED' }
    );
    await assert.rejects(
      db.withSystemDb(tx => platformSuspendSubscription(tx, { companyId: ids.company, reason: 'test', actor })),
      { code: 'SUBSCRIPTION_CANCELLED' }
    );
    console.log('  PASS  2. Unsynced cancelled row cannot be re-cancelled or suspended');

    // 3. An expired but still "active" row is read-only: reactivate and activate accept it.
    for (const action of [platformReactivateSubscription, platformActivateSubscription]) {
      await set({ status: 'active', trial: null, end: -30 });
      const out = await db.withSystemDb(tx =>
        action(tx, { companyId: ids.company, planSlug: 'gold', billingCycle: 'monthly', allowQuoteOnly: true, reason: 'test', actor })
      );
      assert.equal(out.status, 'active');
    }
    console.log('  PASS  3. Unsynced expired row can be reactivated or activated');

    // 4. Trial preview stops when the trial ends.
    const silver = (await db.withSystemDb(tx => getPlanBySlug(tx, 'silver')))!;
    await db.withSystemDb(tx =>
      tx.query(`UPDATE subscriptions SET trial_preview_plan_id = $2 WHERE company_id = $1`, [ids.company, silver.id])
    );
    const slugFor = async (r: Row) => {
      await set(r);
      return (await db.withSystemDb(tx => resolveCompanyEntitlements(tx, ids.company))).planSlug;
    };
    assert.equal(await slugFor({ status: 'trial', trial: 3, end: null }), 'silver');
    assert.equal(await slugFor({ status: 'trial', trial: -3, end: null }), 'gold');
    console.log('  PASS  4. Preview applies during the trial only');

    // 5. Re-granting a revoked billing admin records who granted it this time.
    const granter = await db.withSystemDb(async tx => {
      const u = async (name: string) =>
        Number(
          (await tx.query<any>(
            `INSERT INTO users (username, email, display_name, password_hash)
             VALUES ($1, $2, $1, 'x') RETURNING id`,
            [name, `${name}@example.test`]
          )).rows[0].id
        );
      const target = await u('p7a_target');
      const second = await u('p7a_second');
      await tx.query(`INSERT INTO company_memberships (company_id, user_id, role) VALUES ($1, $2, 'Accountant')`, [ids.company, target]);
      const call = (userId: number, active: boolean) =>
        setBillingAdmin(tx, {
          companyId: ids.company,
          targetUserId: target,
          active,
          actor: { userId, username: 'x', scope: 'platform_admin' },
        } as any);
      await call(ids.admin, true);
      await call(ids.admin, false);
      const row: any = await call(second, true);
      return { got: Number(row.granted_by), want: second };
    });
    assert.equal(granter.got, granter.want);
    console.log('  PASS  5. Re-grant updates granted_by');

    console.log('\nALL PHASE 7A TESTS PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('Phase 7A test FAILED:', err);
  process.exit(1);
});
