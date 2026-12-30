import 'dotenv/config';
import { loadServerConfig } from '../src/server/config.ts';
import { createServerDatabase } from '../src/server/db.ts';
import {
  checkStorageHealth,
  runStorageRoundTripProbe,
} from '../src/server/services/fileVault.ts';
import {
  getSmtpProviderStatus,
  sendPlatformTestEmail,
} from '../src/server/services/subscriptionNotificationService.ts';
import { evaluateCommercialReadiness } from '../src/server/services/subscriptionService.ts';

function parseArgs(argv: string[]): { testEmail: string | null; strict: boolean; help: boolean } {
  let testEmail: string | null = null;
  let strict = false;
  let help = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--strict') {
      strict = true;
    } else if (arg === '--test-email') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--test-email requires a recipient email address.');
      }
      testEmail = next.trim();
      i += 1;
    } else {
      throw new Error(`Unknown argument "${arg}". Use --test-email <email>, --strict, or --help.`);
    }
  }
  return { testEmail, strict, help };
}

function tag(status: 'PASS' | 'FAIL' | 'PENDING'): string {
  return `[${status.padEnd(7)}]`;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`PrintFlow Manager — First-Payment Readiness Check

Usage:
  npm run readiness:payments -- [--test-email <you@example.com>] [--strict]

Checks:
  1. Plan prices (active standard plans priced above 0.00)
  2. Seller profile completeness (legal name, address, phone, email, payment instructions)
  3. SMTP email configuration (and sends a real test email if --test-email is provided)
  4. Private Supabase Storage round-trip probe (private bucket, upload, download, SHA-256, public URL blocked, delete)

Never prints secret keys or SMTP passwords.
Pass --strict to exit with status code 1 if any check is FAIL or PENDING.
`);
    return;
  }

  const config = loadServerConfig();
  const db = await createServerDatabase(config);
  let failCount = 0;
  let pendingCount = 0;

  try {
    console.log('=== PrintFlow Manager: First-Payment Readiness Check ===\n');

    const readiness = await db.withSystemDb(tx =>
      evaluateCommercialReadiness(tx, { storageHealth: checkStorageHealth(config) })
    );

    // 1. Plan prices
    const pricingCheck = readiness.checks.find(c => c.id === 'standard_plan_pricing');
    const pricingOk = pricingCheck?.status === 'ready';
    if (!pricingOk) failCount += 1;
    console.log(`${tag(pricingOk ? 'PASS' : 'FAIL')} Plan prices — ${pricingCheck?.detail ?? 'Missing check'}`);

    // 2. Seller profile
    const sellerCheck = readiness.checks.find(c => c.id === 'seller_profile');
    const sellerOk = sellerCheck?.status === 'ready';
    if (!sellerOk) failCount += 1;
    console.log(`${tag(sellerOk ? 'PASS' : 'FAIL')} Seller profile — ${sellerCheck?.detail ?? 'Missing check'}`);

    // 3. Ineligible open invoices & Diamond quote-only check
    const diamondCheck = readiness.checks.find(c => c.id === 'diamond_model');
    if (diamondCheck) {
      const ok = diamondCheck.status === 'ready';
      if (!ok) failCount += 1;
      console.log(`${tag(ok ? 'PASS' : 'FAIL')} Diamond model — ${diamondCheck.detail}`);
    }
    const taxCheck = readiness.checks.find(c => c.id === 'tax_compliance_confirmation');
    if (taxCheck) {
      if (taxCheck.status === 'ready') {
        console.log(`${tag('PASS')} Tax confirmation — ${taxCheck.detail}`);
      } else {
        pendingCount += 1;
        console.log(`${tag('PENDING')} Tax confirmation — ${taxCheck.detail}`);
      }
    }

    // 4. SMTP configuration + optional live test email
    const smtpStatus = getSmtpProviderStatus();
    if (!smtpStatus.configured) {
      failCount += 1;
      console.log(
        `${tag('FAIL')} SMTP config — Missing/invalid env vars: ${smtpStatus.missingEnv.join(', ') || 'SMTP_HOST, SMTP_FROM'}`
      );
    } else if (args.testEmail) {
      const emailRes = await sendPlatformTestEmail({
        to: args.testEmail,
        requestedBy: 'cli:readiness:payments',
      });
      if (emailRes.ok) {
        console.log(
          `${tag('PASS')} SMTP test email — Sent to ${emailRes.to}${emailRes.providerMessageId ? ` (id=${emailRes.providerMessageId})` : ''}`
        );
      } else {
        failCount += 1;
        console.log(`${tag('FAIL')} SMTP test email — ${emailRes.error || emailRes.status}`);
      }
    } else {
      pendingCount += 1;
      console.log(
        `${tag('PENDING')} SMTP config — Configured (host/from present, auth=${smtpStatus.hasAuth}); run with --test-email <addr> to verify live delivery.`
      );
    }

    // 5. Private Supabase Storage round-trip probe (private, upload, download, integrity, public blocked, delete)
    const storageProbe = await runStorageRoundTripProbe(config);
    if (storageProbe.ok) {
      console.log(
        `${tag('PASS')} Private storage round-trip — Bucket "${storageProbe.bucket}" verified (private, upload, download, SHA-256, public blocked, deleted).`
      );
    } else {
      failCount += 1;
      const stepSummary = Object.entries(storageProbe.steps)
        .map(([k, v]) => `${k}=${v ? 'ok' : 'fail'}`)
        .join(', ');
      console.log(
        `${tag('FAIL')} Private storage round-trip — ${storageProbe.detail} [${storageProbe.errorCode}] (${stepSummary})`
      );
    }

    console.log(`\nSummary: ${failCount} failed, ${pendingCount} pending verification.`);
    if (args.strict && (failCount > 0 || pendingCount > 0)) {
      process.exitCode = 1;
    } else if (failCount > 0) {
      process.exitCode = 1;
    }
  } finally {
    await db.close();
  }
}

main().catch(err => {
  console.error(`[readiness:payments] Error: ${err?.message || String(err)}`);
  process.exit(1);
});
