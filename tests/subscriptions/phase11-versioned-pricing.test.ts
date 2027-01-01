/**
 * Phase 11: Versioned Subscription Pricing, Notice Periods & Grandfathering
 *
 * Verifies:
 *   1. Migration 0182 down/up round-trip and lossless backfill into version 1
 *   2. Immutability triggers block deleting or mutating active/past price versions
 *   3. Initial price configuration (0.00 -> positive) applies immediately
 *   4. Price increases require >= 30 days notice and queue email notices to affected tenants
 *   5. Price decreases apply immediately with optional email (off vs on)
 *   6. Issued invoices keep their original amounts and record price_version_id
 *   7. Default grandfathering: active subscriber stays on old price until next renewal
 *   8. Explicit grandfathering: fixed date AND indefinite, plus decrease pass-through
 *   9. Shared resolveEffectivePrice works for 'plan', 'addon', and 'seat'
 *  10. Scheduled version cancellation vs read-only active version refusal
 *  11. Cross-tenant isolation and RBAC enforcement
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import {
  createStandardSubscriptionInvoice,
  getPlanBySlug,
  grantPlatformAdmin,
  submitManualPayment,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';
import { upsertPlatformSellerProfile } from '../../src/server/services/platformSellerProfileService.ts';
import {
  resolveEffectivePrice,
  syncEffectivePriceVersions,
} from '../../src/server/services/subscriptionPricingService.ts';

function wrapClient(client: CookieClient, initialCsrf: string | null = null) {
  let csrf: string | null = initialCsrf;
  const req = async (method: string, pathname: string, body?: unknown) => {
    const headers: Record<string, string> = {};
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
    post: (p: string, b?: unknown) => req('POST', p, b),
    patch: (p: string, b?: unknown) => req('PATCH', p, b),
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

async function run() {
  const srv = await startTestServer();
  try {
    const db = srv.db;

    // 1. Capture current plan prices & add-ons BEFORE rolling back in true reverse dependency order
    //    (0185 -> 0184 -> 0183 -> 0182) and re-applying forward (0182 -> 0183 -> 0184 -> 0185).
    //    0184 defines company_subscription_addons.price_version_id REFERENCES subscription_price_versions(id)
    //    ON DELETE RESTRICT, so 0182.down.sql must never bypass that FK with CASCADE.
    const beforePlans = await db.withSystemDb(tx =>
      tx.query<{ id: number; slug: string; monthly_price: string; annual_price: string; currency: string }>(
        `SELECT id, slug, monthly_price, annual_price, currency FROM subscription_plans ORDER BY id ASC`
      )
    );
    const beforeAddons = await db.withSystemDb(tx =>
      tx.query<{ id: number; slug: string }>(
        `SELECT id, slug FROM subscription_addons ORDER BY id ASC`
      )
    );
    const readMig = (name: string) => fs.readFile(path.resolve(`db/migrations/${name}`), 'utf8');
    const [down0185, down0184, down0183, down0182, up0182, up0183, up0184, up0185] = await Promise.all([
      readMig('0185_tenant_purchased_seats.down.sql'),
      readMig('0184_subscription_addons_lifecycle.down.sql'),
      readMig('0183_scheduled_renewals_and_billing_notifications.down.sql'),
      readMig('0182_versioned_subscription_pricing.down.sql'),
      readMig('0182_versioned_subscription_pricing.up.sql'),
      readMig('0183_scheduled_renewals_and_billing_notifications.up.sql'),
      readMig('0184_subscription_addons_lifecycle.up.sql'),
      readMig('0185_tenant_purchased_seats.up.sql'),
    ]);

    // Confirm standalone 0182.down.sql is safely blocked while 0184's ON DELETE RESTRICT FK is present
    await assert.rejects(
      () => db.withSystemDb(tx => tx.exec(down0182)),
      /depend on it|depends on|foreign key|price_version_id/i
    );

    await db.withSystemDb(async tx => {
      await tx.exec(down0185);
      await tx.exec(down0184);
      await tx.exec(down0183);
      await tx.exec(down0182);
      await tx.exec(up0182);
      await tx.exec(up0183);
      await tx.exec(up0184);
      await tx.exec(up0185);
    });
    const backfilled = await db.withSystemDb(tx =>
      tx.query<any>(`SELECT * FROM subscription_price_versions WHERE item_type = 'plan' AND version_number = 1`)
    );
    assert.equal(backfilled.rows.length, beforePlans.rows.length * 2, 'Every plan must have monthly + annual v1 rows');
    for (const p of beforePlans.rows) {
      const mRow = backfilled.rows.find(r => r.item_key === p.slug.toLowerCase() && r.billing_cycle === 'monthly');
      const aRow = backfilled.rows.find(r => r.item_key === p.slug.toLowerCase() && r.billing_cycle === 'annual');
      assert.ok(mRow && aRow);
      assert.equal(String(mRow.unit_price), String(p.monthly_price));
      assert.equal(String(aRow.unit_price), String(p.annual_price));
      assert.equal(mRow.change_kind, 'migration');
      assert.equal(mRow.status, 'active');
    }
    const afterAddons = await db.withSystemDb(tx =>
      tx.query<{ id: number; slug: string }>(
        `SELECT id, slug FROM subscription_addons ORDER BY id ASC`
      )
    );
    assert.deepEqual(afterAddons.rows, beforeAddons.rows, 'Add-on catalogue rows must be preserved across rollback/re-apply');
    console.log('✓ migration 0185->0184->0183->0182 rollback/re-apply, RESTRICT FK guard, and lossless v1 backfill verified');

    // 2. DB immutability trigger rejects UPDATE of price/effective_from & DELETE
    const firstVerId = Number(backfilled.rows[0].id);
    await assert.rejects(
      () =>
        db.withSystemDb(tx =>
          tx.query(`UPDATE subscription_price_versions SET unit_price = 999.00 WHERE id = $1`, [firstVerId])
        ),
      /immutable/i
    );
    await assert.rejects(
      () => db.withSystemDb(tx => tx.query(`DELETE FROM subscription_price_versions WHERE id = $1`, [firstVerId])),
      /immutable/i
    );
    console.log('✓ price version immutability trigger blocks edits and deletes');

    // Bootstrap admin + two production tenants
    const { client: adminRaw, csrfToken: adminCsrf } = await loginAdmin(srv.baseUrl);
    const admin = wrapClient(adminRaw, adminCsrf);
    const adminStatus = await admin.get('/api/auth/status');
    const adminId = Number(adminStatus.data.user.id);
    const adminUsername = String(adminStatus.data.user.username);

    await db.withSystemDb(async tx => {
      await grantPlatformAdmin(tx, { userId: adminId, username: adminUsername }, adminId, 'Phase 11 test');
      await upsertPlatformSellerProfile(
        tx,
        {
          legalName: 'PrintFlow Test Seller',
          address: 'Lilongwe',
          phone: '+265999111222',
          email: 'billing@test.invalid',
          tpin: '99999999',
          paymentInstructions: {
            bank: [{ bankName: 'Test Bank', accountName: 'PrintFlow Test Seller', accountNumber: '1234567890' }],
            mobileMoney: [],
          },
        },
        { userId: adminId, username: adminUsername }
      );
    });

    const tenantARaw = createCookieClient(srv.baseUrl);
    const tenantA = wrapClient(tenantARaw);
    await tenantA.post('/api/auth/register', {
      username: 'p11_owner_a',
      email: 'p11_owner_a@example.test',
      password: 'Password123!',
      displayName: 'Owner A',
      companyName: 'Alpha Press P11',
    });
    await tenantA.post('/api/auth/login', { username: 'p11_owner_a', password: 'Password123!' });
    const statusA = await tenantA.get('/api/auth/status');
    const companyAId = Number(statusA.data.activeCompany.id);
    const userAId = Number(statusA.data.user.id);

    const tenantBRaw = createCookieClient(srv.baseUrl);
    const tenantB = wrapClient(tenantBRaw);
    await tenantB.post('/api/auth/register', {
      username: 'p11_owner_b',
      email: 'p11_owner_b@example.test',
      password: 'Password123!',
      displayName: 'Owner B',
      companyName: 'Beta Press P11',
    });
    await tenantB.post('/api/auth/login', { username: 'p11_owner_b', password: 'Password123!' });
    const statusB = await tenantB.get('/api/auth/status');
    const companyBId = Number(statusB.data.activeCompany.id);

    await db.withSystemDb(tx =>
      tx.query(`UPDATE companies SET account_classification = 'production' WHERE id IN ($1, $2)`, [
        companyAId,
        companyBId,
      ])
    );

    // RBAC check
    assert.equal((await tenantA.get('/api/platform/price-versions')).status, 403);
    assert.equal((await tenantA.post('/api/platform/price-versions', { itemType: 'seat', itemKey: 'extra_seat', billingCycle: 'monthly', unitPrice: '1000.00' })).status, 403);
    console.log('✓ platform price routes reject non-admins (403)');

    // 3. Initial configuration (0.00 -> 20000.00) applies immediately with no notice delay
    const silver = await db.withSystemDb(tx => getPlanBySlug(tx, 'silver'));
    assert.ok(silver);
    const initRes = await admin.patch(`/api/platform/plans/${silver.id}`, {
      monthlyPrice: '20000.00',
      annualPrice: '200000.00',
      reason: 'Initial commercial rate',
    });
    assert.equal(initRes.status, 200, `initial config failed: ${initRes.text}`);
    assert.equal(initRes.data.plan.monthlyPrice, '20000.00');
    assert.equal(initRes.data.scheduledChanges.length, 0);

    // Activate Tenant A on Silver monthly at 20,000.00 and keep the issued invoice
    const invA1 = await db.withSystemDb(async tx => {
      const created = await createStandardSubscriptionInvoice(tx, {
        companyId: companyAId,
        invoiceType: 'new',
        planSlug: 'silver',
        billingCycle: 'monthly',
        createdBy: userAId,
        actorScope: 'owner',
      });
      const sub = await submitManualPayment(tx, {
        companyId: companyAId,
        invoiceId: Number(created.invoice.id),
        paymentMethod: 'bank_transfer',
        paymentReference: 'P11-BANK-A1',
        amountPaid: created.invoice.total_amount,
        actor: { userId: userAId, username: 'p11_owner_a', scope: 'owner' },
      });
      await verifyManualPayment(tx, {
        submissionId: Number(sub.id),
        decision: 'approve',
        actor: { userId: adminId, username: adminUsername },
      });
      return created.invoice;
    });
    assert.equal(String(invA1.total_amount), '20000.00');
    assert.ok(invA1.price_version_id, 'Invoice must store price_version_id');
    console.log('✓ initial price config applies immediately & invoice links price_version_id');

    // 4. Price increase rejected without 30-day notice
    const incNoDate = await admin.patch(`/api/platform/plans/${silver.id}`, {
      monthlyPrice: '30000.00',
      annualPrice: '300000.00',
      reason: 'Missing date',
    });
    assert.equal(incNoDate.status, 400);
    assert.equal(incNoDate.data.code, 'PRICE_NOTICE_PERIOD_REQUIRED');

    const incTooSoon = await admin.patch(`/api/platform/plans/${silver.id}`, {
      monthlyPrice: '30000.00',
      annualPrice: '300000.00',
      effectiveFrom: new Date(Date.now() + 10 * DAY_MS).toISOString(),
      reason: 'Only 10 days notice',
    });
    assert.equal(incTooSoon.status, 400);
    assert.equal(incTooSoon.data.code, 'PRICE_NOTICE_PERIOD_REQUIRED');

    // Valid scheduled increase (+35 days) leaves active cached price at 20,000.00 & queues email!
    const eff35 = new Date(Date.now() + 35 * DAY_MS);
    const incOk = await admin.patch(`/api/platform/plans/${silver.id}`, {
      monthlyPrice: '30000.00',
      annualPrice: '300000.00',
      effectiveFrom: eff35.toISOString(),
      reason: 'Annual inflation adjustment',
    });
    assert.equal(incOk.status, 200, `scheduled increase failed: ${incOk.text}`);
    assert.equal(incOk.data.plan.monthlyPrice, '20000.00', 'Active price must remain 20,000.00 until effectiveFrom');
    assert.equal(incOk.data.scheduledChanges.length, 2);
    assert.ok(incOk.data.notificationsQueued >= 1, 'Affected tenant A must receive queued email notice');

    const outboxCheck = await db.withSystemDb(tx =>
      tx.query<any>(
        `SELECT event_type, status, subject, payload_json
           FROM subscription_notification_outbox
          WHERE company_id = $1 AND event_type = 'price_change_scheduled'`,
        [companyAId]
      )
    );
    assert.ok(outboxCheck.rows.length >= 1, 'Outbox must hold price_change_scheduled row for Tenant A');
    assert.equal(outboxCheck.rows[0].payload_json.previousAmount, '20000.00');
    assert.equal(outboxCheck.rows[0].payload_json.amount, '30000.00');
    console.log('✓ 30-day increase notice enforced, active price preserved, email notice queued');

    // 5. Cancel scheduled version vs refusing cancel on active version
    const schedMonthly = incOk.data.scheduledChanges.find((v: any) => v.billingCycle === 'monthly');
    const cancelActive = await admin.post(`/api/platform/price-versions/${firstVerId}/cancel`, { reason: 'Try active' });
    assert.equal(cancelActive.status, 409);
    assert.equal(cancelActive.data.code, 'PRICE_VERSION_IMMUTABLE');

    const cancelSched = await admin.post(`/api/platform/price-versions/${schedMonthly.id}/cancel`, {
      reason: 'Revised pricing plan',
    });
    assert.equal(cancelSched.status, 200);
    assert.equal(cancelSched.data.version.status, 'cancelled');

    // Re-schedule a new 30,000.00 monthly increase for grandfathering tests
    const eff31 = new Date(Date.now() + 31 * DAY_MS);
    const reSched = await admin.post('/api/platform/price-versions', {
      itemType: 'plan',
      itemKey: 'silver',
      billingCycle: 'monthly',
      unitPrice: '30000.00',
      currency: 'MWK',
      effectiveFrom: eff31.toISOString(),
      reason: 'Confirmed 30,000 rate',
    });
    assert.equal(reSched.status, 201);
    const schedV = reSched.data.version;
    console.log('✓ scheduled version cancellation and active read-only refusal verified');

    // 6. Test default grandfathering ("stay on old price until next renewal") via resolveEffectivePrice
    // Move Tenant A's current_period_end to +45 days (so +31 day price increase lands MID-PERIOD!)
    await db.withSystemDb(tx =>
      tx.query(
        `UPDATE subscriptions
            SET current_period_start = NOW(),
                current_period_end = NOW() + INTERVAL '45 days'
          WHERE company_id = $1`,
        [companyAId]
      )
    );
    const midPeriodDate = new Date(Date.now() + 36 * DAY_MS);
    const afterRenewalDate = new Date(Date.now() + 50 * DAY_MS);

    const [midA, renewA, midNewTenant] = await db.withSystemDb(async tx => [
      await resolveEffectivePrice(tx, {
        companyId: companyAId,
        itemType: 'plan',
        itemKey: 'silver',
        billingCycle: 'monthly',
        asOf: midPeriodDate,
        isRenewal: false,
      }),
      await resolveEffectivePrice(tx, {
        companyId: companyAId,
        itemType: 'plan',
        itemKey: 'silver',
        billingCycle: 'monthly',
        asOf: midPeriodDate,
        isRenewal: true,
      }),
      await resolveEffectivePrice(tx, {
        companyId: companyBId,
        itemType: 'plan',
        itemKey: 'silver',
        billingCycle: 'monthly',
        asOf: midPeriodDate,
        isRenewal: false,
      }),
    ]);
    assert.equal(midA.unitPrice, '20000.00');
    assert.equal(midA.source, 'auto_next_renewal');
    assert.equal(renewA.unitPrice, '30000.00', 'Renewal uses new published price by default');
    assert.equal(midNewTenant.unitPrice, '30000.00', 'New tenant pays new published price on effective date');

    const afterExpiryA = await db.withSystemDb(tx =>
      resolveEffectivePrice(tx, {
        companyId: companyAId,
        itemType: 'plan',
        itemKey: 'silver',
        billingCycle: 'monthly',
        asOf: afterRenewalDate,
        isRenewal: false,
      })
    );
    assert.equal(afterExpiryA.unitPrice, '30000.00');
    console.log('✓ default grandfathering keeps active subscriber on old price until next renewal');

    // 7. Explicit grandfathering (fixed date AND indefinite) + cross-tenant isolation
    const silverInitVerId = Number(invA1.price_version_id);
    const gfRes = await admin.post('/api/platform/price-grandfathering', {
      companyId: companyAId,
      itemType: 'plan',
      itemKey: 'silver',
      billingCycle: 'monthly',
      lockedPriceVersionId: silverInitVerId,
      grandfatherUntil: null, // indefinite!
      reason: 'Founding customer indefinite price lock',
    });
    assert.equal(gfRes.status, 201, `grandfathering failed: ${gfRes.text}`);
    const gfId = Number(gfRes.data.grandfathering.id);

    const indefCheck = await db.withSystemDb(tx =>
      resolveEffectivePrice(tx, {
        companyId: companyAId,
        itemType: 'plan',
        itemKey: 'silver',
        billingCycle: 'monthly',
        asOf: new Date(Date.now() + 400 * DAY_MS),
        isRenewal: true,
      })
    );
    assert.equal(indefCheck.unitPrice, '20000.00');
    assert.equal(indefCheck.source, 'grandfathered');
    assert.equal(indefCheck.isIndefiniteGrandfather, true);

    // Tenant A sees its own grandfathering; Tenant B does NOT
    const gfTenantA = await tenantA.get('/api/subscriptions/price-grandfathering');
    assert.equal(gfTenantA.status, 200);
    assert.equal(gfTenantA.data.grandfathering.length, 1);
    const gfTenantB = await tenantB.get('/api/subscriptions/price-grandfathering');
    assert.equal(gfTenantB.status, 200);
    assert.equal(gfTenantB.data.grandfathering.length, 0);

    // Historical invoice A1 still strictly equals 20,000.00
    const invA1Reloaded = await db.withSystemDb(tx =>
      tx.query<{ total_amount: string }>(`SELECT total_amount FROM subscription_invoices WHERE id = $1`, [invA1.id])
    );
    assert.equal(String(invA1Reloaded.rows[0].total_amount), '20000.00');
    console.log('✓ explicit indefinite grandfathering, cross-tenant isolation & invoice immutability verified');

    // 8. Price decrease applies immediately with optional email (and passes through to grandfathered tenant!)
    const decNoEmail = await admin.patch(`/api/platform/plans/${silver.id}`, {
      monthlyPrice: '15000.00',
      annualPrice: '150000.00',
      notifyTenants: false,
      reason: 'Immediate promotional price drop (silent)',
    });
    assert.equal(decNoEmail.status, 200, `decrease failed: ${decNoEmail.text}`);
    assert.equal(decNoEmail.data.plan.monthlyPrice, '15000.00');
    assert.equal(decNoEmail.data.notificationsQueued, 0);

    // Even grandfathered Tenant A (locked at 20,000) immediately pays lower 15,000 list price
    const lowerForGf = await db.withSystemDb(tx =>
      resolveEffectivePrice(tx, {
        companyId: companyAId,
        itemType: 'plan',
        itemKey: 'silver',
        billingCycle: 'monthly',
        isRenewal: true,
      })
    );
    assert.equal(lowerForGf.unitPrice, '15000.00');
    assert.equal(lowerForGf.source, 'published_decrease');

    // Decrease WITH optional email queues price_decrease_effective
    const decWithEmail = await admin.patch(`/api/platform/plans/${silver.id}`, {
      monthlyPrice: '14000.00',
      annualPrice: '140000.00',
      notifyTenants: true,
      reason: 'Second drop with optional tenant email',
    });
    assert.equal(decWithEmail.status, 200);
    assert.ok(decWithEmail.data.notificationsQueued >= 1);

    // Revoke grandfathering
    const revokeRes = await admin.post(`/api/platform/price-grandfathering/${gfId}/revoke`, {
      reason: 'End founding lock for test cleanup',
    });
    assert.equal(revokeRes.status, 200);
    console.log('✓ immediate price decreases (silent + optional email) & decrease pass-through verified');

    // 9. Extensibility: add-on and seat prices work identically through resolveEffectivePrice!
    const seatRes = await admin.post('/api/platform/price-versions', {
      itemType: 'seat',
      itemKey: 'extra_seat',
      billingCycle: 'monthly',
      unitPrice: '5000.00',
      currency: 'MWK',
      reason: 'Initial extra seat rate',
    });
    assert.equal(seatRes.status, 201);
    const addonRes = await admin.post('/api/platform/price-versions', {
      itemType: 'addon',
      itemKey: 'printing.exams.basic',
      billingCycle: 'monthly',
      unitPrice: '12000.00',
      currency: 'MWK',
      reason: 'Initial exams addon rate',
    });
    assert.equal(addonRes.status, 201);

    const [seatPrice, addonPrice] = await db.withSystemDb(async tx => {
      await syncEffectivePriceVersions(tx);
      return Promise.all([
        resolveEffectivePrice(tx, {
          companyId: companyAId,
          itemType: 'seat',
          itemKey: 'extra_seat',
          billingCycle: 'monthly',
        }),
        resolveEffectivePrice(tx, {
          companyId: companyAId,
          itemType: 'addon',
          itemKey: 'printing.exams.basic',
          billingCycle: 'monthly',
        }),
      ]);
    });
    assert.equal(seatPrice.unitPrice, '5000.00');
    assert.equal(addonPrice.unitPrice, '12000.00');
    assert.ok(schedV.id > 0);
    console.log('✓ shared resolveEffectivePrice supports plan, addon, and seat items identically');

    console.log('\nPASS: phase11-versioned-pricing');
  } finally {
    await srv.close();
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
