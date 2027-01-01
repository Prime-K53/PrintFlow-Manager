/**
 * Configure seat policy and create price versions for Gold self-service extra seats.
 *
 * Configuration per user decision:
 * - Eligible plans: ["gold"]
 * - Max purchased seats: 25
 * - Proration: daily_half_up
 * - Monthly seat price: MWK 250.00 (major units; NUMERIC(14,2))
 * - Annual seat price: MWK 2,700.00 (major units; NUMERIC(14,2), 10% discount vs 12x monthly)
 */

import { config } from 'dotenv';
import pg from 'pg';

const PgPool = (pg as unknown as { Pool: new (config: Record<string, unknown>) => any }).Pool;

config();

async function main() {
  const dbUrl = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL;
  if (!dbUrl) {
    console.error('No DATABASE_URL or SUPABASE_DB_URL found in environment');
    process.exit(1);
  }

  const pool = new PgPool({ connectionString: dbUrl });
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    await client.query(`
      UPDATE public.subscription_seat_policy
      SET
        eligible_plan_slugs = '["gold"]'::jsonb,
        max_purchased_seats = 25,
        proration_rule = 'daily_half_up',
        updated_by = (SELECT id FROM public.users WHERE username = 'admin' LIMIT 1),
        updated_at = NOW()
      WHERE id = 1;
    `);

    await client.query(`
      INSERT INTO public.subscription_price_versions (
        item_type, item_key, plan_id, billing_cycle, version_number,
        unit_price, currency, effective_from, change_kind, status,
        default_grandfather_rule
      ) VALUES (
        'seat', 'extra_seat', NULL, 'monthly', 1,
        250.00::numeric(14,2), 'MWK', NOW(), 'initial', 'active',
        'until_next_renewal'
      ) ON CONFLICT (item_type, LOWER(item_key), billing_cycle, version_number)
      DO UPDATE SET
        unit_price = EXCLUDED.unit_price,
        effective_from = EXCLUDED.effective_from,
        status = 'active',
        change_kind = 'initial';
    `);

    await client.query(`
      INSERT INTO public.subscription_price_versions (
        item_type, item_key, plan_id, billing_cycle, version_number,
        unit_price, currency, effective_from, change_kind, status,
        default_grandfather_rule
      ) VALUES (
        'seat', 'extra_seat', NULL, 'annual', 1,
        2700.00::numeric(14,2), 'MWK', NOW(), 'initial', 'active',
        'until_next_renewal'
      ) ON CONFLICT (item_type, LOWER(item_key), billing_cycle, version_number)
      DO UPDATE SET
        unit_price = EXCLUDED.unit_price,
        effective_from = EXCLUDED.effective_from,
        status = 'active',
        change_kind = 'initial';
    `);

    await client.query('COMMIT');
    console.log('Seat policy and price version configuration complete.');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('Fatal error:', err);
    process.exit(1);
  });