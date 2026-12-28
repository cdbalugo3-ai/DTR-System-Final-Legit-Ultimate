'use strict';
// ============================================================
// BATCH 0 — CORE (backend, shared foundation)
// Owns: DB access helper, auth/login/setup, JWT, role guards
// (Superuser/Admin/Guard/User, fix #22), shared helpers, audit, shared queries
// (schedules/holidays/employees/logs/guard session).
// Shared Batch 0 modules: db.js (Neon/PostgreSQL), compute.js
// (attendance computation rules), time.js (Philippine time).
// Future changes to login/auth/shared helpers go HERE only.
// Other batches import from this file; do not duplicate logic.
// ============================================================
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { getPool, isMemory } = require('./db');
const T = require('./time');
const { PERMISSION_GROUPS, ALL_PERMISSIONS, BUILTIN_ROLES, cleanPermissions, parsePermissions } = require('./permissions');

try { require('pg').types.setTypeParser(1082, v => v); } catch (e) { /* DATE as string */ }

const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET && process.env.NODE_ENV !== 'test') {
  console.warn('WARNING: JWT_SECRET is not set — using a temporary secret; sessions reset on restart. Set JWT_SECRET in .env.');
}

// Build id reported by /api/health. The frontend (public/js/batch-0-core.js
// EXPECTED_BUILD) must carry the SAME string; if they differ, the browser
// shows a persistent "backend is outdated" banner. Bump BOTH on every
// backend change so a stale src\ folder is self-diagnosing.
const BUILD_ID = '2026-12-21-fix50';

const router = express.Router();

const db = () => getPool();
const q = (sql, params) => db().query(sql, params);

// ---------- helpers ----------
function normDate(v) {
  if (!v) return null;
  if (typeof v === 'string') return v.slice(0, 10);
  const d = new Date(v);
  return `${d.getUTCFullYear()}-${T.pad(d.getUTCMonth() + 1)}-${T.pad(d.getUTCDate())}`;
}
function normInstant(v) { return v instanceof Date ? v : new Date(v); }
function normLog(r) {
  return { id: r.id, employee_id: r.employee_id, log_date: normDate(r.log_date), slot: r.slot, kind: r.kind, scanned_at: normInstant(r.scanned_at), guard_employee_id: r.guard_employee_id, guard_name: r.guard_name || null, source: r.source };
}
function normHoliday(r) { return { id: r.id, name: r.name, start_date: normDate(r.start_date), end_date: normDate(r.end_date), annual: Boolean(r.annual) }; }

