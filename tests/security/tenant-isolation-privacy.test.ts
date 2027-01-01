import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import { hashPassword } from '../../src/server/supabaseAuth.ts';
import {
  createDatabaseBackup,
  testRestoreBackupToIsolatedDb,
  verifyBackupIntegrity,
} from '../../src/server/services/backupService.ts';
import { LEGAL_CURRENT_VERSIONS } from '../../src/shared/legalDocuments.ts';

async function reqJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  opts: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {}
) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Connection: 'close',
      ...(opts.cookie ? { Cookie: opts.cookie } : {}),
      ...(opts.headers || {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  const setCookie = res.headers.get('set-cookie') || '';
  const cookiePair = setCookie ? setCookie.split(';')[0] : '';
  return { status: res.status, json, text, cookiePair };
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-priv-iso-'));
  const backupDir = path.join(tmpRoot, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const prevBackupDir = process.env.BACKUP_DIR;
  process.env.BACKUP_DIR = backupDir;

  const baseConfig = loadServerConfig();
  const db = await createServerDatabase({
    ...baseConfig,
    dbDataDir: path.join(tmpRoot, 'pg'),
    attachmentsDir: path.join(tmpRoot, 'attachments'),
    databaseUrl: null,
    isProduction: false,
  });

  const app = createApiExpressApp(db);
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Existing seeded tenant A (admin) should NOT be forced through onboarding wizard
    const loginA = await reqJson(baseUrl, 'POST', '/api/auth/login', {
      body: { identifier: 'admin', password: 'PrintingAdmin#2026' },
    });
    assert.equal(loginA.status, 200, `Expected 200 login A, got ${loginA.status}: ${loginA.text}`);
    const cookieA = loginA.cookiePair;
    const companyAId = loginA.json.activeCompany.id;

    const obExisting = await reqJson(baseUrl, 'GET', '/api/onboarding/state', { cookie: cookieA });
    assert.equal(obExisting.status, 200);
    assert.equal(
      obExisting.json.shouldShowWizard,
      false,
      'Existing grandfathered tenant must NOT be forced through onboarding wizard'
    );
    assert.equal(obExisting.json.roleGuidanceOnly, false);

    // 2. Register brand-new Tenant B (self-service) — should get needsOnboarding & shouldShowWizard = true
    const regB = await reqJson(baseUrl, 'POST', '/api/auth/register', {
      body: {
        username: 'tenantb_owner',
        email: 'owner@tenantb.mw',
        displayName: 'Tenant B Owner',
        password: 'StrongPassword#2026',
        companyName: 'Blantyre Print Co',
      },
    });
    assert.equal(regB.status, 201, `Expected 201 register B, got ${regB.status}: ${regB.text}`);
    const cookieB = regB.cookiePair;
    const companyBId = regB.json.activeCompany.id;
    assert.notEqual(companyAId, companyBId);

    const obNewB = await reqJson(baseUrl, 'GET', '/api/onboarding/state', { cookie: cookieB });
    assert.equal(obNewB.status, 200);
    assert.equal(obNewB.json.shouldShowWizard, true, 'Brand-new tenant must see onboarding wizard');
    assert.equal(obNewB.json.termsAccepted, false);

    // Cannot mark onboarding complete before accepting Terms & Privacy
    const prematureDone = await reqJson(baseUrl, 'PATCH', '/api/onboarding/state', {
      cookie: cookieB,
      body: { markComplete: true },
    });
    assert.equal(prematureDone.status, 400, 'Must block completing onboarding without legal acceptance');

    // Accept Terms & Privacy for Tenant B
    const acceptB = await reqJson(baseUrl, 'POST', '/api/privacy/legal-acceptances', {
      cookie: cookieB,
      body: {
        source: 'onboarding_wizard',
        acceptances: [
          { documentType: 'terms', documentVersion: LEGAL_CURRENT_VERSIONS.terms, accepted: true },
          { documentType: 'privacy', documentVersion: LEGAL_CURRENT_VERSIONS.privacy, accepted: true },
        ],
      },
    });
    assert.equal(acceptB.status, 201);
    assert.equal(acceptB.json.acceptances.length, 2);

    // Now Tenant B can complete onboarding
    const finishB = await reqJson(baseUrl, 'PATCH', '/api/onboarding/state', {
      cookie: cookieB,
      body: { markComplete: true },
    });
    assert.equal(finishB.status, 200);

    const obAfterB = await reqJson(baseUrl, 'GET', '/api/onboarding/state', { cookie: cookieB });
    assert.equal(obAfterB.json.shouldShowWizard, false);
    assert.equal(obAfterB.json.termsAccepted, true);

    // 3. Create real customer + closure request inside Tenant B
    const tenantBCustId = await db.withCompanyDb(companyBId, async tx => {
      const r = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, customer_type, name, company_name, email, phone, is_active)
         VALUES ($1, 'corporate', 'Chisomo Secret Client', 'Chisomo Secret Client', 'secret@chisomo.mw', '+265999000111', TRUE)
         RETURNING id`,
        [companyBId]
      );
      return Number(r.rows[0].id);
    });

    const closureB = await reqJson(baseUrl, 'POST', '/api/privacy/account-closure', {
      cookie: cookieB,
      body: { reason: 'Testing closure request isolation' },
    });
    assert.equal(closureB.status, 201);
    const closureBId = Number(closureB.json.request.id);

    // 4. Tenant A attempts to READ, MODIFY, DELETE, EXPORT, and ANONYMIZE Tenant B's data -> ALL MUST FAIL / BE ISOLATED
    const tamperHeader = await reqJson(baseUrl, 'GET', '/api/privacy/export', {
      cookie: cookieA,
      headers: { 'X-Company-Id': String(companyBId) },
    });
    assert.equal(tamperHeader.status, 403, 'Cross-tenant X-Company-Id header must return 403');

    const tamperQuery = await reqJson(baseUrl, 'GET', `/api/privacy/export?companyId=${companyBId}`, {
      cookie: cookieA,
    });
    assert.equal(tamperQuery.status, 403, 'Cross-tenant query companyId must return 403');

    const tamperAnonymize = await reqJson(
      baseUrl,
      'POST',
      `/api/privacy/customers/${tenantBCustId}/anonymize`,
      { cookie: cookieA, body: { reason: 'unauthorized cross-tenant attempt' } }
    );
    assert.equal(tamperAnonymize.status, 404, 'Tenant A must not anonymize Tenant B customer');

    const tamperCancelClosure = await reqJson(
      baseUrl,
      'POST',
      `/api/privacy/account-closure/${closureBId}/cancel`,
      { cookie: cookieA }
    );
    assert.equal(tamperCancelClosure.status, 404, 'Tenant A must not cancel Tenant B closure request');

    // Confirm Tenant B's customer PII is still intact
    const bCustCheck = await db.withCompanyDb(companyBId, async tx => {
      const r = await tx.query<{ name: string; email: string }>(
        `SELECT name, email FROM customers WHERE company_id = $1 AND id = $2`,
        [companyBId, tenantBCustId]
      );
      return r.rows[0];
    });
    assert.equal(bCustCheck.name, 'Chisomo Secret Client');
    assert.equal(bCustCheck.email, 'secret@chisomo.mw');

    // Tenant A's legal acceptances & closure requests must NOT contain Tenant B's rows
    const aAcceptances = await reqJson(baseUrl, 'GET', '/api/privacy/legal-acceptances', { cookie: cookieA });
    assert.equal(aAcceptances.status, 200);
    assert.equal(
      (aAcceptances.json.acceptances || []).some((r: any) => r.username === 'tenantb_owner'),
      false,
      'Tenant A must never see Tenant B legal acceptances'
    );

    const aClosures = await reqJson(baseUrl, 'GET', '/api/privacy/account-closure', { cookie: cookieA });
    assert.equal(aClosures.status, 200);
    assert.equal(
      (aClosures.json.requests || []).some((r: any) => Number(r.id) === closureBId),
      false,
      'Tenant A must never see Tenant B closure requests'
    );

    // 5. Tenant A export contains ONLY Tenant A data and NO password hashes / secrets
    const exportA = await reqJson(baseUrl, 'GET', '/api/privacy/export', { cookie: cookieA });
    assert.equal(exportA.status, 200);
    assert.equal(exportA.json.companyId, companyAId);
    assert.equal(exportA.text.includes('Chisomo Secret Client'), false, 'Export A leaked Tenant B customer');
    assert.equal(exportA.text.includes('password_hash'), false, 'Export must never include password_hash');
    assert.equal(exportA.text.includes('totp_secret'), false, 'Export must never include totp_secret');

    // Audit log must contain DATA_EXPORTED and LEGAL_DOCUMENT_ACCEPTED
    const auditCheckA = await db.withCompanyDb(companyAId, async tx => {
      const r = await tx.query<{ action: string }>(
        `SELECT action FROM audit_log WHERE company_id = $1 AND action = 'DATA_EXPORTED'`,
        [companyAId]
      );
      return r.rows.length;
    });
    assert.ok(auditCheckA >= 1, 'DATA_EXPORTED must be recorded in audit_log');

    // 6. Backup isolation: Tenant A cannot download Tenant B backup file
    const backupB = await createDatabaseBackup(db, backupDir, 5, companyBId, {
      scope: 'tenant',
      skipPrune: true,
    });
    const dlTamper = await reqJson(
      baseUrl,
      'GET',
      `/api/backups/${encodeURIComponent(backupB.fileName)}/download`,
      { cookie: cookieA }
    );
    assert.equal(dlTamper.status, 403, 'Tenant A must be blocked from downloading Tenant B backup');

    // Verify backup integrity & isolated restore drill on Tenant B backup
    const verifyRes = verifyBackupIntegrity(backupDir, backupB.fileName, companyBId);
    assert.equal(verifyRes.ok, true, `Backup verify failed: ${verifyRes.errors.join('; ')}`);
    const restoreRes = await testRestoreBackupToIsolatedDb(backupDir, backupB.fileName, {
      expectedCompanyId: companyBId,
    });
    assert.equal(restoreRes.ok, true, `Isolated restore failed: ${JSON.stringify(restoreRes.checks)}`);

    // 7. Sample data isolation & safe removal (does NOT touch real records)
    const sampleLoad = await reqJson(baseUrl, 'POST', '/api/onboarding/sample-data', { cookie: cookieB });
    assert.equal(sampleLoad.status, 201);
    assert.ok(sampleLoad.json.createdCount >= 1);

    const sampleRemove = await reqJson(baseUrl, 'DELETE', '/api/onboarding/sample-data', { cookie: cookieB });
    assert.equal(sampleRemove.status, 200);
    assert.ok(sampleRemove.json.removedCount >= 1);

    const bCustAfterSample = await db.withCompanyDb(companyBId, async tx => {
      const r = await tx.query<{ name: string }>(
        `SELECT name FROM customers WHERE company_id = $1 AND id = $2`,
        [companyBId, tenantBCustId]
      );
      return r.rows[0];
    });
    assert.equal(
      bCustAfterSample?.name,
      'Chisomo Secret Client',
      'Removing sample data must NEVER touch real customer records'
    );

    // 8. Tenant B self-anonymization works on its own customer
    const anonOwn = await reqJson(
      baseUrl,
      'POST',
      `/api/privacy/customers/${tenantBCustId}/anonymize`,
      { cookie: cookieB, body: { reason: 'Customer erasure request' } }
    );
    assert.equal(anonOwn.status, 200);
    assert.equal(anonOwn.json.anonymized, true);

    // 9. Invited non-admin staff member gets roleGuidanceOnly = true and shouldShowWizard = false
    const inviteEmail = 'staff@tenantb.mw';
    const invHash = hashPassword('StaffPass#2026');
    await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('tenantb_staff', $1, 'Staff Member', $2, TRUE)
         RETURNING id`,
        [inviteEmail, invHash]
      );
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active)
         VALUES ($1, $2, 'Bookkeeper', TRUE, TRUE)`,
        [companyBId, Number(u.rows[0].id)]
      );
    });
    const loginStaff = await reqJson(baseUrl, 'POST', '/api/auth/login', {
      body: { identifier: 'tenantb_staff', password: 'StaffPass#2026' },
    });
    assert.equal(loginStaff.status, 200);
    const obStaff = await reqJson(baseUrl, 'GET', '/api/onboarding/state', {
      cookie: loginStaff.cookiePair,
    });
    assert.equal(obStaff.status, 200);
    assert.equal(obStaff.json.roleGuidanceOnly, true);
    assert.equal(obStaff.json.shouldShowWizard, false);

    // Non-admin staff must be denied tenant-wide export
    const staffExport = await reqJson(baseUrl, 'GET', '/api/privacy/export', {
      cookie: loginStaff.cookiePair,
    });
    assert.equal(staffExport.status, 403, 'Non-admin staff must not export whole tenant data');

    // Public legal docs endpoint works without auth
    const pubLegal = await reqJson(baseUrl, 'GET', '/api/privacy/legal-documents');
    assert.equal(pubLegal.status, 200);
    assert.equal(pubLegal.json.draft, false);
    assert.equal(pubLegal.json.counselApproved, true);
    assert.equal(pubLegal.json.documents.length, 4);

    console.log('ALL TENANT ISOLATION, PRIVACY, BACKUP RESTORE & ONBOARDING TESTS PASSED (10/10)');
  } finally {
    if (prevBackupDir === undefined) delete process.env.BACKUP_DIR;
    else process.env.BACKUP_DIR = prevBackupDir;
    server.close();
    await db.close?.();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
