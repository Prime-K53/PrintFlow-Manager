const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/**
 * Canonical application display date formatter.
 * Produces a single consistent format across tables, cards, headers and details:
 * e.g. `"2026-12-29"` -> `"29 Dec 2026"`.
 */
export function formatDisplayDate(raw?: string | Date | null, fallback = '—'): string {
  if (raw === null || raw === undefined || raw === '') return fallback;

  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return fallback;
    return `${raw.getDate()} ${SHORT_MONTHS[raw.getMonth()]} ${raw.getFullYear()}`;
  }

  const text = String(raw).trim();
  if (!text) return fallback;

  // Prefer direct calendar parsing for ISO date / datetime prefixes so timezone
  // offsets never shift a ledger date backward or forward by one day.
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${day} ${SHORT_MONTHS[month - 1]} ${year}`;
    }
  }

  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return text;
  return `${parsed.getDate()} ${SHORT_MONTHS[parsed.getMonth()]} ${parsed.getFullYear()}`;
}