// Fix #19: admin-defined schedules replace the fixed HS/College hours.
// Normalized shape everywhere: {id, name, amIn, amOut, pmIn, pmOut,
// is_default, employee_count?}.
function normSchedule(r) {
  return { id: r.id, name: r.name,
    mode: ['flexible', 'guard'].includes(r.mode) ? r.mode : 'fixed',
    amIn: r.am_in, amOut: r.am_out, pmIn: r.pm_in, pmOut: r.pm_out,
    shiftStart: r.shift_start || null, shiftEnd: r.shift_end || null,
    grace_minutes: Number(r.grace_minutes || 0),
    is_default: Boolean(r.is_default) };
}
async function getSchedules(withCounts) {
  const r = await q(`SELECT * FROM schedules ORDER BY is_default DESC, lower(name)`);
  const rows = r.rows.map(normSchedule);
  if (withCounts) {
    const counts = {};
    for (const e of (await q(`SELECT schedule_id, COUNT(*) AS c,
        SUM(CASE WHEN active THEN 1 ELSE 0 END) AS a
      FROM employees WHERE schedule_id IS NOT NULL GROUP BY schedule_id`)).rows) {
      counts[e.schedule_id] = { c: Number(e.c), a: Number(e.a || 0) };
    }
    for (const x of rows) { const k = counts[x.id] || { c: 0, a: 0 };
      x.employee_count = k.c; x.active_employee_count = k.a; }
  }
  return rows;
}
async function defaultSchedule() {
  const list = await getSchedules();
  return list.find(x => x.is_default && x.mode === 'fixed')
    || list.find(x => x.mode === 'fixed') || list[0] || null;
}
async function flexibleSchedule() {
  const list = await getSchedules();
  return list.find(x => x.mode === 'flexible') || null;
}
// ---------- part-time weekly class schedule (fix #22) ----------
// Declared Sun–Sat class blocks per part-time employee, e.g. Mon
// 9-12, 2-3, 4-5, 6-7. Stored in employee_class_blocks; attached to
// employee rows as class_blocks so compute/Attendance/DTR/profile all
// read the same declaration.
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function normClassBlock(r) {
  return { weekday: Number(r.weekday), start_time: r.start_time, end_time: r.end_time };
}
async function getClassBlocksMap(ids) {
  const scoped = Array.isArray(ids) && ids.length;
  const marks = scoped ? ids.map((_, i) => `$${i + 1}`).join(',') : '';
  const r = scoped
    ? await q(`SELECT * FROM employee_class_blocks WHERE employee_id IN (${marks})
        ORDER BY weekday, start_time`, ids)
    : await q(`SELECT * FROM employee_class_blocks ORDER BY weekday, start_time`);
  const map = {};
  for (const row of r.rows) {
    if (!map[row.employee_id]) map[row.employee_id] = [];
    map[row.employee_id].push(normClassBlock(row));
  }
  return map;
}
async function attachClassBlocks(rows) {
  if (!rows || !rows.length) return rows;
  const map = await getClassBlocksMap(rows.map(e => Number(e.id)));
  for (const e of rows) e.class_blocks = map[e.id] || [];
  return rows;
}
const hmMin = v => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(typeof v === 'string' ? v.trim() : '');
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return Number(m[1]) * 60 + Number(m[2]);
};
const minHm = mins => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
// Validate + normalize a blocks array from the employee form.
// Returns {blocks} sorted, or {error} with a clear message.
function validateClassBlocks(input) {
  if (input === undefined || input === null) return { blocks: [] };
  if (!Array.isArray(input)) return { error: 'Class schedule must be a list of day/time blocks.' };
  if (input.length > 70) return { error: 'Too many class blocks (max 70 a week).' };
  const blocks = [];
  for (const b of input) {
    const weekday = Number(b && b.weekday);
    const start = hmMin(b && (b.start_time ?? b.start));
    const end = hmMin(b && (b.end_time ?? b.end));
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
      return { error: 'Class block day must be Sunday to Saturday.' };
    }
    if (start === null || end === null) {
      return { error: `Invalid class time on ${WEEKDAY_NAMES[weekday]} — use HH:MM (e.g. 09:00-12:00).` };
    }
    if (end <= start) {
      return { error: `Class block on ${WEEKDAY_NAMES[weekday]} must end after it starts (${minHm(start)}-${minHm(end)}).` };
    }
    blocks.push({ weekday, start_time: minHm(start), end_time: minHm(end), _s: start, _e: end });
  }
  blocks.sort((a, b) => a.weekday - b.weekday || a._s - b._s);
  for (let i = 1; i < blocks.length; i++) {
    const prev = blocks[i - 1], cur = blocks[i];
    if (prev.weekday === cur.weekday && cur._s < prev._e) {
      return { error: `Class blocks overlap on ${WEEKDAY_NAMES[cur.weekday]} (${prev.start_time}-${prev.end_time} and ${cur.start_time}-${cur.end_time}).` };
    }
  }
  return { blocks: blocks.map(({ weekday, start_time, end_time }) => ({ weekday, start_time, end_time })) };
}
async function saveClassBlocks(employeeId, blocks) {
  await q(`DELETE FROM employee_class_blocks WHERE employee_id=$1`, [employeeId]);
  for (const b of blocks || []) {
    await q(`INSERT INTO employee_class_blocks (employee_id, weekday, start_time, end_time)
      VALUES ($1,$2,$3,$4)`, [employeeId, b.weekday, b.start_time, b.end_time]);
  }
}
// CSV class_schedule cell (fix #22): "Mon 09:00-12:00,14:00-15:00; Wed
// 09:00-12:00" — day name/abbr, comma blocks, semicolon days. Returns
// {blocks} or {error}; blank cell = no declaration.
function parseClassScheduleCsv(text) {
  const clean = typeof text === 'string' ? text.trim() : '';
  if (!clean) return { blocks: [] };
  const dayOf = tok => {
    const t = tok.toLowerCase().replace(/\.$/, '');
    const idx = WEEKDAY_NAMES.findIndex(d => d.toLowerCase() === t || d.slice(0, 3).toLowerCase() === t);
    return idx;
  };
  const blocks = [];
  for (const segment of clean.split(';').map(x => x.trim()).filter(Boolean)) {
    const m = /^([A-Za-z]+)\s+(.+)$/.exec(segment);
    if (!m || dayOf(m[1]) < 0) {
      return { error: `Invalid class_schedule "${segment}" — format: Mon 09:00-12:00,14:00-15:00; Wed 09:00-12:00` };
    }
    const weekday = dayOf(m[1]);
    for (const part of m[2].split(',').map(x => x.trim()).filter(Boolean)) {
      const bm = /^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/.exec(part);
      if (!bm) return { error: `Invalid class block "${part}" in class_schedule — use HH:MM-HH:MM.` };
      blocks.push({ weekday, start_time: bm[1], end_time: bm[2] });
    }
  }
  if (!blocks.length) return { error: 'Invalid class_schedule — format: Mon 09:00-12:00,14:00-15:00; Wed 09:00-12:00' };
  return validateClassBlocks(blocks);
}
// Employee rows carry their schedule name + times so Attendance/Add Log
// defaults and the Employees table never need a second lookup.
function withSchedule(e) {
  if (!e) return e;
  const { sched_name, sched_mode, sched_am_in, sched_am_out, sched_pm_in, sched_pm_out,
    sched_shift_start, sched_shift_end, sched_grace_minutes, ...rest } = e;
  return { ...rest,
    schedule_name: sched_name || null,
    schedule_mode: sched_mode || null,
    schedule_times: sched_name && sched_mode === 'fixed' && sched_am_in
      ? { amIn: sched_am_in, amOut: sched_am_out, pmIn: sched_pm_in, pmOut: sched_pm_out,
          graceMinutes: Number(sched_grace_minutes || 0) }
      : null,
    // Guard Shift pair (fix #28) rides along for compute/scan/UI.
    schedule_shift: sched_mode === 'guard' && sched_shift_start && sched_shift_end
      ? { start: sched_shift_start, end: sched_shift_end } : null };
}
const EMP_COLS = `e.id, e.employee_no, e.name, e.department_id, e.type,
    e.schedule, e.schedule_id, e.position, e.active, e.created_at`;
