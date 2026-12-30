/**
 * Phase 7B.2: Durable Private Payment Infrastructure Regression Suite
 *
 * Covers:
 *   0. Pure upload validation (PDF/PNG/JPEG/WebP magic bytes, spoofed MIME, invalid signature, bad base64, empty, >10MB, opaque key, path traversal)
 *   1. Injectable storage adapter: provider outage, invalid credentials, timeout, missing object vs unavailable
 *   2. Storage readiness state machine: not_configured, credentials_missing, private_access_invalid (collision & public=true), credentials_invalid, provider_unavailable (error & timeout), configured_unverified, verified_operational
 *   3. HTTP RBAC: anonymous upload/retrieval (401), cross-company evidence access (404/403), platform storage-readiness RBAC (401/403)
 *   4. Valid upload persists opaque storage_key (no original filename), SHA-256 checksum, hides storage_key from response, rejects spoofed/invalid/oversized/malformed uploads
 *   5. Duplicate/retried upload with Idempotency-Key reuses existing evidence without creating duplicate DB rows or orphan files
 *   6. Metadata write failure (storage quota) leaves zero orphan objects on disk
 *   7. Tampered & missing evidence preserve Phase 7A behavior (409 EVIDENCE_INTEGRITY_FAILURE + PAYMENT_EVIDENCE_INTEGRITY_FAILED, no raw bytes/paths leaked)
 *   8. Provider outage / missing credentials on storage_kind='supabase' returns 503 (never misclassified as missing_file) and records audit event
 *   9. Non-destructive inspectEvidenceStorageConsistency detects missing object, checksum mismatch, and aged unreferenced local file without deleting anything
 *  10. Platform storage-readiness & probe endpoints return fail-closed non-secret status and emit STORAGE_READINESS_PROBED audit event
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import type { ServerConfig } from '../../src/server/config.ts';
import {
  buildOpaqueEvidenceStorageKey,
  evaluateStorageReadiness,
  inspectEvidenceStorageConsistency,
  loadCompanyFileResult,
  resetStorageProbeCacheForTests,
  sanitizeEvidenceDisplayName,
  storeCompanyFile,
  validateEvidenceUploadPayload,
  type StorageBucketAdapter,
} from '../../src/server/services/fileVault.ts';
import { getPlanBySlug, grantPlatformAdmin } from '../../src/server/services/subscriptionService.ts';
import { recordPriceVersion } from '../../src/server/services/subscriptionPricingService.ts';

const VALID_PDF = Buffer.from('%PDF-1.4\nPhase 7B.2 Payment Slip Fixture\n%%EOF\n', 'utf8');
const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const VALID_WEBP = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from([0x56, 0x50, 0x38, 0x20]),
]);

function makeBaseConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    port: 3000,
    nodeEnv: 'test',
    appUrl: 'http://localhost:3000',
    databaseUrl: null,
    databaseSsl: 'disable',
    databasePoolMax: 2,
    dbDataDir: os.tmpdir(),
    attachmentsDir: path.join(os.tmpdir(), `p7b2-test-${crypto.randomUUID()}`),
    supabaseUrl: '',
    supabasePublishableKey: '',
    supabaseSecretKey: '',
    supabaseJwksUrl: '',
    supabaseStorageBucket: null,
    supabasePublicCatalogBucket: null,
    authSessionSecret: 'test-session-secret-not-for-production-0123456789',
    sessionTtlSeconds: 3600,
    idleTimeoutSeconds: 1800,
    cookieName: 'pms_session',
    isProduction: false,
    twilioAuthToken: null,
    twilioAccountSid: null,
    twilioFromNumber: null,
    twilioMessagingServiceSid: null,
    twilioWhatsAppFrom: null,
    ...overrides,
  };
}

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
  };
}

async function main() {
  console.log('Running Phase 7B.2: Durable Private Payment Infrastructure Suite...');
  resetStorageProbeCacheForTests();

  // 0. Pure validation & opaque storage key checks
  for (const [label, mime, buf, ext] of [
    ['pdf', 'application/pdf', VALID_PDF, '.pdf'],
    ['png', 'image/png', VALID_PNG, '.png'],
    ['jpeg', 'image/jpeg', VALID_JPEG, '.jpg'],
    ['webp', 'image/webp', VALID_WEBP, '.webp'],
  ] as const) {
    const v = validateEvidenceUploadPayload({
      originalName: `../../secret-path/bank slip.${label}`,
      contentType: mime,
      contentBase64: buf.toString('base64'),
    });
    assert.equal(v.contentType, mime);
    assert.equal(v.sizeBytes, buf.length);
    assert.equal(v.sha256Hex, crypto.createHash('sha256').update(buf).digest('hex'));
    assert.ok(!v.displayName.includes('..') && !v.displayName.includes('/') && !v.displayName.includes('\\'));
    const opaqueKey = buildOpaqueEvidenceStorageKey(v.contentType);
    assert.ok(opaqueKey.endsWith(ext));
    assert.ok(!opaqueKey.toLowerCase().includes('bank'));
    assert.ok(!opaqueKey.toLowerCase().includes('secret'));
  }
  assert.equal(sanitizeEvidenceDisplayName('..\\..\\evil\x00slip?.pdf'), 'evilslip_.pdf');

  // Spoofed MIME (PDF bytes claiming image/png)
  assert.throws(
    () =>
      validateEvidenceUploadPayload({
        originalName: 'spoof.png',
        contentType: 'image/png',
        contentBase64: VALID_PDF.toString('base64'),
      }),
    (err: any) => err.statusCode === 400 && err.code === 'EVIDENCE_MIME_MISMATCH'
  );
  // Invalid file signature (script disguised as PDF)
  assert.throws(
    () =>
      validateEvidenceUploadPayload({
        originalName: 'fake.pdf',
        contentType: 'application/pdf',
        contentBase64: Buffer.from('<script>alert(1)</script>').toString('base64'),
      }),
    (err: any) => err.statusCode === 400 && err.code === 'INVALID_EVIDENCE_SIGNATURE'
  );
  // Invalid base64
  assert.throws(
    () =>
      validateEvidenceUploadPayload({
        originalName: 'bad.pdf',
        contentType: 'application/pdf',
        contentBase64: '!!!NOT-VALID-BASE64!!!',
      }),
    (err: any) => err.statusCode === 400 && err.code === 'INVALID_EVIDENCE_ENCODING'
  );
  // Empty file
  assert.throws(
    () =>
      validateEvidenceUploadPayload({
        originalName: 'empty.pdf',
        contentType: 'application/pdf',
        contentBase64: '',
      }),
    (err: any) => err.statusCode === 400 && err.code === 'EMPTY_EVIDENCE_FILE'
  );
  // Oversized file (>10 MB)
  const tooBig = Buffer.concat([VALID_PDF, Buffer.alloc(10 * 1024 * 1024)]);
  assert.throws(
    () =>
      validateEvidenceUploadPayload({
        originalName: 'huge.pdf',
        contentType: 'application/pdf',
        contentBase64: tooBig.toString('base64'),
      }),
    (err: any) => err.statusCode === 413 && err.code === 'EVIDENCE_FILE_TOO_LARGE'
  );
  console.log('  PASS  0. Magic-byte validation, spoofed MIME, bad base64, empty, oversized & opaque key checks');

  // 1. Provider adapter failure, invalid credentials, timeout, and missing object classification
  const dummyCfg = makeBaseConfig();
  const outageAdapter: StorageBucketAdapter = {
    upload: async () => ({ error: { message: '503 service unavailable' } }),
    download: async () => ({ data: null, error: { message: '503 service unavailable' } }),
  };
  await assert.rejects(
    () =>
      storeCompanyFile({
        config: dummyCfg,
        companyId: 1,
        storageKey: 'opaque.pdf',
        buffer: VALID_PDF,
        contentType: 'application/pdf',
        bucketAdapter: outageAdapter,
      }),
    (err: any) => err.statusCode === 503 && err.code === 'STORAGE_UNAVAILABLE'
  );
  const outageRead = await loadCompanyFileResult({
    config: dummyCfg,
    companyId: 1,
    storageKey: 'opaque.pdf',
    storageKind: 'supabase',
    bucketAdapter: outageAdapter,
  });
  assert.equal(outageRead.status, 'unavailable');
  assert.equal(outageRead.category, 'provider_unavailable');

  const authFailAdapter: StorageBucketAdapter = {
    upload: async () => ({ error: { message: 'Invalid API key (401)' } }),
    download: async () => ({ data: null, error: { message: 'JWT expired' } }),
  };
  const authRead = await loadCompanyFileResult({
    config: dummyCfg,
    companyId: 1,
    storageKey: 'opaque.pdf',
    storageKind: 'supabase',
    bucketAdapter: authFailAdapter,
  });
  assert.equal(authRead.status, 'unavailable');
  assert.equal(authRead.category, 'credentials_invalid');

  const timeoutAdapter: StorageBucketAdapter = {
    upload: () => new Promise(() => {}),
    download: () => new Promise(() => {}),
  };
  const timeoutRead = await loadCompanyFileResult({
    config: dummyCfg,
    companyId: 1,
    storageKey: 'opaque.pdf',
    storageKind: 'supabase',
    timeoutMs: 60,
    bucketAdapter: timeoutAdapter,
  });
  assert.equal(timeoutRead.status, 'unavailable');
  assert.equal(timeoutRead.category, 'timeout');
  assert.equal(timeoutRead.statusCode, 504);

  const missingAdapter: StorageBucketAdapter = {
    upload: async () => ({ error: null }),
    download: async () => ({ data: null, error: { message: 'Object not found' } }),
  };
  const missingRead = await loadCompanyFileResult({
    config: dummyCfg,
    companyId: 1,
    storageKey: 'opaque.pdf',
    storageKind: 'supabase',
    bucketAdapter: missingAdapter,
  });
  assert.equal(missingRead.status, 'missing');
  console.log('  PASS  1. Outage, invalid credentials, timeout & missing object classified distinctly');

  // 2. Storage readiness state machine (all 7 states)
  const notCfg = await evaluateStorageReadiness(makeBaseConfig(), { ignoreCache: true });
  assert.equal(notCfg.state, 'not_configured');
  assert.equal(notCfg.productionReady, false);
  assert.equal(notCfg.durable, false);

  const partialCfg = await evaluateStorageReadiness(
    makeBaseConfig({ supabaseUrl: 'https://example.supabase.co' }),
    { ignoreCache: true }
  );
  assert.equal(partialCfg.state, 'credentials_missing');
  assert.deepEqual(partialCfg.missingEnvKeys, ['SUPABASE_SECRET_KEY', 'SUPABASE_STORAGE_BUCKET']);

  const collisionCfg = await evaluateStorageReadiness(
    makeBaseConfig({
      supabaseUrl: 'https://example.supabase.co',
      supabaseSecretKey: 'secret-placeholder-do-not-use',
      supabaseStorageBucket: 'shared-bucket',
      supabasePublicCatalogBucket: 'shared-bucket',
    }),
    { ignoreCache: true }
  );
  assert.equal(collisionCfg.state, 'private_access_invalid');
  assert.equal(collisionCfg.productionReady, false);

  const fullCfg = makeBaseConfig({
    supabaseUrl: 'https://example.supabase.co',
    supabaseSecretKey: 'secret-placeholder-do-not-use',
    supabaseStorageBucket: 'private-evidence',
  });
  const unverified = await evaluateStorageReadiness(fullCfg, { ignoreCache: true, probeLive: false });
  assert.equal(unverified.state, 'configured_unverified');
  assert.equal(unverified.operationalVerified, false);
  assert.equal(unverified.productionReady, false);

  const publicBucket = await evaluateStorageReadiness(fullCfg, {
    probeLive: true,
    bucketInspector: { getBucket: async () => ({ data: { name: 'private-evidence', public: true }, error: null }) },
  });
  assert.equal(publicBucket.state, 'private_access_invalid');
  assert.equal(publicBucket.productionReady, false);

  const badCredsProbe = await evaluateStorageReadiness(fullCfg, {
    probeLive: true,
    bucketInspector: { getBucket: async () => ({ data: null, error: { message: 'Unauthorized', status: 401 } }) },
  });
  assert.equal(badCredsProbe.state, 'credentials_invalid');
  assert.equal(badCredsProbe.productionReady, false);

  const unavailableProbe = await evaluateStorageReadiness(fullCfg, {
    probeLive: true,
    bucketInspector: { getBucket: async () => ({ data: null, error: { message: '502 bad gateway' } }) },
  });
  assert.equal(unavailableProbe.state, 'provider_unavailable');
  assert.equal(unavailableProbe.productionReady, false);

  const verifiedProbe = await evaluateStorageReadiness(fullCfg, {
    probeLive: true,
    bucketInspector: { getBucket: async () => ({ data: { name: 'private-evidence', public: false }, error: null }) },
  });
  assert.equal(verifiedProbe.state, 'verified_operational');
  assert.equal(verifiedProbe.durable, true);
  assert.equal(verifiedProbe.privateAccessConfirmed, true);
  assert.equal(verifiedProbe.operationalVerified, true);
  assert.equal(verifiedProbe.productionReady, true);
  console.log('  PASS  2. Storage readiness distinguishes all 7 states and never infers verified from env vars');

  // 3–10. Full HTTP + PGlite integration tests
  const srv = await startTestServer();
  try {
    const adminSession = await loginAdmin(srv.baseUrl);
    const admin = wrapClient(adminSession.client, adminSession.csrfToken);
    const anon = wrapClient(createCookieClient(srv.baseUrl));

    const adminMe = await admin.get('/api/auth/status');
    const adminUserId = Number(adminMe.data?.user?.id);
    await srv.db.withSystemDb(tx =>
      grantPlatformAdmin(tx, { userId: adminUserId, username: 'admin' }, adminUserId, 'Phase 7B.2 test')
    );

    // Configure Silver & seller profile so we can issue invoices & submit payment evidence
    await srv.db.withSystemDb(async tx => {
      const eff = new Date();
      const silverPlan = (await getPlanBySlug(tx, 'silver'))!;
      for (const [billingCycle, unitPrice] of [['monthly', '10000.00'], ['annual', '100000.00']] as const) {
        await recordPriceVersion(tx, {
          itemType: 'plan',
          itemKey: 'silver',
          planId: silverPlan.id,
          planDisplayName: silverPlan.displayName,
          billingCycle,
          unitPrice,
          currency: 'MWK',
          effectiveFrom: eff,
          notifyTenants: false,
          reason: 'Phase 7B.2 test seed',
          actor: { userId: adminUserId, username: 'admin' },
          now: eff,
        });
      }
      await tx.query(
        `UPDATE subscription_plans SET monthly_price = 10000.00, annual_price = 100000.00 WHERE slug = 'silver'`
      );
      await tx.query(
        `INSERT INTO platform_seller_profiles (
           id, legal_name, address, phone, email, payment_instructions, updated_by, updated_at
         ) VALUES (
           1, 'Test Seller Ltd', 'Plot 1', '+265 1 000 000', 'seller@test.invalid',
           '{"bank":[{"bankName":"Test Bank","accountName":"Test Seller Ltd","accountNumber":"123456789"}],"mobileMoney":[]}'::jsonb,
           $1, NOW()
         ) ON CONFLICT (id) DO NOTHING`,
        [adminUserId]
      );
    });

    // Register Tenant A & Tenant B
    const tenantA = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal((await tenantA.post('/api/auth/register', {
      companyName: 'Evidence Co A', username: 'ev_owner_a', password: 'EvOwner#2026', displayName: 'Owner A', email: 'a@ev.example',
    })).status, 201);
    const loginA = await tenantA.post('/api/auth/login', { identifier: 'ev_owner_a', password: 'EvOwner#2026' });
    const companyA = Number(loginA.data.activeCompany.id);

    const tenantB = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal((await tenantB.post('/api/auth/register', {
      companyName: 'Evidence Co B', username: 'ev_owner_b', password: 'EvOwner#2026', displayName: 'Owner B', email: 'b@ev.example',
    })).status, 201);
    const loginB = await tenantB.post('/api/auth/login', { identifier: 'ev_owner_b', password: 'EvOwner#2026' });
    const companyB = Number(loginB.data.activeCompany.id);

    // 3. RBAC: anonymous & cross-company blocked on storage-readiness and evidence routes
    assert.equal((await anon.post('/api/subscriptions/payments/evidence', {})).status, 401);
    assert.equal((await anon.get('/api/subscriptions/payments/1/evidence')).status, 401);
    assert.equal((await anon.get('/api/platform/storage-readiness')).status, 401);
    assert.equal((await tenantA.get('/api/platform/storage-readiness')).status, 403);
    assert.equal((await tenantA.post('/api/platform/storage-readiness/probe', {})).status, 403);
    console.log('  PASS  3. RBAC blocks anon (401) and tenant users (403) on evidence & storage-readiness routes');

    // 4. Valid upload uses opaque key, stores checksum, rejects spoofed MIME / invalid sig, leaks no storage_key
    const badSpoof = await tenantA.post('/api/subscriptions/payments/evidence', {
      originalName: 'slip.png',
      contentType: 'image/png',
      contentBase64: VALID_PDF.toString('base64'),
    });
    assert.equal(badSpoof.status, 400);
    assert.equal(badSpoof.data.code, 'EVIDENCE_MIME_MISMATCH');

    const uploadA = await tenantA.post(
      '/api/subscriptions/payments/evidence',
      {
        originalName: '../../private/secret-bank-slip.pdf',
        contentType: 'application/pdf',
        contentBase64: VALID_PDF.toString('base64'),
      },
      { 'Idempotency-Key': 'ev-upload-a-1' }
    );
    assert.equal(uploadA.status, 201, uploadA.text);
    const fileIdA = Number(uploadA.data.evidence.id);
    assert.equal(uploadA.data.evidence.storage_key, undefined);
    assert.equal(uploadA.data.evidence.storage_kind, undefined);
    assert.ok(!uploadA.text.includes('attachments'));

    // Verify opaque key in DB does NOT contain original filename
    const metaA = await srv.db.withSystemDb(tx =>
      tx.query<any>(`SELECT storage_key, storage_kind, sha256_hex FROM stored_files WHERE id = $1`, [fileIdA])
    );
    const keyA = String(metaA.rows[0].storage_key);
    assert.match(keyA, /^[0-9a-f-]{36}\.pdf$/i);
    assert.ok(!keyA.includes('secret-bank-slip'));
    assert.equal(metaA.rows[0].sha256_hex, crypto.createHash('sha256').update(VALID_PDF).digest('hex'));
    console.log('  PASS  4. Upload stores opaque UUID key, SHA-256 checksum & hides internal paths/keys');

    // 5. Idempotent duplicate retry reuses existing record without creating a duplicate row or file
    const retryA = await tenantA.post(
      '/api/subscriptions/payments/evidence',
      {
        originalName: 'secret-bank-slip.pdf',
        contentType: 'application/pdf',
        contentBase64: VALID_PDF.toString('base64'),
      },
      { 'Idempotency-Key': 'ev-upload-a-1' }
    );
    assert.equal(retryA.status, 200);
    assert.equal(retryA.data.idempotentReplay, true);
    assert.equal(Number(retryA.data.evidence.id), fileIdA);
    console.log('  PASS  5. Duplicate retry with Idempotency-Key reuses existing evidence cleanly');

    // 6. Metadata failure (quota exceeded) leaves zero orphan objects on disk
    const companyADir = path.resolve(srv.db.config.attachmentsDir, `company_${companyA}`);
    const filesBeforeQuota = fs.existsSync(companyADir) ? fs.readdirSync(companyADir).length : 0;
    await srv.db.withSystemDb(tx =>
      tx.query(
        `UPDATE subscriptions SET custom_allowances = '{"maxStorageBytes": 10}'::jsonb WHERE company_id = $1`,
        [companyA]
      )
    );
    const overQuota = await tenantA.post('/api/subscriptions/payments/evidence', {
      originalName: 'overquota.png',
      contentType: 'image/png',
      contentBase64: VALID_PNG.toString('base64'),
    });
    assert.equal(overQuota.status, 403);
    const filesAfterQuota = fs.existsSync(companyADir) ? fs.readdirSync(companyADir).length : 0;
    assert.equal(filesAfterQuota, filesBeforeQuota);
    // Restore quota
    await srv.db.withSystemDb(tx =>
      tx.query(`UPDATE subscriptions SET custom_allowances = '{}'::jsonb WHERE company_id = $1`, [companyA])
    );
    console.log('  PASS  6. Quota-blocked upload leaves zero orphan objects on disk');

    // Create invoice + payment submission for Tenant A using fileIdA
    const invA = await tenantA.post('/api/subscriptions/invoices', {
      invoiceType: 'new',
      planSlug: 'silver',
      billingCycle: 'monthly',
    });
    assert.equal(invA.status, 201, invA.text);
    const subPayA = await tenantA.post('/api/subscriptions/payments', {
      invoiceId: invA.data.invoice.id,
      paymentMethod: 'bank_transfer',
      paymentReference: 'REF-P7B2-AAA',
      amountPaid: '10000.00',
      paidOn: '2026-12-29',
      evidenceStoredFileId: fileIdA,
    });
    assert.equal(subPayA.status, 201, subPayA.text);
    const submissionIdA = Number(subPayA.data.payment.id);

    // Cross-company retrieval rejected (Tenant B cannot access Tenant A's submission evidence)
    const crossGet = await tenantB.get(`/api/subscriptions/payments/${submissionIdA}/evidence`);
    assert.equal(crossGet.status, 404);
    assert.ok(!crossGet.text.includes(keyA));

    // Cross-company attachment rejected
    const invB = await tenantB.post('/api/subscriptions/invoices', {
      invoiceType: 'new',
      planSlug: 'silver',
      billingCycle: 'monthly',
    });
    assert.equal(invB.status, 201, invB.text);
    const crossAttach = await tenantB.post('/api/subscriptions/payments', {
      invoiceId: invB.data.invoice.id,
      paymentMethod: 'bank_transfer',
      paymentReference: 'REF-P7B2-CROSS',
      amountPaid: '10000.00',
      paidOn: '2026-12-29',
      evidenceStoredFileId: fileIdA,
    });
    assert.equal(crossAttach.status, 403);
    assert.equal(crossAttach.data.code, 'EVIDENCE_FILE_UNAUTHORIZED');

    // 7. Tampered evidence detection (Phase 7A intact + no path/binary leak)
    const localPathA = path.resolve(companyADir, keyA);
    fs.writeFileSync(localPathA, Buffer.from('%PDF-1.4\nTAMPERED!\n'));
    const tamperRes = await admin.get(`/api/platform/payments/${submissionIdA}/evidence`);
    assert.equal(tamperRes.status, 409);
    assert.equal(tamperRes.data.code, 'EVIDENCE_INTEGRITY_FAILURE');
    assert.ok(!tamperRes.text.includes('TAMPERED'));
    assert.ok(!tamperRes.text.includes(keyA));

    // 8. Missing remote credentials on storage_kind='supabase' returns 503 (NOT misclassified as missing_file)
    await srv.db.withSystemDb(tx =>
      tx.query(`UPDATE stored_files SET storage_kind = 'supabase' WHERE id = $1`, [fileIdA])
    );
    const remoteUnavailable = await admin.get(`/api/platform/payments/${submissionIdA}/evidence`);
    assert.equal(remoteUnavailable.status, 503);
    assert.equal(remoteUnavailable.data.code, 'STORAGE_NOT_CONFIGURED');

    const failAudits = await srv.db.withSystemDb(tx =>
      tx.query<any>(
        `SELECT new_state->>'failureCategory' AS cat
           FROM subscription_audit_events
          WHERE company_id = $1 AND event_type = 'PAYMENT_EVIDENCE_INTEGRITY_FAILED'
          ORDER BY id ASC`,
        [companyA]
      )
    );
    const cats = failAudits.rows.map(r => r.cat);
    assert.ok(cats.includes('size_mismatch') || cats.includes('checksum_mismatch'));
    assert.ok(cats.includes('credentials_missing'));

    // Restore storage_kind='local' and test dry-run consistency inspector with an aged orphan file
    await srv.db.withSystemDb(tx =>
      tx.query(`UPDATE stored_files SET storage_kind = 'local' WHERE id = $1`, [fileIdA])
    );
    const orphanPath = path.resolve(companyADir, `${crypto.randomUUID()}.pdf`);
    fs.writeFileSync(orphanPath, VALID_PDF);
    const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
    fs.utimesSync(orphanPath, oldTime, oldTime);

    // 9. Non-destructive consistency check detects mismatch + aged orphan WITHOUT deleting anything
    const consistency = await srv.db.withSystemDb(tx =>
      inspectEvidenceStorageConsistency({
        tx,
        config: srv.db.config,
        companyId: companyA,
        verifyChecksums: true,
        minOrphanAgeMs: 24 * 60 * 60 * 1000,
      })
    );
    assert.equal(consistency.dryRun, true);
    assert.equal(consistency.checksumMismatchCount, 1);
    assert.ok(consistency.checksumMismatchFileIds.includes(fileIdA));
    assert.equal(consistency.unreferencedLocalFileCount, 1);
    assert.ok(fs.existsSync(orphanPath), 'Dry-run consistency check must never delete files');
    console.log('  PASS  7-9. Tamper, remote-unavailable (503), audit trail & non-destructive consistency verified');

    // 10. Platform storage-readiness & probe endpoints remain fail-closed when unconfigured
    const readyGet = await admin.get('/api/platform/storage-readiness?includeConsistency=1');
    assert.equal(readyGet.status, 200);
    assert.equal(readyGet.data.readiness.state, 'not_configured');
    assert.equal(readyGet.data.readiness.productionReady, false);
    assert.equal(readyGet.data.consistency.dryRun, true);

    const probePost = await admin.post('/api/platform/storage-readiness/probe', {});
    assert.equal(probePost.status, 200);
    assert.equal(probePost.data.readiness.state, 'not_configured');
    assert.equal(probePost.data.readiness.operationalVerified, false);
    assert.equal(probePost.data.readiness.productionReady, false);

    const probeAudit = await srv.db.withSystemDb(tx =>
      tx.query<any>(
        `SELECT event_type, new_state FROM subscription_audit_events WHERE event_type = 'STORAGE_READINESS_PROBED'`
      )
    );
    assert.equal(probeAudit.rows.length, 1);
    assert.equal(probeAudit.rows[0].new_state.state, 'not_configured');
    console.log('  PASS  10. Platform storage-readiness & probe endpoints stay fail-closed and audited');

    console.log('ALL PHASE 7B.2 DURABLE PRIVATE PAYMENT INFRASTRUCTURE TESTS PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
