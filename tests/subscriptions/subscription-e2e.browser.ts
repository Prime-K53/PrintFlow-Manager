/**
 * End-to-End Real Chromium Browser Verification for Subscription Launch Readiness Flows.
 *
 * Uses Playwright (installed in node_modules) against an isolated ephemeral PGlite
 * backend (startTestServer) plus a lightweight same-origin static server serving
 * the built SPA from ./dist and proxying /api/* to the ephemeral backend.
 *
 * Never modifies .data/pms-pg or production pricing.
 *
 * Run with:
 *   npm run build && npx tsx tests/subscriptions/subscription-e2e.browser.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium, type Browser, type Page } from '@playwright/test';
import { startTestServer } from '../helpers/testServer.ts';
import { seedTestSellerProfile } from '../helpers/testSellerProfile.ts';
import {
  createSubscriptionInvoice,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
} from '../../src/server/services/subscriptionService.ts';
import {
  decidePaymentReversal,
  requestPaymentReversal,
} from '../../src/server/services/subscriptionSettlementService.ts';

const DIST_DIR = path.resolve(process.cwd(), 'dist');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
};

function startSpaProxyServer(apiBaseUrl: string): Promise<{ url: string; close: () => Promise<void> }> {
  const apiUrl = new URL(apiBaseUrl);
  const server = http.createServer((req, res) => {
    const reqUrl = req.url || '/';
    if (reqUrl.startsWith('/api/')) {
      const proxyReq = http.request(
        {
          hostname: apiUrl.hostname,
          port: apiUrl.port,
          path: reqUrl,
          method: req.method,
          headers: { ...req.headers, host: apiUrl.host },
        },
        proxyRes => {
          res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
          proxyRes.pipe(res, { end: true });
        }
      );
      proxyReq.on('error', err => {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Proxy error: ${err.message}` }));
      });
      req.pipe(proxyReq, { end: true });
      return;
    }

    const cleanPath = reqUrl.split('?')[0];
    let filePath = path.join(DIST_DIR, cleanPath === '/' ? 'index.html' : cleanPath);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(DIST_DIR, 'index.html');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>(r => {
            server.closeAllConnections?.();
            server.close(() => r());
          }),
      });
    });
  });
}

async function loginViaUi(page: Page, baseUrl: string, username: string, password: string) {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  const identifierInput = page.locator('input[autocomplete="username"], input[name="identifier"], input[type="text"]').first();
  await identifierInput.waitFor({ state: 'visible', timeout: 15000 });
  await identifierInput.fill(username);
  const passwordInput = page.locator('input[type="password"]').first();
  await passwordInput.fill(password);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForFunction(() => !document.querySelector('input[type="password"]'), { timeout: 15000 });
}

async function main() {
  if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
    throw new Error('dist/index.html not found. Run npm run build before running browser E2E tests.');
  }

  console.log('Running Subscription End-to-End Browser Suite (Playwright Chromium)...');
  const srv = await startTestServer();
  const proxy = await startSpaProxyServer(srv.baseUrl);
  let browser: Browser | null = null;

  try {
    // Grant platform admin to seeded admin in ephemeral DB
    await srv.db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      const id = Number(u.rows[0].id);
      await grantPlatformAdmin(tx, { userId: id, username: 'admin' }, id, 'E2E browser test');
      await seedTestSellerProfile(tx, id);
    });

    // Register a fresh tenant via API for fast setup (all billing & admin flows execute via browser UI)
    const regRes = await fetch(`${srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'e2e_tenant',
        email: 'e2e_tenant@example.test',
        displayName: 'E2E Tenant Owner',
        password: 'StrongPassword!123',
        companyName: 'Zambezi Press E2E',
      }),
    });
    assert.equal(regRes.status, 201, await regRes.text());

    const e2eSeed = await srv.db.withSystemDb(async tx => {
      const r = await tx.query<{ company_id: number; id: number }>(
        `SELECT cm.company_id, u.id
           FROM users u
           JOIN company_memberships cm ON cm.user_id = u.id
          WHERE u.username = 'e2e_tenant' LIMIT 1`
      );
      const silver = await getPlanBySlug(tx, 'silver');
      return {
        companyId: Number(r.rows[0].company_id),
        userId: Number(r.rows[0].id),
        silverId: silver!.id,
        silverDisplayName: silver!.displayName,
      };
    });
    const { companyId, userId, silverId, silverDisplayName } = e2eSeed;

    const candidateExecutables = [
      process.env.PLAYWRIGHT_EXECUTABLE_PATH,
      '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
      '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell',
    ].filter((p): p is string => Boolean(p && fs.existsSync(p)));

    browser = await chromium.launch({
      headless: true,
      executablePath: candidateExecutables[0],
    });
    console.log('[E2E] Browser launched');

    const pageErrors: string[] = [];
    const severeConsoleErrors: string[] = [];
    const unexpectedApiErrors: string[] = [];

    const attachMonitors = (page: Page, label: string) => {
      page.setDefaultTimeout(15000);
      page.on('pageerror', err => pageErrors.push(`[${label}] ${err.message}`));
      page.on('response', res => {
        const status = res.status();
        const url = res.url();
        if (status >= 500 || status === 403) {
          unexpectedApiErrors.push(`[${label}] ${status} ${url}`);
        } else if (status >= 400 && (url.includes('/api/subscriptions/') || url.includes('/api/platform/'))) {
          unexpectedApiErrors.push(`[${label}] ${status} ${url}`);
        }
      });
      page.on('console', msg => {
        if (msg.type() === 'error') {
          const text = msg.text();
          if (!text.includes('favicon') && !text.includes('WebSocket')) {
            severeConsoleErrors.push(`[${label}] ${text}`);
          }
        }
      });
    };

    // ─── Flow 1: Platform Admin sees launch pricing alert & configures Silver pricing ───
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();
    attachMonitors(adminPage, 'admin');

    await loginViaUi(adminPage, proxy.url, 'admin', 'PrintingAdmin#2026');
    await adminPage.goto(`${proxy.url}/#/workspace/system-admin?tab=platform-subscriptions`, {
      waitUntil: 'domcontentloaded',
    });

    await adminPage.getByText('Platform Subscription Administration').waitFor({ state: 'visible', timeout: 15000 });
    await adminPage.getByText(/Launch readiness & action alerts/i).waitFor({ state: 'visible', timeout: 10000 });
    await adminPage.getByRole('button', { name: 'Configure pricing' }).click();

    await adminPage.getByText(/Launch pricing readiness:/i).waitFor({ state: 'visible', timeout: 10000 });
    await adminPage.getByRole('button', { name: `Configure ${silverDisplayName} pricing` }).click();

    const planDialog = adminPage.getByRole('dialog');
    await planDialog.getByText(`Edit plan: ${silverDisplayName}`).waitFor({ state: 'visible', timeout: 10000 });

    const monthlyInput = planDialog.getByPlaceholder('Enter amount (e.g. 0.00)');
    await monthlyInput.fill('50000.00');
    const annualInput = planDialog.getByPlaceholder(/500000\.00|Enter annual amount/);
    await annualInput.waitFor({ state: 'visible', timeout: 10000 });
    const monthlyVal = await monthlyInput.inputValue();
    if (monthlyVal !== '50000.00') {
      await monthlyInput.fill('50000.00');
    }
    await annualInput.fill('500000.00');
    await planDialog.getByRole('button', { name: 'Save changes' }).click();

    const planUpdatedBanner = adminPage.getByText(new RegExp(`Plan '${silverDisplayName}' updated`, 'i'));
    await planUpdatedBanner.first().waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await planUpdatedBanner.count(), 1, 'Expected exactly 1 success banner after plan update');
    console.log(`  PASS  Flow 1: Platform Admin launch readiness alert & ${silverDisplayName} pricing setup via UI (1 banner)`);

    // ─── Flow 2: Tenant opens Subscription & Billing, creates Silver invoice & submits manual payment ───
    const tenantCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const tenantPage = await tenantCtx.newPage();
    attachMonitors(tenantPage, 'tenant');

    await loginViaUi(tenantPage, proxy.url, 'e2e_tenant', 'StrongPassword!123');
    await tenantPage.goto(`${proxy.url}/#/workspace/subscription-billing`, {
      waitUntil: 'domcontentloaded',
    });

    await tenantPage.getByRole('heading', { name: 'Subscription & Billing' }).waitFor({ state: 'visible', timeout: 15000 });
    await tenantPage.getByRole('tab', { name: /Plans & Changes/i }).click();
    await tenantPage.getByText(silverDisplayName).first().waitFor({ state: 'visible', timeout: 10000 });

    // Start Silver subscription invoice via UI
    const subscribeBtns = tenantPage.getByRole('button', { name: /Start subscription|Subscribe|Choose/i });
    await subscribeBtns.first().click();

    const invConfirmDialog = tenantPage.getByRole('dialog');
    await invConfirmDialog.getByRole('checkbox').check();
    await invConfirmDialog.getByRole('button', { name: 'Create invoice' }).click();

    // Auto-navigates to Invoices & Payments tab after invoice creation
    await tenantPage.getByRole('button', { name: 'Submit payment' }).waitFor({ state: 'visible', timeout: 10000 });
    await tenantPage.getByRole('button', { name: 'Submit payment' }).click();

    const payDialog = tenantPage.getByRole('dialog');
    await payDialog.getByPlaceholder('e.g. TXN20261226ABCD').fill('E2EBADREF001');
    await payDialog.getByRole('checkbox').check();
    await payDialog.getByRole('button', { name: 'Submit for verification' }).click();

    await tenantPage.getByText(/Paid access activates only after independent verification/i).waitFor({
      state: 'visible',
      timeout: 10000,
    });
    console.log('  PASS  Flow 2: Tenant created Silver invoice and submitted manual payment via UI');

    // ─── Flow 3: Platform Admin filters pending queue and rejects using preset reason ───
    await adminPage.getByRole('tab', { name: /Payments/i }).click();
    await adminPage.getByLabel('Search pending payments').fill('E2EBADREF001');
    await adminPage.getByText('Zambezi Press E2E').waitFor({ state: 'visible', timeout: 10000 });
    await adminPage.getByRole('button', { name: 'Review' }).click();

    const reviewDialog = adminPage.getByRole('dialog');
    await reviewDialog.getByRole('button', { name: 'Reject payment' }).click();

    const rejectDialog = adminPage.getByRole('dialog').last();
    await rejectDialog.getByRole('button', { name: 'Reference not found on bank/mobile-money statement' }).click();
    await rejectDialog.getByRole('checkbox').check();
    await rejectDialog.getByRole('button', { name: 'Confirm rejection' }).click();

    await adminPage.getByText(/rejected/i).first().waitFor({ state: 'visible', timeout: 10000 });
    console.log('  PASS  Flow 3: Platform Admin filtered queue and rejected payment with preset reason');

    // ─── Flow 4: Tenant sees billing alert, rejection reason inline & in resubmission modal, and resubmits ───
    await tenantPage.reload({ waitUntil: 'domcontentloaded' });
    await tenantPage.getByRole('heading', { name: 'Subscription & Billing' }).waitFor({ state: 'visible', timeout: 15000 });

    const alertRegion = tenantPage.getByRole('region', { name: 'Billing alerts' });
    await alertRegion.getByText(/1 payment rejected/i).waitFor({ state: 'visible', timeout: 10000 });
    await alertRegion.getByText(/Reference not found on bank\/mobile-money statement/i).waitFor({
      state: 'visible',
      timeout: 10000,
    });
    await alertRegion.getByRole('button', { name: 'Resubmit payment' }).click();

    const invoicesTable = tenantPage.locator('table').first();
    await invoicesTable.getByRole('button', { name: 'Resubmit payment' }).waitFor({ state: 'visible', timeout: 10000 });
    await invoicesTable.getByRole('button', { name: 'Resubmit payment' }).click();

    const resubmitDialog = tenantPage.getByRole('dialog');
    await resubmitDialog.getByText(/Resubmitting after rejection/i).waitFor({ state: 'visible', timeout: 10000 });
    await resubmitDialog.getByText(/E2EBADREF001/i).waitFor({ state: 'visible', timeout: 10000 });
    await resubmitDialog.getByPlaceholder('e.g. TXN20261226ABCD').fill('E2EGOODREF002');
    await resubmitDialog.getByRole('checkbox').check();
    await resubmitDialog.getByRole('button', { name: 'Submit for verification' }).click();

    await tenantPage.getByText(/Paid access activates only after independent verification/i).waitFor({
      state: 'visible',
      timeout: 10000,
    });
    console.log('  PASS  Flow 4: Tenant saw rejection alert/reason and resubmitted corrected payment reference');

    // ─── Flow 5: Platform Admin approves resubmitted payment -> Tenant sees Active Silver ───
    await adminPage.getByRole('tab', { name: /Pending verification/i }).click();
    await adminPage.getByLabel('Search pending payments').fill('E2EGOODREF002');
    await adminPage.getByRole('button', { name: 'Refresh', exact: true }).click();
    await adminPage.getByText('E2EGOODREF002').first().waitFor({ state: 'visible', timeout: 10000 });
    await adminPage.getByRole('button', { name: 'Review' }).first().click();

    const approveReview = adminPage.getByRole('dialog');
    await approveReview.getByRole('button', { name: /Approve & verify payment/i }).click();
    const approveConfirm = adminPage.getByRole('dialog').last();
    await approveConfirm.getByRole('checkbox').check();
    await approveConfirm.getByRole('button', { name: 'Confirm approval' }).click();

    await adminPage.getByText(/approved and invoice/i).first().waitFor({ state: 'visible', timeout: 10000 });

    await tenantPage.reload({ waitUntil: 'domcontentloaded' });
    await tenantPage.getByText(silverDisplayName).first().waitFor({ state: 'visible', timeout: 15000 });
    // Also visit the main Silver dashboard shell to confirm zero 403 fetches after Silver activation.
    await tenantPage.goto(`${proxy.url}/#/workspace/dashboard`, { waitUntil: 'domcontentloaded' });
    await tenantPage.waitForTimeout(1500);
    const subAfter = await srv.db.withSystemDb(tx => getCompanySubscription(tx, companyId));
    assert.equal(subAfter?.status, 'active');
    assert.equal(subAfter?.planSlug, 'silver');
    console.log('  PASS  Flow 5: Platform Admin approved payment and tenant activated on Silver (0 403s on dashboard)');

    // ─── Flow 6: Seed stale ineligible invoice -> Admin filters Ineligible only & voids it via UI ───
    const staleInv = await srv.db.withSystemDb(tx =>
      createSubscriptionInvoice(tx, {
        companyId,
        subscriptionId: subAfter!.id,
        invoiceType: 'upgrade_proration',
        planId: silverId,
        billingCycle: 'monthly',
        subtotal: '50000.00',
        createdBy: userId,
      })
    );

    await adminPage.getByRole('tab', { name: /Invoices/i }).click();
    await adminPage.getByLabel('Filter invoices by eligibility').selectOption('ineligible');
    await adminPage.getByText(new RegExp(String(staleInv.invoice_number))).first().waitFor({ state: 'visible', timeout: 10000 });
    await adminPage.getByText('Ineligible', { exact: true }).first().waitFor({ state: 'visible', timeout: 10000 });

    const invRow = adminPage.locator('tr', { hasText: String(staleInv.invoice_number) });
    await invRow.getByRole('button', { name: 'Void invoice' }).click();

    const voidDialog = adminPage.getByRole('dialog');
    await voidDialog.getByRole('checkbox').check();
    await voidDialog.getByRole('button', { name: 'Confirm void' }).click();

    const voidBanner = adminPage.getByText(new RegExp(`${staleInv.invoice_number} voided`, 'i'));
    await voidBanner.first().waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await voidBanner.count(), 1, 'Expected exactly 1 success banner after invoice void');

    const auditCnt = await srv.db.withSystemDb(async tx => {
      const r = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events WHERE event_type = 'INVOICE_VOIDED' AND entity_id = $1`,
        [Number(staleInv.id)]
      );
      return Number(r.rows[0].cnt);
    });
    assert.equal(auditCnt, 1);
    console.log('  PASS  Flow 6: Platform Admin filtered ineligible invoice and voided it with audit log');

    // ─── Flow 7: Platform Admin configures extra-seat policy & versioned pricing ───
    await adminPage.getByRole('tab', { name: /Extra seats/i }).click();
    await adminPage.getByText('Extra seat policy & eligibility').waitFor({ state: 'visible', timeout: 10000 });
    await adminPage.getByLabel(silverDisplayName).check();
    await adminPage.getByPlaceholder('Unconfigured').fill('10');
    await adminPage.locator('select').first().selectOption('daily_half_up');
    await adminPage.getByPlaceholder('e.g. Approved seat policy').fill('E2E approved seat policy');
    await adminPage.getByRole('button', { name: 'Save seat policy' }).click();
    await adminPage.getByText(/Extra seat policy saved and active/i).first().waitFor({ state: 'visible', timeout: 10000 });

    // Record monthly & annual extra_seat prices
    await adminPage.getByPlaceholder('e.g. 5000.00').fill('5000.00');
    await adminPage.getByPlaceholder('e.g. Initial seat pricing').fill('E2E initial monthly seat rate');
    await adminPage.getByRole('button', { name: 'Record extra seat price' }).click();
    await adminPage.getByText(/Extra seat monthly price v1 .* is now active/i).first().waitFor({ state: 'visible', timeout: 10000 });

    const priceSelects = adminPage.locator('select');
    await priceSelects.last().selectOption('annual');
    await adminPage.getByPlaceholder('e.g. 5000.00').fill('50000.00');
    await adminPage.getByPlaceholder('e.g. Initial seat pricing').fill('E2E initial annual seat rate');
    await adminPage.getByRole('button', { name: 'Record extra seat price' }).click();
    await adminPage.getByText(/Extra seat annual price v1 .* is now active/i).first().waitFor({ state: 'visible', timeout: 10000 });
    console.log('  PASS  Flow 7: Platform Admin configured extra seat policy and monthly/annual pricing');

    // ─── Flow 8: Platform Admin creates a paid add-on in the Add-ons tab ───────────
    await adminPage.getByRole('tab', { name: /Add-ons/i }).click();
    await adminPage.getByRole('button', { name: 'New add-on' }).first().click();
    const addonDialog = adminPage.getByRole('dialog');
    await addonDialog.getByPlaceholder('printing.exams.basic').first().fill('printing.exams.e2e');
    await addonDialog.getByPlaceholder('Basic Examination Orders').fill('E2E Exam Orders Pack');
    await addonDialog.getByPlaceholder('What this add-on unlocks for eligible plans.').fill('Unlocks exam printing orders for E2E verification.');
    // Fill monthly & annual prices
    const addonPriceInputs = addonDialog.getByPlaceholder('0.00');
    await addonPriceInputs.nth(0).fill('12000.00');
    await addonPriceInputs.nth(1).fill('120000.00');
    await addonDialog.getByLabel(silverDisplayName).check();
    await addonDialog.getByPlaceholder('printing.exams.basic').last().fill('printing.exams.basic');
    await addonDialog.getByPlaceholder('Reason for creating or updating this add-on').fill('E2E add-on creation');
    await addonDialog.getByRole('button', { name: 'Create add-on' }).click();
    await adminPage.getByText('E2E Exam Orders Pack').first().waitFor({ state: 'visible', timeout: 10000 });
    console.log('  PASS  Flow 8: Platform Admin created add-on printing.exams.e2e via UI');

    // ─── Flow 9: Tenant discovers, purchases, pays, activates, cancels & resumes add-on ───
    await tenantPage.goto(`${proxy.url}/#/workspace/subscription-billing`, { waitUntil: 'domcontentloaded' });
    await tenantPage.getByRole('heading', { name: 'Subscription & Billing' }).waitFor({ state: 'visible', timeout: 15000 });
    await tenantPage.getByRole('tab', { name: /Add-ons/i }).click();
    await tenantPage.getByText('E2E Exam Orders Pack').first().waitFor({ state: 'visible', timeout: 10000 });
    await tenantPage.getByRole('button', { name: 'Preview & request invoice' }).first().click();

    const addonPurchaseDialog = tenantPage.getByRole('dialog');
    await addonPurchaseDialog.getByRole('button', { name: 'Request invoice' }).waitFor({ state: 'visible', timeout: 10000 });
    await addonPurchaseDialog.getByRole('button', { name: 'Request invoice' }).click();

    // Auto-navigates to Invoices & Payments tab -> submit manual payment for add-on invoice
    const addonSubmitBtn = tenantPage.getByRole('button', { name: 'Submit payment' }).first();
    await addonSubmitBtn.waitFor({ state: 'visible', timeout: 10000 });
    await addonSubmitBtn.click();
    const addonPayDialog = tenantPage.getByRole('dialog');
    await addonPayDialog.getByPlaceholder('e.g. TXN20261226ABCD').fill('E2EADDONREF01');
    await addonPayDialog.getByRole('checkbox').check();
    await addonPayDialog.getByRole('button', { name: 'Submit for verification' }).click();
    await tenantPage.getByText(/Paid access activates only after independent verification/i).first().waitFor({ state: 'visible', timeout: 10000 });

    // Platform Admin approves the add-on payment
    await adminPage.getByRole('tab', { name: /Payments/i }).click();
    await adminPage.getByRole('tab', { name: /Pending verification/i }).click();
    await adminPage.getByLabel('Search pending payments').fill('E2EADDONREF01');
    await adminPage.getByRole('button', { name: 'Refresh', exact: true }).click();
    await adminPage.getByText('E2EADDONREF01').first().waitFor({ state: 'visible', timeout: 10000 });
    await adminPage.getByRole('button', { name: 'Review' }).first().click();
    await adminPage.getByRole('dialog').getByRole('button', { name: /Approve & verify payment/i }).click();
    const addonApproveConfirm = adminPage.getByRole('dialog').last();
    await addonApproveConfirm.getByRole('checkbox').check();
    await addonApproveConfirm.getByRole('button', { name: 'Confirm approval' }).click();
    await adminPage.getByText(/approved and invoice/i).first().waitFor({ state: 'visible', timeout: 10000 });

    // Tenant sees active add-on, cancels at period end, then resumes renewal
    await tenantPage.getByRole('tab', { name: /Add-ons/i }).click();
    await tenantPage.getByRole('button', { name: 'Cancel at period end' }).first().waitFor({ state: 'visible', timeout: 10000 });
    await tenantPage.getByRole('button', { name: 'Cancel at period end' }).first().click();
    const addonCancelDialog = tenantPage.getByRole('dialog');
    await addonCancelDialog.getByPlaceholder('Optional note for your billing history').fill('Testing cancel flow');
    await addonCancelDialog.getByRole('button', { name: 'Confirm cancel at period end' }).click();
    await tenantPage.getByRole('button', { name: 'Resume renewal' }).first().waitFor({ state: 'visible', timeout: 10000 });
    await tenantPage.getByRole('button', { name: 'Resume renewal' }).first().click();
    await tenantPage.getByRole('button', { name: 'Cancel at period end' }).first().waitFor({ state: 'visible', timeout: 10000 });
    console.log('  PASS  Flow 9: Tenant purchased, paid, activated, cancelled & resumed add-on via UI');

    // ─── Flow 10: Tenant purchases extra seats, pays & Platform Admin approves ────
    await tenantPage.getByRole('tab', { name: /Overview & Usage/i }).click();
    await tenantPage.getByText('Buy extra seats').waitFor({ state: 'visible', timeout: 10000 });
    await tenantPage.getByLabel('Quantity to add').fill('2');
    await tenantPage.getByRole('button', { name: 'Preview charge' }).click();
    await tenantPage.getByRole('button', { name: 'Generate invoice' }).waitFor({ state: 'visible', timeout: 10000 });
    await tenantPage.getByRole('button', { name: 'Generate invoice' }).click();

    await tenantPage.getByText(/Submit payment in Invoices & Payments/i).waitFor({ state: 'visible', timeout: 10000 });
    await tenantPage.getByRole('tab', { name: /Invoices & Payments/i }).click();
    await tenantPage.getByRole('button', { name: 'Submit payment' }).first().waitFor({ state: 'visible', timeout: 10000 });
    await tenantPage.getByRole('button', { name: 'Submit payment' }).first().click();
    const seatPayDialog = tenantPage.getByRole('dialog');
    await seatPayDialog.getByPlaceholder('e.g. TXN20261226ABCD').fill('E2ESEATSREF01');
    await seatPayDialog.getByRole('checkbox').check();
    await seatPayDialog.getByRole('button', { name: 'Submit for verification' }).click();
    await tenantPage.getByText(/Paid access activates only after independent verification/i).first().waitFor({ state: 'visible', timeout: 10000 });

    await adminPage.getByRole('tab', { name: /Payments/i }).click();
    await adminPage.getByRole('tab', { name: /Pending verification/i }).click();
    await adminPage.getByLabel('Search pending payments').fill('E2ESEATSREF01');
    await adminPage.getByRole('button', { name: 'Refresh', exact: true }).click();
    await adminPage.getByText('E2ESEATSREF01').first().waitFor({ state: 'visible', timeout: 10000 });
    await adminPage.getByRole('button', { name: 'Review' }).first().click();
    await adminPage.getByRole('dialog').getByRole('button', { name: /Approve & verify payment/i }).click();
    const seatApproveConfirm = adminPage.getByRole('dialog').last();
    await seatApproveConfirm.getByRole('checkbox').check();
    await seatApproveConfirm.getByRole('button', { name: 'Confirm approval' }).click();
    await adminPage.getByText(/approved and invoice/i).first().waitFor({ state: 'visible', timeout: 10000 });

    const seatsPurchased = await srv.db.withSystemDb(async tx => {
      const r = await tx.query<{ purchased_extra_seats: number }>(
        `SELECT purchased_extra_seats FROM subscriptions WHERE company_id = $1 LIMIT 1`,
        [companyId]
      );
      return Number(r.rows[0].purchased_extra_seats);
    });
    assert.equal(seatsPurchased, 2, 'Expected 2 purchased extra seats after approval');
    console.log('  PASS  Flow 10: Tenant purchased 2 extra seats, paid, and Platform Admin approved');

    // ─── Flow 11: Tenant submits a custom quote request via UI ────────────────────
    await tenantPage.getByRole('tab', { name: /Quotes/i }).click();
    await tenantPage.getByRole('button', { name: 'Request custom quote' }).first().click();
    const quoteDialog = tenantPage.getByRole('dialog');
    await quoteDialog.getByPlaceholder('e.g. 25').fill('25');
    await quoteDialog.getByPlaceholder(/Describe workflows/i).fill('Need multi-branch Diamond press volume quote for E2E test.');
    await quoteDialog.getByRole('button', { name: 'Submit request' }).click();
    await tenantPage.getByText(/Need multi-branch Diamond press volume quote/i).first().waitFor({ state: 'visible', timeout: 10000 });
    console.log('  PASS  Flow 11: Tenant submitted custom quote request via UI');

    // ─── Flow 12: Tenant cancels subscription at period end and resumes via UI ────
    await tenantPage.getByRole('tab', { name: /Overview & Usage/i }).click();
    await tenantPage.getByRole('button', { name: 'Cancel at period end' }).click();
    const cancelSubDialog = tenantPage.getByRole('dialog');
    await cancelSubDialog.getByPlaceholder(/Let us know why/i).fill('E2E cancellation verification');
    await cancelSubDialog.getByRole('checkbox').check();
    await cancelSubDialog.getByRole('button', { name: 'Confirm cancellation' }).click();
    await tenantPage.getByText(/Cancellation scheduled at end of your current period/i).first().waitFor({ state: 'visible', timeout: 10000 });

    await tenantPage.getByRole('button', { name: 'Resume subscription' }).click();
    const resumeSubDialog = tenantPage.getByRole('dialog');
    await resumeSubDialog.getByRole('button', { name: 'Confirm resume' }).click();
    await tenantPage.getByText(/Subscription resumed with no charge/i).first().waitFor({ state: 'visible', timeout: 10000 });
    console.log('  PASS  Flow 12: Tenant cancelled subscription at period end and resumed with no charge');

    // ─── Flow 13: Add-on payment reversal (maker-checker) preserves base Silver plan & tenant 403 denied ───
    const checkerRegRes = await fetch(`${srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'e2e_checker',
        email: 'e2e_checker@example.test',
        password: 'Password123!',
        displayName: 'E2E Checker Admin',
        companyName: 'E2E Checker Org',
      }),
    });
    assert.equal(checkerRegRes.status, 201, `Register e2e_checker failed: ${checkerRegRes.status}`);
    const checkerRegData = (await checkerRegRes.json()) as { user?: { id?: number } };
    const checkerUserId = Number(checkerRegData.user?.id);
    assert.ok(checkerUserId > 0, 'Expected checker user id');

    const reversalCheck = await srv.db.withSystemDb(async tx => {
      const adminRow = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      const adminId = Number(adminRow.rows[0].id);
      await grantPlatformAdmin(
        tx,
        { userId: adminId, username: 'admin' },
        checkerUserId,
        'Second platform admin for E2E maker-checker reversal'
      );
      const payRow = await tx.query<{ id: number }>(
        `SELECT id FROM subscription_payment_submissions WHERE normalized_reference = 'E2EADDONREF01' LIMIT 1`
      );
      const paymentSubmissionId = Number(payRow.rows[0].id);
      const req = await requestPaymentReversal(tx, {
        paymentSubmissionId,
        reasonCode: 'entered_in_error',
        reason: 'E2E reversal of standalone add-on payment',
        actor: { userId: adminId, username: 'admin' },
        idempotencyKey: 'e2e-addon-rev-001',
      });
      await assert.rejects(
        () =>
          decidePaymentReversal(tx, {
            reversalId: Number(req.reversal.id),
            decision: 'approve',
            decisionNotes: 'Self-approval must fail',
            actor: { userId: adminId, username: 'admin' },
          }),
        (err: { statusCode?: number; code?: string }) =>
          err?.statusCode === 403 && err?.code === 'SELF_APPROVAL_FORBIDDEN'
      );
      await decidePaymentReversal(tx, {
        reversalId: Number(req.reversal.id),
        decision: 'approve',
        decisionNotes: 'Approved E2E add-on reversal',
        actor: { userId: checkerUserId, username: 'e2e_checker' },
      });
      const sub = await getCompanySubscription(tx, companyId);
      const addonStatus = await tx.query<{ status: string }>(
        `SELECT status FROM company_subscription_addons WHERE company_id = $1 ORDER BY id DESC LIMIT 1`,
        [companyId]
      );
      const revRow = await tx.query<{ reversal_mode: string }>(
        `SELECT reversal_mode FROM subscription_payment_reversals WHERE id = $1`,
        [Number(req.reversal.id)]
      );
      return {
        subStatus: sub?.status,
        subPlanSlug: sub?.planSlug,
        addonStatus: addonStatus.rows[0]?.status,
        reversalMode: revRow.rows[0]?.reversal_mode,
      };
    });
    assert.equal(reversalCheck.reversalMode, 'addon_revoked');
    assert.equal(reversalCheck.addonStatus, 'reversed');
    assert.equal(reversalCheck.subStatus, 'active');
    assert.equal(reversalCheck.subPlanSlug, 'silver');

    // Verify tenant gets 403 on platform admin endpoints (without failing listener)
    const tenantPlatformDenial = await tenantPage.evaluate(async () => {
      const r1 = await fetch('/api/platform/addons', { credentials: 'include' });
      const r2 = await fetch('/api/platform/subscriptions/seat-policy', { credentials: 'include' });
      return { addonsStatus: r1.status, seatPolicyStatus: r2.status };
    });
    assert.equal(tenantPlatformDenial.addonsStatus, 403);
    assert.equal(tenantPlatformDenial.seatPolicyStatus, 403);

    // Clear the two expected intentional 403s from our monitor list
    const filteredApiErrors = unexpectedApiErrors.filter(
      e =>
        !(
          e.startsWith('[tenant] 403 ') &&
          (e.includes('/api/platform/addons') || e.includes('/api/platform/subscriptions/seat-policy'))
        )
    );
    const filteredConsoleErrors = severeConsoleErrors.filter(
      e => !(e.startsWith('[tenant]') && e.includes('403'))
    );
    console.log('  PASS  Flow 13: Add-on payment reversal preserved Silver plan and tenant received 403 on platform routes');

    assert.equal(pageErrors.length, 0, `Unexpected page errors:\n${pageErrors.join('\n')}`);
    assert.equal(filteredConsoleErrors.length, 0, `Unexpected console errors:\n${filteredConsoleErrors.join('\n')}`);
    assert.equal(filteredApiErrors.length, 0, `Unexpected API errors:\n${filteredApiErrors.join('\n')}`);

    console.log('ALL 13 PLAYWRIGHT E2E SUBSCRIPTION FLOWS PASSED (0 page errors, 0 console errors, 0 unexpected API errors).');
  } catch (err) {
    console.error('[E2E] Error before teardown:', err);
    throw err;
  } finally {
    const withTimeout = (p: Promise<unknown>, ms: number) =>
      Promise.race([p, new Promise<void>(r => setTimeout(r, ms))]);
    if (browser) await withTimeout(browser.close(), 5000);
    await withTimeout(proxy.close(), 3000);
    await withTimeout(srv.close(), 3000);
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch(err => {
    console.error('Playwright E2E browser suite FAILED:', err);
    process.exit(1);
  });