const EMP_SELECT = `SELECT e.*, d.name AS department,
    s.name AS sched_name, s.mode AS sched_mode, s.am_in AS sched_am_in,
    s.am_out AS sched_am_out, s.pm_in AS sched_pm_in, s.pm_out AS sched_pm_out,
    s.shift_start AS sched_shift_start, s.shift_end AS sched_shift_end,
    s.grace_minutes AS sched_grace_minutes,
    u.id AS account_id, u.username AS account_username, u.role AS account_role,
    COALESCE(r.name, u.role) AS account_role_label, u.active AS account_active
  FROM employees e LEFT JOIN departments d ON d.id=e.department_id
  LEFT JOIN schedules s ON s.id=e.schedule_id
  LEFT JOIN users u ON u.employee_id=e.id
  LEFT JOIN roles r ON r.id=u.custom_role_id`;
// Same joins, no photo column: dashboard/attendance/DTR/leave payloads
// never show photos, so don't pull multi-hundred-KB data URLs from
// Neon just to strip them in JS (fix #40).
const EMP_SELECT_LITE = `SELECT ${EMP_COLS}, d.name AS department,
    s.name AS sched_name, s.mode AS sched_mode, s.am_in AS sched_am_in,
    s.am_out AS sched_am_out, s.pm_in AS sched_pm_in, s.pm_out AS sched_pm_out,
    s.shift_start AS sched_shift_start, s.shift_end AS sched_shift_end,
    s.grace_minutes AS sched_grace_minutes,
    u.id AS account_id, u.username AS account_username, u.role AS account_role,
    COALESCE(r.name, u.role) AS account_role_label, u.active AS account_active
  FROM employees e LEFT JOIN departments d ON d.id=e.department_id
  LEFT JOIN schedules s ON s.id=e.schedule_id
  LEFT JOIN users u ON u.employee_id=e.id
  LEFT JOIN roles r ON r.id=u.custom_role_id`;
async function getHolidays(from, to) {
  // Annual holidays always load (they recur); one-time entries only
  // when they overlap the viewed period (fix #43 — was full history).
  const r = from && to
    ? await q(`SELECT * FROM holidays WHERE annual=TRUE OR (start_date<=$1 AND end_date>=$2) ORDER BY start_date`, [to, from])
    : await q(`SELECT * FROM holidays ORDER BY start_date`);
  return r.rows.map(normHoliday);
}
async function audit(username, action, details) {
  await q(`INSERT INTO audit_log (username, action, details) VALUES ($1,$2,$3)`, [username || null, action, details || null]);
}
async function getEmployee(id) {
  const r = await q(`${EMP_SELECT} WHERE e.id=$1`, [id]);
  const emp = withSchedule(r.rows[0] || null);
  if (emp) await attachClassBlocks([emp]);
  return emp;
}
async function logsFor(employeeId, fromDate, toDate) {
  const r = await q(`SELECT al.*, g.name AS guard_name FROM attendance_logs al
    LEFT JOIN employees g ON g.id=al.guard_employee_id
    WHERE al.employee_id=$1 AND al.log_date>=$2 AND al.log_date<=$3 ORDER BY al.scanned_at`, [employeeId, fromDate, toDate]);
  return r.rows.map(normLog);
}
// Batched logs for many employees in ONE query (fix #40): dashboard and
// attendance used to run logsFor() per employee (N+1 round-trips to Neon).
async function logsForMany(ids, fromDate, toDate) {
  const map = {};
  if (!ids || !ids.length) return map;
  const marks = ids.map((_, i) => `$${i + 1}`).join(',');
  const r = await q(`SELECT al.*, g.name AS guard_name FROM attendance_logs al
    LEFT JOIN employees g ON g.id=al.guard_employee_id
    WHERE al.employee_id IN (${marks}) AND al.log_date>=$${ids.length + 1}
      AND al.log_date<=$${ids.length + 2}
    ORDER BY al.scanned_at`, [...ids, fromDate, toDate]);
  for (const row of r.rows) (map[row.employee_id] = map[row.employee_id] || []).push(normLog(row));
  return map;
}
function err(res, status, message) { return res.status(status).json({ error: message }); }
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  console.error(e);
  if (!res.headersSent) err(res, 500, 'Server error. Please try again.');
});


