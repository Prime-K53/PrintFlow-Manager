/** Billing admin delegation: candidates, grant, revoke and authorization. */
import assert from 'node:assert/strict';
import { createCookieClient, startTestServer } from '../helpers/testServer.ts';

async function main() {
  const srv = await startTestServer();
  try {
    const owner = createCookieClient(srv.baseUrl);
    const account = { username: 'deleg_owner', password: 'StrongPassword!123' };
    const reg = await owner.request('POST', '/api/auth/register', {
      body: { ...account, email: 'deleg_owner@example.test', displayName: 'Owner', companyName: 'Delegation Press' },
    });
    assert.equal(reg.status, 201, reg.text);
    const signIn = await owner.request('POST', '/api/auth/login', {
      body: { identifier: account.username, password: account.password },
    });
    assert.equal(signIn.status, 200, signIn.text);
    const token = await owner.request('GET', '/api/auth/csrf-token');
    const headers = { 'X-CSRF-Token': String(token.json.csrfToken) };
    const url = '/api/subscriptions/billing-admins';
    const call = (method: string, path: string, body?: unknown) =>
      owner.request(method, path, { body, headers });

    // Add the seeded bookkeeper to the new company as an ordinary member
    const companyId = await srv.db.withSystemDb(async tx => {
      const c = await tx.query<any>(
        `SELECT cm.company_id FROM company_memberships cm JOIN users u ON u.id = cm.user_id
          WHERE u.username = 'deleg_owner' LIMIT 1`
      );
      const id = c.rows[0].company_id;
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role)
         SELECT $1, id, 'Bookkeeper' FROM users WHERE username = 'bookkeeper'`,
        [id]
      );
      return id;
    });

    const before = await call('GET', `${url}/candidates`);
    assert.equal(before.status, 200, before.text);
    const target = before.json.candidates.find((c: any) => c.username === 'bookkeeper');
    assert.ok(target, 'bookkeeper should be eligible');
    assert.ok(!before.json.candidates.some((c: any) => c.username === 'deleg_owner'), 'self excluded');

    const grant = await call('POST', url, { userId: target.user_id });
    assert.equal(grant.status, 201, grant.text);
    const during = await call('GET', `${url}/candidates`);
    assert.ok(!during.json.candidates.some((c: any) => c.user_id === target.user_id));

    // A delegate can view but cannot delegate
    const delegate = createCookieClient(srv.baseUrl);
    const login = await delegate.request('POST', '/api/auth/login', {
      body: { identifier: 'bookkeeper', password: 'PrintingAdmin#2026' },
    });
    assert.equal(login.status, 200, login.text);
    const delegateToken = await delegate.request('GET', '/api/auth/csrf-token');
    const switched = await delegate.request('POST', '/api/auth/switch-company', {
      body: { companyId },
      headers: { 'X-CSRF-Token': String(delegateToken.json.csrfToken) },
    });
    assert.equal(switched.status, 200, switched.text);
    const canView = await delegate.request('GET', url);
    assert.equal(canView.status, 200, canView.text);
    const denied = await delegate.request('GET', `${url}/candidates`);
    assert.equal(denied.status, 403, denied.text);

    const revoke = await call('DELETE', `${url}/${target.user_id}`);
    assert.equal(revoke.status, 200, revoke.text);
    const after = await call('GET', `${url}/candidates`);
    assert.ok(after.json.candidates.some((c: any) => c.user_id === target.user_id));
    console.log('PASS billing admin delegation');
  } finally {
    await srv.close();
  }
}

main().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
