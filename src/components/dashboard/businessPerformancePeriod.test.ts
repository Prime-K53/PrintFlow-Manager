import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatPerformanceDelta,
  resolvePerformancePeriodRange,
} from './businessPerformancePeriod';

test('resolvePerformancePeriodRange computes month boundaries accurately', () => {
  const now = new Date('2027-01-15T12:00:00.000Z');
  const thisMonth = resolvePerformancePeriodRange('this_month', now);
  assert.equal(thisMonth.startDate, '2027-01-01');
  assert.equal(thisMonth.endDate, '2027-01-31');
  assert.equal(thisMonth.prevStartDate, '2026-12-01');
  assert.equal(thisMonth.prevEndDate, '2026-12-31');
  assert.equal(thisMonth.prevLabel, 'vs Dec');

  const lastMonth = resolvePerformancePeriodRange('last_month', now);
  assert.equal(lastMonth.startDate, '2026-12-01');
  assert.equal(lastMonth.endDate, '2026-12-31');
  assert.equal(lastMonth.prevStartDate, '2026-11-01');
  assert.equal(lastMonth.prevEndDate, '2026-11-30');
  assert.equal(lastMonth.prevLabel, 'vs Nov');
});

test('resolvePerformancePeriodRange computes quarter and year boundaries accurately', () => {
  const now = new Date('2027-01-15T12:00:00.000Z');
  const quarter = resolvePerformancePeriodRange('this_quarter', now);
  assert.equal(quarter.startDate, '2027-01-01');
  assert.equal(quarter.endDate, '2027-03-31');
  assert.equal(quarter.prevStartDate, '2026-10-01');
  assert.equal(quarter.prevEndDate, '2026-12-31');
  assert.equal(quarter.prevLabel, 'vs Q4 2026');

  const year = resolvePerformancePeriodRange('this_year', now, {
    startDate: '2027-01-01',
    endDate: '2027-12-31',
    code: 'FY-2027',
  });
  assert.equal(year.startDate, '2027-01-01');
  assert.equal(year.endDate, '2027-12-31');
  assert.equal(year.prevStartDate, '2026-01-01');
  assert.equal(year.prevEndDate, '2026-12-31');
  assert.equal(year.label, 'FY-2027');
});

test('formatPerformanceDelta handles positive, negative, flat, and zero-base cases', () => {
  assert.deepEqual(formatPerformanceDelta(118, 100), {
    direction: 'up',
    pct: 18,
    text: '+18%',
  });
  assert.deepEqual(formatPerformanceDelta(80, 100), {
    direction: 'down',
    pct: 20,
    text: '-20%',
  });
  assert.deepEqual(formatPerformanceDelta(100, 100), {
    direction: 'flat',
    pct: 0,
    text: '0%',
  });
  assert.deepEqual(formatPerformanceDelta(500, 0), {
    direction: 'up',
    pct: null,
    text: 'New',
  });
  assert.equal(formatPerformanceDelta(500, null), null);
});