// ---------- permissions (fix #50) ----------
// Effective access = per-user override if set, else the assigned
// built-in/custom role. Superuser is always full and locked, even if
// an override row somehow exists. Permissions are read fresh from DB
// on every authenticated request, so role edits apply immediately;
// account/role changes also bump token_version where sessions must die.
async function roleRowFor(user) {
  if (!user) return null;
  if (user.role === 'custom' && user.custom_role_id) {
    const r = await q(`SELECT * FROM roles WHERE id=$1`, [user.custom_role_id]);
    return r.rows[0] || null;
  }
  if (BUILTIN_ROLES[user.role]) {
    const r = await q(`SELECT * FROM roles WHERE builtin_key=$1`, [user.role]);
    return r.rows[0] || { name: BUILTIN_ROLES[user.role].name, builtin_key: user.role,
      permissions: JSON.stringify(BUILTIN_ROLES[user.role].permissions) };
  }
  return null;
}
async function effectivePermissions(user) {
  if (!user) return [];
  if (user.role === 'superuser') return [...ALL_PERMISSIONS];
  const override = parsePermissions(user.permissions_override, null);
  if (override) return override;
  const role = await roleRowFor(user);
  if (role) return parsePermissions(role.permissions, []);
  return [...(BUILTIN_ROLES[user.role]?.permissions || [])];
}
async function roleLabelFor(user) {
  if (!user) return '';
  if (user.role === 'custom') {
    const role = await roleRowFor(user);
    return role ? role.name : 'Custom role';
  }
  return BUILTIN_ROLES[user.role]?.name || user.role;
}
async function previewInfo(preview) {
  if (!preview || typeof preview !== 'string') return null;
  if (['admin','secretary','guard','user'].includes(preview)) {
    const role = await roleRowFor({ role: preview });
    return { key: preview, role: preview, label: BUILTIN_ROLES[preview].name,
      permissions: parsePermissions(role?.permissions, BUILTIN_ROLES[preview].permissions) };
  }
  const m = /^custom:(\d+)$/.exec(preview);
  if (m) {
    const r = await q(`SELECT * FROM roles WHERE id=$1 AND builtin_key IS NULL`, [m[1]]);
    if (r.rows.length) return { key: preview, role: 'custom', label: r.rows[0].name,
      custom_role_id: r.rows[0].id, permissions: parsePermissions(r.rows[0].permissions, []) };
  }
  return null;
}
function hasPerm(req, perm) {
  return Boolean(req.user && (req.user.role === 'superuser' ||
    (req.user.permissions || []).includes(perm)));
}
function requirePerm(...perms) {
  return (req, res, next) => {
    if (perms.some(p => hasPerm(req, p))) return next();
    return err(res, 403, 'You do not have access to this.');
  };
}
function landingFor(permissions, role) {
  const has = p => permissions.includes(p);
  if (has('dashboard.view')) return 'dashboard';
  if (has('attendance.view')) return 'attendance';
  if (has('employees.view')) return 'employees';
  if (permissions.some(p => p.startsWith('dtr.'))) return 'dtr';
  if (has('leave.view') || has('leave.manage') || permissions.some(p => p.startsWith('settings.')) || has('accounts.manage')) return 'settings';
  if (has('activity.view')) return 'activity';
  if (has('scan.terminal')) return 'terminal';
  return role === 'guard' ? 'terminal' : 'dashboard';
}

