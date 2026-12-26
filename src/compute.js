'use strict';
// BATCH 0 shared module (core) — see batch-0-core.js / README BACKEND-BATCHES.
// ONE attendance computation module. Dashboard, Attendance page, DTR sheets
// and CSV export all call computeDay/computeRange so numbers always agree.
const { fmtTimePH, weekdayOf, addDays, daysInMonth, pad, todayPH, now, phParts } = require('./time');

// Fallback only (fix #19): real times come from the employee's assigned
// schedule in ctx.schedules; this matches the seeded College default.
const DEFAULT_SCHEDULE_TIMES = { amIn: '08:00', amOut: '12:00', pmIn: '13:00', pmOut: '17:00', graceMinutes: 15 };
function timeToMin(v, fallback) {
  const m = /^(\d{2}):(\d{2})$/.exec(typeof v === 'string' ? v : '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : fallback;
}
// The schedule that governs this employee: their assigned schedule,
// else the default schedule, else the seeded College times.
function scheduleTimes(emp, ctx) {
  const list = (ctx && ctx.schedules) || [];
  const found = (emp && emp.schedule_times && emp.schedule_times.amIn ? emp.schedule_times : null)
    || list.find(x => String(x.id) === String(emp && emp.schedule_id) && x.mode === 'fixed')
    || list.find(x => x.is_default && x.mode === 'fixed')
    || null;
  if (!found) return { ...DEFAULT_SCHEDULE_TIMES };
  return {
    amIn: found.amIn || found.am_in, amOut: found.amOut || found.am_out,
    pmIn: found.pmIn || found.pm_in, pmOut: found.pmOut || found.pm_out,
    graceMinutes: Number(found.graceMinutes ?? found.grace_minutes ?? 0) || 0,
  };
}
// Fix #22: flexible schedule = PART-TIME automatically. Behaviour
// follows TYPE: part-time (declared weekly class blocks, In/Out pairs)
// and guard (duty pairs) are flexible; regular is fixed AM/PM. A
// regular can no longer sit on a flexible schedule (migration +
// resolveSchedule enforce it), so schedule mode is not consulted here.
function isFlexible(emp) {
  return Boolean(emp) && emp.type !== 'regular';
}
// Declared class blocks for one weekday (fix #22). emp.class_blocks =
// [{weekday 0=Sun..6=Sat, start_time 'HH:MM', end_time}], attached by
// Batch 0 queries. Returns sorted blocks with minute values + labels.
function declaredBlocks(emp, weekday) {
  if (!emp || emp.type !== 'parttime' || !Array.isArray(emp.class_blocks)) return [];
  const fmt = hm => fmtTimePH(new Date(Date.UTC(2026, 0, 1,
    Number(hm.slice(0, 2)) - 8, Number(hm.slice(3, 5)))));
  return emp.class_blocks
    .filter(b => Number(b.weekday) === weekday)
    .map(b => ({ weekday, start_time: b.start_time, end_time: b.end_time,
      startMin: timeToMin(b.start_time, 0), endMin: timeToMin(b.end_time, 0),
      label: `${fmt(b.start_time)}–${fmt(b.end_time)}` }))
    .sort((a, b) => a.startMin - b.startMin);
}
// Guard Shift schedule (fix #28): one shift pair assigned to a
// Guard-type employee, overnight allowed (22:00-06:00). Returns
// {name, start_time, end_time, startMin, endMin, overnight,
// duration_hours, label} or null (guard with no shift declared =
// flexible duty pairs, never absent — unchanged).
function guardShift(emp, ctx) {
  if (!emp || emp.type !== 'guard') return null;
  const list = (ctx && ctx.schedules) || [];
  const found = list.find(x => String(x.id) === String(emp.schedule_id) && x.mode === 'guard')
    || (emp.schedule_mode === 'guard' && emp.schedule_shift ? {
      name: emp.schedule_name, shiftStart: emp.schedule_shift.start,
      shiftEnd: emp.schedule_shift.end } : null);
  if (!found) return null;
  const start = found.shiftStart || found.shift_start;
  const end = found.shiftEnd || found.shift_end;
  const startMin = timeToMin(start, null), endMin = timeToMin(end, null);
  if (startMin === null || endMin === null || startMin === endMin) return null;
  const overnight = endMin < startMin;
  const mins = (endMin - startMin + 1440) % 1440;
  const fmt = hm => fmtTimePH(new Date(Date.UTC(2026, 0, 1,
    Number(hm.slice(0, 2)) - 8, Number(hm.slice(3, 5)))));
  return { name: found.name || emp.schedule_name || 'Guard Shift',
    start_time: start, end_time: end, startMin, endMin, overnight,
    duration_hours: Math.round(mins / 60 * 100) / 100,
    label: `${fmt(start)}–${fmt(end)}${overnight ? ' (overnight)' : ''}` };
}
const SLOT_LABEL = { am_in: 'AM Time In', am_out: 'AM Time Out', pm_in: 'PM Time In', pm_out: 'PM Time Out' };

function isHoliday(dateStr, holidays) {
  // Annual holidays (fix #21) repeat every year on the same month-day;
  // a Feb 29 annual simply only lands in leap years. One-time entries
  // (incl. suspensions/ranges) match their exact dates as before.
  return holidays.find(h => h.annual
    ? dateStr.slice(5) === String(h.start_date).slice(5, 10)
    : dateStr >= h.start_date && dateStr <= h.end_date) || null;
}

// logs: all logs for this employee with log_date in [date-1, date] (prev day
// needed so an overnight guard/part-time pair is attributed to its In date).
// Each log: {id, slot, kind, scanned_at(Date), log_date}
function computeDay(emp, dateStr, logs, ctx) {
  const { holidays } = ctx;
  const wd = weekdayOf(dateStr);
  // Working days are Monday-Saturday; Sunday only is off (fix #15).
  // `weekend` name/status value kept for compatibility, means Sunday.
  const weekend = wd === 0;
  const holiday = isHoliday(dateStr, holidays);
  const today = todayPH();
  const dayLogs = logs.filter(l => l.log_date === dateStr).sort((a, b) => a.scanned_at - b.scanned_at);

  const leaveRec = ((ctx && ctx.leave) || []).find(r =>
    String(r.employee_id) === String(emp.id) && dateStr >= r.start_date && dateStr <= r.end_date) || null;
  const base = {
    date: dateStr, weekend, holiday: holiday ? holiday.name : null,
    amIn: null, amOut: null, pmIn: null, pmOut: null,
    pairs: [], hours: 0, incomplete: false, missing: [],
    declared_blocks: [], declared_hours: 0, declared_shift: null, remark: null, leave_type: null, leave_days: 0, leave_paid: null,
    late_minutes: 0, late_am_minutes: 0, late_pm_minutes: 0,
    status: 'present', logIds: dayLogs.map(l => l.id),
  };

  if (!isFlexible(emp, ctx)) {
    const bySlot = {};
    for (const l of dayLogs) if (l.slot) bySlot[l.slot] = l;
    base.amIn = bySlot.am_in ? fmtTimePH(bySlot.am_in.scanned_at) : null;
    base.amOut = bySlot.am_out ? fmtTimePH(bySlot.am_out.scanned_at) : null;
    base.pmIn = bySlot.pm_in ? fmtTimePH(bySlot.pm_in.scanned_at) : null;
    base.pmOut = bySlot.pm_out ? fmtTimePH(bySlot.pm_out.scanned_at) : null;

    let mins = 0;
    for (const [inSlot, outSlot] of [['am_in', 'am_out'], ['pm_in', 'pm_out']]) {
      if (bySlot[inSlot] && bySlot[outSlot]) {
        mins += Math.max(0, (bySlot[outSlot].scanned_at - bySlot[inSlot].scanned_at) / 60000);
      }
    }
    base.hours = Math.min(8, Math.round((mins / 60) * 100) / 100); // capped at 8/day

    // Fix #39 late (supersedes fix #16 no-late): Regular fixed only.
    // Part-time and Guard never late. Status stays Present/Incomplete;
    // late is minutes BEYOND start+grace (College 8:00+15 grace:
    // 8:15 on time, 8:16 = Late 1m; HS 7:15 no grace: 7:16 = Late 1m).
    // Same grace applies to PM In. Sunday/holiday/future: no late.
    const schedLate = scheduleTimes(emp, ctx);
    if (!weekend && !holiday && dateStr <= today) {
      const inMin = log => { const p = phParts(log.scanned_at); return p.hour * 60 + p.minute; };
      if (bySlot.am_in) base.late_am_minutes =
        Math.max(0, inMin(bySlot.am_in) - (timeToMin(schedLate.amIn, 8 * 60) + schedLate.graceMinutes));
      if (bySlot.pm_in) base.late_pm_minutes =
        Math.max(0, inMin(bySlot.pm_in) - (timeToMin(schedLate.pmIn, 13 * 60) + schedLate.graceMinutes));
      base.late_minutes = base.late_am_minutes + base.late_pm_minutes;
      if (base.late_minutes > 0) base.remark = `Late ${base.late_minutes}m`;
    }

    // Incomplete: an In with no matching Out, once that Out is already
    // due — 30 minutes after the employee's own schedule Out time
    // (fix #19; was hardcoded 12:30 / 17:30 for HS/College).
    const sched = scheduleTimes(emp, ctx);
    const nowMin = phParts(now()).hour * 60 + phParts(now()).minute;
    const amDue = dateStr < today || (dateStr === today && nowMin > timeToMin(sched.amOut, 12 * 60) + 30);
    const pmDue = dateStr < today || (dateStr === today && nowMin > timeToMin(sched.pmOut, 17 * 60) + 30);
    // Incomplete either way: In without Out (once due) OR orphan Out
    // without its In (fix #13 — e.g. after deleting/editing the In).
    if (bySlot.am_in && !bySlot.am_out && amDue) base.missing.push('AM Out');
    if (bySlot.pm_in && !bySlot.pm_out && pmDue) base.missing.push('PM Out');
    if (!bySlot.am_in && bySlot.am_out) base.missing.push('AM In');
    if (!bySlot.pm_in && bySlot.pm_out) base.missing.push('PM In');
    if (weekend || holiday || dateStr > today) base.missing = [];
    base.incomplete = base.missing.length > 0;

    if (dayLogs.length === 0) {
      if (weekend) base.status = 'weekend';
      else if (holiday) base.status = 'holiday';
      else if (dateStr > today) base.status = 'scheduled';
      else if (dateStr === today && nowMin <= timeToMin(sched.pmOut, 17 * 60) + 30) base.status = 'not_yet'; // day not over yet (own schedule)
      else base.status = 'absent';
    } else if (base.incomplete) base.status = 'incomplete';
    else base.status = 'present';
    applyLeave(base, leaveRec, dayLogs.length > 0, weekend, holiday);
    return base;
  }

  // Part-time / guard: in/out pairs. Pair sequentially across the
  // window; a pair belongs to the date of its In log (overnight-safe).
  const windowLogs = logs
    .filter(l => l.log_date === dateStr || l.log_date === addDays(dateStr, -1)
      || l.log_date === addDays(dateStr, 1))
    .sort((a, b) => a.scanned_at - b.scanned_at);
  let open = null;
  let orphanOut = false;
  for (const l of windowLogs) {
    if (l.kind === 'in') { if (!open) open = l; }
    else if (l.kind === 'out' && !open) { if (l.log_date === dateStr) orphanOut = true; }
    else if (l.kind === 'out' && open) {
      if (open.log_date === dateStr) {
        const h = Math.max(0, (l.scanned_at - open.scanned_at) / 3600000);
        base.pairs.push({ in: fmtTimePH(open.scanned_at), out: fmtTimePH(l.scanned_at), hours: Math.round(h * 100) / 100, inId: open.id, outId: l.id });
        base.hours += h;
      }
      open = null;
    }
  }
  const nowMin = phParts(now()).hour * 60 + phParts(now()).minute;
  if (emp.type === 'parttime') {
    // Fix #22 declared weekly class schedule: blocks that weekday are
    // the expectation. No blocks = No class (never absent/counted,
    // Sunday class counts when declared). Declared + no logs: Not yet
    // until 30m after the last block ends, then Absent. Credited hours
    // = actual pairs capped at the declared total (no declaration but
    // logs = actual hours, Present, remark flags the missing schedule).
    const declared = declaredBlocks(emp, wd);
    base.declared_blocks = declared.map(({ weekday, start_time, end_time, label }) =>
      ({ weekday, start_time, end_time, label }));
    base.declared_hours = Math.round(
      declared.reduce((sum, b) => sum + (b.endMin - b.startMin), 0) / 60 * 100) / 100;
    const lastEnd = declared.length ? declared[declared.length - 1].endMin : null;
    const due = lastEnd !== null &&
      (dateStr < today || (dateStr === today && nowMin > lastEnd + 30));
    if (open && open.log_date === dateStr) {
      base.pairs.push({ in: fmtTimePH(open.scanned_at), out: null, hours: 0, inId: open.id, outId: null });
      base.incomplete = declared.length ? due
        : dateStr < today || (dateStr === today &&
            nowMin > timeToMin(scheduleTimes(null, ctx).pmOut, 17 * 60) + 30);
      if (base.incomplete) base.missing.push('Out');
    }
    if (orphanOut && dateStr <= today && !holiday) {
      base.incomplete = true;
      if (!base.missing.includes('In')) base.missing.push('In');
    }
    if (holiday || dateStr > today) { base.incomplete = false; base.missing = []; }
    if (declared.length) base.hours = Math.min(base.hours, base.declared_hours);
    base.hours = Math.round(base.hours * 100) / 100;
    if (holiday) base.status = dayLogs.length ? (base.incomplete ? 'incomplete' : 'present') : 'holiday';
    else if (dateStr > today) base.status = declared.length ? 'scheduled' : 'no_class';
    else if (!declared.length) {
      base.status = dayLogs.length ? (base.incomplete ? 'incomplete' : 'present') : 'no_class';
      if (dayLogs.length) base.remark = 'No declared schedule';
    } else if (dayLogs.length === 0) base.status = due ? 'absent' : 'not_yet';
    else base.status = base.incomplete ? 'incomplete' : 'present';
    applyLeave(base, leaveRec, dayLogs.length > 0, weekend, holiday);
    return base;
  }
  // Guard duty pairs. With an assigned Guard Shift (fix #28) the
  // shift is the expectation every day — Sunday/holiday included
  // (guards are on duty): no log 30m after shift end = Absent, open
  // pair then = Incomplete, credited hours capped at shift duration.
  // Overnight shifts belong to their START date (pair In date), so
  // the due moment is end time on the following day. A guard with
  // no shift declared keeps the old flexible behaviour: open pair
  // incomplete after the default PM Out + 30m, Sunday/holiday never
  // incomplete, never absent.
  const shift = guardShift(emp, ctx);
  if (shift) {
    base.declared_shift = { name: shift.name, start_time: shift.start_time,
      end_time: shift.end_time, overnight: shift.overnight,
      duration_hours: shift.duration_hours, label: shift.label };
    base.declared_hours = shift.duration_hours;
  }
  const dueDate = shift && shift.overnight ? addDays(dateStr, 1) : dateStr;
  const shiftDue = Boolean(shift) && dateStr <= today &&
    (dueDate < today || (dueDate === today && nowMin > shift.endMin + 30));
  if (open && open.log_date === dateStr) {
    base.pairs.push({ in: fmtTimePH(open.scanned_at), out: null, hours: 0, inId: open.id, outId: null });
    base.incomplete = shift ? shiftDue
      : dateStr < today ||
        (dateStr === today && nowMin > timeToMin(scheduleTimes(null, ctx).pmOut, 17 * 60) + 30);
    if (base.incomplete) base.missing.push('Out');
  }
  if (orphanOut && dateStr <= today && (shift || (!weekend && !holiday))) {
    base.incomplete = true;
    if (!base.missing.includes('In')) base.missing.push('In');
  }
  if (!shift && (weekend || holiday || dateStr > today)) { base.incomplete = false; base.missing = []; }
  if (dateStr > today) { base.incomplete = false; base.missing = []; }
  if (shift) base.hours = Math.min(base.hours, shift.duration_hours);
  base.hours = Math.round(base.hours * 100) / 100;
  // Own-day logs only: yesterday's overnight Out landing today does
  // not make today present — the pair belongs to its In date.
  const ownLogs = dayLogs.filter(l => l.kind === 'in' || orphanOut);
  if (shift) {
    if (dateStr > today) base.status = 'scheduled';
    else if (ownLogs.length === 0) base.status = shiftDue ? 'absent' : 'not_yet';
    else base.status = base.incomplete ? 'incomplete' : 'present';
    if (holiday && base.status === 'absent') base.remark = holiday.name;
  } else if (dayLogs.length === 0) {
    base.status = weekend ? 'weekend' : holiday ? 'holiday' : 'no_log';
  } else base.status = base.incomplete ? 'incomplete' : 'present';
  applyLeave(base, leaveRec, ownLogs.length > 0, weekend, holiday);
  return base;
}
// Fix #29 Leave: overrides absent/no-log/not-yet/no-class. Actual logs
// win (Present/Incomplete, leave not counted that day). Sunday/holiday
// stay Sunday/holiday unless logs. Half-day record = 0.5.
function applyLeave(base, rec, hasLogs, weekend, holiday) {
  if (!rec) return;
  // Fix #37: day cell/label always shows the leave TYPE code
  // (VL/SL/custom) even for LWP; LWP appears only in totals column.
  const paid = rec.paid !== false;
  base.leave_paid = paid;
  base.leave_type = rec.type;
  if (hasLogs) { base.remark = base.remark || `Leave ${rec.type}`; return; }
  if (weekend || holiday) return;
  base.status = 'leave'; base.incomplete = false; base.missing = [];
  base.leave_days = rec.half_day ? 0.5 : 1;
  base.remark = `Leave ${rec.type}`;
}

// Fix #24: arbitrary date range (HR picks start/end in Generate DTR).
// Same per-day rules; days/totals cover only [from, to] inclusive, so
// cross-month ranges and quincena presets all share one code path.
function computeRange(emp, from, to, logs, ctx) {
  const days = [];
  const totals = { hours: 0, present: 0, absent: 0, incomplete: 0, leave: 0, official_leave: 0, lwp: 0, late_minutes: 0, late_days: 0 };
  for (let dateStr = from; dateStr <= to; dateStr = addDays(dateStr, 1)) {
    const day = computeDay(emp, dateStr, logs, ctx);
    days.push(day);
    totals.hours += day.hours;
    totals.late_minutes += day.late_minutes || 0;
    if ((day.late_minutes || 0) > 0) totals.late_days++;
    if (['present', 'incomplete'].includes(day.status)) totals.present++;
    if (day.status === 'absent') totals.absent++;
    if (day.incomplete) totals.incomplete++;
    if (day.status === 'leave') {
      totals.leave += day.leave_days || 1;
      if (day.leave_paid === false) totals.lwp += day.leave_days || 1;
      else totals.official_leave += day.leave_days || 1;
    }
  }
  totals.hours = Math.round(totals.hours * 100) / 100; totals.leave = Math.round(totals.leave*100)/100;
  totals.official_leave = Math.round(totals.official_leave*100)/100; totals.lwp = Math.round(totals.lwp*100)/100;
  return { employee: emp, month: from.slice(0, 7), from, to, days, totals };
}

module.exports = { DEFAULT_SCHEDULE_TIMES, SLOT_LABEL, computeDay, computeRange, isHoliday, isFlexible, declaredBlocks, guardShift, scheduleTimes, timeToMin };
