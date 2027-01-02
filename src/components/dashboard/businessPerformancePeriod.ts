export type BusinessPerformancePeriod =
  | 'this_month'
  | 'last_month'
  | 'this_quarter'
  | 'this_year';

export interface PerformancePeriodOption {
  value: BusinessPerformancePeriod;
  label: string;
}

export const BUSINESS_PERFORMANCE_PERIOD_OPTIONS: PerformancePeriodOption[] = [
  { value: 'this_month', label: 'This Month' },
  { value: 'last_month', label: 'Last Month' },
  { value: 'this_quarter', label: 'This Quarter' },
  { value: 'this_year', label: 'This Year' },
];

export interface PerformancePeriodRange {
  period: BusinessPerformancePeriod;
  startDate: string;
  endDate: string;
  prevStartDate: string;
  prevEndDate: string;
  label: string;
  prevLabel: string;
}

function toIsoDate(year: number, monthIndex: number, day: number): string {
  return new Date(Date.UTC(year, monthIndex, day)).toISOString().slice(0, 10);
}

function lastDayOfMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function shortMonthLabel(year: number, monthIndex: number): string {
  return new Date(Date.UTC(year, monthIndex, 1)).toLocaleDateString('en-US', {
    month: 'short',
    timeZone: 'UTC',
  });
}

export function resolvePerformancePeriodRange(
  period: BusinessPerformancePeriod,
  now: Date,
  activeFinancialYear?: { startDate: string; endDate: string; code?: string } | null
): PerformancePeriodRange {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();

  if (period === 'this_month') {
    const startDate = toIsoDate(year, month, 1);
    const endDate = toIsoDate(year, month, lastDayOfMonth(year, month));
    const prevDate = new Date(Date.UTC(year, month - 1, 1));
    const prevYear = prevDate.getUTCFullYear();
    const prevMonth = prevDate.getUTCMonth();
    return {
      period,
      startDate,
      endDate,
      prevStartDate: toIsoDate(prevYear, prevMonth, 1),
      prevEndDate: toIsoDate(prevYear, prevMonth, lastDayOfMonth(prevYear, prevMonth)),
      label: 'This Month',
      prevLabel: `vs ${shortMonthLabel(prevYear, prevMonth)}`,
    };
  }

  if (period === 'last_month') {
    const currDate = new Date(Date.UTC(year, month - 1, 1));
    const cYear = currDate.getUTCFullYear();
    const cMonth = currDate.getUTCMonth();
    const prevDate = new Date(Date.UTC(cYear, cMonth - 1, 1));
    const pYear = prevDate.getUTCFullYear();
    const pMonth = prevDate.getUTCMonth();
    return {
      period,
      startDate: toIsoDate(cYear, cMonth, 1),
      endDate: toIsoDate(cYear, cMonth, lastDayOfMonth(cYear, cMonth)),
      prevStartDate: toIsoDate(pYear, pMonth, 1),
      prevEndDate: toIsoDate(pYear, pMonth, lastDayOfMonth(pYear, pMonth)),
      label: 'Last Month',
      prevLabel: `vs ${shortMonthLabel(pYear, pMonth)}`,
    };
  }

  if (period === 'this_quarter') {
    const qStartMonth = Math.floor(month / 3) * 3;
    const prevQDate = new Date(Date.UTC(year, qStartMonth - 3, 1));
    const prevQYear = prevQDate.getUTCFullYear();
    const prevQStartMonth = prevQDate.getUTCMonth();
    const prevQNum = Math.floor(prevQStartMonth / 3) + 1;
    return {
      period,
      startDate: toIsoDate(year, qStartMonth, 1),
      endDate: toIsoDate(year, qStartMonth + 2, lastDayOfMonth(year, qStartMonth + 2)),
      prevStartDate: toIsoDate(prevQYear, prevQStartMonth, 1),
      prevEndDate: toIsoDate(
        prevQYear,
        prevQStartMonth + 2,
        lastDayOfMonth(prevQYear, prevQStartMonth + 2)
      ),
      label: 'This Quarter',
      prevLabel: `vs Q${prevQNum} ${prevQYear}`,
    };
  }

  const startDate = activeFinancialYear?.startDate ?? toIsoDate(year, 0, 1);
  const endDate = activeFinancialYear?.endDate ?? toIsoDate(year, 11, 31);
  const prevYear = Number(startDate.slice(0, 4)) - 1;
  return {
    period: 'this_year',
    startDate,
    endDate,
    prevStartDate: `${prevYear}${startDate.slice(4)}`,
    prevEndDate: `${prevYear}${endDate.slice(4)}`,
    label: activeFinancialYear?.code || 'This Year',
    prevLabel: `vs FY-${prevYear}`,
  };
}

export interface CompactDeltaBadge {
  direction: 'up' | 'down' | 'flat';
  pct: number | null;
  text: string;
}

export function formatPerformanceDelta(
  current: number,
  previous: number | null | undefined
): CompactDeltaBadge | null {
  if (previous === null || previous === undefined || !Number.isFinite(previous)) {
    return null;
  }
  if (!Number.isFinite(current)) return null;

  const diff = current - previous;
  if (diff === 0) {
    return { direction: 'flat', pct: 0, text: '0%' };
  }
  if (previous === 0) {
    return { direction: diff > 0 ? 'up' : 'down', pct: null, text: 'New' };
  }
  const rawPct = (Math.abs(diff) / Math.abs(previous)) * 100;
  const rounded = rawPct >= 10 ? Math.round(rawPct) : Number(rawPct.toFixed(1));
  const formatted = Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
  return {
    direction: diff > 0 ? 'up' : 'down',
    pct: rounded,
    text: `${diff > 0 ? '+' : '-'}${formatted}%`,
  };
}
