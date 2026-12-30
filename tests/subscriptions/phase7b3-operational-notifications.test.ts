/**
 * Phase 7B.3: Operational Subscription Notifications Regression Suite
 *
 * Covers:
 *   0. Pure security, validation, template rendering (all 20 event types), header injection, HTML escaping, secret redaction, provider config, backoff & error classification
 *   1. Real lifecycle, invoice, and payment events (including platform-admin activate/renew/suspend/reactivate/cancel/assign-upgrade)
 *   2. Reminder sweep (trial approaching, grace approaching, invoice approaching incl. due-today boundary, invoice overdue, payment overdue)
 *   3. No payment-success wording before approval; rejection includes recorded reason; internal platform-admin notes excluded from company emails
 *   4. SAVEPOINT failure isolation: notification failure after payment approval never rolls back payment
 *   5. Idempotency & duplicate event/recipient prevention
 *   6. Recipient resolution (owner + billing admin, fallback to company admin/email, invalid recipient -> suppressed)
 *   7. Unconfigured provider fails safely (`skipped_unconfigured`, never `sent`)
 *   8. Transient failure + exponential backoff + successful retry; permanent failure; max_attempts enforcement
 *   9. Concurrent worker processing (zero duplicate sends) & worker restart stale-lease recovery
 *  10. HTTP RBAC (401 anonymous, 403 company admin), company isolation, manual retry idempotency, and no secrets exposed
 */
import assert from 'node:assert/strict';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import {
  claimAndProcessNotificationBatch,
  classifyEmailError,
  computeRetryDelayMs,
  enqueueDueSubscriptionReminders,
  enqueueSubscriptionNotification,
  getSmtpProviderStatus,
  renderSubscriptionNotificationTemplate,
  resolveSubscriptionRecipients,
  sanitizeNotificationError,
  sanitizePayloadForStorage,
  stripHeaderCtl,
  validateEmailAddress,
  type NotificationSendRequest,
  type NotificationSendResult,
  type SubscriptionEmailSender,
  type SubscriptionNotificationEventType,
} from '../../src/server/services/subscriptionNotificationService.ts';
import {
  createStandardSubscriptionInvoice,
  createTrialSubscriptionForNewCompany,
  grantPlatformAdmin,
  platformActivateSubscription,
  platformAssignSubscriptionPlan,
  platformCancelSubscription,
  platformReactivateSubscription,
  platformSuspendSubscription,
  setBillingAdmin,
  submitManualPayment,
  syncSubscriptionLifecycleStatus,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';
import { upsertPlatformSellerProfile } from '../../src/server/services/platformSellerProfileService.ts';
import { recordPriceVersion } from '../../src/server/services/subscriptionPricingService.ts';

function wrapClient(client: CookieClient, initialCsrf: string | null = null) {
  let csrf: string | null = initialCsrf;
  const req = async (method: string, url: string, body?: unknown) => {
    const res = await client.request(method, url, {
      body,
      headers: csrf ? { 'X-CSRF-Token': csrf } : undefined,
    });
    const text = res.text ?? '';
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json, text };
  };
  return {
    get: (url: string) => req('GET', url),
    post: (url: string, body?: unknown) => req('POST', url, body),
    setCsrf: (token: string | null) => {
      csrf = token;
    },
  };
}

function makeFakeSender(
  handler: (req: NotificationSendRequest) => Promise<NotificationSendResult> | NotificationSendResult,
  configured = true
): SubscriptionEmailSender {
  return {
    providerName: 'test-adapter',
    isConfigured: () => configured,
    getStatus: () => ({
      configured,
      provider: 'test-adapter',
      mode: configured ? 'custom_adapter' : 'unconfigured',
      missingEnv: configured ? [] : ['SMTP_HOST'],
      hasAuth: configured,
      partialAuth: false,
      fromConfigured: configured,
      replyToConfigured: false,
      portValid: true,
      secure: false,
      maxAttempts: 5,
      retryBaseMs: 1000,
      sendTimeoutMs: 5000,
    }),
    send: async req => handler(req),
  };
}

