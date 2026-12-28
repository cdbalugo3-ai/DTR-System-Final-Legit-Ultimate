'use strict';
// ============================================================
// BATCH 3 — SETTINGS + SCAN TERMINAL (backend)
// Owns: schedules (working hours), holidays, accounts/users, audit log,
// scan terminal (guard check-in, employee scan, end duty).
// Future changes to settings/terminal go HERE only —
// Batch 1 and Batch 2 stay untouched.
// ============================================================
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { q, err, wrap, auth, adminOnly, recordsOnly, attendanceRead, terminalOnly, terminalAuth, signTerminalToken, audit, superOnly, requirePerm, hasPerm, PERMISSION_GROUPS, ALL_PERMISSIONS, BUILTIN_ROLES, cleanPermissions, parsePermissions, effectivePermissions, roleLabelFor,
  getEmployee, logsFor, attachClassBlocks,
  getSchedules, normSchedule, getHolidays, normInstant, normHoliday,
  activeGuardSession, guardDutyInfo, insertLog, T, signToken, publicUser, ctx, allEmployees } = require('./batch-0-core');
const { SLOT_LABEL, scheduleTimes, timeToMin, isFlexible, declaredBlocks, guardShift, isHoliday } = require('./compute');

const TYPE_LABEL = { regular: 'Regular', parttime: 'Part-time', guard: 'Guard' };
// QR recognition (fix #21): the payload is UNCHANGED — type/schedule are
// read from the employee record server-side and shown on the result.
function scanEmployee(emp) {
  // Part-time: today's declared class blocks ride along (fix #22).
  const declared = emp.type === 'parttime'
    ? declaredBlocks(emp, T.phParts(T.now()).weekday) : [];
  // Guard Shift (fix #28): the assigned shift rides along so the
  // terminal confirms Guard · Morning Guard · 6:00 AM–2:00 PM.
  const shift = guardShift(emp, { schedules: emp._schedules || [] });
  return { name: emp.name, employee_no: emp.employee_no, department: emp.department,
    photo: emp.photo || null, type: emp.type, type_label: TYPE_LABEL[emp.type] || emp.type,
    schedule_name: emp.schedule_name || null, schedule_mode: emp.schedule_mode || null,
    shift_label: shift ? shift.label : null,
    declared_today: declared.map(b => b.label) };
}
// Flexible pair number for today (Time In #2 = second pair of the day).
async function pairNumber(empId, kind) {
  const today = T.todayPH();
  const logs = await logsFor(empId, today, today);
  const ins = logs.filter(l => l.kind === 'in' && !l.slot).length;
  return Math.max(1, ins);
}

const router = express.Router();

// ---------- scan terminal ----------
// Fix #47: public terminal (no account login). Locked until a guard
// scans their own QR; that check-in issues a terminal token bound to
// the duty session. Employee scans + logbook require that token (or a
// Superuser/Guard account) — no guard on duty, no employee scan,
// enforced here server-side. Locked status leaks nothing.
const scanFails = new Map(); // ip -> {count, until} invalid-QR abuse
function scanBlocked(ip) {
  const rec = scanFails.get(ip);
  return rec && rec.until > Date.now();
}
function scanFailed(ip) {
  if (scanFails.size > 1000) {
    const now = Date.now();
    for (const [k, v] of scanFails) if (v.until <= now) scanFails.delete(k);
  }
  const rec = scanFails.get(ip) || { count: 0, until: 0 };
  rec.count++;
  if (rec.count >= 30) { rec.until = Date.now() + 10 * 60 * 1000; rec.count = 0; }
  scanFails.set(ip, rec);
}
const terminalTokenOk = (req, session) => Boolean(session && req.terminal &&
  Number(req.terminal.session_id) === Number(session.id) &&
  Number(req.terminal.guard_employee_id) === Number(session.guard_employee_id));
const terminalUnlocked = (req, session) => Boolean(req.user) || terminalTokenOk(req, session);
const scanOnlyUser = req => Boolean(req.user && req.user.role !== 'superuser' &&
  (req.user.permissions || []).length === 1 && req.user.permissions[0] === 'scan.terminal');

router.get('/api/scan/status', terminalAuth, wrap(async (req, res) => {
  const session = await activeGuardSession();
  if (!terminalUnlocked(req, session)) {
    return res.json({ locked: true, guardOnDuty: null, recent: [], todayLogs: [] });
  }
  const [recent, todayLogs] = await Promise.all([
    q(`SELECT al.*, e.name, e.employee_no, e.type,
    s.name AS schedule_name, s.mode AS schedule_mode,
    s.shift_start, s.shift_end FROM attendance_logs al
    JOIN employees e ON e.id=al.employee_id LEFT JOIN schedules s ON s.id=e.schedule_id
    ORDER BY al.scanned_at DESC, al.id DESC LIMIT 8`),
    q(`SELECT al.*, e.name, e.employee_no, e.type FROM attendance_logs al
    JOIN employees e ON e.id=al.employee_id WHERE al.log_date=$1
    ORDER BY al.scanned_at DESC, al.id DESC LIMIT 100`, [T.todayPH()]),
  ]);
  res.json({
    locked: false,
    guardOnDuty: guardDutyInfo(session),
    // Guard today's logbook (read-only; corrections are Superuser only).
    todayLogs: todayLogs.rows.map(r => ({
      name: r.name, employee_no: r.employee_no, type: r.type,
      type_label: TYPE_LABEL[r.type] || r.type,
      action: r.slot ? SLOT_LABEL[r.slot] : (r.kind === 'in' ? 'Time In' : 'Time Out'),
      time: T.fmtTimePH(normInstant(r.scanned_at)),
    })),
    recent: recent.rows.map(r => ({
      name: r.name, employee_no: r.employee_no, type: r.type,
      type_label: TYPE_LABEL[r.type] || r.type,
      schedule_name: r.schedule_name || null, schedule_mode: r.schedule_mode || null,
      shift_label: r.schedule_mode === 'guard' && r.shift_start
        ? `${r.shift_start}–${r.shift_end}` : null,
      action: r.slot ? SLOT_LABEL[r.slot] : (r.kind === 'in' ? 'Time In' : 'Time Out'),
      time: T.fmtTimePH(normInstant(r.scanned_at)),
    })),
  });
}));

