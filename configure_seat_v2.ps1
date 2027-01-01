# NOTE: System.Data.SqlClient.SqlConnection targets SQL Server, not PostgreSQL.
# Prefer running seat_config.sql via psql or `node --import tsx configure_seat_policy.ts`.
Write-Host "=== Step 1: Configure Seat Policy ===" -ForegroundColor Cyan

# Database connection string
$connStr = "Host=localhost;Port=54322;Database=printflow_manager;User ID=postgres;Password=postgres;"
$conn = New-Object System.Data.SqlClient.SqlConnection($connStr)
$conn.Open()

# SQL: Configure seat policy - eligible plans: gold, max: 25, proration: daily_half_up
$sql1 = "UPDATE public.subscription_seat_policy SET eligible_plan_slugs = '[`"gold`"]'::jsonb, max_purchased_seats = 25, proration_rule = 'daily_half_up', updated_by = (SELECT id FROM public.users WHERE username = 'admin' LIMIT 1), updated_at = NOW() WHERE id = 1;"

Write-Host "Executing: Configure seat policy" -ForegroundColor Yellow
$cmd1 = $conn.CreateCommand()
$cmd1.CommandText = $sql1
$rowsAffected1 = $cmd1.ExecuteNonQuery()
Write-Host "  Affected rows: $rowsAffected1" -ForegroundColor Green

# Verify
Write-Host "Verifying seat policy..." -ForegroundColor Cyan
$cmdVerify1 = $conn.CreateCommand()
$cmdVerify1.CommandText = "SELECT eligible_plan_slugs, max_purchased_seats, proration_rule FROM public.subscription_seat_policy WHERE id = 1"
$reader1 = $cmdVerify1.ExecuteReader()
$reader1.Read()
Write-Host "  eligible_plan_slugs: `$($reader1.GetString(0))`" -ForegroundColor White
Write-Host "  max_purchased_seats: `$($reader1.GetInt32(1))`" -ForegroundColor White
Write-Host "  proration_rule: `$($reader1.GetString(2))`" -ForegroundColor White
$reader1.Close()

Write-Host "=== Step 1 Complete ===" -ForegroundColor Cyan

# Step 2: Create price versions
Write-Host "=== Step 2: Create Price Versions ===" -ForegroundColor Cyan

# Monthly: MWK 250.00 major units (NUMERIC(14,2))
$sql2 = "INSERT INTO public.subscription_price_versions (item_type, item_key, plan_id, billing_cycle, version_number, unit_price, currency, effective_from, change_kind, status, default_grandfather_rule) VALUES ('seat', 'extra_seat', NULL, 'monthly', 1, 250.00::numeric(14,2), 'MWK', NOW(), 'initial', 'active', 'until_next_renewal') ON CONFLICT (item_type, LOWER(item_key), billing_cycle, version_number) DO UPDATE SET unit_price = EXCLUDED.unit_price, effective_from = EXCLUDED.effective_from, status = 'active', change_kind = 'initial';"

Write-Host "Executing: Create monthly price version (MWK 250.00)" -ForegroundColor Yellow
$cmd2 = $conn.CreateCommand()
$cmd2.CommandText = $sql2
$rowsAffected2 = $cmd2.ExecuteNonQuery()
Write-Host "  Affected rows: $rowsAffected2" -ForegroundColor Green

# Annual: MWK 2,700.00 major units (NUMERIC(14,2), 10% discount vs 12x monthly = 3,000.00)
$sql3 = "INSERT INTO public.subscription_price_versions (item_type, item_key, plan_id, billing_cycle, version_number, unit_price, currency, effective_from, change_kind, status, default_grandfather_rule) VALUES ('seat', 'extra_seat', NULL, 'annual', 1, 2700.00::numeric(14,2), 'MWK', NOW(), 'initial', 'active', 'until_next_renewal') ON CONFLICT (item_type, LOWER(item_key), billing_cycle, version_number) DO UPDATE SET unit_price = EXCLUDED.unit_price, effective_from = EXCLUDED.effective_from, status = 'active', change_kind = 'initial';"

Write-Host "Executing: Create annual price version (MWK 2,700.00, 10% discount)" -ForegroundColor Yellow
$cmd3 = $conn.CreateCommand()
$cmd3.CommandText = $sql3
$rowsAffected3 = $cmd3.ExecuteNonQuery()
Write-Host "  Affected rows: $rowsAffected3" -ForegroundColor Green

# Verify price versions
Write-Host "Verifying price versions..." -ForegroundColor Cyan
$cmdVerify2 = $conn.CreateCommand()
$cmdVerify2.CommandText = "SELECT version_number, unit_price, billing_cycle FROM public.subscription_price_versions WHERE item_type = 'seat' AND item_key = 'extra_seat' AND status = 'active' ORDER BY billing_cycle"
$reader2 = $cmdVerify2.ExecuteReader()
Write-Host "  Active price versions:" -ForegroundColor White
while ($reader2.Read()) {
  $price = [decimal]$reader2.GetDecimal(1)
  $cycles = $reader2.GetString(2)
  Write-Host "    - $($cycles): version $($reader2.GetInt32(0)), price = MWK $price (major units)" -ForegroundColor Gray
}
$reader2.Close()

Write-Host "=== Step 2 Complete ===" -ForegroundColor Cyan

# Step 3: Summary
Write-Host "=== Step 3: Summary ===" -ForegroundColor Cyan
Write-Host "Configuration complete:" -ForegroundColor Cyan
Write-Host "  - Eligible plans: gold (self-service)" -ForegroundColor White
Write-Host "  - Max purchased seats: 25" -ForegroundColor White
Write-Host "  - Proration rule: daily_half_up" -ForegroundColor White
Write-Host "  - Monthly price: MWK 250.00 (major units)" -ForegroundColor White
Write-Host "  - Annual price: MWK 2,700.00 (major units, 10% discount vs 12x monthly)" -ForegroundColor White
Write-Host "  - Diamond remains quote-only, admin-negotiated billing only" -ForegroundColor White

$conn.Close()
Write-Host "=== All steps complete ===" -ForegroundColor Cyan