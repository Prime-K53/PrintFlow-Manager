import { describe, expect, it } from 'vitest';
import { formatDisplayDate } from './date';

describe('formatDisplayDate', () => {
  it('formats ISO dates as D Mon YYYY without timezone drift', () => {
    expect(formatDisplayDate('2026-12-29')).toBe('29 Dec 2026');
    expect(formatDisplayDate('2026-01-05')).toBe('5 Jan 2026');
    expect(formatDisplayDate('2026-07-14T23:59:59.000Z')).toBe('14 Jul 2026');
  });

  it('formats Date instances consistently', () => {
    expect(formatDisplayDate(new Date(2026, 11, 29))).toBe('29 Dec 2026');
  });

  it('returns fallback for empty or nullish values', () => {
    expect(formatDisplayDate(null)).toBe('—');
    expect(formatDisplayDate(undefined)).toBe('—');
    expect(formatDisplayDate('')).toBe('—');
    expect(formatDisplayDate('', 'N/A')).toBe('N/A');
  });
});