// ---------- auth ----------
async function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return err(res, 401, 'Not logged in.');
  let payload;
  try { payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }); }
  catch (e) { return err(res, 401, 'Session expired. Please log in again.'); }
  // Fix #18: a JWT alone is not enough — deactivated accounts and
  // password resets (token_version bump) invalidate issued tokens at
  // once instead of letting them live out their 12h expiry.
  try {
    const r = await q(`SELECT u.id, u.username, u.role, u.custom_role_id, u.permissions_override, u.employee_id, u.active, u.token_version,
      e.active AS employee_active, e.name AS employee_name FROM users u
      LEFT JOIN employees e ON e.id=u.employee_id WHERE u.id=$1`, [payload.id]);
    const u = r.rows[0];
    // Deactivating the EMPLOYEE blocks login too (fix #21), not just scans;
    // a linked Superuser/Admin is exempt so the school never locks itself out.
    if (!u || !u.active || Number(u.token_version || 0) !== Number(payload.tv || 0)
      || (!['superuser', 'admin', 'secretary'].includes(u.role) && u.employee_id && u.employee_active === false)) {
      return err(res, 401, 'Session expired. Please log in again.');
    }
    // View-as preview (fix #22): a Superuser token may carry a preview
    // role; the effective role is the preview, real_role stays
    // superuser, and mutations are blocked (read-only) except
    // switching/exiting the preview itself.
    const preview = payload.preview && u.role === 'superuser'
      ? await previewInfo(payload.preview) : null;
    req.user = { id: u.id, username: u.username,
      role: preview ? preview.role : u.role, real_role: u.role,
      role_label: preview ? preview.label : await roleLabelFor(u),
      custom_role_id: preview ? (preview.custom_role_id || null) : (u.custom_role_id || null),
      permissions: preview ? preview.permissions : await effectivePermissions(u),
      preview: Boolean(preview), preview_key: preview ? preview.key : null,
      employee_id: u.employee_id };
    if (preview && req.method !== 'GET' &&
        !req.path.startsWith('/api/auth/view-as')) {
      return err(res, 403, 'View-as preview is read-only. Exit the preview to make changes.');
    }
    next();
  } catch (e) { console.error(e); return err(res, 500, 'Server error. Please try again.'); }
}
// Role matrix (fix #22 + fix #41): Superuser = full access; Admin =
// limited records access; BOT Secretary = Attendance page view-only
// (attendance + department/schedule reads needed by that page; no
// export/print endpoint, no mutations, no other page); Guard = scan
// terminal only; User = account/QR only, no system access.
function superOnly(req, res, next) {
  if (req.user.role !== 'superuser') return err(res, 403, 'Superuser access only.');
  next();
}
function recordsOnly(req, res, next) {
  if (!hasPerm(req, 'employees.view') && !hasPerm(req, 'dashboard.view')) {
    return err(res, 403, 'You do not have access to this.');
  }
  next();
}
// Back-compat name: former adminOnly endpoints are Superuser-only now
// unless explicitly widened to recordsOnly per the role matrix.
const adminOnly = superOnly;
const attendanceRead = requirePerm('attendance.view');
const terminalOnly = requirePerm('scan.terminal');
// Fix #47 public Scan Terminal: no account login needed at the gate.
// A guard QR check-in issues a terminal token bound to that guard duty
// session (X-Terminal-Token); employee scans/logbook need that token
// (or a Superuser/Guard account). No token = locked terminal, and the
// status endpoint leaks nothing (no guard name, no logbook).
function signTerminalToken(sessionId, guardEmployeeId) {
  return jwt.sign({ terminal: true, session_id: sessionId,
      guard_employee_id: guardEmployeeId },
    JWT_SECRET, { expiresIn: '18h' });
}
async function terminalAuth(req, res, next) {
  req.user = null; req.terminal = null;
  const tt = req.headers['x-terminal-token'];
  if (tt) {
    try {
      const payload = jwt.verify(String(tt), JWT_SECRET, { algorithms: ['HS256'] });
      if (payload.terminal) {
        req.terminal = { session_id: payload.session_id,
          guard_employee_id: payload.guard_employee_id };
      }
    } catch (e) { /* stale terminal token = locked, not an error */ }
  }
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return next(); // public terminal (locked until guard QR)
  let payload;
  try { payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }); }
  catch (e) { return err(res, 401, 'Session expired. Please log in again.'); }
  try {
    const r = await q(`SELECT u.id, u.username, u.role, u.custom_role_id, u.permissions_override, u.employee_id, u.active, u.token_version,
      e.active AS employee_active FROM users u
      LEFT JOIN employees e ON e.id=u.employee_id WHERE u.id=$1`, [payload.id]);
    const u = r.rows[0];
    if (!u || !u.active || Number(u.token_version || 0) !== Number(payload.tv || 0)
      || (!['superuser', 'admin', 'secretary'].includes(u.role) && u.employee_id && u.employee_active === false)) {
      return err(res, 401, 'Session expired. Please log in again.');
    }
    const preview = payload.preview && u.role === 'superuser'
      ? await previewInfo(payload.preview) : null;
    req.user = { id: u.id, username: u.username, role: preview ? preview.role : u.role,
      real_role: u.role, role_label: preview ? preview.label : await roleLabelFor(u),
      custom_role_id: preview ? (preview.custom_role_id || null) : (u.custom_role_id || null),
      permissions: preview ? preview.permissions : await effectivePermissions(u),
      preview: Boolean(preview), preview_key: preview ? preview.key : null,
      employee_id: u.employee_id };
    if (!hasPerm(req, 'scan.terminal')) {
      return err(res, 403, 'Scan terminal access only.');
    }
    if (preview && req.method !== 'GET') {
      return err(res, 403, 'View-as preview is read-only. Exit the preview to make changes.');
    }
    next();
  } catch (e) { console.error(e); return err(res, 500, 'Server error. Please try again.'); }
}
function signToken(user, preview) {
  return jwt.sign({ id: user.id, username: user.username, role: user.role,
      employee_id: user.employee_id, tv: Number(user.token_version || 0),
      ...(preview ? { preview } : {}) },
    JWT_SECRET, { expiresIn: '12h' });
}
async function publicUser(u, preview) {
  const pv = preview ? (typeof preview === 'object' ? preview : await previewInfo(preview)) : null;
  const permissions = pv ? pv.permissions : await effectivePermissions(u);
  return { id: u.id, username: u.username, role: pv ? pv.role : u.role,
    real_role: u.role, role_label: pv ? pv.label : await roleLabelFor(u),
    custom_role_id: pv ? (pv.custom_role_id || null) : (u.custom_role_id || null),
    permissions, landing: landingFor(permissions, pv ? pv.role : u.role),
    preview: Boolean(pv), preview_key: pv ? pv.key : null,
    employee_id: u.employee_id, employee_name: u.employee_name || null };
}

