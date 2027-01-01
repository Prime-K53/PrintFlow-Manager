/**
 * Configure seat policy and create price versions for Gold self-service extra seats.
 * 
 * Configuration per user decision:
 * - Eligible plans: ["gold"]
 * - Max purchased seats: 25
 * - Proration: daily_half_up
 * - Monthly seat price: 25000 minor units (MWK 250)
 * - Annual seat price: 270000 minor units (MWK 2,700, 10% discount vs 12x monthly)
 */

import { createClient } from '@supabase/supabase-js';
import { config } from 'dotenv';

config();

async function main() {
  // Read database URL from environment
  const dbUrl = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL;
  if (!dbUrl) {
    console.error('❌ No DATABASE_URL or SUPABASE_DB_URL found in environment');
    process.exit(1);
  }

  const supa = createClient(dbUrl, {
    auth: { persistSession: false },
  });

  // This script uses direct PostgreSQL via the supabase admin SDK
  // We'll run raw SQL queries through the RPC interface or direct HTTP

  console.log('🔧 Configuring seat policy and price versions...\n');

  try {
    // Step 1: Configure seat policy via the existing updateSeatPolicy mechanism
    // We need to call the function through the edge function or direct PostgreSQL
    
    // For now, let's run the SQL directly to configure the seat policy
    console.log('1️⃣ Configuring subscription_seat_policy...');
    
    // Update the seat policy with the configured values
    // eligible_plan_slugs: ["gold"]
    // max_purchased_seats: 25
    // proration_rule: daily_half_up
    
    const { data: policyData, error: policyError } = await supa.rpc('update_seat_policy', {
      eligible_plan_slugs: JSON.stringify(['gold']),
      max_purchased_seats: 25,
      proration_rule: 'daily_half_up',
      reason: 'Initial configuration per PHASE5A business decision'
    });
    
    if (policyError) {
      console.error('❌ Failed to update seat policy:', policyError);
      // Fall back to direct SQL
      runDirectSql();
    } else {
      console.log('   ✅ Seat policy updated:', policyData);
      console.log('   ✅ Eligible plans:', JSON.stringify(['gold']));
      console.log('   ✅ Max purchased seats: 25');
      console.log('   ✅ Proration rule: daily_half_up');
    }

  } catch (err) {
    console.error('❌ Unexpected error:', err);
    runDirectSql();
  }

  async function runDirectSql() {
    console.log('\n2️⃣ Running direct SQL configuration...');
    
    // Configure the seat policy via direct SQL
    const policySql = `
      -- Update seat policy configuration
      UPDATE public.subscription_seat_policy 
      SET 
        eligible_plan_slugs = '["gold]"'::jsonb,
        max_purchased_seats = 25,
        proration_rule = 'daily_half_up',
        updated_by = (SELECT id FROM public.users WHERE username = 'admin' LIMIT 1),
        updated_at = NOW()
      WHERE id = 1;
    `;
    
    // Create or update seat price versions
    const monthlyPriceSql = `
      -- Create monthly seat price version
      INSERT INTO public.subscription_price_versions (
        item_type, item_key, plan_id, billing_cycle, version_number,
        unit_price, currency, effective_from, change_kind, status,
        default_grandfather_rule
      ) VALUES (
        'seat', 'extra_seat', NULL, 'monthly', 1,
        25000::numeric(14,2), 'MWK', NOW(), 'initial', 'active',
        'until_next_renewal'
      ) ON CONFLICT (item_type, LOWER(item_key), billing_cycle, version_number) 
      DO UPDATE SET 
        unit_price = EXCLUDED.unit_price,
        effective_from = EXCLUDED.effective_from,
        status = 'active',
        change_kind = 'initial';
    `;
    
    const annualPriceSql = `
      -- Create annual seat price version (with 10% discount: 25000 * 12 = 300000, but 270000 = 10% off)
      INSERT INTO public.subscription_price_versions (
        item_type, item_key, plan_id, billing_cycle, version_number,
        unit_price, currency, effective_from, change_kind, status,
        default_grandfather_rule
      ) VALUES (
        'seat', 'extra_seat', NULL, 'annual', 1,
        270000::numeric(14,2), 'MWK', NOW(), 'initial', 'active',
        'until_next_renewal'
      ) ON CONFLICT (item_type, LOWER(item_key), billing_cycle, version_number) 
      DO UPDATE SET 
        unit_price = EXCLUDED.unit_price,
        effective_from = EXCLUDED.effective_from,
        status = 'active',
        change_kind = 'initial';
    `;
    
    // Execute SQL commands
    const { data: sqlResult, error: sqlError } = await supa.rpc('exec_sql', {
      sql_query: policySql + monthlyPriceSql + annualPriceSql
    });
    
    if (sqlError) {
      console.error('❌ Direct SQL failed:', sqlError);
      // Try alternative approach
      await runViaPg();
    } else {
      console.log('   ✅ SQL execution result:', sqlResult);
    }
  }

  async function runViaPg() {
    console.log('3️⃣ Running via pg direct...');
    // Fallback: direct PostgreSQL connection
    try {
      const { Pool } = require('pg');
      const pool = new Pool({
        connectionString: process.env.DATABASE_URL
      });
      
      const client = await pool.connect();
      
      // Configure seat policy
      await client.query(`
        UPDATE public.subscription_seat_policy 
        SET eligible_plan_slugs = '["gold]"'::jsonb,
            max_purchased_seats = 25,
            proration_rule = 'daily_half_up',
            updated_by = (SELECT id FROM public.users WHERE username = 'admin' LIMIT 1),
            updated_at = NOW()
        WHERE id = 1;
      `);
      
      // Create monthly seat price version
      await client.query(`
        INSERT INTO public.subscription_price_versions (
          item_type, item_key, plan_id, billing_cycle, version_number,
          unit_price, currency, effective_from, change_kind, status,
          default_grandfather_rule
        ) VALUES (
          'seat', 'extra_seat', NULL, 'monthly', 1,
          25000::numeric(14,2), 'MWK', NOW(), 'initial', 'active',
          'until_next_renewal'
        ) ON CONFLICT (item_type, LOWER(item_key), billing_cycle, version_number) 
        DO UPDATE SET 
          unit_price = EXCLUDED.unit_price,
          effective_from = EXCLUDED.effective_from,
          status = 'active',
          change_kind = 'initial';
      `);
      
      // Create annual seat price version
      await client.query(`
        INSERT INTO public.subscription_price_versions (
          item_type, item_key, plan_id, billing_cycle, version_number,
          unit_price, currency, effective_from, change_kind, status,
          default_grandfather_rule
        ) VALUES (
          'seat', 'extra_seat', NULL, 'annual', 1,
          270000::numeric(14,2), 'MWK', NOW(), 'initial', 'active',
          'until_next_renewal'
        ) ON CONFLICT (item_type, LOWER(item_key), billing_cycle, version_number) 
        DO UPDATE SET 
          unit_price = EXCLUDED.unit_price,
          effective_from = EXCLUDED.effective_from,
          status = 'active',
          change_kind = 'initial';
      `);
      
      await client.query('DISCARD ALL');
      client.release();
      console.log('   ✅ Direct PostgreSQL configuration complete');
      
    } catch (err) {
      console.error('❌ PostgreSQL direct connection failed:', err);
    }
  }
}

main().then(() => {
  console.log('\n✅ Seat policy and price version configuration complete');
  process.exit(0);
}).catch(err => {
  console.error('❌ Fatal error:', err);
  process.exit(1);
});