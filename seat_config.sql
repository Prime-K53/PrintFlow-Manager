-- 1. Configure seat policy
UPDATE public.subscription_seat_policy 
SET 
  eligible_plan_slugs = '["gold"]'::jsonb,
  max_purchased_seats = 25,
  proration_rule = 'daily_half_up',
  updated_by = (SELECT id FROM public.users WHERE username = 'admin' LIMIT 1),
  updated_at = NOW()
WHERE id = 1;

-- 2. Create monthly seat price version (MWK 250.00 major units; NUMERIC(14,2))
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

-- 3. Create annual seat price version (MWK 2,700.00 major units; NUMERIC(14,2), 10% discount vs 12x monthly)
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

-- 4. Verify configuration
SELECT 'Seat policy:' AS component, eligible_plan_slugs, max_purchased_seats, proration_rule FROM public.subscription_seat_policy WHERE id = 1;
SELECT 'Monthly price version:' AS component, version_number, unit_price, billing_cycle FROM public.subscription_price_versions WHERE item_type = 'seat' AND item_key = 'extra_seat' AND status = 'active';
SELECT 'Annual price version:' AS component, version_number, unit_price, billing_cycle FROM public.subscription_price_versions WHERE item_type = 'seat' AND item_key = 'extra_seat' AND status = 'active';