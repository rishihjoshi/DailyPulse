#!/usr/bin/env node
// DST-aware schedule gate for 5:30 AM America/Chicago.
// GitHub Actions crons run in UTC only ('30 10,11 * * *'):
//   - 10:30 UTC = 5:30 AM CDT (e.g. Apr 2027) and 4:30 AM CST (e.g. Dec 2026)
//   - 11:30 UTC = 6:30 AM CDT (e.g. Apr 2027) and 5:30 AM CST (e.g. Dec 2026)
// This gate ensures the job runs once per Central-time morning at >= 05:15 local,
// automatically adapting across CST/CDT transitions while recovering if the 10:30 UTC
// slot is dropped by GitHub during CDT.

import { pathToFileURL } from 'node:url';

export const CENTRAL_TZ = 'America/Chicago';

function centralParts(ms) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CENTRAL_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(ms));
  const num = type => Number(parts.find(p => p.type === type)?.value ?? NaN);
  const hour = num('hour') % 24;
  const minute = num('minute');
  const date = `${num('year')}-${String(num('month')).padStart(2, '0')}-${String(num('day')).padStart(2, '0')}`;
  return { date, hour, minute, minsSinceMidnight: hour * 60 + minute };
}

/**
 * Return `{ run, reason }` indicating whether a scheduled trigger at `nowMs`
 * should execute for the `targetHour:targetMinute` America/Chicago briefing.
 */
export function shouldRunAtCentralMorning(
  nowMs = Date.now(),
  lastGeneratedAt = null,
  targetHour = 5,
  targetMinute = 30,
) {
  const now = centralParts(nowMs);
  const targetMins = targetHour * 60 + targetMinute;
  // 15-minute early margin handles minor runner/clock skew while cleanly rejecting 04:30 CST (270 < 315).
  const minRunMins = targetMins - 15;
  const hhmm = `${String(now.hour).padStart(2, '0')}:${String(now.minute).padStart(2, '0')}`;

  if (now.minsSinceMidnight < minRunMins) {
    return {
      run: false,
      reason: `local time ${hhmm} ${CENTRAL_TZ} is before ${String(targetHour).padStart(2, '0')}:${String(targetMinute).padStart(2, '0')} window`,
    };
  }

  if (lastGeneratedAt) {
    const lastMs = new Date(lastGeneratedAt).getTime();
    if (Number.isFinite(lastMs)) {
      const last = centralParts(lastMs);
      if (last.date === now.date && last.minsSinceMidnight >= minRunMins) {
        return {
          run: false,
          reason: `already published for ${now.date} in ${CENTRAL_TZ} at ${String(last.hour).padStart(2, '0')}:${String(last.minute).padStart(2, '0')}`,
        };
      }
    }
  }

  return {
    run: true,
    reason: `active for ${now.date} ${hhmm} ${CENTRAL_TZ}`,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lastGeneratedAt = process.argv[2] || '';
  const res = shouldRunAtCentralMorning(Date.now(), lastGeneratedAt);
  console.error(`schedule-gate: run=${res.run} (${res.reason})`);
  console.log(res.run ? 'true' : 'false');
}
