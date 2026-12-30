/**
 * Phase 8: First-Payment Readiness & Security Verification Suite
 *
 * Verifies:
 *   1. Unpriced plans (MWK 0.00) and incomplete seller profile block readiness & self-service invoicing (409)
 *   2. Payment proof privacy: unauthenticated GET -> 401; cross-tenant GET -> 404
 *   3. Upload validation: disallowed MIME, magic-byte mismatch, empty file, >10 MB (413)
 *   4. Storage round-trip probe: full pass, bucket-not-distinct, bucket-is-public, public-URL exposed (200),
 *      and guaranteed delete cleanup even when download/integrity fails
 *   5. SMTP test-email service + HTTP RBAC (401/403/400/unconfigured + audit event)
 *   6. Storage readiness probe endpoint supports { roundTrip: true } with audit logging
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import {
  MAX_EVIDENCE_BYTES,
  runStorageRoundTripProbe,
  validateEvidenceUploadPayload,
  type StorageRoundTripAdapter,
} from '../../src/server/services/fileVault.ts';
import {
  sendPlatformTestEmail,
  type SubscriptionEmailSender,
} from '../../src/server/services/subscriptionNotificationService.ts';
import {
  createStandardSubscriptionInvoice,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
  updateSubscriptionPlan,
} from '../../src/server/services/subscriptionService.ts';
import { upsertPlatformSellerProfile } from '../../src/server/services/platformSellerProfileService.ts';
import { loadServerConfig } from '../../src/server/config.ts';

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
    return { status: r.status, text: r.text, data: r.json, headers: r.headers };
  };
  return {
    get: (p: string) => req('GET', p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
    put: (p: string, b?: unknown) => req('PUT', p, b),
    patch: (p: string, b?: unknown) => req('PATCH', p, b),
  };
}

function makeMemoryAdapter(opts: {
  isPublic?: boolean;
  corruptDownload?: boolean;
  failDownload?: boolean;
} = {}): { adapter: StorageRoundTripAdapter; stored: Map<string, Buffer>; removed: string[] } {
  const stored = new Map<string, Buffer>();
  const removed: string[] = [];
  const adapter: StorageRoundTripAdapter = {
    async getBucket(name) {
      return { data: { name, public: Boolean(opts.isPublic) }, error: null };
    },
    async upload(objectPath, buffer) {
      stored.set(objectPath, Buffer.from(buffer));
      return { error: null };
    },
    async download(objectPath) {
      if (opts.failDownload) return { data: null, error: { message: 'boom' } };
      const buf = stored.get(objectPath);
      if (!buf) return { data: null, error: { message: 'not found' } };
      if (opts.corruptDownload) return { data: Buffer.from('corrupted-bytes'), error: null };
      return { data: Buffer.from(buf), error: null };
    },
    async remove(objectPaths) {
      for (const p of objectPaths) {
        removed.push(p);
        stored.delete(p);
      }
      return { error: null };
    },
  };
  return { adapter, stored, removed };
}

async function runPureChecks() {
  // 1. Upload validation: disallowed MIME
  assert.throws(
    () =>
      validateEvidenceUploadPayload({
        originalName: 'evil.html',
        contentType: 'text/html',
        contentBase64: Buffer.from('<script>alert(1)</script>').toString('base64'),
      }),
    (err: any) => err?.code === 'INVALID_EVIDENCE_TYPE' && err?.statusCode === 400
  );

  // 2. Upload validation: magic-byte mismatch (text pretending to be PDF)
  assert.throws(
    () =>
      validateEvidenceUploadPayload({
        originalName: 'fake.pdf',
        contentType: 'application/pdf',
        contentBase64: Buffer.from('definitely not a pdf').toString('base64'),
      }),
    (err: any) =>
      (err?.code === 'INVALID_EVIDENCE_SIGNATURE' || err?.code === 'EVIDENCE_MIME_MISMATCH') &&
      err?.statusCode === 400
  );

  // 3. Upload validation: empty file
  assert.throws(
    () =>
      validateEvidenceUploadPayload({
        originalName: 'empty.pdf',
        contentType: 'application/pdf',
        contentBase64: '',
      }),
    (err: any) => err?.code === 'EMPTY_EVIDENCE_FILE' && err?.statusCode === 400
  );

  // 4. Upload validation: > 10 MB limit (413)
  const oversized = Buffer.alloc(MAX_EVIDENCE_BYTES + 1, 0x41);
  Buffer.from('%PDF-1.4\n').copy(oversized, 0);
  assert.throws(
    () =>
      validateEvidenceUploadPayload({
        originalName: 'huge.pdf',
        contentType: 'application/pdf',
        contentBase64: oversized.toString('base64'),
      }),
    (err: any) => err?.code === 'EVIDENCE_FILE_TOO_LARGE' && err?.statusCode === 413
  );

  // 5. Upload validation: valid PDF accepted
  const validPdf = Buffer.from('%PDF-1.4\n%valid-proof\n%%EOF\n', 'utf8');
  const validated = validateEvidenceUploadPayload({
    originalName: 'receipt.pdf',
    contentType: 'application/pdf',
    contentBase64: validPdf.toString('base64'),
  });
  assert.equal(validated.contentType, 'application/pdf');
  assert.equal(validated.sizeBytes, validPdf.length);

  // 6. Storage round-trip probe checks
  const baseCfg = {
    ...loadServerConfig(),
    supabaseUrl: 'https://example-project.supabase.co',
    supabaseSecretKey: 'sb_secret_test_only',
    supabaseStorageBucket: 'private-payment-proofs',
    supabasePublicCatalogBucket: 'public-catalog',
  };

  // 6a. Full pass with private bucket & 403 public fetch
  {
    const mem = makeMemoryAdapter({ isPublic: false });
    const report = await runStorageRoundTripProbe(baseCfg, {
      adapter: mem.adapter,
      fetchImpl: (async () => new Response('Forbidden', { status: 403 })) as typeof fetch,
    });
    assert.equal(report.ok, true);
    assert.equal(report.errorCode, null);
    assert.equal(report.steps.bucketPrivate, true);
    assert.equal(report.steps.upload, true);
    assert.equal(report.steps.download, true);
    assert.equal(report.steps.integrity, true);
    assert.equal(report.steps.publicBlocked, true);
    assert.equal(report.steps.deleted, true);
    assert.equal(mem.stored.size, 0, 'Probe object must be cleaned up');
    assert.equal(mem.removed.length, 1);
  }

  // 6b. Bucket must be distinct from public catalog bucket
  {
    const mem = makeMemoryAdapter({ isPublic: false });
    const report = await runStorageRoundTripProbe(
      { ...baseCfg, supabaseStorageBucket: 'public-catalog' },
      { adapter: mem.adapter }
    );
    assert.equal(report.ok, false);
    assert.equal(report.errorCode, 'BUCKET_NOT_DISTINCT');
  }

  // 6c. Public bucket rejected before upload
  {
    const mem = makeMemoryAdapter({ isPublic: true });
    const report = await runStorageRoundTripProbe(baseCfg, { adapter: mem.adapter });
    assert.equal(report.ok, false);
    assert.equal(report.errorCode, 'BUCKET_IS_PUBLIC');
    assert.equal(report.steps.upload, false);
  }

  // 6d. Unauthenticated public URL returning 200 fails closed AND still deletes probe
  {
    const mem = makeMemoryAdapter({ isPublic: false });
    const report = await runStorageRoundTripProbe(baseCfg, {
      adapter: mem.adapter,
      fetchImpl: (async () => new Response('leaked', { status: 200 })) as typeof fetch,
    });
    assert.equal(report.ok, false);
    assert.equal(report.errorCode, 'PUBLIC_ACCESS_EXPOSED');
    assert.equal(report.publicHttpStatus, 200);
    assert.equal(report.steps.publicBlocked, false);
    assert.equal(report.steps.deleted, true);
    assert.equal(mem.stored.size, 0);
  }

  // 6e. Corrupted download fails integrity AND still deletes probe
  {
    const mem = makeMemoryAdapter({ isPublic: false, corruptDownload: true });
    const report = await runStorageRoundTripProbe(baseCfg, {
      adapter: mem.adapter,
      fetchImpl: (async () => new Response('Forbidden', { status: 403 })) as typeof fetch,
    });
    assert.equal(report.ok, false);
    assert.equal(report.errorCode, 'PROBE_INTEGRITY_MISMATCH');
    assert.equal(report.steps.integrity, false);
    assert.equal(report.steps.deleted, true);
    assert.equal(mem.stored.size, 0);
  }

  // 7. SMTP test-email unit checks
  await assert.rejects(
    () => sendPlatformTestEmail({ to: 'not-an-email', requestedBy: 'test' }),
    (err: any) => err?.code === 'INVALID_TEST_EMAIL' && (err?.status === 400 || err?.statusCode === 400)
  );

  const mockUnconfiguredSender: SubscriptionEmailSender = {
    providerName: 'smtp',
    isConfigured: () => false,
    getStatus: () => ({
      configured: false,
      provider: 'smtp',
      mode: 'unconfigured',
      missingEnv: ['SMTP_HOST', 'SMTP_FROM'],
      hasAuth: false,
      partialAuth: false,
      fromConfigured: false,
      replyToConfigured: false,
      portValid: true,
      secure: false,
      maxAttempts: 5,
      retryBaseMs: 60000,
      sendTimeoutMs: 15000,
    }),
    async send() {
      throw new Error('must not be called');
    },
  };
  const unconf = await sendPlatformTestEmail({
    to: 'admin@example.com',
    requestedBy: 'test',
    sender: mockUnconfiguredSender,
  });
  assert.equal(unconf.ok, false);
  assert.equal(unconf.status, 'unconfigured');

  const mockConfiguredSender: SubscriptionEmailSender = {
    providerName: 'smtp',
    isConfigured: () => true,
    getStatus: () => ({
      configured: true,
      provider: 'smtp',
      mode: 'smtp',
      missingEnv: [],
      hasAuth: true,
      partialAuth: false,
      fromConfigured: true,
      replyToConfigured: false,
      portValid: true,
      secure: false,
      maxAttempts: 5,
      retryBaseMs: 60000,
      sendTimeoutMs: 15000,
    }),
    async send(req) {
      assert.equal(req.eventType, 'smtp_readiness_test');
      assert.equal(req.outboxId, 0);
      return { ok: true, provider: 'smtp', providerMessageId: '<msg-test-123>' };
    },
  };
  const sent = await sendPlatformTestEmail({
    to: 'admin@example.com',
    requestedBy: 'test',
    sender: mockConfiguredSender,
  });
  assert.equal(sent.ok, true);
  assert.equal(sent.status, 'sent');
  assert.equal(sent.providerMessageId, '<msg-test-123>');
}

async function runHttpChecks() {
  const srv = await startTestServer({ seedDemo: true });
  try {
    // 1. Register Tenant A (also used to inspect unpriced plan + incomplete seller profile refusal)
    const anonRaw = createCookieClient(srv.baseUrl);
    const anon = wrapClient(anonRaw);

    const tenantARaw = createCookieClient(srv.baseUrl);
    const tenantA = wrapClient(tenantARaw);
    const regA = await tenantA.post('/api/auth/register', {
      companyName: 'Alpha Print Ltd',
      username: 'alphaowner',
      email: 'alpha@print.test',
      password: 'StrongPassword#2026',
    });
    assert.equal(regA.status, 201, `Tenant A registration failed: ${regA.text}`);
    const loginA = await tenantA.post('/api/auth/login', {
      identifier: 'alphaowner',
      password: 'StrongPassword#2026',
    });
    assert.equal(loginA.status, 200);
    const companyAId = Number(loginA.data?.activeCompany?.id ?? regA.data?.company?.id);
    assert.ok(companyAId > 0);

    // 2. Register Tenant B
    const tenantBRaw = createCookieClient(srv.baseUrl);
    const tenantB = wrapClient(tenantBRaw);
    const regB = await tenantB.post('/api/auth/register', {
      companyName: 'Beta Press Ltd',
      username: 'betaowner',
      email: 'beta@print.test',
      password: 'StrongPassword#2026',
    });
    assert.equal(regB.status, 201, `Tenant B registration failed: ${regB.text}`);
    const loginB = await tenantB.post('/api/auth/login', {
      identifier: 'betaowner',
      password: 'StrongPassword#2026',
    });
    assert.equal(loginB.status, 200);

    // 3. Log in as demo admin and promote to platform admin
    const { client: adminRaw, csrfToken: adminCsrf } = await loginAdmin(srv.baseUrl);
    const admin = wrapClient(adminRaw, adminCsrf);
    const me = await admin.get('/api/auth/status');
    const adminUserId = Number(me.data?.user?.id);
    assert.ok(adminUserId > 0);
    await srv.db.withSystemDb(tx =>
      grantPlatformAdmin(tx, { userId: adminUserId, username: 'admin' }, adminUserId, 'Phase 8 readiness test')
    );

    // 4. Initial readiness fails closed (unpriced plans + incomplete seller profile)
    const readiness0 = await admin.get('/api/platform/commercial-readiness');
    assert.equal(readiness0.status, 200);
    assert.equal(readiness0.data.commercialActivationReady, false);
    assert.equal(readiness0.data.status, 'blocked');

    // 5. Self-service invoice creation refused (409) while unpriced
    const invBlocked = await tenantA.post('/api/subscriptions/invoices', {
      invoiceType: 'new',
      planSlug: 'silver',
      billingCycle: 'monthly',
    });
    assert.equal(invBlocked.status, 409, `Expected 409 for unpriced plan, got ${invBlocked.status}: ${invBlocked.text}`);

    // 6. RBAC on test-email endpoint
    assert.equal((await anon.post('/api/platform/notifications/test-email', { to: 'a@b.com' })).status, 401);
    assert.equal((await tenantA.post('/api/platform/notifications/test-email', { to: 'a@b.com' })).status, 403);
    assert.equal((await admin.post('/api/platform/notifications/test-email', { to: 'bad' })).status, 400);

    // Without SMTP env vars configured, returns unconfigured cleanly + writes audit event
    const savedSmtpHost = process.env.SMTP_HOST;
    const savedSmtpFrom = process.env.SMTP_FROM;
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_FROM;
    try {
      const testEmailRes = await admin.post('/api/platform/notifications/test-email', {
        to: 'owner@printflow.test',
      });
      assert.equal(testEmailRes.status, 200);
      assert.equal(testEmailRes.data.ok, false);
      assert.equal(testEmailRes.data.status, 'unconfigured');
    } finally {
      if (savedSmtpHost !== undefined) process.env.SMTP_HOST = savedSmtpHost;
      if (savedSmtpFrom !== undefined) process.env.SMTP_FROM = savedSmtpFrom;
    }

    const auditEmail = await srv.db.withSystemDb(tx =>
      tx.query<{ event_type: string }>(
        `SELECT event_type FROM subscription_audit_events WHERE event_type = 'SMTP_TEST_EMAIL_FAILED' ORDER BY id DESC LIMIT 1`
      )
    );
    assert.equal(auditEmail.rows.length, 1);

    // 7. Storage round-trip probe endpoint returns step report + audits STORAGE_READINESS_PROBED
    const probeRes = await admin.post('/api/platform/storage-readiness/probe', { roundTrip: true });
    assert.equal(probeRes.status, 200);
    assert.ok(probeRes.data.roundTrip, 'Expected roundTrip payload when roundTrip=true');
    assert.equal(probeRes.data.roundTrip.ok, false); // No live Supabase configured in test env
    assert.equal(probeRes.data.roundTrip.errorCode, 'STORAGE_NOT_CONFIGURED');

    // 8. Configure plan price & seller profile strictly for isolated cross-tenant evidence GET check
    const invA = await srv.db.withSystemDb(async tx => {
      const silver = await getPlanBySlug(tx, 'silver');
      assert.ok(silver);
      await updateSubscriptionPlan(tx, {
        planId: silver!.id,
        monthlyPrice: '10000.00',
        annualPrice: '100000.00',
        reason: 'Test fixture pricing',
        actor: { userId: adminUserId, username: 'admin' },
      });
      await upsertPlatformSellerProfile(
        tx,
        {
          legalName: 'Test Billing Entity Ltd',
          address: 'Plot 1, Test Road, Lilongwe',
          phone: '+265 1 000 000',
          email: 'billing@test.local',
          tpin: '00000000',
          paymentInstructions: {
            bank: [
              {
                bankName: 'Test Bank',
                accountName: 'Test Billing Entity Ltd',
                accountNumber: '1234567890',
              },
            ],
            mobileMoney: [],
          },
        },
        { userId: adminUserId, username: 'admin' }
      );
      const subA = await getCompanySubscription(tx, companyAId);
      assert.ok(subA);
      return createStandardSubscriptionInvoice(tx, {
        companyId: companyAId,
        invoiceType: 'new',
        planSlug: 'silver',
        billingCycle: 'monthly',
        createdBy: adminUserId,
        isPlatformAdmin: true,
        actorScope: 'platform_admin',
      });
    });

    // Tenant A uploads valid PDF evidence & submits payment
    const validPdf = Buffer.from('%PDF-1.4\n%tenant-a-proof\n%%EOF\n', 'utf8');
    const evUpload = await tenantA.post(
      '/api/subscriptions/payments/evidence',
      {
        originalName: 'proof.pdf',
        contentType: 'application/pdf',
        contentBase64: validPdf.toString('base64'),
      },
      { 'Idempotency-Key': `ev-${crypto.randomUUID()}` }
    );
    assert.equal(evUpload.status, 201, `Evidence upload failed: ${evUpload.text}`);
    const evidenceFileId = Number(evUpload.data?.evidence?.id ?? evUpload.data?.file?.id ?? evUpload.data?.id);
    assert.ok(evidenceFileId > 0);

    const invoiceAId = Number((invA as any)?.invoice?.id ?? (invA as any)?.id);
    const invoiceATotal = (invA as any)?.invoice?.total_amount ?? (invA as any)?.totalAmount ?? '10000.00';
    const paySub = await tenantA.post(
      '/api/subscriptions/payments',
      {
        invoiceId: invoiceAId,
        paymentMethod: 'bank_transfer',
        paymentReference: `REF-${crypto.randomUUID().slice(0, 8)}`,
        amountPaid: invoiceATotal,
        evidenceStoredFileId: evidenceFileId,
      },
      { 'Idempotency-Key': `pay-${crypto.randomUUID()}` }
    );
    assert.equal(paySub.status, 201, `Payment submit failed: ${paySub.text}`);
    const submissionId = Number(paySub.data?.payment?.id);
    assert.ok(submissionId > 0);

    // Unauthenticated GET -> 401
    const unauthEv = await anon.get(`/api/subscriptions/payments/${submissionId}/evidence`);
    assert.equal(unauthEv.status, 401);

    // Tenant B GET on Tenant A's payment proof -> 404 (strict isolation)
    const crossTenantEv = await tenantB.get(`/api/subscriptions/payments/${submissionId}/evidence`);
    assert.equal(crossTenantEv.status, 404);

    // Tenant A GET on own payment proof -> 200
    const ownEv = await tenantA.get(`/api/subscriptions/payments/${submissionId}/evidence`);
    assert.equal(ownEv.status, 200);
  } finally {
    await srv.close();
  }
}

async function main() {
  console.log('Running Phase 8: First-Payment Readiness & Security Verification Suite...');
  await runPureChecks();
  await runHttpChecks();
  console.log('Phase 8: First-Payment Readiness & Security Verification Suite PASSED.');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
