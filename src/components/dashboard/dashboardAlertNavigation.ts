/** Map dashboard alert keys to the module where the alert can be resolved. */
export function alertTargetView(key: string): string {
  const normalizedKey = key.toLowerCase();
  if (normalizedKey.includes('pay')) return 'bills';
  if (normalizedKey.includes('receiv') || normalizedKey.includes('invoice')) return 'invoices';
  if (normalizedKey.includes('stock') || normalizedKey.includes('inventory')) return 'inventory';
  if (normalizedKey.includes('bank') || normalizedKey.includes('recon')) return 'reconciliation';
  if (normalizedKey.includes('approval')) return 'finance-controls';
  if (normalizedKey.includes('job') || normalizedKey.includes('production')) return 'production-schedule';
  if (normalizedKey.includes('polic') || normalizedKey.includes('email')) return 'finance-controls';
  return 'reports';
}
