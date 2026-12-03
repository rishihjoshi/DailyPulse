// DST-aware 5:30 AM America/Chicago schedule gate tests.
// Run: node --test scripts/test-schedule.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldRunAtCentralMorning } from './schedule-gate.mjs';

test('Dec 2026 (CST = UTC-6): skips 10:30 UTC (4:30 AM CST) and runs 11:30 UTC (5:30 AM CST)', () => {
  const prev = '2026-12-14T11:30:10.000Z';
  const early = shouldRunAtCentralMorning(Date.parse('2026-12-15T10:30:00Z'), prev);
  assert.equal(early.run, false, early.reason);

  const onTime = shouldRunAtCentralMorning(Date.parse('2026-12-15T11:30:00Z'), prev);
  assert.equal(onTime.run, true, onTime.reason);

  // If 11:30 UTC already published, a delayed/duplicate trigger on same CST day skips.
  const dup = shouldRunAtCentralMorning(
    Date.parse('2026-12-15T12:15:00Z'),
    '2026-12-15T11:31:00Z',
  );
  assert.equal(dup.run, false, dup.reason);
});

test('Apr 2027 (CDT = UTC-5): runs 10:30 UTC (5:30 AM CDT) and skips 11:30 UTC (6:30 AM CDT)', () => {
  const prev = '2027-04-14T10:30:10.000Z';
  const onTime = shouldRunAtCentralMorning(Date.parse('2027-04-15T10:30:00Z'), prev);
  assert.equal(onTime.run, true, onTime.reason);

  const secondCron = shouldRunAtCentralMorning(
    Date.parse('2027-04-15T11:30:00Z'),
    '2027-04-15T10:31:00Z',
  );
  assert.equal(secondCron.run, false, secondCron.reason);

  // Automatic recovery: if 10:30 UTC was dropped in CDT, 11:30 UTC still runs.
  const recovery = shouldRunAtCentralMorning(Date.parse('2027-04-15T11:30:00Z'), prev);
  assert.equal(recovery.run, true, recovery.reason);
});

test('handles DST transition Sundays (Mar 14, 2027 spring forward & Nov 7, 2027 fall back)', () => {
  // Spring forward: 2027-03-14 at 02:00 CST -> 03:00 CDT, so 10:30 UTC is 5:30 AM CDT.
  assert.equal(
    shouldRunAtCentralMorning(Date.parse('2027-03-14T10:30:00Z'), '2027-03-13T11:30:00Z').run,
    true,
  );
  // Fall back: 2027-11-07 at 02:00 CDT -> 01:00 CST, so 10:30 UTC is 4:30 AM CST (skip) and 11:30 UTC is 5:30 AM CST (run).
  assert.equal(
    shouldRunAtCentralMorning(Date.parse('2027-11-07T10:30:00Z'), '2027-11-06T10:30:00Z').run,
    false,
  );
  assert.equal(
    shouldRunAtCentralMorning(Date.parse('2027-11-07T11:30:00Z'), '2027-11-06T10:30:00Z').run,
    true,
  );
});

test('still runs at 5:30 AM Central even if a manual dispatch ran at 2:00 AM earlier that day', () => {
  const earlyManual = '2026-12-15T08:00:00.000Z'; // 2:00 AM CST
  assert.equal(
    shouldRunAtCentralMorning(Date.parse('2026-12-15T11:30:00Z'), earlyManual).run,
    true,
  );
});
