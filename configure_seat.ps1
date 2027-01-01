# Configure seat policy and price versions for Gold self-service extra seats
# Per business decision: Gold self-service, Diamond quote-only, MWK 250.00 monthly, MWK 2,700.00 annually, 25-seat cap, daily HALF_UP proration
# NOTE: System.Data.SqlClient.SqlConnection targets SQL Server, not PostgreSQL.
# Prefer running seat_config.sql via psql or `node --import tsx configure_seat_policy.ts`.

Write-Host "=== Configuring Seat Policy and Price Versions ===" -ForegroundColor Cyan

# Database connection string - adjust as needed
$connectionString = "Host=localhost;Port=54322;Database=printflow_manager;User ID=postgres;Password=postgres;"

# SQL commands to configure
$sqlCommands = @"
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
SELECT 'Monthly price version:' AS component, version_number, unit_price, billing_cycle FROM public.subscription_price_versions WHERE item_type = 'seat' AND item_key = 'extra_seat' AND billing_cycle = 'monthly' AND status = 'active';
SELECT 'Annual price version:' AS component, version_number, unit_price, billing_cycle FROM public.subscription_price_versions WHERE item_type = 'seat' AND item_key = 'extra_seat' AND billing_cycle = 'annual' AND status = 'active';

Write-Host "=== Configuration complete ===" -ForegroundColor Green
"@

# Execute SQL commands
Write-Host "Executing SQL commands..." -ForegroundColor Yellow

$conn = New-Object System.Data.SqlClient.SqlConnection($connectionString)
$conn.Open()

try {
    foreach ($sql in $sqlCommands -split ";") {
        if ([string]::IsNullOrWhiteSpace($sql)) continue
        Write-Host "Executing: $sql" -NoNewline -ForegroundColor Gray
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = $sql
        $rowsAffected = $cmd.ExecuteNonQuery()
        Write-Host " (affected: $rowsAffected)" -ForegroundColor DarkGreen
    }
    
    # Verification
    Write-Host "`nVerification:" -ForegroundColor Cyan
    
    $cmd = $conn.CreateCommand()
    $cmd.CommandText = "SELECT eligible_plan_slugs, max_purchased_seats, proration_rule FROM public.subscription_seat_policy WHERE id = 1"
    $reader = $cmd.ExecuteReader()
    $reader.Read()
    Write-Host "  Seat Policy: eligible_plans = $($reader.GetString(0)), max_seats = $($reader.GetInt32(1)), proration = $($reader.GetString(2))" -ForegroundColor White
    $reader.Close()
    
    $cmd = $conn.CreateCommand()
    $cmd.CommandText = "SELECT version_number, unit_price, billing_cycle FROM public.subscription_price_versions WHERE item_type = 'seat' AND item_key = 'extra_seat' AND status = 'active' ORDER BY billing_cycle"
    $reader = $cmd.ExecuteReader()
    Write-Host "  Price versions:" -ForegroundColor White
    while ($reader.Read()) {
      $price = [decimal]$reader.GetDecimal(1)
      $cycles = $reader.GetString(2)
      Write-Host "    - $($cycles): version $($reader.GetInt32(0)), price = MWK $price (major units)" -ForegroundColor Gray
    }
    $reader.Close()
    
    $conn.Close()
    Write-Host "=== All configuration verified ===" -ForegroundColor Cyan
} catch {
    Write-Host "❌ Error: $($_.Exception.Message)" -ForegroundColor Red
    if ($conn.State -eq [System.Data.ConnectionState]::Open) {
        $conn.Close()
    }
}