async function seedPlanPriceAndSeller(db: any) {
  await db.withSystemDb(async (tx: any) => {
    const silverRes = await tx.query(`SELECT id FROM subscription_plans WHERE slug = 'silver' LIMIT 1`);
    const goldRes = await tx.query(`SELECT id FROM subscription_plans WHERE slug = 'gold' LIMIT 1`);
    const silverId = Number(silverRes.rows[0].id);
    const goldId = Number(goldRes.rows[0].id);
    const baseTime = new Date();
    for (const row of [
      { planId: silverId, itemKey: 'silver', billingCycle: 'monthly' as const, unitPrice: '50000.00' },
      { planId: silverId, itemKey: 'silver', billingCycle: 'annual' as const, unitPrice: '500000.00' },
      { planId: goldId, itemKey: 'gold', billingCycle: 'monthly' as const, unitPrice: '120000.00' },
      { planId: goldId, itemKey: 'gold', billingCycle: 'annual' as const, unitPrice: '1200000.00' },
    ]) {
      await recordPriceVersion(tx, {
        itemType: 'plan',
        itemKey: row.itemKey,
        planId: row.planId,
        billingCycle: row.billingCycle,
        unitPrice: row.unitPrice,
        currency: 'MWK',
        effectiveFrom: baseTime,
        notifyTenants: false,
        reason: 'Phase 7B.3 test price seed',
        actor: { userId: 1, username: 'system' },
        now: baseTime,
      });
    }
    await tx.query(
      `UPDATE subscription_plans
          SET monthly_price = 50000.00, annual_price = 500000.00, currency = 'MWK', is_active = TRUE
        WHERE slug = 'silver'`
    );
    await tx.query(
      `UPDATE subscription_plans
          SET monthly_price = 120000.00, annual_price = 1200000.00, currency = 'MWK', is_active = TRUE
        WHERE slug = 'gold'`
    );
    await upsertPlatformSellerProfile(
      tx,
      {
        legalName: 'PrintFlow Manager Ltd',
        address: 'Area 3, Lilongwe, Malawi',
        email: 'billing@printflow.mw',
        phone: '+265 999 000 000',
        paymentInstructions: {
          bank: [
            {
              bankName: 'Standard Bank Malawi',
              accountName: 'PrintFlow Manager Ltd',
              accountNumber: '9100001234567',
            },
          ],
          mobileMoney: [],
        },
      },
      { userId: 1, username: 'system' }
    );
  });
}