router.post('/api/scan', terminalAuth, wrap(async (req, res) => {
  if (scanBlocked(req.ip)) {
    return err(res, 429, 'Too many invalid scans. Please wait 10 minutes and try again.');
  }
  const badQr = (status, message) => { scanFailed(req.ip); return err(res, status, message); };
  const payload = typeof (req.body || {}).payload === 'string' ? req.body.payload.trim() : '';
  const m = payload.match(/^SMCHLI:DTR:([^:]+):([a-f0-9]+)$/i);
  if (!m) return badQr(400, 'Invalid QR code.');
  const [, empNo, token] = m;
  const er = await q(`SELECT e.*, d.name AS department, s.name AS schedule_name,
    s.mode AS schedule_mode, s.shift_start, s.shift_end FROM employees e
    LEFT JOIN departments d ON d.id=e.department_id
    LEFT JOIN schedules s ON s.id=e.schedule_id
    WHERE lower(e.employee_no)=lower($1)`, [empNo]);
  if (!er.rows.length) return badQr(400, 'Invalid QR code — employee not found.');
  const emp = er.rows[0];
  emp.schedule_shift = emp.schedule_mode === 'guard' && emp.shift_start
    ? { start: emp.shift_start, end: emp.shift_end } : null;
  await attachClassBlocks([emp]);
  if (!emp.active) return badQr(403, `${emp.name} is inactive and cannot scan.`);
  const cred = await q(`SELECT token_hash FROM qr_credentials WHERE employee_id=$1`, [emp.id]);
  const hash = crypto.createHash('sha256').update(token.toLowerCase()).digest() // fix49: scanner/manual case;
  const stored = cred.rows.length ? Buffer.from(String(cred.rows[0].token_hash), 'hex') : null;
  if (!stored || stored.length !== hash.length || !crypto.timingSafeEqual(stored, hash)) {
    return badQr(400, 'Invalid or revoked QR code. Please use the latest printed card.');
  }

  const session = await activeGuardSession();
  // A session left open from a previous day is stale: the same guard
  // scanning again is a fresh check-in (old session closed below),
  // not a toggle Time Out (fix #40).
  const staleSession = session &&
    T.phDateStr(normInstant(session.started_at)) !== T.todayPH();
  const isGuardCheckIn = emp.type === 'guard' &&
    (!session || session.guard_employee_id !== emp.id || staleSession) &&
    (!req.user || !scanOnlyUser(req) || req.user.employee_id === emp.id);

  // Guard check-in: start duty session + guard Time In log
  if (isGuardCheckIn) {
    if (scanOnlyUser(req) && req.user.employee_id !== emp.id) {
      return err(res, 403, 'Scan your own QR to check in as the on-duty guard.');
    }
    if (session && (session.guard_employee_id !== emp.id || staleSession)) {
      // Handover / stale session: close it. Only a same-day handover
      // gets a Time Out log; a stale session just closes (its guard's
      // missing Out stays incomplete, never invented).
      const prev = await getEmployee(session.guard_employee_id);
      await q(`UPDATE guard_sessions SET ended_at=$1 WHERE id=$2`, [T.now().toISOString(), session.id]);
      if (prev && !staleSession) await insertLog(prev, null, 'out', emp.id);
    }
    const gs = await q(`INSERT INTO guard_sessions (guard_employee_id, started_at) VALUES ($1,$2) RETURNING id`, [emp.id, T.now().toISOString()]);
    const log = await insertLog(emp, null, 'in', emp.id);
    scanFails.delete(req.ip);
    return res.json({ ok: true, guardCheckIn: true, employee: scanEmployee(emp),
      terminal_token: signTerminalToken(gs.rows[0].id, emp.id),
      action: 'Guard Duty Time In', time: T.fmtTimePH(log.scanned_at) });
  }

  if (session && emp.type === 'guard' && session.guard_employee_id === emp.id && !staleSession) {
    if (!req.user) {
      // Public terminal re-opened/reloaded: guard QR unlocks it again,
      // no duplicate Time In log.
      scanFails.delete(req.ip);
      return res.json({ ok: true, guardCheckIn: true, unlocked: true,
        employee: scanEmployee(emp),
        terminal_token: signTerminalToken(session.id, emp.id),
        action: 'Guard on duty — terminal unlocked', time: T.fmtTimePH(T.now()) });
    }
    return err(res, 409, `${emp.name} is already on duty. Use End Duty to time out.`);
  }
  if (!session) {
    return err(res, 403, 'No guard on duty — terminal locked. The guard must scan their own QR first.');
  }
  if (scanOnlyUser(req) && session.guard_employee_id !== req.user.employee_id) {
    return err(res, 403, 'You are not the on-duty guard. Scan your own QR to check in first.');
  }
  if (!req.user && !terminalTokenOk(req, session)) {
    return err(res, 403, 'Terminal locked — the on-duty guard must scan their own QR to unlock this terminal.');
  }
  const guardId = session.guard_employee_id;

  // Duplicate scan within 2 minutes (guard check-in/unlock handled above)
  {
    const last = await q(`SELECT scanned_at FROM attendance_logs WHERE employee_id=$1 ORDER BY scanned_at DESC LIMIT 1`, [emp.id]);
    if (last.rows.length && T.now() - normInstant(last.rows[0].scanned_at) < 2 * 60 * 1000) {
      return err(res, 409, `Duplicate scan — ${emp.name} was already recorded. Please wait 2 minutes.`);
    }
  }

  // Optional slot override from the terminal selector. 'auto'/empty keeps
  // the time-based behaviour below; guard check-in (handled above) ignores it.
  const override = typeof req.body.slot_override === 'string' ? req.body.slot_override.trim().toLowerCase() : '';
  if (override && override !== 'auto') {
    if (!['am_in', 'am_out', 'pm_in', 'pm_out', 'in', 'out'].includes(override)) {
      return err(res, 400, 'Invalid slot override.');
    }
    if (!isFlexible(emp)) {
      if (override === 'in' || override === 'out') {
        return err(res, 400, `${emp.name} is on a fixed schedule (${emp.schedule_name || 'Regular'}) — use AM In, AM Out, PM In, or PM Out.`);
      }
      const today = T.todayPH();
      const logs = await logsFor(emp.id, today, today);
      const have = new Set(logs.map(l => l.slot));
      if (have.has(override)) return err(res, 409, `${emp.name} already has ${SLOT_LABEL[override]} today.`);
      const inSlot = override.replace('_out', '_in');
      if (override.endsWith('_out') && !have.has(inSlot)) {
        return err(res, 409, `Cannot record ${SLOT_LABEL[override]} without ${SLOT_LABEL[inSlot]} first.`);
      }
      const log = await insertLog(emp, override, override.endsWith('_in') ? 'in' : 'out', guardId);
      return res.json({ ok: true, employee: scanEmployee(emp),
        action: SLOT_LABEL[override], time: T.fmtTimePH(log.scanned_at) });
    }
    // Flexible schedule / part-time / guard on duty: Time In / Time Out only.
    if (override !== 'in' && override !== 'out') {
      return err(res, 400, `${emp.name} is part-time/guard (${emp.schedule_name || 'flexible'}) — use Time In or Time Out (multiple pairs a day).`);
    }
    const last = await q(`SELECT kind, scanned_at FROM attendance_logs WHERE employee_id=$1 ORDER BY scanned_at DESC, id DESC LIMIT 1`, [emp.id]);
    const isOpen = last.rows.length && last.rows[0].kind === 'in' &&
      (T.now() - normInstant(last.rows[0].scanned_at)) < 18 * 3600 * 1000;
    if (override === 'in' && isOpen) return err(res, 409, `${emp.name} is already timed in.`);
    if (override === 'out' && !isOpen) return err(res, 409, `Cannot record Time Out — ${emp.name} has no matching Time In.`);
    const log = await insertLog(emp, null, override, guardId);
    const n = await pairNumber(emp.id, override);
    return res.json({ ok: true, employee: scanEmployee(emp),
      action: `${override === 'in' ? 'Time In' : 'Time Out'} #${n}`,
      time: T.fmtTimePH(log.scanned_at) });
  }

  if (!isFlexible(emp)) {
    const today = T.todayPH();
    const logs = await logsFor(emp.id, today, today);
    const have = new Set(logs.map(l => l.slot));
    const mins = T.phMinutes(T.now());
    // Auto slot windows follow the employee's own schedule (fix #19):
    // before AM Out = AM pair, lunch gap = AM Out if pending else PM,
    // from PM In onward = PM pair.
    const sched = scheduleTimes(emp, { schedules: await getSchedules() });
    const amOutMin = timeToMin(sched.amOut, 12 * 60);
    const pmInMin = timeToMin(sched.pmIn, 13 * 60);
    let slot = null;
    if (mins < amOutMin) {
      if (!have.has('am_in')) slot = 'am_in';
      else if (!have.has('am_out')) slot = 'am_out';
      else return err(res, 409, `${emp.name} already completed AM In and Out.`);
    } else if (mins < pmInMin) {
      if (have.has('am_in') && !have.has('am_out')) slot = 'am_out';
      else if (!have.has('pm_in')) slot = 'pm_in';
      else if (!have.has('pm_out')) slot = 'pm_out';
      else return err(res, 409, `${emp.name} already completed today's attendance.`);
    } else {
      if (!have.has('pm_in')) slot = 'pm_in';
      else if (!have.has('pm_out')) slot = 'pm_out';
      else return err(res, 409, `${emp.name} already completed PM In and Out.`);
    }
    const log = await insertLog(emp, slot, slot.endsWith('_in') ? 'in' : 'out', guardId);
    return res.json({ ok: true, employee: scanEmployee(emp),
      action: SLOT_LABEL[slot], time: T.fmtTimePH(log.scanned_at) });
  }

  // Flexible schedule / part-time / guard on duty: toggle in/out pairs
  const last = await q(`SELECT kind, scanned_at FROM attendance_logs WHERE employee_id=$1 ORDER BY scanned_at DESC, id DESC LIMIT 1`, [emp.id]);
  const kind = last.rows.length && last.rows[0].kind === 'in' &&
    (T.now() - normInstant(last.rows[0].scanned_at)) < 18 * 3600 * 1000 ? 'out' : 'in';
  const log = await insertLog(emp, null, kind, guardId);
  const n = await pairNumber(emp.id, kind);
  return res.json({ ok: true, employee: scanEmployee(emp),
    action: `${kind === 'in' ? 'Time In' : 'Time Out'} #${n}`,
    time: T.fmtTimePH(log.scanned_at) });
}));

router.post('/api/scan/end-duty', terminalAuth, wrap(async (req, res) => {
  const session = await activeGuardSession();
  if (!session) return err(res, 409, 'No guard is on duty.');
  if (scanOnlyUser(req) && req.user.employee_id !== session.guard_employee_id) {
    return err(res, 403, 'Only the on-duty guard can end this duty.');
  }
  if (!req.user && !terminalTokenOk(req, session)) {
    return err(res, 403, 'Terminal locked — only the on-duty guard can end this duty.');
  }
  const guard = await getEmployee(session.guard_employee_id);
  await q(`UPDATE guard_sessions SET ended_at=$1 WHERE id=$2`, [T.now().toISOString(), session.id]);
  const log = await insertLog(guard, null, 'out', guard.id);
  res.json({ ok: true, employee: scanEmployee(guard),
    action: 'Guard Duty Time Out', time: T.fmtTimePH(log.scanned_at) });
}));

// ---------- settings ----------
// Fix #18 validation helpers: wrong types / impossible values are clear
// 400s, never 500s from .trim() on a number or a DB date parse error.
const cleanStr = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const validDateStr = v => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === v;
};
const validPassword = v => typeof v === 'string' && v.length >= 6 && v.length <= 72;
router.get('/api/settings', auth, requirePerm('settings.schedules','settings.holidays'), wrap(async (req, res) => {
  res.json({ schedules: await getSchedules(true), holidays: await getHolidays() });
}));