const loginFails = new Map(); // key -> {count, until}
function loginBlocked(key) {
  const rec = loginFails.get(key);
  return rec && rec.until > Date.now();
}
function loginFailed(key) {
  if (loginFails.size > 1000) { // prune expired so the Map can't grow forever
    const now = Date.now();
    for (const [k, v] of loginFails) if (v.until <= now) loginFails.delete(k);
  }
  const rec = loginFails.get(key) || { count: 0, until: 0 };
  rec.count++;
  if (rec.count >= 10) { rec.until = Date.now() + 15 * 60 * 1000; rec.count = 0; }
  loginFails.set(key, rec);
}

// ---------- shared queries (used by multiple batches) ----------
async function getLeaveRecords(from, to) {
  const r = from && to
    ? await q(`SELECT * FROM leave_records WHERE start_date<=$1 AND end_date>=$2 ORDER BY start_date`, [to, from])
    : await q(`SELECT * FROM leave_records ORDER BY start_date`);
  return r.rows.map(x => ({ ...x, start_date: normDate(x.start_date), end_date: normDate(x.end_date), days: Number(x.days), half_day: Boolean(x.half_day), paid: x.paid !== false && x.paid !== 'f' }));
}
async function ctx(from, to) {
  const [holidays, schedules, leave] = await Promise.all(
    [getHolidays(from, to), getSchedules(), getLeaveRecords(from, to)]);
  return { holidays, schedules, leave };
}
async function allEmployees(activeOnly) {
  const r = await q(`${EMP_SELECT_LITE} ${activeOnly ? 'WHERE e.active=TRUE' : ''} ORDER BY e.name`);
  return attachClassBlocks(r.rows.map(withSchedule));
}

