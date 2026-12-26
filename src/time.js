'use strict';
// BATCH 0 shared module (core) — see batch-0-core.js / README BACKEND-BATCHES.
// Philippine time helpers. Asia/Manila is UTC+8 year-round (no DST),
// so fixed-offset math is exact and avoids timezone database issues.
const PH_OFFSET_MS = 8 * 60 * 60 * 1000;

let fakeNow = null; // test-only clock override (set via /api/test/clock in NODE_ENV=test)
function setFakeNow(d) { fakeNow = d; }
function now() { return fakeNow ? new Date(fakeNow.getTime()) : new Date(); }

// Parts of an instant in Philippine time.
function phParts(instant) {
  const d = new Date(instant.getTime() + PH_OFFSET_MS);
  return {
    year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
    hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(),
    weekday: d.getUTCDay(), // 0 Sun .. 6 Sat
  };
}
function pad(n) { return String(n).padStart(2, '0'); }
function phDateStr(instant) { const p = phParts(instant); return `${p.year}-${pad(p.month)}-${pad(p.day)}`; }
function todayPH() { return phDateStr(now()); }
function phMinutes(instant) { const p = phParts(instant); return p.hour * 60 + p.minute; }

// "2026-12-16" + "07:58" (PH wall time) -> instant
function phToInstant(dateStr, timeStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm, ss] = timeStr.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh, mm, ss || 0) - PH_OFFSET_MS);
}
// datetime-local value "2026-12-16T07:58" interpreted as PH wall time
function phLocalToInstant(localStr) {
  const [date, time] = localStr.split('T');
  return phToInstant(date, time.length === 5 ? time + ':00' : time);
}
function fmtTimePH(instant) {
  if (!instant) return null;
  const p = phParts(new Date(instant));
  const ampm = p.hour >= 12 ? 'PM' : 'AM';
  const h = p.hour % 12 === 0 ? 12 : p.hour % 12;
  return `${h}:${pad(p.minute)} ${ampm}`;
}
function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}
function weekdayOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
function daysInMonth(monthStr) { // "2026-12"
  const [y, m] = monthStr.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

module.exports = { now, setFakeNow, phParts, phDateStr, todayPH, phMinutes, phToInstant, phLocalToInstant, fmtTimePH, addDays, weekdayOf, daysInMonth, pad };
