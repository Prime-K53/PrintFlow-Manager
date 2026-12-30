import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { loadServerConfig } from '../src/server/config.ts';
import { createServerDatabase } from '../src/server/db.ts';
import {
  evaluateSellerProfileCompleteness,
  getPlatformSellerProfileRecord,
  normalizePaymentInstructions,
  upsertPlatformSellerProfile,
  validateSellerProfileRequestBody,
} from '../src/server/services/platformSellerProfileService.ts';
import {
  updateSubscriptionPlan,
  writeSubscriptionAuditEvent,
} from '../src/server/services/subscriptionService.ts';

function parseArgs(argv: string[]): { command: string | null; flags: Record<string, string | boolean> } {
  const [command = null, ...rest] = argv;
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith('--')) {
      throw new Error(`Unexpected argument "${token}". Use --flag value syntax.`);
    }
    const key = token.slice(2);
    const next = rest[i + 1];
    if (!next || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return { command, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function printUsage(): void {
  console.log(`PrintFlow Manager — Audited Subscription Configuration CLI

Usage (dry-run by default; pass --apply to write changes):

  1) Set plan prices:
     npm run configure:subscription -- set-plan-prices \\
       --plan <slug> \\
       --monthly <amount> \\
       --annual <amount> \\
       --reason "<why>" \\
       --actor-email <platform-admin-email> \\
       [--currency MWK] \\
       [--annual-override] \\
       [--apply]

  2) Set seller profile from JSON file:
     npm run configure:subscription -- set-seller-profile \\
       --file <path-to-seller-profile.json> \\
       --reason "<why>" \\
       --actor-email <platform-admin-email> \\
       [--apply]

Seller profile JSON shape:
  {
    "legalName": "...",
    "address": "...",
    "phone": "...",
    "email": "...",
    "website": "...",
    "tpin": "...",
    "paymentInstructions": {
      "bank": [{ "bankName": "...", "accountName": "...", "accountNumber": "...", "branch": "...", "swiftCode": "..." }],
      "mobileMoney": [{ "provider": "...", "accountName": "...", "number": "..." }]
    }
  }

Notes:
  - Defaults to dry-run (no database mutation).
  - --apply requires --reason (min 5 chars) and an active platform admin --actor-email.
  - Refuses placeholder/zero prices for active non-quote-only plans.
  - Never invent prices, TPIN, or bank details; keep secrets out of git.
`);
}

async function resolvePlatformAdminActor(
  tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> },
  actorEmail: string
): Promise<{ userId: number; username: string; email: string }> {
  const normalized = actorEmail.trim().toLowerCase();
  const res = await tx.query(
    `SELECT pa.user_id, pa.email, u.username, u.is_active
       FROM platform_admins pa
       JOIN users u ON u.id = pa.user_id
      WHERE LOWER(pa.email) = $1
        AND pa.is_active = TRUE
        AND u.is_active = TRUE
      LIMIT 1`,
    [normalized]
  );
  if (res.rows.length === 0) {
    throw new Error(
      `No active platform admin found for --actor-email "${actorEmail}". Only active platform admins may apply audited configuration changes.`
    );
  }
  const row = res.rows[0];
  return {
    userId: Number(row.user_id),
    username: String(row.username || row.email),
    email: String(row.email),
  };
}

async function handleSetPlanPrices(flags: Record<string, string | boolean>): Promise<void> {
  const planSlug = getStringFlag(flags, 'plan')?.toLowerCase();
  const monthlyRaw = getStringFlag(flags, 'monthly');
  const annualRaw = getStringFlag(flags, 'annual');
  const currency = getStringFlag(flags, 'currency')?.toUpperCase();
  const reason = getStringFlag(flags, 'reason');
  const actorEmail = getStringFlag(flags, 'actor-email');
  const annualOverride = flags['annual-override'] === true;
  const apply = flags.apply === true;

  if (!planSlug || !monthlyRaw || !annualRaw) {
    throw new Error('set-plan-prices requires --plan, --monthly, and --annual.');
  }
  const monthlyNum = Number(monthlyRaw);
  const annualNum = Number(annualRaw);
  if (!Number.isFinite(monthlyNum) || !Number.isFinite(annualNum) || monthlyNum < 0 || annualNum < 0) {
    throw new Error('--monthly and --annual must be valid non-negative numbers.');
  }
  if (apply) {
    if (!reason || reason.length < 5) {
      throw new Error('--apply requires --reason with at least 5 characters.');
    }
    if (!actorEmail) {
      throw new Error('--apply requires --actor-email pointing to an active platform admin.');
    }
  }

  const config = loadServerConfig();
  const db = await createServerDatabase(config);
  try {
    await db.withSystemDb(async tx => {
      const planRes = await tx.query<{
        id: number;
        slug: string;
        display_name: string;
        currency: string;
        monthly_price: string;
        annual_price: string;
        is_active: boolean;
        is_quote_only: boolean;
      }>(
        `SELECT id, slug, display_name, currency, monthly_price, annual_price, is_active, is_quote_only
           FROM subscription_plans
          WHERE LOWER(slug) = $1
          LIMIT 1`,
        [planSlug]
      );
      if (planRes.rows.length === 0) {
        throw new Error(`Subscription plan "${planSlug}" was not found.`);
      }
      const plan = planRes.rows[0];
      if (plan.is_active && !plan.is_quote_only && (monthlyNum <= 0 || annualNum <= 0)) {
        throw new Error(
          `Refusing to set 0.00 price on active standard plan "${plan.slug}". Keep plans unpriced until real prices are approved.`
        );
      }
      const nextCurrency = currency || String(plan.currency);

      console.log(`Plan: ${plan.display_name} (${plan.slug}, id=${plan.id})`);
      console.log(`  Current: ${plan.currency} ${plan.monthly_price}/mo, ${plan.annual_price}/yr (active=${plan.is_active}, quoteOnly=${plan.is_quote_only})`);
      console.log(`  Target:  ${nextCurrency} ${monthlyRaw}/mo, ${annualRaw}/yr (annualOverride=${annualOverride})`);

      if (!apply) {
        console.log('\n[DRY-RUN] No changes written. Re-run with --apply --reason "..." --actor-email <admin> to commit.');
        return;
      }

      const actor = await resolvePlatformAdminActor(tx, actorEmail!);
      const updated = await updateSubscriptionPlan(tx, {
        planId: Number(plan.id),
        currency: nextCurrency,
        monthlyPrice: monthlyRaw,
        annualPrice: annualRaw,
        annualPriceOverride: annualOverride,
        overrideReason: annualOverride ? reason : undefined,
        reason,
        actor: { userId: actor.userId, username: actor.username },
      });

      console.log(
        `\n[APPLIED] Updated plan "${updated.plan.slug}" to ${updated.plan.currency} ${updated.plan.monthlyPrice}/mo, ${updated.plan.annualPrice}/yr (audited by ${actor.email}).`
      );
    });
  } finally {
    await db.close();
  }
}

async function handleSetSellerProfile(flags: Record<string, string | boolean>): Promise<void> {
  const filePathRaw = getStringFlag(flags, 'file');
  const reason = getStringFlag(flags, 'reason');
  const actorEmail = getStringFlag(flags, 'actor-email');
  const apply = flags.apply === true;

  if (!filePathRaw) {
    throw new Error('set-seller-profile requires --file <path-to-json>.');
  }
  const resolved = path.resolve(process.cwd(), filePathRaw);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Seller profile JSON file not found: ${resolved}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (err: any) {
    throw new Error(`Failed to parse JSON in ${resolved}: ${err?.message || String(err)}`);
  }

  const body = validateSellerProfileRequestBody(parsed);
  if (apply) {
    if (!reason || reason.length < 5) {
      throw new Error('--apply requires --reason with at least 5 characters.');
    }
    if (!actorEmail) {
      throw new Error('--apply requires --actor-email pointing to an active platform admin.');
    }
  }

  const config = loadServerConfig();
  const db = await createServerDatabase(config);
  try {
    await db.withSystemDb(async tx => {
      const current = await getPlatformSellerProfileRecord(tx);
      const currentCompleteness = evaluateSellerProfileCompleteness(current);
      const previewInstructions = normalizePaymentInstructions(body.paymentInstructions);
      const asStr = (val: unknown): string | null =>
        typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
      const previewProfile = {
        legalName: asStr(body.legalName),
        address: asStr(body.address),
        phone: asStr(body.phone),
        email: asStr(body.email),
        website: asStr(body.website),
        tpin: asStr(body.tpin),
        paymentInstructions: previewInstructions,
        updatedBy: null,
        updatedAt: null,
      };
      const previewCompleteness = evaluateSellerProfileCompleteness(previewProfile);

      console.log(`Seller profile current complete: ${currentCompleteness.isComplete}`);
      console.log(`Seller profile target complete:  ${previewCompleteness.isComplete}`);
      console.log(`  Legal name: ${previewProfile.legalName || '(empty)'}`);
      console.log(`  TPIN:       ${previewProfile.tpin || '(empty)'}`);
      console.log(`  Email:      ${previewProfile.email || '(empty)'}`);
      console.log(`  Phone:      ${previewProfile.phone || '(empty)'}`);
      console.log(
        `  Payment instructions: ${previewInstructions.bank.length} bank, ${previewInstructions.mobileMoney.length} mobile money`
      );
      if (previewCompleteness.missingLabels.length > 0) {
        console.log(`  Missing required: ${previewCompleteness.missingLabels.join('; ')}`);
      }

      if (!apply) {
        console.log('\n[DRY-RUN] No changes written. Re-run with --apply --reason "..." --actor-email <admin> to commit.');
        return;
      }

      const actor = await resolvePlatformAdminActor(tx, actorEmail!);
      const updated = await upsertPlatformSellerProfile(tx, body, {
        userId: actor.userId,
        username: actor.username,
      });
      await writeSubscriptionAuditEvent(tx, {
        companyId: null,
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorScope: 'platform_admin',
        eventType: 'SELLER_PROFILE_UPDATED',
        entityType: 'platform_seller_profile',
        entityId: 1,
        previousState: {
          legalName: updated.previous.legalName,
          tpin: updated.previous.tpin,
          email: updated.previous.email,
          phone: updated.previous.phone,
          bankCount: updated.previous.paymentInstructions.bank.length,
          mobileMoneyCount: updated.previous.paymentInstructions.mobileMoney.length,
        },
        newState: {
          legalName: updated.profile.legalName,
          tpin: updated.profile.tpin,
          email: updated.profile.email,
          phone: updated.profile.phone,
          bankCount: updated.profile.paymentInstructions.bank.length,
          mobileMoneyCount: updated.profile.paymentInstructions.mobileMoney.length,
          isComplete: updated.completeness.isComplete,
          source: 'cli:configure-subscription',
        },
        reason: reason!,
      });

      console.log(
        `\n[APPLIED] Seller profile updated (complete=${updated.completeness.isComplete}, audited by ${actor.email}).`
      );
    });
  } finally {
    await db.close();
  }
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (!command || command === '--help' || command === '-h' || flags.help === true) {
    printUsage();
    return;
  }
  if (command === 'set-plan-prices') {
    await handleSetPlanPrices(flags);
    return;
  }
  if (command === 'set-seller-profile') {
    await handleSetSellerProfile(flags);
    return;
  }
  printUsage();
  throw new Error(`Unknown command "${command}".`);
}

main().catch(err => {
  console.error(`[configure:subscription] Error: ${err?.message || String(err)}`);
  process.exit(1);
});