// ---------- schedules (fix #19: admin-defined working hours) ----------
// No fixed High School / College pair anymore: the admin adds schedules
// for any department and assigns one per employee. Seeded HS + College
// (College default) come from the old hours setting at migration.
router.get('/api/schedules', auth, requirePerm('settings.schedules','attendance.view','employees.view','dashboard.view'), wrap(async (req, res) => {
  res.json(await getSchedules(true));
}));
function scheduleInput(req, res) {
  const name = cleanStr(req.body && req.body.name, 60);
  if (!name) { err(res, 400, 'Schedule name is required (e.g. Admin Office).'); return null; }
  const mode = (req.body && req.body.mode) || 'fixed';
  if (!['fixed', 'flexible', 'guard'].includes(mode)) {
    err(res, 400, 'Schedule type must be Fixed AM/PM, Flexible (multiple In/Out), or Guard Shift.');
    return null;
  }
  if (mode === 'flexible') {
    // Flexible = scan In/Out many times a day; no AM/PM times stored.
    // Part-time: no late, no grace (fix #39).
    return { name, mode, am_in: null, am_out: null, pm_in: null, pm_out: null,
      shift_start: null, shift_end: null, grace_minutes: 0 };
  }
  if (mode === 'guard') {
    // Guard Shift (fix #28): one shift pair, overnight allowed
    // (22:00-06:00), max 16 hours, end must differ from start.
    const mins = v => { const m = /^(\d{2}):(\d{2})$/.exec(typeof v === 'string' ? v : '');
      return m && Number(m[1]) <= 23 && Number(m[2]) <= 59 ? Number(m[1]) * 60 + Number(m[2]) : null; };
    const start = (req.body && (req.body.shiftStart ?? req.body.shift_start)) || '';
    const end = (req.body && (req.body.shiftEnd ?? req.body.shift_end)) || '';
    const s = mins(start), e = mins(end);
    if (s === null || e === null) {
      err(res, 400, 'Invalid shift time — use HH:MM (00:00–23:59) for Shift Start and Shift End.');
      return null;
    }
    if (s === e) {
      err(res, 400, 'Shift End must be different from Shift Start (e.g. 06:00–14:00, or overnight 22:00–06:00).');
      return null;
    }
    const dur = (e - s + 1440) % 1440;
    if (dur > 16 * 60) {
      err(res, 400, `Guard shift is ${Math.round(dur / 60 * 10) / 10} hours — maximum is 16 hours. Check Shift Start/End.`);
      return null;
    }
    // Guard: own shift, no late, no grace (fix #39).
    return { name, mode, am_in: null, am_out: null, pm_in: null, pm_out: null,
      shift_start: start, shift_end: end, grace_minutes: 0 };
  }
  const mins = v => { const m = /^(\d{2}):(\d{2})$/.exec(typeof v === 'string' ? v : '');
    return m && Number(m[1]) <= 23 && Number(m[2]) <= 59 ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const fields = { amIn: 'am_in', amOut: 'am_out', pmIn: 'pm_in', pmOut: 'pm_out' };
  const out = { name, mode };
  const seq = [];
  for (const [camel, snake] of Object.entries(fields)) {
    const v = (req.body && (req.body[camel] ?? req.body[snake])) || '';
    const m = mins(v);
    if (m === null) {
      err(res, 400, `Invalid ${camel.replace(/([A-Z])/g, ' $1')} time — use HH:MM (00:00–23:59).`);
      return null;
    }
    out[snake] = v; seq.push(m);
  }
  out.shift_start = null; out.shift_end = null;
  // Fix #39 grace: checkbox off (or absent with explicit false) = 0;
  // on = minutes input (default 15, 0-120). Legacy callers that send
  // neither field keep 0 unless they send grace_minutes directly.
  const graceOn = req.body && (req.body.grace_enabled ?? req.body.graceEnabled);
  const graceRaw = req.body && (req.body.grace_minutes ?? req.body.graceMinutes);
  let grace = 0;
  if (graceOn === true || graceOn === 'true' || graceOn === 1) {
    grace = graceRaw === undefined || graceRaw === '' ? 15 : Number(graceRaw);
  } else if (graceOn === undefined && graceRaw !== undefined && graceRaw !== '') {
    grace = Number(graceRaw);
  }
  if (!Number.isInteger(grace) || grace < 0 || grace > 120) {
    err(res, 400, 'Grace period must be a whole number of minutes from 0 to 120.');
    return null;
  }
  out.grace_minutes = grace;
  // AM In < AM Out <= PM In < PM Out (same rule as fix #18 hours).
  if (!(seq[0] < seq[1] && seq[1] <= seq[2] && seq[2] < seq[3])) {
    err(res, 400, 'Times must be in order: AM In, then AM Out, then PM In, then PM Out.');
    return null;
  }
  return out;
}
const schedDetail = x => x.mode === 'flexible' ? `${x.name} (flexible, multiple In/Out)`
  : x.mode === 'guard' ? `${x.name} (guard shift ${x.shift_start}–${x.shift_end})`
  : `${x.name} ${x.am_in}–${x.am_out} / ${x.pm_in}–${x.pm_out}${Number(x.grace_minutes || 0) > 0 ? ` (grace ${x.grace_minutes}m)` : ' (no grace)'}`;
router.post('/api/schedules', auth, requirePerm('settings.schedules'), wrap(async (req, res) => {
  const input = scheduleInput(req, res); if (!input) return;
  const dup = await q(`SELECT id FROM schedules WHERE lower(name)=lower($1)`, [input.name]);
  if (dup.rows.length) return err(res, 409, 'A schedule with that name already exists.');
  const r = await q(`INSERT INTO schedules (name, mode, am_in, am_out, pm_in, pm_out, shift_start, shift_end, grace_minutes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [input.name, input.mode, input.am_in, input.am_out, input.pm_in, input.pm_out, input.shift_start, input.shift_end, input.grace_minutes]);
  await audit(req.user.username, 'schedule_create', schedDetail(r.rows[0]));
  res.json({ ...normSchedule(r.rows[0]), employee_count: 0 });
}));
router.put('/api/schedules/:id', auth, requirePerm('settings.schedules'), wrap(async (req, res) => {
  const input = scheduleInput(req, res); if (!input) return;
  const cur = await q(`SELECT * FROM schedules WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Schedule not found.');
  const dup = await q(`SELECT id FROM schedules WHERE lower(name)=lower($1) AND id<>$2`,
    [input.name, req.params.id]);
  if (dup.rows.length) return err(res, 409, 'Another schedule already has that name.');
  if (cur.rows[0].is_default && input.mode !== 'fixed') {
    return err(res, 409, 'The default schedule must be Fixed AM/PM. Set another fixed schedule as default first.');
  }
  if (cur.rows[0].mode !== input.mode) {
    // Mode conversions must not strand assigned employees (fix #28):
    // part-time only flexible; guard only guard-shift/flexible;
    // regular only fixed (fixed->flexible converts them, below).
    const assigned = (await q(
      `SELECT type, COUNT(*) AS c FROM employees WHERE schedule_id=$1 GROUP BY type`,
      [req.params.id])).rows;
    const n = ty => Number((assigned.find(a => a.type === ty) || {}).c || 0);
    if (input.mode === 'fixed' && (n('parttime') || n('guard'))) return err(res, 409,
      `This schedule has ${n('parttime')} part-time and ${n('guard')} guard employee(s), who cannot use a Fixed AM/PM schedule — move them first.`);
    if (input.mode === 'guard' && (n('parttime') || n('regular'))) return err(res, 409,
      `Guard Shift schedules are for Guard-type employees only — this schedule has ${n('regular')} regular and ${n('parttime')} part-time employee(s). Move them first.`);
  }
  const r = await q(`UPDATE schedules SET name=$1, mode=$2, am_in=$3, am_out=$4, pm_in=$5, pm_out=$6, shift_start=$7, shift_end=$8, grace_minutes=$9 WHERE id=$10 RETURNING *`,
    [input.name, input.mode, input.am_in, input.am_out, input.pm_in, input.pm_out, input.shift_start, input.shift_end, input.grace_minutes, req.params.id]);
  // Flexible = part-time automatically (fix #22): converting a fixed
  // schedule to flexible converts its regular employees to part-time.
  let converted = 0;
  if (input.mode === 'flexible' && cur.rows[0].mode !== 'flexible') {
    const conv = await q(`SELECT COUNT(*) AS c FROM employees WHERE schedule_id=$1 AND type='regular'`,
      [req.params.id]);
    converted = Number(conv.rows[0].c);
    await q(`UPDATE employees SET type='parttime' WHERE schedule_id=$1 AND type='regular'`,
      [req.params.id]);
    await q(`UPDATE users SET role='user', token_version=token_version+1
      WHERE role='guard' AND employee_id IN
        (SELECT id FROM employees WHERE schedule_id=$1 AND type='parttime')`, [req.params.id]);
  }
  // Keep the legacy column synced for rollback safety.
  await q(`UPDATE employees SET schedule=$1 WHERE schedule_id=$2`,
    [input.mode !== 'fixed' ? 'flexible'
      : input.name.toLowerCase() === 'high school' ? 'hs' : 'college', req.params.id]);
  await audit(req.user.username, 'schedule_edit',
    `${schedDetail(cur.rows[0])} -> ${schedDetail(r.rows[0])}` +
    (converted ? `; ${converted} regular employee(s) converted to part-time` : ''));
  const withCount = (await getSchedules(true)).find(x => String(x.id) === String(req.params.id));
  res.json(withCount);
}));
router.delete('/api/schedules/:id', auth, requirePerm('settings.schedules'), wrap(async (req, res) => {
  const cur = await q(`SELECT * FROM schedules WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Schedule not found.');
  if (cur.rows[0].is_default) {
    return err(res, 409, 'This is the default schedule. Set another schedule as default first, then delete this one.');
  }
  const used = await q(`SELECT COUNT(*) AS c FROM employees WHERE schedule_id=$1`, [req.params.id]);
  if (Number(used.rows[0].c) > 0) {
    return err(res, 409, `Schedule is assigned to ${used.rows[0].c} employee(s). Move them to another schedule first (Employees → Edit).`);
  }
  await q(`DELETE FROM schedules WHERE id=$1`, [req.params.id]);
  await audit(req.user.username, 'schedule_delete', schedDetail(cur.rows[0]));
  res.json({ ok: true });
}));
router.post('/api/schedules/:id/default', auth, requirePerm('settings.schedules'), wrap(async (req, res) => {
  const cur = await q(`SELECT * FROM schedules WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Schedule not found.');
  if (cur.rows[0].mode !== 'fixed') {
    return err(res, 409, 'Only a Fixed AM/PM schedule can be the default — new regular employees need a Fixed AM/PM default.');
  }
  await q(`UPDATE schedules SET is_default=FALSE`);
  await q(`UPDATE schedules SET is_default=TRUE WHERE id=$1`, [req.params.id]);
  await audit(req.user.username, 'schedule_default', cur.rows[0].name);
  res.json(await getSchedules(true));
}));
// Annual holidays (fix #21) repeat every year on the same month-day
// (single day only; ranges/suspensions stay one-time). Overlap checks
// must therefore compare an annual entry against every year of a range.
function annualDateInRange(md, start, end) {
  const y0 = Number(start.slice(0, 4)), y1 = Number(end.slice(0, 4));
  for (let y = y0; y <= y1; y++) {
    const d = `${y}-${md}`;
    if (validDateStr(d) && d >= start && d <= end) return d;
  }
  return null;
}
function holidaysClash(a, b) {
  if (a.annual && b.annual) return a.start_date.slice(5) === b.start_date.slice(5);
  if (a.annual) return Boolean(annualDateInRange(a.start_date.slice(5), b.start_date, b.end_date));
  if (b.annual) return Boolean(annualDateInRange(b.start_date.slice(5), a.start_date, a.end_date));
  return a.start_date <= b.end_date && a.end_date >= b.start_date;
}
async function holidayOverlap(input, excludeId) {
  const all = await getHolidays();
  return all.find(h => String(h.id) !== String(excludeId) && holidaysClash(input, h)) || null;
}
const overlapMsg = h => h.annual
  ? `That date is already the annual holiday "${h.name}" (${h.start_date.slice(5)}, every year). Pick another date, or edit that entry instead.`
  : `Those dates overlap with "${h.name}" (${h.start_date} – ${h.end_date}). Pick dates outside it, or edit that entry instead.`;
function holidayInput(req, res) {
  const name = cleanStr(req.body && req.body.name, 80);
  const { start_date } = req.body || {};
  const annual = Boolean(req.body && req.body.annual);
  const end_date = annual ? start_date : (req.body && req.body.end_date);
  if (!name) { err(res, 400, 'Name is required (e.g. Suspension – Typhoon).'); return null; }
  if (!validDateStr(start_date) || !validDateStr(end_date)) {
    err(res, 400, 'Start and end must be real dates (YYYY-MM-DD).'); return null;
  }
  if (annual && req.body.end_date && req.body.end_date !== start_date) {
    err(res, 400, 'Annual holidays are a single day that repeats every year. For a date range, turn off "Repeats every year".');
    return null;
  }
  if (end_date < start_date) { err(res, 400, 'End date must not be before start date.'); return null; }
  return { name, start_date, end_date, annual };
}
const holidayDetail = h => h.annual
  ? `${h.name} ${h.start_date.slice(5)} (annual, every year)`
  : `${h.name} ${h.start_date} to ${h.end_date}`;
router.post('/api/holidays', auth, requirePerm('settings.holidays'), wrap(async (req, res) => {
  const input = holidayInput(req, res); if (!input) return;
  const clash = await holidayOverlap(input, null);
  if (clash) return err(res, 409, overlapMsg(clash));
  const r = await q(`INSERT INTO holidays (name, start_date, end_date, annual) VALUES ($1,$2,$3,$4) RETURNING *`,
    [input.name, input.start_date, input.end_date, input.annual]);
  await audit(req.user.username, 'holiday_add', holidayDetail(input));
  res.json(normHoliday(r.rows[0]));
}));
// One-click fixed-date Philippine holidays as annual entries (fix #21).
// Movable holidays (Holy Week, Eid'l Fitr/Adha, National Heroes Day…)
// change date yearly and are added manually — noted in the UI.
const ANNUAL_PH_HOLIDAYS = [
  ['01-01', "New Year's Day"], ['04-09', 'Araw ng Kagitingan'],
  ['05-01', 'Labor Day'], ['06-12', 'Independence Day'],
  ['08-21', 'Ninoy Aquino Day'], ['11-01', "All Saints' Day"],
  ['11-30', 'Bonifacio Day'], ['12-25', 'Christmas Day'],
  ['12-30', 'Rizal Day'],
];
router.post('/api/holidays/annual', auth, requirePerm('settings.holidays'), wrap(async (req, res) => {
  const year = T.todayPH().slice(0, 4);
  const added = [], skipped = [];
  for (const [md, name] of ANNUAL_PH_HOLIDAYS) {
    const input = { name, start_date: `${year}-${md}`, end_date: `${year}-${md}`, annual: true };
    const all = await getHolidays();
    if (all.some(h => h.name.toLowerCase() === name.toLowerCase())) {
      skipped.push({ name, reason: 'Already in the list' }); continue;
    }
    const clash = all.find(h => holidaysClash(input, h));
    if (clash) {
      skipped.push({ name, reason: `Overlaps "${clash.name}"` }); continue;
    }
    await q(`INSERT INTO holidays (name, start_date, end_date, annual) VALUES ($1,$2,$3,TRUE)`,
      [name, input.start_date, input.end_date]);
    added.push(name);
  }
  await audit(req.user.username, 'holiday_annual_seed',
    `Added ${added.length} annual holiday(s)${added.length ? ': ' + added.join(', ') : ''}; skipped ${skipped.length}`);
  res.json({ added, skipped, holidays: await getHolidays() });
}));
router.put('/api/holidays/:id', auth, requirePerm('settings.holidays'), wrap(async (req, res) => {
  const input = holidayInput(req, res); if (!input) return;
  const cur = await q(`SELECT * FROM holidays WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Holiday / suspension not found.');
  const clash = await holidayOverlap(input, req.params.id);
  if (clash) return err(res, 409, overlapMsg(clash));
  const r = await q(`UPDATE holidays SET name=$1, start_date=$2, end_date=$3, annual=$4 WHERE id=$5 RETURNING *`,
    [input.name, input.start_date, input.end_date, input.annual, req.params.id]);
  await audit(req.user.username, 'holiday_edit', holidayDetail(input));
  res.json(normHoliday(r.rows[0]));
}));
router.delete('/api/holidays/:id', auth, requirePerm('settings.holidays'), wrap(async (req, res) => {
  const cur = await q(`SELECT * FROM holidays WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Holiday / suspension not found.');
  const h = normHoliday(cur.rows[0]);
  await q(`DELETE FROM holidays WHERE id=$1`, [req.params.id]);
  await audit(req.user.username, 'holiday_delete', holidayDetail(h));
  res.json({ ok: true });
}));


// ---------- roles & access (fix #50, Superuser only) ----------
async function rolesPayload() {
  const rows = (await q(`SELECT * FROM roles ORDER BY CASE builtin_key
    WHEN 'superuser' THEN 0 WHEN 'admin' THEN 1 WHEN 'secretary' THEN 2
    WHEN 'guard' THEN 3 WHEN 'user' THEN 4 ELSE 5 END, lower(name)`)).rows;
  const counts = {};
  for (const u of (await q(`SELECT role, custom_role_id, COUNT(*) AS c FROM users GROUP BY role, custom_role_id`)).rows) {
    const key = u.role === 'custom' ? `custom:${u.custom_role_id}` : u.role;
    counts[key] = Number(u.c);
  }
  return { catalog: PERMISSION_GROUPS.map(([group, items]) => ({
      group, items: items.map(([key, label]) => ({ key, label })) })),
    roles: rows.map(r => ({ id: r.id, name: r.name, builtin_key: r.builtin_key,
      custom: !r.builtin_key, locked: r.builtin_key === 'superuser',
      permissions: r.builtin_key === 'superuser' ? [...ALL_PERMISSIONS]
        : parsePermissions(r.permissions, []),
      account_count: counts[r.builtin_key || `custom:${r.id}`] || 0 })) };
}
router.get('/api/roles', auth, superOnly, wrap(async (req, res) => {
  res.json(await rolesPayload());
}));
router.post('/api/roles', auth, superOnly, wrap(async (req, res) => {
  const name = cleanStr(req.body && req.body.name, 60);
  const permissions = cleanPermissions(req.body && req.body.permissions);
  if (!name) return err(res, 400, 'Role name is required.');
  if (!permissions) return err(res, 400, 'Permissions must be a list of access checkboxes.');
  const dup = await q(`SELECT id FROM roles WHERE lower(name)=lower($1)`, [name]);
  if (dup.rows.length) return err(res, 409, 'A role with that name already exists.');
  const r = await q(`INSERT INTO roles (name, builtin_key, permissions) VALUES ($1,NULL,$2) RETURNING *`,
    [name, JSON.stringify(permissions)]);
  await audit(req.user.username, 'role_create', `${name} (${permissions.length} permission(s))`);
  res.json({ role: { id: r.rows[0].id, name, custom: true, permissions },
    ...(await rolesPayload()) });
}));
router.put('/api/roles/:id', auth, superOnly, wrap(async (req, res) => {
  const cur = await q(`SELECT * FROM roles WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Role not found.');
  const role = cur.rows[0];
  if (role.builtin_key === 'superuser') {
    return err(res, 403, 'Superuser always has full access and cannot be changed.');
  }
  const permissions = cleanPermissions(req.body && req.body.permissions);
  if (!permissions) return err(res, 400, 'Permissions must be a list of access checkboxes.');
  let name = role.name;
  if (!role.builtin_key && req.body && req.body.name !== undefined) {
    name = cleanStr(req.body.name, 60);
    if (!name) return err(res, 400, 'Role name is required.');
    const dup = await q(`SELECT id FROM roles WHERE lower(name)=lower($1) AND id<>$2`, [name, role.id]);
    if (dup.rows.length) return err(res, 409, 'Another role already has that name.');
  }
  await q(`UPDATE roles SET name=$1, permissions=$2 WHERE id=$3`,
    [name, JSON.stringify(permissions), role.id]);
  // Sessions refresh: affected accounts (no per-user override) must
  // log in again so their UI permissions match the new role access.
  if (role.builtin_key) {
    await q(`UPDATE users SET token_version=token_version+1
      WHERE role=$1 AND permissions_override IS NULL AND id<>$2`, [role.builtin_key, req.user.id]);
  } else {
    await q(`UPDATE users SET token_version=token_version+1
      WHERE role='custom' AND custom_role_id=$1 AND permissions_override IS NULL AND id<>$2`,
      [role.id, req.user.id]);
  }
  await audit(req.user.username, 'role_update',
    `${name} (${permissions.length} permission(s): ${permissions.join(', ') || 'none'})`);
  res.json(await rolesPayload());
}));
router.delete('/api/roles/:id', auth, superOnly, wrap(async (req, res) => {
  const cur = await q(`SELECT * FROM roles WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Role not found.');
  const role = cur.rows[0];
  if (role.builtin_key) return err(res, 403, 'Built-in roles cannot be deleted.');
  const used = await q(`SELECT COUNT(*) AS c FROM users WHERE role='custom' AND custom_role_id=$1`, [role.id]);
  if (Number(used.rows[0].c) > 0) return err(res, 409,
    `${role.name} is assigned to ${used.rows[0].c} account(s). Change those accounts to another role first, then delete this role.`);
  await q(`DELETE FROM roles WHERE id=$1`, [role.id]);
  await audit(req.user.username, 'role_delete', role.name);
  res.json(await rolesPayload());
}));
// Per-user Access override (fix #50): role default, or this account's
// own checkbox set. Superuser target is locked full access.
router.put('/api/users/:id/access', auth, superOnly, wrap(async (req, res) => {
  const cur = await q(`SELECT * FROM users WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Account not found.');
  const u = cur.rows[0];
  if (u.role === 'superuser') return err(res, 403, 'Superuser always has full access and cannot be changed.');
  const mode = req.body && req.body.mode;
  let override = null;
  if (mode === 'custom') {
    override = cleanPermissions(req.body.permissions);
    if (!override) return err(res, 400, 'Permissions must be a list of access checkboxes.');
  } else if (mode !== 'role') {
    return err(res, 400, 'Choose Use role default or Custom access for this account.');
  }
  await q(`UPDATE users SET permissions_override=$1,
    token_version=token_version + ${String(req.user.id) === String(u.id) ? 0 : 1}
    WHERE id=$2`, [override ? JSON.stringify(override) : null, u.id]);
  await audit(req.user.username, 'user_access',
    `${u.username}: ${override ? `custom access (${override.length} permission(s))` : 'role default'}`);
  const fresh = (await q(`SELECT * FROM users WHERE id=$1`, [u.id])).rows[0];
  res.json({ ok: true, username: u.username, mode,
    permissions_override: override,
    effective_permissions: await effectivePermissions(fresh) });
}));
async function parseRoleAssignment(value) {
  if (['superuser','admin','secretary','guard','user'].includes(value)) {
    return { role: value, custom_role_id: null, label: BUILTIN_ROLES[value].name };
  }
  const m = /^custom:(\d+)$/.exec(typeof value === 'string' ? value : '');
  if (m) {
    const r = await q(`SELECT * FROM roles WHERE id=$1 AND builtin_key IS NULL`, [m[1]]);
    if (r.rows.length) return { role: 'custom', custom_role_id: r.rows[0].id, label: r.rows[0].name };
  }
  return null;
}

// ---------- accounts ----------
router.get('/api/users', auth, requirePerm('accounts.manage'), wrap(async (req, res) => {
  // Every employee has an account (fix #21): list shows the linked
  // employee, type, department, and whether login is enabled yet
  // (password set) or still disabled.
  const r = await q(`SELECT u.id, u.username, u.role, u.custom_role_id, u.permissions_override, u.active, u.employee_id,
    (u.password_hash IS NOT NULL) AS login_enabled,
    e.name AS employee_name, e.employee_no, e.type AS employee_type,
    e.active AS employee_active, d.name AS department
    FROM users u LEFT JOIN employees e ON e.id=u.employee_id
    LEFT JOIN departments d ON d.id=e.department_id`);
  const rank = { superuser: 0, admin: 1, secretary: 2, custom: 3, guard: 4, user: 5 };
  const rows = [];
  for (const u of r.rows) rows.push({ ...u,
    role_label: await roleLabelFor(u),
    role_value: u.role === 'custom' ? `custom:${u.custom_role_id}` : u.role,
    permissions_override: parsePermissions(u.permissions_override, null),
    effective_permissions: await effectivePermissions(u) });
  res.json(rows.sort((a, b) => (rank[a.role] ?? 3) - (rank[b.role] ?? 3)
    || a.username.localeCompare(b.username)));
}));
// Create Account + link to an existing employee (fix #22, fix #44
// Superuser option) — e.g. a bulk-uploaded employee who needs a
// named account. This endpoint is Superuser-only (adminOnly =
// superOnly), so only a Superuser can create another Superuser.
// Guard/User must link an employee; Superuser/Admin/BOT Secretary
// link optional.
router.get('/api/users/linkable-employees', auth, requirePerm('accounts.manage'), wrap(async (req, res) => {
  const r = await q(`SELECT e.id, e.employee_no, e.name, e.type, e.active,
      d.name AS department, u.username AS account_username, u.role AS account_role
    FROM employees e LEFT JOIN departments d ON d.id=e.department_id
    LEFT JOIN users u ON u.employee_id=e.id ORDER BY e.name`);
  const rows = r.rows.map(e => ({ ...e, has_account: Boolean(e.account_username) }));
  rows.sort((a, b) => (a.has_account - b.has_account) || a.name.localeCompare(b.name));
  const unlinked = await q(`SELECT id, username, role, active FROM users
    WHERE employee_id IS NULL ORDER BY lower(username)`);
  res.json({ employees: rows,
    without_account: rows.filter(e => !e.has_account).length,
    unlinked_accounts: unlinked.rows });
}));
router.post('/api/users', auth, requirePerm('accounts.manage'), wrap(async (req, res) => {
  const { password, employee_id } = req.body || {};
  const assigned = await parseRoleAssignment(req.body && req.body.role);
  const role = assigned ? assigned.role : null;
  const username = cleanStr(req.body && req.body.username, 32);
  if (!/^[A-Za-z0-9._-]{3,32}$/.test(username)) {
    return err(res, 400, 'Username must be 3–32 characters: letters, numbers, dot, dash, or underscore (no spaces).');
  }
  if (!validPassword(password)) return err(res, 400, 'Password must be 6–72 characters.');
  if (!assigned) return err(res, 400, 'Choose a valid role.');
  if (role === 'superuser' && req.user.real_role !== 'superuser') {
    return err(res, 403, 'Only a Superuser can create another Superuser.');
  }
  let emp = null;
  if (employee_id) {
    emp = await getEmployee(employee_id);
    if (!emp) return err(res, 404, 'Linked employee not found.');
  }
  if (role === 'guard') {
    if (!emp) return err(res, 400, 'Guard account must link to an existing Guard employee.');
    if (emp.type !== 'guard') return err(res, 400, 'Linked employee must be a Guard type employee.');
    if (!emp.active) return err(res, 400, `${emp.name} is inactive — reactivate the employee first.`);
  }
  if (role === 'user') {
    if (!emp) return err(res, 400, 'User account must link to an existing employee.');
    if (emp.type === 'guard') return err(res, 400,
      'That employee is Guard type — create a Guard account for them instead.');
  }
    const linked = emp ? await q(`SELECT username FROM users WHERE employee_id=$1`, [emp.id]) : { rows: [] };
    if (linked.rows.length) return err(res, 409,
      `${emp.name} already has an account (${linked.rows[0].username}). One account per employee — set/reset its password or change its role in Settings → Accounts instead.`);
  const dup = await q(`SELECT id FROM users WHERE lower(username)=lower($1)`, [username]);
  if (dup.rows.length) return err(res, 409, 'Username already exists.');
  const hash = await bcrypt.hash(password, 10);
  const r = await q(`INSERT INTO users (username, password_hash, role, custom_role_id, employee_id, active)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, username, role, custom_role_id, active, employee_id`,
    [username, hash, role, assigned.custom_role_id, emp ? emp.id : null, ['superuser','admin','secretary','custom'].includes(role) ? true : emp ? Boolean(emp.active) : true]);
  await audit(req.user.username, 'user_create',
    `${username} (${assigned.label})${role === 'superuser' ? ' — FULL ACCESS' : ''}${emp ? ' linked to ' + emp.employee_no + ' ' + emp.name : ''}`);
  res.json(r.rows[0]);
}));
// Link / change-link / unlink an EXISTING account to an employee
// (fix #25): e.g. an Admin account created without a link, or the
// Superuser account linked to their own employee record. One-to-one.
// Guard/User accounts must stay linked (unlink blocked — change the
// role to Admin first); Admin/Superuser may unlink. Role syncs for
// Guard/User by employee type; Admin/Superuser role is unchanged.
// Sessions of the affected account die (token_version) when its link
// or role changes — except your own, so you never log yourself out.
router.put('/api/users/:id/link', auth, requirePerm('accounts.manage'), wrap(async (req, res) => {
  const cur = await q(`SELECT * FROM users WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Account not found.');
  const u = cur.rows[0];
  if (u.role === 'superuser' && req.user.real_role !== 'superuser') {
    return err(res, 403, 'Only a Superuser can change a Superuser account.');
  }
  const raw = req.body ? req.body.employee_id : undefined;
  if (raw === undefined) return err(res, 400, 'employee_id is required (an employee id, or null to unlink).');
  if (raw === null) {
    if (!u.employee_id) return res.json({ id: u.id, username: u.username, role: u.role, employee_id: null });
    if (['guard', 'user'].includes(u.role)) return err(res, 400,
      `${u.role === 'guard' ? 'Guard' : 'User'} accounts must stay linked to an employee. Change the role to Admin first if you really need to unlink ${u.username}.`);
    const prev = await getEmployee(u.employee_id);
    const self = String(req.user.id) === String(u.id);
    const r = await q(`UPDATE users SET employee_id=NULL,
      token_version=token_version + ${self ? 0 : 1} WHERE id=$1
      RETURNING id, username, role, active, employee_id`, [u.id]);
    await audit(req.user.username, 'user_unlink',
      `${u.username} unlinked from ${prev ? prev.employee_no + ' ' + prev.name : 'employee #' + u.employee_id}`);
    return res.json(r.rows[0]);
  }
  const empId = Number(raw);
  if (!Number.isInteger(empId) || empId <= 0) return err(res, 400, 'employee_id must be an employee id, or null to unlink.');
  const emp = await getEmployee(empId);
  if (!emp) return err(res, 404, 'Employee not found.');
  const other = await q(`SELECT username FROM users WHERE employee_id=$1 AND id<>$2`, [emp.id, u.id]);
  if (other.rows.length) return err(res, 409,
    `${emp.name} already has an account (${other.rows[0].username}). One account per employee — unlink that account first, or link ${u.username} to another employee.`);
  let role = u.role;
  if (['guard', 'user'].includes(u.role)) role = emp.type === 'guard' ? 'guard' : 'user';
  if (role === 'guard' && !emp.active) return err(res, 400,
    `${emp.name} is inactive — reactivate the employee before linking a Guard account.`);
  if (String(u.employee_id) === String(emp.id) && role === u.role) {
    return res.json({ id: u.id, username: u.username, role: u.role, employee_id: u.employee_id });
  }
  const self = String(req.user.id) === String(u.id);
  const r = await q(`UPDATE users SET employee_id=$1, role=$2,
    token_version=token_version + ${self ? 0 : 1} WHERE id=$3
    RETURNING id, username, role, active, employee_id`, [emp.id, role, u.id]);
  await audit(req.user.username, 'user_link',
    `${u.username} linked to ${emp.employee_no} ${emp.name}` +
    (role !== u.role ? `; role ${u.role} -> ${role}` : ''));
  res.json(r.rows[0]);
}));
// Role change (Superuser only, fix #44): Superuser can be granted
// and removed, but never on your own account (self lockout) and
// never demoting the last active Superuser.
router.put('/api/users/:id/role', auth, requirePerm('accounts.manage'), wrap(async (req, res) => {
  const assigned = await parseRoleAssignment(req.body && req.body.role);
  const role = assigned ? assigned.role : null;
  if (!assigned) return err(res, 400, 'Choose a valid role.');
  if (role === 'superuser' && req.user.real_role !== 'superuser') {
    return err(res, 403, 'Only a Superuser can create another Superuser.');
  }
  const cur = await q(`SELECT * FROM users WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Account not found.');
  const u = cur.rows[0];
  if (u.role === 'superuser' && req.user.real_role !== 'superuser') {
    return err(res, 403, 'Only a Superuser can change a Superuser account.');
  }
  if (String(req.user.id) === String(u.id)) return err(res, 400, 'You cannot change your own role.');
  if (u.role === 'superuser' && role !== 'superuser' && u.active) {
    const supers = await q(`SELECT COUNT(*) AS c FROM users WHERE role='superuser' AND active=TRUE`);
    if (Number(supers.rows[0].c) <= 1) return err(res, 409, 'This is the last active Superuser account — it cannot be demoted.');
  }
  if (role === 'guard' || role === 'user') {
    if (!u.employee_id) return err(res, 400,
      `${role === 'guard' ? 'Guard' : 'User'} accounts must be linked to an employee first.`);
    const emp = await getEmployee(u.employee_id);
    if (role === 'guard' && (!emp || emp.type !== 'guard')) {
      return err(res, 400, 'Guard role needs a linked Guard type employee.');
    }
    if (role === 'user' && emp && emp.type === 'guard') {
      return err(res, 400, 'That employee is Guard type — use the Guard role instead.');
    }
  }
  const r = await q(`UPDATE users SET role=$1, custom_role_id=$2,
    permissions_override=NULL, token_version=token_version+1
    WHERE id=$3 RETURNING id, username, role, custom_role_id, active, employee_id`,
    [role, assigned.custom_role_id, u.id]);
  await audit(req.user.username, 'user_role',
    `${u.username}: ${await roleLabelFor(u)} -> ${assigned.label}${role === 'superuser' ? ' — FULL ACCESS' : ''}`);
  res.json(r.rows[0]);
}));
router.post('/api/users/:id/reset-password', auth, requirePerm('accounts.manage'), wrap(async (req, res) => {
  if (String(req.user.id) === String(req.params.id)) {
    return err(res, 400, 'Use Change My Password for your own account (it asks for your current password).');
  }
  const { password } = req.body || {};
  if (!validPassword(password)) return err(res, 400, 'Password must be 6–72 characters.');
  const hash = await bcrypt.hash(password, 10);
  // Bump token_version: existing sessions for that account die at once.
  const cur = await q(`SELECT username, role, password_hash FROM users WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Account not found.');
  if (cur.rows[0].role === 'superuser' && req.user.real_role !== 'superuser') {
    return err(res, 403, 'Only a Superuser can change a Superuser account.');
  }
  const enabling = !cur.rows[0].password_hash;
  const r = await q(`UPDATE users SET password_hash=$1, token_version=token_version+1 WHERE id=$2 RETURNING username`,
    [hash, req.params.id]);
  await audit(req.user.username, enabling ? 'user_set_password' : 'user_reset_password',
    r.rows[0].username + (enabling ? ' (first password set)' : ''));
  res.json({ ok: true });
}));
// Change your own password (Settings, admin; endpoint works for any
// signed-in role). Returns a fresh token so this session survives the
// token_version bump that kills every other session.
router.post('/api/users/me/password', auth, wrap(async (req, res) => {
  const { current_password, password, confirm_password } = req.body || {};
  if (!validPassword(password)) return err(res, 400, 'New password must be 6–72 characters.');
  if (confirm_password !== undefined && confirm_password !== password) return err(res, 400, 'Passwords do not match.');
  const r = await q(`SELECT * FROM users WHERE id=$1`, [req.user.id]);
  if (!r.rows.length) return err(res, 404, 'Account not found.');
  const ok = typeof current_password === 'string' && r.rows[0].password_hash &&
    await bcrypt.compare(current_password, r.rows[0].password_hash);
  if (!ok) return err(res, 401, 'Current password is wrong.');
  const hash = await bcrypt.hash(password, 10);
  const upd = await q(`UPDATE users SET password_hash=$1, token_version=token_version+1 WHERE id=$2 RETURNING *`,
    [hash, req.user.id]);
  await audit(req.user.username, 'user_change_password', req.user.username);
  const u = upd.rows[0];
  res.json({ ok: true, token: signToken(u), user: await publicUser(u) });
}));
router.post('/api/users/:id/active', auth, requirePerm('accounts.manage'), wrap(async (req, res) => {
  if (typeof (req.body && req.body.active) !== 'boolean') return err(res, 400, 'active must be true or false.');
  if (String(req.user.id) === String(req.params.id) && !req.body.active) {
    return err(res, 400, 'You cannot deactivate your own account.');
  }
  const cur = await q(`SELECT * FROM users WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Account not found.');
  if (cur.rows[0].role === 'superuser' && req.user.real_role !== 'superuser') {
    return err(res, 403, 'Only a Superuser can change a Superuser account.');
  }
  if (!req.body.active && cur.rows[0].role === 'superuser' && cur.rows[0].active) {
    const supers = await q(`SELECT COUNT(*) AS c FROM users WHERE role='superuser' AND active=TRUE`);
    if (Number(supers.rows[0].c) <= 1) return err(res, 409, 'This is the last active Superuser account — it cannot be deactivated.');
  }
  // Deactivation bumps token_version so the account's live sessions end now.
  const r = await q(`UPDATE users SET active=$1, token_version=token_version + (CASE WHEN $1 THEN 0 ELSE 1 END)
    WHERE id=$2 RETURNING username`, [req.body.active, req.params.id]);
  await audit(req.user.username, req.body.active ? 'user_activate' : 'user_deactivate', r.rows[0].username);
  res.json({ ok: true });
}));
router.get('/api/audit', auth, requirePerm('activity.view'), wrap(async (req, res) => {
  const mapRow = a => ({ ...a, at: T.fmtTimePH(normInstant(a.created_at)), date: T.phDateStr(normInstant(a.created_at)) });
  if (req.query.limit !== undefined || req.query.offset !== undefined || req.query.q !== undefined || req.query.category !== undefined) {
    const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit)) || 20));
    const offset = Math.max(0, Math.floor(Number(req.query.offset)) || 0);
    // Word search: "user link" / "account linked" style terms match
    // action codes (user_link) word by word; pg-mem LIKE escaping of
    // underscores is unreliable, so words are matched separately.
    const words = cleanStr(req.query.q, 80).toLowerCase()
      .split(/[\s_]+/).filter(Boolean).slice(0, 5);
    const conds = [], params = [];
    for (const w of words) {
      params.push(`%${w.replace(/[%\\]/g, '\\$&')}%`);
      const n = params.length;
      conds.push(`(lower(action) LIKE $${n} OR lower(COALESCE(details,'')) LIKE $${n} OR lower(COALESCE(username,'')) LIKE $${n})`);
    }
    // Fix #31: Activity Log category chips.
    const CATS = { employees: ['employee','qr','class_schedule'],
      attendance: ['log_'], dtr: ['dtr','qr_print'],
      settings: ['schedule','holiday','department','position','settings'],
      accounts: ['user_','role_','view_as','setup','auto_account','qr_login'], leave: ['leave_'] };
    const cat = CATS[String(req.query.category || '').toLowerCase()];
    if (cat) {
      const ors = cat.map(prefix => { params.push(prefix + '%'); return `action LIKE $${params.length}`; });
      conds.push(`(${ors.join(' OR ')})`);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const total = Number((await q(`SELECT COUNT(*) AS c FROM audit_log ${where}`, params)).rows[0].c);
    const r = await q(`SELECT * FROM audit_log ${where} ORDER BY id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]);
    return res.json({ rows: r.rows.map(mapRow), total, limit, offset });
  }
  const r = await q(`SELECT * FROM audit_log ORDER BY id DESC LIMIT 100`);
  res.json(r.rows.map(mapRow));
}));


// ---------- leave (fix #29 balances/records, fix #31 custom types) ----------
// Settings -> Leave: custom leave types (seeded Vacation VL / Sick SL,
// admin can add e.g. Emergency EL, Maternity ML), balances per employee
// per type, leave records. Superuser manages; Admin views read-only.
// Recording deducts balance, deleting restores it. Days = working days
// Mon-Sat excl. Sunday/holiday; half-day = 0.5 single working day.
async function leaveTypes() {
  return (await q(`SELECT * FROM leave_types ORDER BY sort_order, id`)).rows
    .map(t => ({ id: t.id, name: t.name, code: t.code, sort_order: t.sort_order }));
}
async function setTypeBalance(employeeId, type, value) {
  const v = Math.round(Number(value) * 100) / 100;
  const cur = await q(`SELECT balance FROM leave_type_balances WHERE employee_id=$1 AND leave_type_id=$2`,
    [employeeId, type.id]);
  if (cur.rows.length) await q(`UPDATE leave_type_balances SET balance=$1 WHERE employee_id=$2 AND leave_type_id=$3`,
    [v, employeeId, type.id]);
  else await q(`INSERT INTO leave_type_balances (employee_id, leave_type_id, balance) VALUES ($1,$2,$3)`,
    [employeeId, type.id, v]);
  // Keep legacy VL/SL columns synced.
  if (['VL','SL'].includes(String(type.code).toUpperCase())) {
    const col = String(type.code).toUpperCase() === 'VL' ? 'vacation_leave' : 'sick_leave';
    const legacy = await q(`SELECT employee_id FROM leave_balances WHERE employee_id=$1`, [employeeId]);
    if (legacy.rows.length) await q(`UPDATE leave_balances SET ${col}=$1 WHERE employee_id=$2`, [v, employeeId]);
    else await q(`INSERT INTO leave_balances (employee_id, vacation_leave, sick_leave) VALUES ($1,$2,$3)`,
      [employeeId, col === 'vacation_leave' ? v : 0, col === 'sick_leave' ? v : 0]);
  }
  return v;
}
async function typeBalance(employeeId, typeId) {
  const r = await q(`SELECT balance FROM leave_type_balances WHERE employee_id=$1 AND leave_type_id=$2`,
    [employeeId, typeId]);
  return r.rows.length ? Number(r.rows[0].balance) : 0;
}
async function leavePayload() {
  const types = await leaveTypes();
  const emps = await allEmployees(false);
  const bals = {};
  for (const r of (await q(`SELECT * FROM leave_type_balances`)).rows) {
    (bals[r.employee_id] = bals[r.employee_id] || {})[r.leave_type_id] = Number(r.balance);
  }
  const recs = (await q(`SELECT lr.*, e.name AS employee_name, e.employee_no,
      lt.name AS type_name, lt.code AS type_code
    FROM leave_records lr JOIN employees e ON e.id=lr.employee_id
    LEFT JOIN leave_types lt ON lt.id=lr.leave_type_id
    ORDER BY lr.start_date DESC, lr.id DESC`)).rows.map(r => ({
      id: r.id, employee_id: r.employee_id, employee_name: r.employee_name,
      employee_no: r.employee_no, type: r.type_code || r.type, type_id: r.leave_type_id,
      type_name: r.type_name || r.type,
      start_date: String(r.start_date).slice(0,10), end_date: String(r.end_date).slice(0,10),
      days: Number(r.days), half_day: Boolean(r.half_day), paid: r.paid !== false && r.paid !== 'f',
      reason: r.reason || '', created_by: r.created_by || '' }));
  return { types, employees: emps.map(e => {
      const balances = {};
      for (const t of types) balances[t.id] = Number((bals[e.id] || {})[t.id] || 0);
      const byCode = code => { const t = types.find(x => x.code.toUpperCase() === code);
        return t ? balances[t.id] : 0; };
      return { id: e.id, employee_no: e.employee_no, name: e.name,
        department: e.department || '', type: e.type, active: e.active, balances,
        vacation_leave: byCode('VL'), sick_leave: byCode('SL') }; }),
    records: recs };
}
router.get('/api/leave', auth, requirePerm('leave.view','leave.manage'), wrap(async (req, res) => {
  res.json(await leavePayload());
}));
const leaveNum = v => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 999 && Math.round(n*2) === n*2 ? n : null; };
function leaveTypeInput(req, res) {
  const name = cleanStr(req.body && req.body.name, 60);
  const code = cleanStr(req.body && req.body.code, 4).toUpperCase();
  if (!name) { err(res, 400, 'Leave type name is required (e.g. Emergency Leave).'); return null; }
  if (!/^[A-Z]{2,4}$/.test(code)) { err(res, 400, 'Leave code must be 2–4 letters (e.g. EL).'); return null; }
  return { name, code };
}
router.post('/api/leave/types', auth, requirePerm('leave.manage'), wrap(async (req, res) => {
  const input = leaveTypeInput(req, res); if (!input) return;
  const dup = await q(`SELECT id FROM leave_types WHERE upper(code)=$1 OR lower(name)=lower($2)`,
    [input.code, input.name]);
  if (dup.rows.length) return err(res, 409, `A leave type with that name or code (${input.code}) already exists.`);
  const max = await q(`SELECT COALESCE(MAX(sort_order),0) AS m FROM leave_types`);
  const r = await q(`INSERT INTO leave_types (name, code, sort_order) VALUES ($1,$2,$3) RETURNING *`,
    [input.name, input.code, Number(max.rows[0].m) + 1]);
  await audit(req.user.username, 'leave_type_create', `${input.name} (${input.code})`);
  res.json({ type: r.rows[0], ...(await leavePayload()) });
}));
router.put('/api/leave/types/:id', auth, requirePerm('leave.manage'), wrap(async (req, res) => {
  const input = leaveTypeInput(req, res); if (!input) return;
  const cur = await q(`SELECT * FROM leave_types WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Leave type not found.');
  const dup = await q(`SELECT id FROM leave_types WHERE id<>$1 AND (upper(code)=$2 OR lower(name)=lower($3))`,
    [req.params.id, input.code, input.name]);
  if (dup.rows.length) return err(res, 409, `A leave type with that name or code (${input.code}) already exists.`);
  await q(`UPDATE leave_types SET name=$1, code=$2 WHERE id=$3`, [input.name, input.code, req.params.id]);
  await q(`UPDATE leave_records SET type=$1 WHERE leave_type_id=$2`, [input.code, req.params.id]);
  await audit(req.user.username, 'leave_type_edit',
    `${cur.rows[0].name} (${cur.rows[0].code}) -> ${input.name} (${input.code})`);
  res.json(await leavePayload());
}));
router.delete('/api/leave/types/:id', auth, requirePerm('leave.manage'), wrap(async (req, res) => {
  const cur = await q(`SELECT * FROM leave_types WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Leave type not found.');
  const recs = await q(`SELECT COUNT(*) AS c FROM leave_records WHERE leave_type_id=$1`, [req.params.id]);
  const bals = await q(`SELECT COUNT(*) AS c FROM leave_type_balances WHERE leave_type_id=$1 AND balance<>0`,
    [req.params.id]);
  if (Number(recs.rows[0].c) || Number(bals.rows[0].c)) return err(res, 409,
    `${cur.rows[0].name} (${cur.rows[0].code}) cannot be deleted — it has ${Number(recs.rows[0].c)} leave record(s) and ${Number(bals.rows[0].c)} employee balance(s). Rename it instead.`);
  await q(`DELETE FROM leave_type_balances WHERE leave_type_id=$1`, [req.params.id]);
  await q(`DELETE FROM leave_types WHERE id=$1`, [req.params.id]);
  await audit(req.user.username, 'leave_type_delete', `${cur.rows[0].name} (${cur.rows[0].code})`);
  res.json(await leavePayload());
}));
router.put('/api/leave/balance/:employeeId', auth, requirePerm('leave.manage'), wrap(async (req, res) => {
  const emp = await getEmployee(req.params.employeeId);
  if (!emp) return err(res, 404, 'Employee not found.');
  const types = await leaveTypes();
  const given = (req.body && req.body.balances) || null;
  const updates = [];
  for (const t of types) {
    let raw;
    if (given && given[t.id] !== undefined) raw = given[t.id];
    else if (!given && t.code.toUpperCase() === 'VL') raw = req.body && req.body.vacation_leave;
    else if (!given && t.code.toUpperCase() === 'SL') raw = req.body && req.body.sick_leave;
    else continue;
    const val = leaveNum(raw);
    if (val === null) return err(res, 400, 'Leave balances must be 0 or more, in whole or half days (e.g. 15 or 7.5).');
    updates.push([t, val]);
  }
  if (!updates.length) return err(res, 400, 'No leave balances given.');
  const parts = [];
  for (const [t, val] of updates) {
    const old = await typeBalance(emp.id, t.id);
    await setTypeBalance(emp.id, t, val);
    parts.push(`${t.code} ${old} -> ${val}`);
  }
  await audit(req.user.username, 'leave_balance', `${emp.employee_no} ${emp.name}: ${parts.join(', ')}`);
  res.json(await leavePayload());
}));
function leaveWorkingDays(from, to, holidays) {
  let n = 0;
  for (let d = from; d <= to; d = T.addDays(d, 1)) {
    if (T.weekdayOf(d) !== 0 && !isHoliday(d, holidays)) n++;
  }
  return n;
}
router.post('/api/leave/records', auth, requirePerm('leave.manage'), wrap(async (req, res) => {
  const { employee_id, type, type_id, start_date, end_date, half_day, override } = req.body || {};
  // Fix #36: Official Leave (paid) deducts credits; LWP does not.
  const paid = !(req.body && (req.body.paid === false ||
    String(req.body.classification || '').toLowerCase() === 'lwp'));
  const reason = cleanStr(req.body && req.body.reason, 200);
  const emp = await getEmployee(employee_id);
  if (!emp) return err(res, 404, 'Employee not found.');
  const types = await leaveTypes();
  const lt = types.find(t => String(t.id) === String(type_id)) ||
    types.find(t => t.code.toUpperCase() === String(type || '').toUpperCase());
  if (!lt) return err(res, 400, 'Pick a leave type (add one in Settings → Leave → Add Leave Type).');
  if (!validDateStr(start_date) || !validDateStr(end_date) || end_date < start_date)
    return err(res, 400, 'Leave dates must be real dates, end on/after start.');
  if (end_date > T.addDays(start_date, 366)) {
    return err(res, 400, 'Leave range is too long (max about one year). Split it into shorter records.');
  }
  const c = await ctx(start_date, end_date);
  const work = leaveWorkingDays(start_date, end_date, c.holidays);
  if (!work) return err(res, 400, 'No working days in that range (Sundays/holidays do not count as leave).');
  if (half_day && (start_date !== end_date || work !== 1))
    return err(res, 400, 'Half-day leave is one working day only.');
  const days = half_day ? 0.5 : work;
  const overlap = await q(`SELECT * FROM leave_records WHERE employee_id=$1 AND start_date<=$2 AND end_date>=$3`,
    [emp.id, end_date, start_date]);
  if (overlap.rows.length) return err(res, 409,
    `${emp.name} already has leave overlapping those dates (${String(overlap.rows[0].start_date).slice(0,10)} – ${String(overlap.rows[0].end_date).slice(0,10)}).`);
  const bal = await typeBalance(emp.id, lt.id);
  if (paid && bal < days && !override) return err(res, 409,
    `Insufficient ${lt.code} balance: ${emp.name} has ${bal} day(s), this leave needs ${days}. Set credits in Settings → Leave, or confirm override.`);
  if (paid) await setTypeBalance(emp.id, lt, bal - days);
  const r = await q(`INSERT INTO leave_records (employee_id,type,leave_type_id,start_date,end_date,days,half_day,paid,reason,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [emp.id, lt.code, lt.id, start_date, end_date, days, Boolean(half_day), paid, reason, req.user.username]);
  await audit(req.user.username, 'leave_record',
    `${emp.employee_no} ${emp.name} ${paid ? lt.code + ' Official Leave' : 'LWP (Leave Without Pay)'} ${start_date} to ${end_date} (${days} day(s))${paid && override && bal < days ? ' OVERRIDE insufficient balance' : ''}${reason ? ' — '+reason : ''}`);
  res.json({ id: r.rows[0].id, days, paid, ...(await leavePayload()) });
}));
router.delete('/api/leave/records/:id', auth, requirePerm('leave.manage'), wrap(async (req, res) => {
  const cur = await q(`SELECT lr.*, e.employee_no, e.name, lt.name AS type_name, lt.code AS type_code
    FROM leave_records lr JOIN employees e ON e.id=lr.employee_id
    LEFT JOIN leave_types lt ON lt.id=lr.leave_type_id WHERE lr.id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Leave record not found.');
  const r0 = cur.rows[0];
  const types = await leaveTypes();
  const lt = types.find(t => String(t.id) === String(r0.leave_type_id)) ||
    types.find(t => t.code.toUpperCase() === String(r0.type).toUpperCase());
  const wasPaid = r0.paid !== false && r0.paid !== 'f';
  if (lt && wasPaid) await setTypeBalance(r0.employee_id, lt,
    (await typeBalance(r0.employee_id, lt.id)) + Number(r0.days));
  await q(`DELETE FROM leave_records WHERE id=$1`, [req.params.id]);
  await audit(req.user.username, 'leave_delete',
    `${r0.employee_no} ${r0.name} ${wasPaid ? (r0.type_code || r0.type) : 'LWP'} ${String(r0.start_date).slice(0,10)} to ${String(r0.end_date).slice(0,10)} (${Number(r0.days)} day(s)${wasPaid ? ' restored' : ', no balance to restore'})`);
  res.json(await leavePayload());
}));

module.exports = router;