async function activeGuardSession() {
  const r = await q(`SELECT gs.*, e.name AS guard_name, e.employee_no AS guard_no,
      s.name AS guard_schedule_name, s.mode AS guard_schedule_mode,
      s.shift_start AS guard_shift_start, s.shift_end AS guard_shift_end
    FROM guard_sessions gs JOIN employees e ON e.id=gs.guard_employee_id
    LEFT JOIN schedules s ON s.id=e.schedule_id
    WHERE gs.ended_at IS NULL ORDER BY gs.started_at DESC LIMIT 1`);
  return r.rows[0] || null;
}
// On-duty guard payload (fix #28): name + assigned Guard Shift so
// dashboard/sidebar/terminal all show the same shift.
function guardDutyInfo(session) {
  if (!session) return null;
  const shift = session.guard_schedule_mode === 'guard' &&
    session.guard_shift_start && session.guard_shift_end
    ? { name: session.guard_schedule_name, start: session.guard_shift_start,
        end: session.guard_shift_end,
        label: `${session.guard_shift_start}–${session.guard_shift_end}` }
    : null;
  return { name: session.guard_name, employee_no: session.guard_no,
    since: T.fmtTimePH(normInstant(session.started_at)),
    schedule_name: session.guard_schedule_name || null,
    schedule_mode: session.guard_schedule_mode || null, shift };
}
async function insertLog(emp, slot, kind, guardEmpId, source) {
  const at = T.now();
  const r = await q(`INSERT INTO attendance_logs (employee_id, log_date, slot, kind, scanned_at, guard_employee_id, source)
    VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [emp.id, T.phDateStr(at), slot, kind, at.toISOString(), guardEmpId, source || 'scan']);
  return normLog(r.rows[0]);
}

// ---------- auth routes (Batch 0) ----------
router.get('/api/health', (req, res) => res.json({ ok: true, memoryDb: isMemory(), build: BUILD_ID }));

// Session check for page load. NEVER returns 401: a missing, expired, or
// invalid token simply yields user:null, so the frontend can show a clean
// login without firing doomed dashboard/scan calls (console 401s).
router.get('/api/auth/status', wrap(async (req, res) => {
  // Accounts are manual only (fix #23); "needs setup" means
  // specifically: no Superuser account yet.
  const r = await q(`SELECT COUNT(*) AS c FROM users WHERE role='superuser'`);
  let user = null;
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (token) {
    try {
      const payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
      const u = await q(`SELECT u.id, u.username, u.role, u.custom_role_id, u.permissions_override, u.employee_id, u.active, u.token_version,
        e.active AS employee_active, e.name AS employee_name FROM users u
        LEFT JOIN employees e ON e.id=u.employee_id WHERE u.id=$1`, [payload.id]);
      if (u.rows.length && u.rows[0].active && Number(u.rows[0].token_version || 0) === Number(payload.tv || 0)
        && !(!['superuser', 'admin', 'secretary'].includes(u.rows[0].role) && u.rows[0].employee_id && u.rows[0].employee_active === false)) {
        const row = u.rows[0];
        const preview = payload.preview && row.role === 'superuser'
          ? await previewInfo(payload.preview) : null;
        user = await publicUser(row, preview);
      }
    } catch (e) { user = null; /* expired/invalid token — not an error here */ }
  }
  res.json({ needsSetup: Number(r.rows[0].c) === 0, user });
}));

router.post('/api/auth/setup', wrap(async (req, res) => {
  const { password, confirm_password } = req.body || {};
  const username = typeof (req.body || {}).username === 'string' ? req.body.username.trim() : '';
  if (!username || username.length > 60 || !password || typeof password !== 'string' || password.length < 6) return err(res, 400, 'Username and a password of at least 6 characters are required.');
  if (confirm_password !== undefined && confirm_password !== password) return err(res, 400, 'Passwords do not match.');
  const hash = await bcrypt.hash(password, 10);
  // Atomic claim (fix #40): two concurrent setups cannot both win.
  const ins = await q(`INSERT INTO users (username, password_hash, role)
    SELECT $1,$2,'superuser' WHERE NOT EXISTS (SELECT 1 FROM users WHERE role='superuser')
    RETURNING *`, [username, hash]);
  if (!ins.rows.length) return err(res, 403, 'Superuser account already exists. Please log in.');
  await audit(username, 'setup', 'Created the first Superuser account');
  res.json({ token: signToken(ins.rows[0]), user: await publicUser(ins.rows[0]) });
}));

router.post('/api/auth/login', wrap(async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password || password.length > 200) {
    return err(res, 400, 'Username and password are required.');
  }
  const key = `${req.ip}:${username.trim().toLowerCase()}`;
  if (loginBlocked(key)) return err(res, 429, 'Too many failed attempts. Try again in 15 minutes.');
  const r = await q(`SELECT u.*, e.name AS employee_name FROM users u LEFT JOIN employees e ON e.id=u.employee_id WHERE lower(u.username)=lower($1)`, [username.trim()]);
  if (!r.rows.length) { loginFailed(key); return err(res, 401, 'No account was found for that username.'); }
  const user = r.rows[0];
  if (!user.active) { loginFailed(key); return err(res, 403, 'This account is deactivated. Contact the administrator.'); }
  const permissions = await effectivePermissions(user);
  if (!permissions.length) {
    return err(res, 403, 'This account has no system access yet. It is for QR purposes only.');
  }
  if (!user.password_hash) {
    return err(res, 403, 'No password set for this account yet. Ask the administrator to set one (Settings → Accounts).');
  }
  if (!['superuser', 'admin', 'secretary'].includes(user.role) && user.employee_id) {
    const emp = await q(`SELECT active FROM employees WHERE id=$1`, [user.employee_id]);
    if (emp.rows.length && !emp.rows[0].active) {
      return err(res, 403, 'This employee record is inactive. Contact the administrator.');
    }
  }
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) { loginFailed(key); return err(res, 401, 'Wrong password.'); }
  loginFails.delete(key);
  res.json({ token: signToken(user), user: await publicUser(user) });
}));

// Fix #48 QR log in: the employee QR card is also a login credential
// for the account linked to that employee. Same hash check as the
// scan terminal, so regenerating the QR invalidates the old card for
// attendance AND log in. Invalid / revoked / unlinked / inactive all
// get ONE generic error (no clue which part failed); a valid User QR
// is recognized but has no dashboard access yet. Guard QR lands on
// the Scan Terminal (frontend enterApp), same as guard password log in.
router.post('/api/auth/qr-login', wrap(async (req, res) => {
  const key = `qrlogin:${req.ip}`;
  if (loginBlocked(key)) return err(res, 429, 'Too many failed QR log in attempts. Try again in 15 minutes.');
  const generic = () => {
    loginFailed(key);
    return err(res, 401, 'QR log in failed. Use your latest QR card, or log in with username and password.');
  };
  const payload = typeof (req.body || {}).payload === 'string' ? req.body.payload.trim() : '';
  const m = payload.match(/^SMCHLI:DTR:([^:]+):([a-f0-9]+)$/i);
  if (!m) return generic();
  const [, empNo, qrToken] = m;
  const r = await q(`SELECT e.id AS employee_id, e.employee_no, e.name AS employee_name,
      e.active AS employee_active, e.type AS employee_type,
      qc.token_hash, u.id, u.username, u.role, u.custom_role_id, u.permissions_override, u.active, u.token_version
    FROM employees e
    LEFT JOIN qr_credentials qc ON qc.employee_id=e.id
    LEFT JOIN users u ON u.employee_id=e.id
    WHERE lower(e.employee_no)=lower($1)`, [empNo]);
  if (!r.rows.length) return generic();
  const row = r.rows[0];
  const hash = crypto.createHash('sha256').update(qrToken.toLowerCase()).digest();
  const stored = row.token_hash ? Buffer.from(String(row.token_hash), 'hex') : null;
  if (!stored || stored.length !== hash.length || !crypto.timingSafeEqual(stored, hash)) {
    return generic(); // invalid or revoked (regenerated) QR
  }
  // Valid card from here. No linked account / inactive employee /
  // deactivated account: still generic, no account-state clue.
  if (!row.id || !row.active || !row.employee_active) return generic();
  const permissions = await effectivePermissions(row);
  if (!permissions.length) {
    return err(res, 403, 'Your QR is recognized, but this account has no dashboard access yet. It is for attendance QR purposes only.');
  }
  loginFails.delete(key);
  await audit(row.username, 'qr_login',
    `Logged in with QR card (${row.employee_no}, ${row.role})`);
  const user = { id: row.id, username: row.username, role: row.role,
    custom_role_id: row.custom_role_id, permissions_override: row.permissions_override,
    employee_id: row.employee_id, employee_name: row.employee_name,
    token_version: row.token_version };
  const pub = await publicUser(user);
  res.json({ token: signToken(user), user: pub, landing: pub.landing });
}));

router.get('/api/me', auth, (req, res) => res.json({ user: req.user }));

// Re-verify the logged-in admin's password (e.g. exiting the scan terminal).
router.post('/api/auth/verify-password', auth, adminOnly, wrap(async (req, res) => {
  const { password } = req.body || {};
  if (!password) return err(res, 400, 'Password is required.');
  const key = `verify:${req.ip}:${req.user.id}`;
  if (loginBlocked(key)) return err(res, 429, 'Too many failed attempts. Try again in 15 minutes.');
  const r = await q(`SELECT * FROM users WHERE id=$1`, [req.user.id]);
  if (!r.rows.length || !r.rows[0].active || !r.rows[0].password_hash) return err(res, 401, 'Session expired. Please log in again.');
  const ok = await bcrypt.compare(password, r.rows[0].password_hash);
  if (!ok) { loginFailed(key); return err(res, 401, 'Wrong password.'); }
  loginFails.delete(key);
  res.json({ ok: true });
}));

// View-as (fix #22): Superuser previews Admin/Guard/User. Preview
// token is read-only (auth blocks mutations); switch repeatedly or
// exit back to the full Superuser token. Guard preview can view the
// terminal but scans are mutations, so they are blocked.
router.post('/api/auth/view-as', auth, wrap(async (req, res) => {
  if (req.user.real_role !== 'superuser') return err(res, 403, 'Superuser access only.');
  const role = req.body && req.body.role;
  const preview = await previewInfo(role);
  if (!preview) {
    return err(res, 400, 'Preview role must be a built-in or custom role.');
  }
  const r = await q(`SELECT u.*, e.name AS employee_name FROM users u LEFT JOIN employees e ON e.id=u.employee_id WHERE u.id=$1`, [req.user.id]);
  if (!r.rows.length) return err(res, 404, 'Account not found.');
  await audit(req.user.username, 'view_as', `Previewing as ${preview.label}`);
  res.json({ token: signToken(r.rows[0], role), user: await publicUser(r.rows[0], preview) });
}));
router.post('/api/auth/view-as/exit', auth, wrap(async (req, res) => {
  if (req.user.real_role !== 'superuser') return err(res, 403, 'Superuser access only.');
  const r = await q(`SELECT u.*, e.name AS employee_name FROM users u LEFT JOIN employees e ON e.id=u.employee_id WHERE u.id=$1`, [req.user.id]);
  if (!r.rows.length) return err(res, 404, 'Account not found.');
  res.json({ token: signToken(r.rows[0]), user: await publicUser(r.rows[0]) });
}));

// Test-only clock (never enabled outside NODE_ENV=test)
if (process.env.NODE_ENV === 'test') {
  router.post('/api/test/clock', (req, res) => {
    T.setFakeNow(req.body && req.body.now ? new Date(req.body.now) : null);
    res.json({ ok: true, now: T.now().toISOString() });
  });
}

module.exports = {
  router, q, err, wrap, auth, adminOnly, superOnly, recordsOnly, attendanceRead, audit, requirePerm, hasPerm, effectivePermissions, roleLabelFor, PERMISSION_GROUPS, ALL_PERMISSIONS, BUILTIN_ROLES, cleanPermissions, parsePermissions, landingFor,
  getEmployee, logsFor, logsForMany, getClassBlocksMap, attachClassBlocks,
  validateClassBlocks, saveClassBlocks, parseClassScheduleCsv, WEEKDAY_NAMES,
  getSchedules, defaultSchedule, flexibleSchedule,
  normSchedule, withSchedule, EMP_SELECT, EMP_SELECT_LITE, terminalOnly, terminalAuth, signTerminalToken, publicUser,
  getHolidays, normDate, normInstant, normLog, normHoliday,
  ctx, getLeaveRecords, allEmployees, activeGuardSession, guardDutyInfo, insertLog, T, signToken,
};