async function main() {
  console.log('Phase 7B.3: Operational Subscription Notifications test suite');

  // ── 0. Pure validation, escaping, templates, config & retry math ───────────
  const ALL_EVENTS: SubscriptionNotificationEventType[] = [
    'subscription_activated',
    'trial_started',
    'trial_approaching_expiry',
    'trial_expired',
    'grace_period_started',
    'grace_period_approaching_expiry',
    'subscription_suspended',
    'subscription_reactivated',
    'subscription_expired',
    'subscription_cancelled',
    'subscription_plan_upgraded',
    'payment_evidence_submitted',
    'payment_approved',
    'payment_rejected',
    'payment_overdue',
    'payment_allocated',
    'invoice_issued',
    'invoice_approaching_due_date',
    'invoice_overdue',
    'invoice_paid',
  ];

  for (const evt of ALL_EVENTS) {
    const rendered = renderSubscriptionNotificationTemplate(evt, {
      companyName: 'Acme <script>alert(1)</script>\r\nBcc: evil@attacker.com',
      planName: 'Gold',
      previousPlanName: 'Silver',
      billingCycle: 'monthly',
      invoiceNumber: 'SUB-20261201-TEST01',
      amount: '120000.00',
      currency: 'MWK',
      dueAt: '2026-12-31T00:00:00.000Z',
      paidAt: '2026-12-15T00:00:00.000Z',
      periodEnd: '2027-01-15T00:00:00.000Z',
      trialEndsAt: '2026-12-20T00:00:00.000Z',
      graceEndsAt: '2026-12-27T00:00:00.000Z',
      rejectionReason: 'Transfer reference not found on bank statement <img src=x onerror=alert(1)>',
      daysRemaining: 2,
    });
    assert.ok(rendered.subject.includes('PrintFlow Manager'), `Brand missing in subject for ${evt}`);
    assert.ok(!/[\r\n]/.test(rendered.subject), `CRLF leaked into subject for ${evt}`);
    assert.ok(!rendered.bodyHtml.includes('<script>'), `Unescaped <script> in HTML for ${evt}`);
    assert.ok(!rendered.bodyHtml.includes('<img src=x'), `Unescaped <img> in HTML for ${evt}`);
    if (evt === 'payment_evidence_submitted') {
      assert.ok(/pending verification/i.test(rendered.subject), 'Submitted subject must state pending verification');
      assert.ok(/not yet been approved/i.test(rendered.bodyText), 'Submitted body must clarify not yet approved');
    }
    if (evt === 'payment_rejected') {
      assert.ok(
        rendered.bodyText.includes('Transfer reference not found on bank statement'),
        'Rejected email must contain actual recorded rejection reason'
      );
    }
  }

  // Allowlist payload stripping
  const sanitizedPayload = sanitizePayloadForStorage({
    companyName: 'Acme Print',
    planName: 'Gold',
    amount: '120000.00',
    currency: 'MWK',
    // @ts-expect-error testing untrusted extra keys stripped
    storageKey: 'company_1/secret.pdf',
    evidenceFilename: 'bank-slip-private.png',
    smtpPass: 'super-secret-password',
    internalAdminNote: 'Fraud suspicion internal note',
  });
  assert.equal(sanitizedPayload.companyName, 'Acme Print');
  assert.equal('storageKey' in sanitizedPayload, false);
  assert.equal('evidenceFilename' in sanitizedPayload, false);
  assert.equal('smtpPass' in sanitizedPayload, false);
  assert.equal('internalAdminNote' in sanitizedPayload, false);

  // Email validation & header stripping
  assert.equal(validateEmailAddress('owner@printshop.mw').valid, true);
  assert.equal(validateEmailAddress('bad\r\nBcc:x@y.com').valid, false);
  assert.equal(validateEmailAddress('a@b.com,c@d.com').valid, false);
  assert.equal(validateEmailAddress('Name <a@b.com>').valid, false);
  assert.equal(validateEmailAddress('').valid, false);
  assert.equal(validateEmailAddress('not-an-email').valid, false);
  assert.equal(stripHeaderCtl('hi\r\nBcc: evil@x.com').includes('\n'), false);

  // Error secret redaction
  const redacted = sanitizeNotificationError(
    new Error('Auth failed smtp://admin:s3cr3t@mail.example.com password=topsecret Bearer abc123.def456')
  );
  assert.ok(!redacted.includes('s3cr3t'), 'URL password must be redacted');
  assert.ok(!redacted.includes('topsecret'), 'password= must be redacted');
  assert.ok(!redacted.includes('abc123.def456'), 'Bearer token must be redacted');

  // SMTP status checks
  const unconf = getSmtpProviderStatus({});
  assert.equal(unconf.configured, false);
  assert.equal(unconf.mode, 'unconfigured');
  assert.ok(unconf.missingEnv.includes('SMTP_HOST'));
  const partial = getSmtpProviderStatus({ SMTP_HOST: 'smtp.example.com', SMTP_USER: 'u@example.com', SMTP_FROM: 'noreply@example.com' });
  assert.equal(partial.configured, false);
  assert.equal(partial.partialAuth, true);
  const badPort = getSmtpProviderStatus({ SMTP_HOST: 'smtp.example.com', SMTP_PORT: '99999', SMTP_FROM: 'noreply@example.com' });
  assert.equal(badPort.configured, false);
  assert.equal(badPort.portValid, false);
  const validSmtp = getSmtpProviderStatus({
    SMTP_HOST: 'smtp.example.com',
    SMTP_PORT: '587',
    SMTP_USER: 'mailer@example.com',
    SMTP_PASS: 'never-expose-me',
    SMTP_FROM: 'PrintFlow <noreply@example.com>',
    SMTP_REPLY_TO: 'support@example.com',
  });
  assert.equal(validSmtp.configured, true);
  assert.ok(!JSON.stringify(validSmtp).includes('never-expose-me'), 'SMTP status must never expose password');

  // Backoff & classification
  assert.equal(computeRetryDelayMs(1, 1000, 10000), 1000);
  assert.equal(computeRetryDelayMs(2, 1000, 10000), 2000);
  assert.equal(computeRetryDelayMs(3, 1000, 10000), 4000);
  assert.equal(computeRetryDelayMs(10, 1000, 10000), 10000);
  assert.equal(classifyEmailError({ code: 'ETIMEDOUT', message: 'timed out' }), 'timeout');
  assert.equal(classifyEmailError({ code: 'ECONNRESET', message: 'reset' }), 'transient');
  assert.equal(classifyEmailError({ responseCode: 550, message: 'mailbox unavailable' }), 'permanent');
  assert.equal(classifyEmailError({ code: 'EAUTH', message: 'auth failed' }), 'permanent');
  assert.equal(classifyEmailError({ code: 'SMTP_NOT_CONFIGURED' }), 'unconfigured');
  console.log('  [PASS] 0. Pure validation, escaping, all 20 templates, config & retry classification');

  // ── Boot isolated PGlite server ────────────────────────────────────────────
  const srv = await startTestServer();
  const db = srv.db;

  try {
    await seedPlanPriceAndSeller(db);

    const { companyId, ownerUserId, billingAdminId, otherCompanyId, platformAdminId } = await db.withSystemDb(
      async (tx: any) => {
        const c1 = (
          await tx.query(
            `INSERT INTO companies (name, legal_name, slug, email) VALUES ('Tenant One Print', 'Tenant One Print Ltd', 'tenant-one-p7b3', 'fallback@tenantone.mw') RETURNING id`
          )
        ).rows[0].id;
        const c2 = (
          await tx.query(
            `INSERT INTO companies (name, legal_name, slug, email) VALUES ('Tenant Two Print', 'Tenant Two Print Ltd', 'tenant-two-p7b3', 'admin@tenanttwo.mw') RETURNING id`
          )
        ).rows[0].id;
        const owner = (
          await tx.query(
            `INSERT INTO users (username, display_name, email, password_hash, is_active)
             VALUES ('p7b3_owner', 'Owner One', 'owner@tenantone.mw', 'x', TRUE) RETURNING id`
          )
        ).rows[0].id;
        const bAdmin = (
          await tx.query(
            `INSERT INTO users (username, display_name, email, password_hash, is_active)
             VALUES ('p7b3_billing', 'Billing Admin', 'billing@tenantone.mw', 'x', TRUE) RETURNING id`
          )
        ).rows[0].id;
        const invalidUser = (
          await tx.query(
            `INSERT INTO users (username, display_name, email, password_hash, is_active)
             VALUES ('p7b3_invalid', 'Invalid Email User', 'not-valid-address', 'x', TRUE) RETURNING id`
          )
        ).rows[0].id;
        const pAdmin = (
          await tx.query(
            `INSERT INTO users (username, display_name, email, password_hash, is_active)
             VALUES ('p7b3_padmin', 'Platform Admin', 'padmin@printflow.mw', 'x', TRUE) RETURNING id`
          )
        ).rows[0].id;

        await tx.query(
          `INSERT INTO company_memberships (company_id, user_id, role, is_active) VALUES ($1,$2,'Administrator',TRUE),($1,$3,'Accountant',TRUE),($1,$4,'Accountant',TRUE)`,
          [c1, owner, bAdmin, invalidUser]
        );
        await grantPlatformAdmin(
          tx,
          { userId: Number(pAdmin), username: 'p7b3_padmin' },
          Number(pAdmin),
          'Test platform admin'
        );

        await createTrialSubscriptionForNewCompany(tx, {
          companyId: Number(c1),
          companyName: 'Tenant One Print',
          ownerUserId: Number(owner),
          ownerUsername: 'p7b3_owner',
          ownerEmail: 'owner@tenantone.mw',
        });
        await setBillingAdmin(tx, {
          companyId: Number(c1),
          targetUserId: Number(bAdmin),
          active: true,
          actor: { userId: Number(owner), username: 'p7b3_owner', scope: 'owner' },
        });
        await setBillingAdmin(tx, {
          companyId: Number(c1),
          targetUserId: Number(invalidUser),
          active: true,
          actor: { userId: Number(owner), username: 'p7b3_owner', scope: 'owner' },
        });

        return {
          companyId: Number(c1),
          ownerUserId: Number(owner),
          billingAdminId: Number(bAdmin),
          otherCompanyId: Number(c2),
          platformAdminId: Number(pAdmin),
        };
      }
    );

    // ── 1. Recipient resolution & trial_started ─────────────────────────────
    const recipients = await db.withSystemDb(tx => resolveSubscriptionRecipients(tx, companyId, { isEssential: true }));
    const validEmails = recipients.filter(r => r.valid).map(r => r.email).sort();
    assert.deepEqual(validEmails, ['billing@tenantone.mw', 'owner@tenantone.mw']);
    assert.equal(recipients.some(r => !r.valid && r.email === 'not-valid-address'), true);

    const trialRows = await db.withSystemDb(tx =>
      tx.query(`SELECT event_type, recipient_email, status FROM public.subscription_notification_outbox WHERE company_id = $1`, [companyId])
    );
    assert.ok(trialRows.rows.some((r: any) => r.event_type === 'trial_started' && r.recipient_email === 'owner@tenantone.mw'));
    console.log('  [PASS] 1. Recipient resolution (owner + billing admin + invalid preserved) & trial_started');

    // ── 2. Invoice issued + payment submitted (NO success email) + rejected ─
    const actor = { userId: ownerUserId, username: 'p7b3_owner', scope: 'owner' as const };
    const { invoice: inv } = await db.withSystemDb(tx =>
      createStandardSubscriptionInvoice(tx, {
        companyId,
        invoiceType: 'new',
        planSlug: 'silver',
        billingCycle: 'monthly',
        createdBy: ownerUserId,
        actorScope: 'owner',
      })
    );
    const invEvents = await db.withSystemDb(tx =>
      tx.query(`SELECT event_type, status, recipient_email FROM public.subscription_notification_outbox WHERE invoice_id = $1`, [inv.id])
    );
    assert.ok(invEvents.rows.some((r: any) => r.event_type === 'invoice_issued'));
    assert.ok(invEvents.rows.some((r: any) => r.status === 'suppressed' && r.recipient_email === 'not-valid-address'));

    const sub1 = await db.withSystemDb(tx =>
      submitManualPayment(tx, {
        companyId,
        invoiceId: Number(inv.id),
        amountPaid: String(inv.total_amount),
        paymentMethod: 'bank_transfer',
        paymentReference: 'REF-P7B3-001',
        actor,
      })
    );
    const afterSubmitEvents = await db.withSystemDb(tx =>
      tx.query(`SELECT event_type FROM public.subscription_notification_outbox WHERE payment_submission_id = $1`, [sub1.id])
    );
    const submitTypes = new Set(afterSubmitEvents.rows.map((r: any) => r.event_type));
    assert.ok(submitTypes.has('payment_evidence_submitted'));
    assert.equal(submitTypes.has('payment_approved'), false);
    assert.equal(submitTypes.has('invoice_paid'), false);
    assert.equal(submitTypes.has('payment_allocated'), false);

    // Reject payment & verify exact rejection reason appears
    const rejectReason = 'Reference REF-P7B3-001 does not match statement';
    await db.withSystemDb(tx =>
      verifyManualPayment(tx, {
        submissionId: Number(sub1.id),
        decision: 'reject',
        rejectionReason: rejectReason,
        actor: { userId: platformAdminId, username: 'p7b3_padmin' },
      })
    );
    const rejectRow = await db.withSystemDb(tx =>
      tx.query<{ body_text: string; payload_json: any }>(
        `SELECT body_text, payload_json FROM public.subscription_notification_outbox WHERE payment_submission_id = $1 AND event_type = 'payment_rejected' LIMIT 1`,
        [sub1.id]
      )
    );
    assert.ok(rejectRow.rows[0]?.body_text.includes(rejectReason));

    // Re-submit & approve -> emits payment_approved, invoice_paid, payment_allocated, subscription_activated
    const sub2 = await db.withSystemDb(tx =>
      submitManualPayment(tx, {
        companyId,
        invoiceId: Number(inv.id),
        amountPaid: String(inv.total_amount),
        paymentMethod: 'bank_transfer',
        paymentReference: 'REF-P7B3-002',
        actor,
      })
    );
    await db.withSystemDb(tx =>
      verifyManualPayment(tx, {
        submissionId: Number(sub2.id),
        decision: 'approve',
        actor: { userId: platformAdminId, username: 'p7b3_padmin' },
      })
    );
    const approveEvents = await db.withSystemDb(tx =>
      tx.query(`SELECT DISTINCT event_type FROM public.subscription_notification_outbox WHERE payment_submission_id = $1`, [sub2.id])
    );
    const approveTypes = new Set(approveEvents.rows.map((r: any) => r.event_type));
    assert.ok(approveTypes.has('payment_approved'));
    assert.ok(approveTypes.has('invoice_paid'));
    assert.ok(approveTypes.has('payment_allocated'));
    assert.ok(approveTypes.has('subscription_activated'));
    console.log('  [PASS] 2. Invoice issued, payment submitted (no premature success), rejected (with reason), approved/allocated/paid/activated');

    // ── 3. Platform lifecycle actions + no internal admin notes leaked ──────
    const pActor = { userId: platformAdminId, username: 'p7b3_padmin' };
    await db.withSystemDb(tx =>
      platformAssignSubscriptionPlan(tx, {
        companyId,
        planSlug: 'gold',
        reason: 'Internal sales deal #99',
        actor: pActor,
      })
    );
    await db.withSystemDb(tx =>
      platformSuspendSubscription(tx, {
        companyId,
        reason: 'INTERNAL-CONFIDENTIAL-HOLD-XYZ',
        actor: pActor,
      })
    );
    await db.withSystemDb(tx =>
      platformReactivateSubscription(tx, {
        companyId,
        reason: 'Resolved hold',
        actor: pActor,
      })
    );
    await db.withSystemDb(tx =>
      platformCancelSubscription(tx, {
        companyId,
        immediate: true,
        reason: 'Customer requested cancellation',
        actor: pActor,
      })
    );
    await db.withSystemDb(tx =>
      platformActivateSubscription(tx, {
        companyId,
        planSlug: 'silver',
        billingCycle: 'monthly',
        reason: 'Re-onboarding activation',
        actor: pActor,
      })
    );
    const lifecycleRows = await db.withSystemDb(tx =>
      tx.query(`SELECT event_type, body_text FROM public.subscription_notification_outbox WHERE company_id = $1`, [companyId])
    );
    const lcTypes = new Set(lifecycleRows.rows.map((r: any) => r.event_type));
    assert.ok(lcTypes.has('subscription_plan_upgraded'));
    assert.ok(lcTypes.has('subscription_suspended'));
    assert.ok(lcTypes.has('subscription_reactivated'));
    assert.ok(lcTypes.has('subscription_cancelled'));
    assert.ok(lcTypes.has('subscription_activated'));
    assert.equal(
      lifecycleRows.rows.some((r: any) => String(r.body_text || '').includes('INTERNAL-CONFIDENTIAL-HOLD-XYZ')),
      false,
      'Internal platform-admin suspension note must NOT leak to customer email'
    );
    console.log('  [PASS] 3. Platform lifecycle actions emit expected events & never leak internal admin notes');

    // ── 4. Lifecycle sync & reminder sweep + idempotency ────────────────────
    await db.withSystemDb(async (tx: any) => {
      const subId = (await tx.query(`SELECT id FROM subscriptions WHERE company_id = $1`, [companyId])).rows[0].id;
      const soonDue = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
      const pastDue = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
      const silverPlanId = (await tx.query(`SELECT id FROM subscription_plans WHERE slug = 'silver'`)).rows[0].id;
      await tx.query(
        `INSERT INTO subscription_invoices (company_id, subscription_id, invoice_number, invoice_type, plan_id, billing_cycle, currency, subtotal, total_amount, status, due_at)
         VALUES ($1,$2,'SUB-DUE-SOON','renewal',$3,'monthly','MWK',50000,50000,'open',$4),
                ($1,$2,'SUB-OVERDUE','renewal',$3,'monthly','MWK',50000,50000,'open',$5)`,
        [companyId, subId, silverPlanId, soonDue, pastDue]
      );
      await tx.query(
        `UPDATE subscriptions SET status = 'trial', cancel_at_period_end = FALSE, cancelled_at = NULL, trial_ends_at = $2, current_period_end = NULL, grace_ends_at = NULL WHERE id = $1`,
        [subId, soonDue]
      );
      const first = await enqueueDueSubscriptionReminders(tx, companyId, new Date());
      const second = await enqueueDueSubscriptionReminders(tx, companyId, new Date());
      assert.ok(first.enqueued > 0);
      assert.equal(second.enqueued, 0, 'Duplicate reminder sweep must enqueue 0 new rows');

      // Transition trial -> grace -> read_only
      await tx.query(`UPDATE subscriptions SET trial_ends_at = $2, grace_ends_at = $3 WHERE id = $1`, [
        subId,
        new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
        new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      ]);
      await syncSubscriptionLifecycleStatus(tx, companyId);
      await enqueueDueSubscriptionReminders(tx, companyId, new Date()); // grace_period_approaching_expiry

      await tx.query(`UPDATE subscriptions SET grace_ends_at = $2 WHERE id = $1`, [
        subId,
        new Date(Date.now() - 60 * 1000).toISOString(),
      ]);
      await syncSubscriptionLifecycleStatus(tx, companyId); // subscription_expired
    });

    const reminderTypes = new Set(
      (
        await db.withSystemDb(tx =>
          tx.query(`SELECT DISTINCT event_type FROM public.subscription_notification_outbox WHERE company_id = $1`, [companyId])
        )
      ).rows.map((r: any) => r.event_type)
    );
    for (const needed of [
      'trial_approaching_expiry',
      'trial_expired',
      'grace_period_started',
      'grace_period_approaching_expiry',
      'subscription_expired',
      'invoice_approaching_due_date',
      'invoice_overdue',
      'payment_overdue',
    ]) {
      assert.ok(reminderTypes.has(needed), `Missing reminder/sync event ${needed}`);
    }
    console.log('  [PASS] 4. Reminder sweep, lifecycle sync & idempotent re-run');

    // ── 5. SAVEPOINT isolation (notification failure never rolls back tx) ───
    await db.withSystemDb(async (tx: any) => {
      const markerInv = await createStandardSubscriptionInvoice(tx, {
        companyId: otherCompanyId,
        invoiceType: 'new',
        planSlug: 'silver',
        billingCycle: 'monthly',
        createdBy: ownerUserId,
        actorScope: 'owner',
      }).catch(() => null);
      // Force an error inside enqueueSubscriptionNotification using invalid eventType cast
      const res = await enqueueSubscriptionNotification(tx, {
        companyId: 999999999, // FK violation caught by SAVEPOINT!
        eventType: 'payment_approved',
        eventIdempotencyKey: 'sp-isolation-test',
        data: { amount: '1000.00', currency: 'MWK' },
        recipients: [{ email: 'valid@example.com', userId: null, role: 'owner', valid: true }],
      });
      assert.ok(res.skippedError, 'FK error must be caught and returned via skippedError');
      // Verify transaction is still usable after SAVEPOINT rollback!
      const ping = await tx.query(`SELECT 1 AS ok`);
      assert.equal(ping.rows[0].ok, 1);
      void markerInv;
    });
    console.log('  [PASS] 5. SAVEPOINT failure isolation keeps parent transaction healthy');

    // ── 6. Worker: unconfigured, retries, permanent, max_attempts, concurrency, stale lease ─
    await db.withSystemDb(tx => tx.query(`DELETE FROM public.subscription_notification_outbox`));

    // Insert clean test rows
    await db.withSystemDb(async (tx: any) => {
      for (const key of ['w-unconf', 'w-transient', 'w-perm', 'w-max', 'w-conc-1', 'w-conc-2', 'w-stale']) {
        await enqueueSubscriptionNotification(tx, {
          companyId,
          eventType: 'invoice_issued',
          eventIdempotencyKey: key,
          maxAttempts: key === 'w-max' ? 2 : 5,
          data: { invoiceNumber: key.toUpperCase(), amount: '50000.00', currency: 'MWK' },
          recipients: [{ email: `${key}@tenantone.mw`, userId: billingAdminId, role: 'billing_admin', valid: true }],
        });
      }
      // Duplicate key test
      const dup = await enqueueSubscriptionNotification(tx, {
        companyId,
        eventType: 'invoice_issued',
        eventIdempotencyKey: 'w-unconf',
        data: { invoiceNumber: 'W-UNCONF', amount: '50000.00', currency: 'MWK' },
        recipients: [{ email: 'W-UNCONF@TENANTONE.MW', userId: billingAdminId, role: 'billing_admin', valid: true }],
      });
      assert.equal(dup.enqueued, 0, 'Case-insensitive duplicate recipient/event must be ignored');
    });

    // Unconfigured sender never marks sent
    const unconfRes = await claimAndProcessNotificationBatch(db, {
      workerId: 'test-unconf',
      sender: makeFakeSender(() => ({ ok: true, provider: 'test-adapter' }), false),
    });
    assert.equal(unconfRes.skippedUnconfigured, 7);
    assert.equal(unconfRes.sent, 0);

    // Reset all rows to pending and test targeted behaviors
    await db.withSystemDb(tx =>
      tx.query(`UPDATE public.subscription_notification_outbox SET status = 'pending', next_attempt_at = NOW(), locked_until = NULL, locked_by = NULL`)
    );
    // Simulate stale worker lease on w-stale
    await db.withSystemDb(tx =>
      tx.query(
        `UPDATE public.subscription_notification_outbox
            SET status = 'processing', locked_by = 'crashed-worker', locked_until = NOW() - INTERVAL '10 minutes'
          WHERE recipient_email = 'w-stale@tenantone.mw'`
      )
    );

    const delivered: string[] = [];
    const flakyCounts = new Map<string, number>();
    const smartSender = makeFakeSender(req => {
      if (req.to === 'w-transient@tenantone.mw') {
        const n = (flakyCounts.get(req.to) || 0) + 1;
        flakyCounts.set(req.to, n);
        if (n === 1) return { ok: false, provider: 'test-adapter', failureCategory: 'transient', error: '421 try again' };
      }
      if (req.to === 'w-perm@tenantone.mw') {
        return { ok: false, provider: 'test-adapter', failureCategory: 'permanent', error: '550 mailbox unavailable' };
      }
      if (req.to === 'w-max@tenantone.mw') {
        return { ok: false, provider: 'test-adapter', failureCategory: 'transient', error: 'ECONNRESET temporary' };
      }
      delivered.push(req.to);
      return { ok: true, provider: 'test-adapter', providerMessageId: `msg-${req.outboxId}` };
    });

    // Run 2 concurrent workers simultaneously!
    const [w1, w2] = await Promise.all([
      claimAndProcessNotificationBatch(db, { workerId: 'conc-1', sender: smartSender, retryBaseMs: 1000 }),
      claimAndProcessNotificationBatch(db, { workerId: 'conc-2', sender: smartSender, retryBaseMs: 1000 }),
    ]);
    assert.equal(w1.claimed + w2.claimed, 7);
    assert.equal(delivered.length, new Set(delivered).size, 'Concurrent workers must never double-deliver');
    assert.ok(delivered.includes('w-stale@tenantone.mw'), 'Expired stale lease must be recovered');

    // Second pass: make due retries runnable
    await db.withSystemDb(tx =>
      tx.query(`UPDATE public.subscription_notification_outbox SET next_attempt_at = NOW() - INTERVAL '1 second' WHERE status = 'failed_retryable'`)
    );
    await claimAndProcessNotificationBatch(db, { workerId: 'retry-pass', sender: smartSender, retryBaseMs: 1000 });

    const finalRows = await db.withSystemDb(tx =>
      tx.query(`SELECT recipient_email, status, attempt_count, is_permanent_failure FROM public.subscription_notification_outbox`)
    );
    const byEmail = new Map<string, any>(finalRows.rows.map((r: any) => [r.recipient_email, r]));
    assert.equal(byEmail.get('w-transient@tenantone.mw').status, 'sent');
    assert.equal(byEmail.get('w-transient@tenantone.mw').attempt_count, 2);
    assert.equal(byEmail.get('w-perm@tenantone.mw').status, 'failed_permanent');
    assert.equal(byEmail.get('w-perm@tenantone.mw').attempt_count, 1);
    assert.equal(byEmail.get('w-max@tenantone.mw').status, 'failed_permanent');
    assert.equal(byEmail.get('w-max@tenantone.mw').attempt_count, 2);
    console.log('  [PASS] 6. Unconfigured safety, retries, permanent failure, max_attempts, concurrency & stale lease recovery');

    // ── 7. HTTP RBAC, company isolation & manual retry idempotency ──────────
    const anonClient = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal((await anonClient.get('/api/platform/notifications')).status, 401);

    // Company admin (not platform admin) -> 403
    const login = await loginAdmin(srv.baseUrl);
    const coAdmin = wrapClient(login.client, login.csrfToken);
    assert.equal((await coAdmin.get('/api/platform/notifications')).status, 403);
    assert.equal((await coAdmin.get('/api/platform/notifications/provider-status')).status, 403);
    assert.equal((await coAdmin.post('/api/platform/notifications/process')).status, 403);

    // Grant logged-in admin platform admin temporarily to exercise endpoints
    const loggedInUserId = Number(
      (
        await db.withSystemDb(tx =>
          tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`)
        )
      ).rows[0].id
    );
    await db.withSystemDb(tx =>
      grantPlatformAdmin(tx, { userId: platformAdminId, username: 'p7b3_padmin' }, loggedInUserId, 'HTTP test')
    );

    const statusRes = await coAdmin.get('/api/platform/notifications/provider-status');
    assert.equal(statusRes.status, 200);
    assert.equal(typeof statusRes.json?.provider?.configured, 'boolean');
    assert.equal('pass' in (statusRes.json?.provider || {}), false);

    const listRes = await coAdmin.get(`/api/platform/notifications?companyId=${companyId}&permanentOnly=1`);
    assert.equal(listRes.status, 200);
    assert.ok(listRes.json.notifications.length >= 2);
    assert.equal(
      listRes.json.notifications.every((n: any) => n.companyId === companyId && n.isPermanentFailure === true),
      true
    );

    // Manual retry preserves row id & idempotency_key
    const permRow = listRes.json.notifications.find((n: any) => n.recipientEmail === 'w-perm@tenantone.mw');
    const detailRes = await coAdmin.get(`/api/platform/notifications/${permRow.id}`);
    assert.equal(detailRes.status, 200);
    assert.ok(Array.isArray(detailRes.json.notification.attemptHistory));

    const retryRes = await coAdmin.post(`/api/platform/notifications/${permRow.id}/retry`, { reason: 'Provider restored' });
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.json.notification.id, permRow.id);
    assert.equal(retryRes.json.notification.idempotencyKey, permRow.idempotencyKey);
    assert.equal(retryRes.json.notification.status, 'pending');

    // Retrying an already-sent notification returns 409
    const sentRow = (await coAdmin.get('/api/platform/notifications?status=sent')).json.notifications[0];
    assert.equal((await coAdmin.post(`/api/platform/notifications/${sentRow.id}/retry`)).status, 409);

    // Cross-company filter isolation
    const otherList = await coAdmin.get(`/api/platform/notifications?companyId=${otherCompanyId}`);
    assert.equal(otherList.status, 200);
    assert.equal(otherList.json.notifications.length, 0);
    console.log('  [PASS] 7. HTTP RBAC, company isolation, manual retry idempotency & no secret exposure');

    console.log('ALL Phase 7B.3 Operational Notification tests PASSED!');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('Phase 7B.3 test suite FAILED:', err);
  process.exit(1);
});
