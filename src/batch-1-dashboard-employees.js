'use strict';
// ============================================================
// BATCH 1 — DASHBOARD + EMPLOYEES (backend)
// Owns: dashboard stats, departments, employees CRUD/import/
// photo, QR generate/print.
// Future changes to dashboard/employees/QR go HERE only —
// Batch 2 and Batch 3 stay untouched.
// ============================================================
const express = require('express');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { q, err, wrap, auth, adminOnly, recordsOnly, attendanceRead, audit, requirePerm, hasPerm,
  getEmployee, logsFor, logsForMany, attachClassBlocks, validateClassBlocks,
  saveClassBlocks, parseClassScheduleCsv,
  normInstant, normDate, ctx, allEmployees, activeGuardSession, guardDutyInfo, T,
  getSchedules, withSchedule } = require('./batch-0-core');
const { SLOT_LABEL, computeDay } = require('./compute');

const router = express.Router();

// ---------- departments ----------
// Fix #18: names are type/length-checked, rename duplicates are a clear
// 409 (was a DB unique-violation 500), missing rows are 404, and every
// change is audited like the rest of Settings.
const cleanName = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max || 80) : '');
router.get('/api/departments', auth, requirePerm('settings.departments','attendance.view','employees.view','dashboard.view'), wrap(async (req, res) => {
  // Counted in JS: pg-mem cannot resolve the correlated alias (fix #18 —
  // this query 500'd on the in-memory fallback; Neon was unaffected).
  const r = await q(`SELECT * FROM departments ORDER BY name`);
  const counts = {};
  for (const e of (await q(`SELECT department_id, COUNT(*) AS c,
      SUM(CASE WHEN active THEN 1 ELSE 0 END) AS a
    FROM employees WHERE department_id IS NOT NULL GROUP BY department_id`)).rows) {
    counts[e.department_id] = { c: Number(e.c), a: Number(e.a || 0) };
  }
  res.json(r.rows.map(d => { const k = counts[d.id] || { c: 0, a: 0 };
    return { ...d, employee_count: k.c, active_employee_count: k.a }; }));
}));
router.post('/api/departments', auth, requirePerm('settings.departments'), wrap(async (req, res) => {
  const name = cleanName(req.body && req.body.name);
  if (!name) return err(res, 400, 'Department name is required.');
  const dup = await q(`SELECT id FROM departments WHERE lower(name)=lower($1)`, [name]);
  if (dup.rows.length) return err(res, 409, 'Department already exists.');
  const r = await q(`INSERT INTO departments (name) VALUES ($1) RETURNING *`, [name]);
  await audit(req.user.username, 'department_create', name);
  res.json(r.rows[0]);
}));
router.put('/api/departments/:id', auth, requirePerm('settings.departments'), wrap(async (req, res) => {
  const name = cleanName(req.body && req.body.name);
  if (!name) return err(res, 400, 'Department name is required.');
  const cur = await q(`SELECT * FROM departments WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Department not found.');
  const dup = await q(`SELECT id FROM departments WHERE lower(name)=lower($1) AND id<>$2`, [name, req.params.id]);
  if (dup.rows.length) return err(res, 409, 'Another department already has that name.');
  const r = await q(`UPDATE departments SET name=$1 WHERE id=$2 RETURNING *`, [name, req.params.id]);
  await audit(req.user.username, 'department_rename', `${cur.rows[0].name} -> ${name}`);
  res.json(r.rows[0]);
}));
router.delete('/api/departments/:id', auth, requirePerm('settings.departments'), wrap(async (req, res) => {
  const cur = await q(`SELECT * FROM departments WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Department not found.');
  const used = await q(`SELECT COUNT(*) AS c FROM employees WHERE department_id=$1`, [req.params.id]);
  if (Number(used.rows[0].c) > 0) return err(res, 409, 'Department still has employees. Move them first.');
  await q(`DELETE FROM departments WHERE id=$1`, [req.params.id]);
  await audit(req.user.username, 'department_delete', cur.rows[0].name);
  res.json({ ok: true });
}));

// ---------- positions ----------
// Dropdown source for the Add/Edit Employee modal. Employee records keep
// storing the position name as text; this table is the managed list.
// Fix #18: Settings can rename (employee records follow). Fix #45:
// Superuser can delete any position; assigned employees' position
// text is cleared to blank instead of blocking the delete.
async function ensurePosition(name) {
  const clean = cleanName(name);
  if (!clean) return null;
  const found = await q(`SELECT * FROM positions WHERE lower(name)=lower($1)`, [clean]);
  if (found.rows.length) return { ...found.rows[0], created: false };
  const r = await q(`INSERT INTO positions (name) VALUES ($1) RETURNING *`, [clean]);
  return { ...r.rows[0], created: true };
}
router.get('/api/positions', auth, requirePerm('settings.positions','employees.view','employees.create','employees.edit'), wrap(async (req, res) => {
  // Counted in JS: pg-mem cannot resolve the correlated alias here.
  const r = await q(`SELECT * FROM positions ORDER BY lower(name)`);
  const counts = {};
  for (const e of (await q(`SELECT lower(position) AS k, COUNT(*) AS c,
      SUM(CASE WHEN active THEN 1 ELSE 0 END) AS a
    FROM employees WHERE position IS NOT NULL GROUP BY lower(position)`)).rows) {
    const k = String(e.k).trim(); const prev = counts[k] || { c: 0, a: 0 };
    counts[k] = { c: prev.c + Number(e.c), a: prev.a + Number(e.a || 0) };
  }
  res.json(r.rows.map(x => { const k = counts[x.name.toLowerCase()] || { c: 0, a: 0 };
    return { ...x, employee_count: k.c, active_employee_count: k.a }; }));
}));
router.post('/api/positions', auth, requirePerm('settings.positions','employees.create','employees.edit'), wrap(async (req, res) => {
  const name = cleanName(req.body && req.body.name);
  if (!name) return err(res, 400, 'Position name is required.');
  const pos = await ensurePosition(name);
  if (pos.created) await audit(req.user.username, 'position_create', pos.name);
  res.json(pos);
}));
router.put('/api/positions/:id', auth, requirePerm('settings.positions'), wrap(async (req, res) => {
  const name = cleanName(req.body && req.body.name);
  if (!name) return err(res, 400, 'Position name is required.');
  const cur = await q(`SELECT * FROM positions WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Position not found.');
  const dup = await q(`SELECT id FROM positions WHERE lower(name)=lower($1) AND id<>$2`, [name, req.params.id]);
  if (dup.rows.length) return err(res, 409, 'Another position already has that name.');
  const r = await q(`UPDATE positions SET name=$1 WHERE id=$2 RETURNING *`, [name, req.params.id]);
  await q(`UPDATE employees SET position=$1 WHERE lower(COALESCE(position,''))=lower($2)`, [name, cur.rows[0].name]);
  await audit(req.user.username, 'position_rename', `${cur.rows[0].name} -> ${name}`);
  res.json(r.rows[0]);
}));
router.delete('/api/positions/:id', auth, requirePerm('settings.positions'), wrap(async (req, res) => {
  const cur = await q(`SELECT * FROM positions WHERE id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Position not found.');
  const used = await q(`SELECT COUNT(*) AS c FROM employees WHERE lower(COALESCE(position,''))=lower($1)`, [cur.rows[0].name]);
  const cleared = Number(used.rows[0].c);
  if (cleared > 0) {
    await q(`UPDATE employees SET position=NULL WHERE lower(COALESCE(position,''))=lower($1)`, [cur.rows[0].name]);
  }
  await q(`DELETE FROM positions WHERE id=$1`, [req.params.id]);
  await audit(req.user.username, 'position_delete',
    `${cur.rows[0].name}${cleared ? ` (position cleared for ${cleared} employee(s))` : ''}`);
  res.json({ ok: true, cleared_employees: cleared });
}));

// ---------- employees ----------
const TYPES = ['regular', 'parttime', 'guard'];
const PHOTO_MAX = 2 * 1024 * 1024; // max data-URL string length (~2MB)
const PHOTO_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
function photoInvalid(photo) {
  return photo != null && photo !== '' &&
    (typeof photo !== 'string' || photo.length > PHOTO_MAX || !PHOTO_RE.test(photo));
}
// Employee number goes inside the QR payload (SMCHLI:DTR:<no>:<token>),
// so it must never contain ':' or whitespace (fix #40).
// Fix #45: account metadata is Superuser-only. Admin (and a Superuser
// previewing as Admin) never receives account fields in employee
// payloads — the Employees Account column is hidden for them too.
function publicEmployee(req, emp) {
  if (!emp || (req.user && hasPerm(req, 'accounts.manage'))) return emp;
  const { account_id, account_username, account_role, account_role_label, account_active, ...pub } = emp;
  return pub;
}
const EMP_NO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
function employeeFieldsInvalid(e) {
  if (!EMP_NO_RE.test(e.employee_no)) {
    return 'Employee number must be 1-32 characters: letters, numbers, dot, dash, or underscore (no spaces or colon).';
  }
  if (!e.name || e.name.length > 120) return 'Employee name is required (max 120 characters).';
  return null;
}
function cleanEmployee(body) {
  const type = TYPES.includes(body.type) ? body.type : 'regular';
  return {
    employee_no: (typeof body.employee_no === 'string' ? body.employee_no : '').trim(),
    name: (typeof body.name === 'string' ? body.name : '').trim(),
    department_id: body.department_id ? Number(body.department_id) : null,
    type,
    schedule_id: body.schedule_id != null && body.schedule_id !== '' ? Number(body.schedule_id) : null,
    schedule: typeof body.schedule === 'string' ? body.schedule.trim() : '',
    position: (typeof body.position === 'string' ? body.position : '').trim() || null,
    photo: body.photo ? body.photo : null,
  };
}
// Fix #19/#21: resolve the employee's schedule. Accepts schedule_id
// (new UI), a schedule name (fixed or flexible), or the legacy
// hs/college/flexible values (old CSVs and API clients). Returns
// {schedule} or {error}. Legacy column stays synced: 'flexible' for a
// flexible schedule or part-time/guard, 'hs' for High School, else
// 'college'.
async function resolveSchedule(e, schedules) {
  const list = schedules || await getSchedules();
  const def = list.find(x => x.is_default && x.mode === 'fixed')
    || list.find(x => x.mode === 'fixed') || list[0];
  const flex = list.find(x => x.mode === 'flexible') || def;
  let sched = null;
  if (e.schedule_id != null) {
    if (!Number.isInteger(e.schedule_id)) return { error: 'Invalid schedule.' };
    sched = list.find(x => x.id === e.schedule_id) || null;
    if (!sched) return { error: 'Schedule not found. Pick a schedule from the list, or add one in Settings → Working Hours / Schedules.' };
  } else if (e.schedule) {
    const key = e.schedule.toLowerCase();
    if (key === 'flexible') sched = flex;
    else if (key === 'hs') sched = list.find(x => x.name.toLowerCase() === 'high school') || null;
    else if (key === 'college') sched = list.find(x => x.name.toLowerCase() === 'college') || def;
    else sched = list.find(x => x.name.toLowerCase() === key) || null;
    if (!sched) return { error: `Unknown schedule "${e.schedule}". Add it in Settings → Working Hours / Schedules first.` };
  } else {
    // No explicit schedule: part-time/guard default to flexible,
    // regular to the default fixed schedule.
    sched = e.type !== 'regular' ? flex : def;
  }
  // Fix #22: flexible = PART-TIME automatically (a guard may also sit
  // on flexible = no shift declared). Fix #28: a Guard Shift schedule
  // belongs to Guard-type employees only; part-time never takes a
  // fixed/guard schedule, regular never takes flexible/guard.
  if (sched && sched.mode === 'flexible' && e.type === 'regular') e.type = 'parttime';
  if (sched && sched.mode === 'guard' && e.type !== 'guard') {
    return { error: `"${sched.name}" is a Guard Shift schedule — only Guard-type employees can be assigned to it.` };
  }
  if (sched && sched.mode === 'fixed' && e.type !== 'regular') {
    return { error: e.type === 'parttime'
      ? 'Part-time employees use a Flexible schedule and declare their weekly class schedule. Pick a flexible schedule.'
      : 'Guard employees use a Guard Shift schedule or Flexible (no shift declared). Pick one of those.' };
  }
  e.schedule_id = sched ? sched.id : null;
  e.schedule = sched && sched.mode !== 'fixed' ? 'flexible'
    : e.type !== 'regular' ? 'flexible'
    : (sched && sched.name.toLowerCase() === 'high school' ? 'hs' : 'college');
  e.schedule_name = sched ? sched.name : null;
  e.schedule_mode = sched ? sched.mode : null;
  e.schedule_shift = sched && sched.mode === 'guard'
    ? { start: sched.shiftStart, end: sched.shiftEnd } : null;
  return { schedule: sched };
}
router.get('/api/employees', auth, requirePerm('employees.view'), wrap(async (req, res) => {
  // LEFT JOIN instead of EXISTS: pg-mem (in-memory fallback) cannot resolve
  // the correlated EXISTS against e.* and errors with column "e.id" missing.
  const lite = req.query.lite === '1';
  const cols = lite
    ? `e.id, e.employee_no, e.name, e.department_id, e.type, e.schedule,
       e.schedule_id, e.position, e.active, e.created_at`
    : 'e.*';
  const r = await q(`SELECT ${cols}, d.name AS department, (qc.id IS NOT NULL) AS has_qr,
    (qc.id IS NOT NULL AND qc.payload_enc IS NOT NULL) AS qr_viewable,
    s.name AS sched_name, s.mode AS sched_mode, s.am_in AS sched_am_in,
    s.am_out AS sched_am_out, s.pm_in AS sched_pm_in, s.pm_out AS sched_pm_out,
    s.shift_start AS sched_shift_start, s.shift_end AS sched_shift_end,
    s.grace_minutes AS sched_grace_minutes,
    u.id AS account_id, u.username AS account_username, u.role AS account_role,
    COALESCE(r.name, u.role) AS account_role_label, u.active AS account_active
    FROM employees e LEFT JOIN departments d ON d.id=e.department_id
    LEFT JOIN qr_credentials qc ON qc.employee_id=e.id
    LEFT JOIN schedules s ON s.id=e.schedule_id
    LEFT JOIN users u ON u.employee_id=e.id LEFT JOIN roles r ON r.id=u.custom_role_id ORDER BY e.name`);
  let rows = (await attachClassBlocks(r.rows.map(withSchedule))).map(e => publicEmployee(req, e));
  // ?lite=1 selects without the photo column at SQL level (fix #40) —
  // pickers/bulk lists never show photos.
  const { search, department_id, type, status } = req.query;
  if (search) { const s = search.toLowerCase(); rows = rows.filter(e => e.name.toLowerCase().includes(s) || e.employee_no.toLowerCase().includes(s)); }
  if (department_id) rows = rows.filter(e => String(e.department_id) === String(department_id));
  if (type) rows = rows.filter(e => e.type === type);
  if (status === 'active') rows = rows.filter(e => e.active);
  else if (status === 'inactive') rows = rows.filter(e => !e.active);
  // any other status value is ignored
  const sortKeys = {
    name: e => (e.name || '').toLowerCase(),
    department: e => (e.department || '').toLowerCase(),
    type: e => e.type || '',
    status: e => (e.active ? 'active' : 'inactive'),
  };
  if (Object.hasOwn(sortKeys, req.query.sort || '')) {
    const key = sortKeys[req.query.sort];
    const dir = req.query.dir === 'desc' ? -1 : 1;
    rows.sort((a, b) => dir * String(key(a)).localeCompare(String(key(b)))
      || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  }
  if (req.query.page !== undefined) {
    const perPage = Math.min(100, Math.max(1, Number(req.query.per_page) || 25));
    const total = rows.length;
    const page = Math.min(Math.max(1, Number(req.query.page) || 1), Math.max(1, Math.ceil(total / perPage)));
    return res.json({ rows: rows.slice((page - 1) * perPage, page * perPage), total, page, per_page: perPage });
  }
  res.json(rows);
}));
router.post('/api/employees', auth, requirePerm('employees.create'), wrap(async (req, res) => {
  const e = cleanEmployee(req.body || {});
  if (!e.employee_no || !e.name) return err(res, 400, 'Employee number and name are required.');
  const fieldsErr = employeeFieldsInvalid(e);
  if (fieldsErr) return err(res, 400, fieldsErr);
  if (photoInvalid(e.photo)) return err(res, 400, 'Photo must be a PNG, JPEG, or WebP image up to about 2MB.');
  const dup = await q(`SELECT id FROM employees WHERE lower(employee_no)=lower($1)`, [e.employee_no]);
  if (dup.rows.length) return err(res, 409, 'Employee number already exists.');
  const resolved = await resolveSchedule(e);
  if (resolved.error) return err(res, 400, resolved.error);
  const classBlocks = e.type === 'parttime'
    ? validateClassBlocks(req.body && req.body.class_blocks) : { blocks: [] };
  if (classBlocks.error) return err(res, 400, classBlocks.error);
  if (e.position) e.position = (await ensurePosition(e.position)).name;
  const r = await q(`INSERT INTO employees (employee_no,name,department_id,type,schedule,schedule_id,position,photo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [e.employee_no, e.name, e.department_id, e.type, e.schedule, e.schedule_id, e.position, e.photo]);
  // Fix #23: NO auto account — accounts are created manually in
  // Settings -> Accounts (Create Account + link) only.
  await saveClassBlocks(r.rows[0].id, classBlocks.blocks);
  await audit(req.user.username, 'employee_create', `${e.employee_no} ${e.name}`);
  res.json(publicEmployee(req, await getEmployee(r.rows[0].id)));
}));
router.put('/api/employees/:id', auth, requirePerm('employees.edit'), wrap(async (req, res) => {
  const cur = await getEmployee(req.params.id);
  if (!cur) return err(res, 404, 'Employee not found.');
  // Legacy clients send schedule='hs'/'college' without schedule_id:
  // don't let the stored schedule_id shadow that explicit choice.
  const merged = { ...cur, ...req.body };
  if (req.body && req.body.schedule && req.body.schedule_id == null) merged.schedule_id = null;
  // Changing type to Regular from part-time/guard: the flexible
  // schedule no longer applies — fall back to the default fixed
  // schedule unless a fixed one was explicitly picked (fix #22).
  if (req.body && req.body.type === 'regular' && cur.type !== 'regular' &&
      (req.body.schedule_id == null || String(req.body.schedule_id) === String(cur.schedule_id))) {
    merged.schedule_id = null; merged.schedule = '';
  }
  // Changing type away from Regular while keeping the same fixed
  // schedule: fall back to flexible (guard may then pick a Guard
  // Shift explicitly) instead of erroring on the stale schedule.
  if (req.body && req.body.type && req.body.type !== 'regular' && cur.type === 'regular' &&
      (req.body.schedule_id == null || String(req.body.schedule_id) === String(cur.schedule_id))) {
    merged.schedule_id = null; merged.schedule = '';
  }
  const e = cleanEmployee(merged);
  if (!e.employee_no || !e.name) return err(res, 400, 'Employee number and name are required.');
  const fieldsErr = employeeFieldsInvalid(e);
  if (fieldsErr) return err(res, 400, fieldsErr);
  if (photoInvalid(e.photo)) return err(res, 400, 'Photo must be a PNG, JPEG, or WebP image up to about 2MB.');
  const dup = await q(`SELECT id FROM employees WHERE lower(employee_no)=lower($1) AND id<>$2`, [e.employee_no, req.params.id]);
  if (dup.rows.length) return err(res, 409, 'Employee number already exists.');
  const resolved = await resolveSchedule(e);
  if (resolved.error) return err(res, 400, resolved.error);
  // Class blocks: explicit body wins; absent body keeps the existing
  // declaration while still part-time; leaving part-time clears it.
  let classBlocks = null;
  if (e.type === 'parttime') {
    if (req.body && req.body.class_blocks !== undefined) {
      classBlocks = validateClassBlocks(req.body.class_blocks);
      if (classBlocks.error) return err(res, 400, classBlocks.error);
    }
  } else classBlocks = { blocks: [] };
  if (e.position) e.position = (await ensurePosition(e.position)).name;
  await q(`UPDATE employees SET employee_no=$1,name=$2,department_id=$3,type=$4,schedule=$5,schedule_id=$6,position=$7,photo=$8 WHERE id=$9`,
    [e.employee_no, e.name, e.department_id, e.type, e.schedule, e.schedule_id, e.position, e.photo, req.params.id]);
  if (classBlocks) await saveClassBlocks(req.params.id, classBlocks.blocks);
  // If a manually created account is linked, its role follows type
  // (guard <-> user; a linked Admin/Superuser is never demoted).
  // No account is ever created here (fix #23).
  await q(`UPDATE users SET role=$1, token_version=token_version+1
    WHERE employee_id=$2 AND role IN ('guard','user') AND role<>$1`,
    [e.type === 'guard' ? 'guard' : 'user', req.params.id]);
  await audit(req.user.username, 'employee_update', `${e.employee_no} ${e.name}`);
  // QR payload embeds the employee number: a number change kills the
  // printed card, so reissue immediately (View QR then shows the new
  // card; the old card stops working either way).
  if (cur.employee_no !== e.employee_no) {
    const hasQr = await q(`SELECT id FROM qr_credentials WHERE employee_id=$1`, [req.params.id]);
    if (hasQr.rows.length) {
      await issueQr({ ...cur, employee_no: e.employee_no });
      await audit(req.user.username, 'qr_reissue_number_change', `${cur.employee_no} -> ${e.employee_no}`);
    }
  }
  res.json(publicEmployee(req, await getEmployee(req.params.id)));
}));
router.post('/api/employees/:id/active', auth, requirePerm('employees.edit'), wrap(async (req, res) => {
  if (!req.body || typeof req.body.active !== 'boolean') {
    return err(res, 400, 'active must be true or false.');
  }
  const active = req.body.active;
  const r = await q(`UPDATE employees SET active=$1 WHERE id=$2 RETURNING *`, [active, req.params.id]);
  if (!r.rows.length) return err(res, 404, 'Employee not found.');
  await audit(req.user.username, active ? 'employee_reactivate' : 'employee_deactivate', r.rows[0].employee_no);
  res.json(publicEmployee(req, await getEmployee(req.params.id)));
}));

// Recent attendance history for one employee (fix #8, ⋮ menu). Newest
// first, capped at 50. Guard who recorded each log joined when present;
// no QR payloads/tokens are ever returned here.
router.get('/api/employees/:id/attendance', auth, requirePerm('employees.view'), wrap(async (req, res) => {
  const emp = await getEmployee(req.params.id);
  if (!emp) return err(res, 404, 'Employee not found.');
  const r = await q(`SELECT al.id, al.log_date, al.slot, al.kind, al.scanned_at, al.source,
      g.name AS guard_name
    FROM attendance_logs al LEFT JOIN employees g ON g.id=al.guard_employee_id
    WHERE al.employee_id=$1 ORDER BY al.scanned_at DESC, al.id DESC LIMIT 50`, [emp.id]);
  res.json({
    employee: { id: emp.id, employee_no: emp.employee_no, name: emp.name },
    logs: r.rows.map(x => ({
      id: x.id,
      log_date: normDate(x.log_date),
      time: T.fmtTimePH(normInstant(x.scanned_at)),
      scanned_at: normInstant(x.scanned_at).toISOString(),
      slot: x.slot || null,
      kind: x.kind,
      action: x.slot ? (SLOT_LABEL[x.slot] || x.slot) : (x.kind === 'in' ? 'Time In' : 'Time Out'),
      guard_name: x.guard_name || null,
      source: x.source,
    })),
  });
}));

// Permanent delete (fix #45): easy delete for Superuser/Admin
// (recordsOnly, unchanged) — active or inactive, no deactivate-first
// and no history block. Everything tied to the employee is removed:
// own attendance logs, guard sessions, leave records/balances, class
// blocks and QR. Logs this guard recorded for OTHER employees stay,
// with the guard reference cleared. A linked Guard/User account is
// deleted with the employee; a linked Admin/BOT Secretary/Superuser
// account is only unlinked and kept. Two lockout guards remain: you
// cannot delete your own linked employee, and you cannot delete the
// employee linked to the last active Superuser account.
async function employeeDeleteInfo(req, emp) {
  const countOf = async (sql, params) => Number((await q(sql, params)).rows[0].c);
  const linked = (await q(`SELECT id, username, role, active FROM users WHERE employee_id=$1`, [emp.id])).rows[0] || null;
  const counts = {
    attendance_logs: await countOf(`SELECT COUNT(*) AS c FROM attendance_logs WHERE employee_id=$1`, [emp.id]),
    recorded_logs: await countOf(
      `SELECT COUNT(*) AS c FROM attendance_logs WHERE guard_employee_id=$1 AND employee_id<>$1`, [emp.id]),
    guard_sessions: await countOf(`SELECT COUNT(*) AS c FROM guard_sessions WHERE guard_employee_id=$1`, [emp.id]),
    leave_records: await countOf(`SELECT COUNT(*) AS c FROM leave_records WHERE employee_id=$1`, [emp.id]),
    leave_balances: await countOf(
      `SELECT (SELECT COUNT(*) FROM leave_type_balances WHERE employee_id=$1)
            + (SELECT COUNT(*) FROM leave_balances WHERE employee_id=$1) AS c`, [emp.id]),
    class_blocks: await countOf(`SELECT COUNT(*) AS c FROM employee_class_blocks WHERE employee_id=$1`, [emp.id]),
    qr: await countOf(`SELECT COUNT(*) AS c FROM qr_credentials WHERE employee_id=$1`, [emp.id]),
  };
  let blocker = null;
  if (req.user.employee_id && Number(req.user.employee_id) === Number(emp.id)) {
    blocker = 'You cannot delete your own linked employee record.';
  } else if (linked && linked.role === 'superuser' && linked.active) {
    const supers = await countOf(
      `SELECT COUNT(*) AS c FROM users WHERE role='superuser' AND active=TRUE`, []);
    if (supers <= 1) blocker = 'This employee is linked to the last active Superuser account and cannot be deleted.';
  }
  const accountAction = !linked ? 'none'
    : ['guard', 'user'].includes(linked.role) ? 'delete' : 'unlink';
  return { linked, counts, blocker, accountAction };
}
router.get('/api/employees/:id/delete-preview', auth, requirePerm('employees.delete'), wrap(async (req, res) => {
  const emp = await getEmployee(req.params.id);
  if (!emp) return err(res, 404, 'Employee not found.');
  const info = await employeeDeleteInfo(req, emp);
  res.json({
    employee: { id: emp.id, employee_no: emp.employee_no, name: emp.name, active: emp.active },
    counts: info.counts,
    account_action: info.accountAction,
    // Account identity stays Superuser-only (fix #45), even here.
    ...(hasPerm(req, 'accounts.manage') && info.linked
      ? { account_username: info.linked.username, account_role: info.linked.role } : {}),
    can_delete: !info.blocker,
    blocker: info.blocker,
  });
}));
router.delete('/api/employees/:id', auth, requirePerm('employees.delete'), wrap(async (req, res) => {
  const emp = await getEmployee(req.params.id);
  if (!emp) return err(res, 404, 'Employee not found.');
  const info = await employeeDeleteInfo(req, emp);
  if (info.blocker) return err(res, 409, info.blocker);
  const c = info.counts;
  // Other employees' logs survive; only the guard reference goes.
  await q(`UPDATE attendance_logs SET guard_employee_id=NULL
    WHERE guard_employee_id=$1 AND employee_id<>$1`, [emp.id]);
  await q(`DELETE FROM attendance_logs WHERE employee_id=$1`, [emp.id]);
  await q(`DELETE FROM guard_sessions WHERE guard_employee_id=$1`, [emp.id]);
  await q(`DELETE FROM leave_records WHERE employee_id=$1`, [emp.id]);
  await q(`DELETE FROM leave_type_balances WHERE employee_id=$1`, [emp.id]);
  await q(`DELETE FROM leave_balances WHERE employee_id=$1`, [emp.id]);
  await q(`DELETE FROM employee_class_blocks WHERE employee_id=$1`, [emp.id]);
  if (info.accountAction === 'unlink') {
    await q(`UPDATE users SET employee_id=NULL, token_version=token_version+1 WHERE employee_id=$1`, [emp.id]);
  } else if (info.accountAction === 'delete') {
    await q(`DELETE FROM users WHERE employee_id=$1`, [emp.id]);
  }
  await q(`DELETE FROM qr_credentials WHERE employee_id=$1`, [emp.id]);
  await q(`DELETE FROM employees WHERE id=$1`, [emp.id]);
  await audit(req.user.username, 'employee_delete',
    `${emp.employee_no} ${emp.name} (logs ${c.attendance_logs}, guard sessions ${c.guard_sessions}, ` +
    `leave records ${c.leave_records}, class blocks ${c.class_blocks}, QR ${c.qr}, ` +
    `account ${info.accountAction}${info.linked ? ' ' + info.linked.username : ''})`);
  res.json({ ok: true, counts: c, account_action: info.accountAction });
}));

// CSV import: header employee_no,name,department,type,schedule,position,class_schedule
// (position/class_schedule columns optional — older files still import).
// Schedule cell (fix #19): a schedule name from Settings (case-insensitive),
// the legacy hs/college aliases, or blank for the default schedule.
// Unknown names skip the row — times are never invented. class_schedule
// (fix #22, part-time only): "Mon 09:00-12:00,14:00-15:00; Wed 09:00-12:00"
// (quote the cell in the CSV); bad format skips the row with the reason.
function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return [];
  const split = line => {
    const out = []; let cur = ''; let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') { if (inQ && line[i + 1] === '"') { cur += '"'; i++; } else inQ = !inQ; }
      else if (c === ',' && !inQ) { out.push(cur.trim()); cur = ''; }
      else cur += c;
    }
    out.push(cur.trim()); return out;
  };
  const head = split(lines[0]).map(h => h.toLowerCase().replace(/\s+/g, '_'));
  return lines.slice(1).map(line => {
    const vals = split(line); const row = {};
    head.forEach((h, i) => row[h] = vals[i] || '');
    return row;
  });
}
router.post('/api/employees/import', auth, requirePerm('employees.import'), wrap(async (req, res) => {
  const rows = parseCsv(String(req.body.csv || '').replace(/^\uFEFF/, ''));
  if (rows.length > 1000) return err(res, 400, 'CSV import is capped at 1000 rows per file. Split it into smaller files.');
  if (!rows.length) return err(res, 400, 'CSV is empty. Expected header: employee_no,name,department,type,schedule,position,class_schedule');
  let created = 0; const skipped = [];
  const schedules = await getSchedules();
  for (const row of rows) {
    if (!row.employee_no || !row.name) {
      skipped.push({ employee_no: row.employee_no || '(no number)', reason: 'Missing employee number or name' });
      continue;
    }
    const dup = await q(`SELECT id FROM employees WHERE lower(employee_no)=lower($1)`, [row.employee_no]);
    if (dup.rows.length) { skipped.push({ employee_no: row.employee_no, reason: 'Duplicate employee number' }); continue; }
    let deptId = null;
    if (row.department) {
      const d = await q(`SELECT id FROM departments WHERE lower(name)=lower($1)`, [row.department]);
      deptId = d.rows.length ? d.rows[0].id
        : (await q(`INSERT INTO departments (name) VALUES ($1) RETURNING id`, [row.department])).rows[0].id;
    }
    const rawType = (row.type || 'regular').toLowerCase().replace('-', '');
    if (!TYPES.includes(rawType)) { skipped.push({ employee_no: row.employee_no, reason: `Unknown type "${row.type}" (regular, parttime, or guard)` }); continue; }
    const e = cleanEmployee({ employee_no: String(row.employee_no).trim(), name: String(row.name).trim(), department_id: deptId,
      type: rawType, schedule: (row.schedule || '').trim(),
      position: row.position || '' });
    const fieldsErr = employeeFieldsInvalid(e);
    if (fieldsErr) { skipped.push({ employee_no: row.employee_no, reason: fieldsErr }); continue; }
    const resolved = await resolveSchedule(e, schedules);
    if (resolved.error) { skipped.push({ employee_no: row.employee_no, reason: resolved.error }); continue; }
    let classBlocks = { blocks: [] };
    if ((row.class_schedule || '').trim()) {
      if (e.type !== 'parttime') {
        skipped.push({ employee_no: row.employee_no,
          reason: 'class_schedule is for part-time employees only' }); continue;
      }
      classBlocks = parseClassScheduleCsv(row.class_schedule);
      if (classBlocks.error) { skipped.push({ employee_no: row.employee_no, reason: classBlocks.error }); continue; }
    }
    if (e.position) e.position = (await ensurePosition(e.position)).name;
    const ins = await q(`INSERT INTO employees (employee_no,name,department_id,type,schedule,schedule_id,position) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [e.employee_no, e.name, e.department_id, e.type, e.schedule, e.schedule_id, e.position]);
    await saveClassBlocks(ins.rows[0].id, classBlocks.blocks);
    // No auto account on import (fix #23) — create/link manually in Settings.
    created++;
  }
  await audit(req.user.username, 'employee_import', `${created} created, ${skipped.length} skipped`);
  res.json({ created, skipped });
}));


// ---------- part-time class schedule declaration (fix #23) ----------
// Declared by Admin + Superuser ONLY (Admin gets this despite no
// employee edit). Dedicated modal in Employees ⋮ menu / profile.
router.put('/api/employees/:id/class-schedule', auth, requirePerm('employees.schedule','employees.edit'), wrap(async (req, res) => {
  const emp = await getEmployee(req.params.id);
  if (!emp) return err(res, 404, 'Employee not found.');
  if (emp.type !== 'parttime') return err(res, 400, 'Class schedule declaration is for part-time employees only.');
  const out = validateClassBlocks(req.body && req.body.class_blocks);
  if (out.error) return err(res, 400, out.error);
  await saveClassBlocks(emp.id, out.blocks);
  await audit(req.user.username, 'class_schedule_declare',
    `${emp.employee_no} ${emp.name}: ${out.blocks.length} block(s)`);
  res.json(publicEmployee(req, await getEmployee(emp.id)));
}));
// Part-time schedule CSV upload (fix #23): simple rows
// employee_no,day,start,end — replaces the declared schedule for each
// employee in the file. An employee with any invalid row is skipped
// whole (old schedule kept); report lists applied + skipped reasons.
router.post('/api/employees/class-schedules/import', auth, requirePerm('employees.schedule','employees.edit'), wrap(async (req, res) => {
  const rows = parseCsv((req.body && req.body.csv) || '');
  if (!rows.length) return err(res, 400, 'CSV is empty. Expected header: employee_no,day,start,end');
  const dayOf = tok => {
    const t = String(tok || '').trim().toLowerCase().replace(/\.$/, '');
    return ['sunday','monday','tuesday','wednesday','thursday','friday','saturday']
      .findIndex(d => d === t || d.slice(0, 3) === t);
  };
  const byEmp = new Map();
  for (const row of rows) {
    const no = (row.employee_no || '').trim();
    if (!byEmp.has(no)) byEmp.set(no, []);
    byEmp.get(no).push(row);
  }
  const applied = [], skipped = [];
  for (const [no, empRows] of byEmp) {
    if (!no) { skipped.push({ employee_no: '(no number)', reason: 'Missing employee number' }); continue; }
    const found = await q(`SELECT id, name, type FROM employees WHERE lower(employee_no)=lower($1)`, [no]);
    if (!found.rows.length) { skipped.push({ employee_no: no, reason: 'Employee not found' }); continue; }
    const emp = found.rows[0];
    if (emp.type !== 'parttime') {
      skipped.push({ employee_no: no, reason: 'Not a part-time employee — class schedule not applied' }); continue;
    }
    const blocks = []; let bad = null;
    for (const row of empRows) {
      const weekday = dayOf(row.day);
      if (weekday < 0) { bad = `Invalid day "${row.day || ''}" — use Sun, Mon, Tue, Wed, Thu, Fri, or Sat`; break; }
      blocks.push({ weekday, start_time: (row.start || '').trim(), end_time: (row.end || '').trim() });
    }
    if (bad) { skipped.push({ employee_no: no, reason: bad }); continue; }
    const out = validateClassBlocks(blocks);
    if (out.error) { skipped.push({ employee_no: no, reason: out.error }); continue; }
    await saveClassBlocks(emp.id, out.blocks);
    applied.push({ employee_no: no, name: emp.name, blocks: out.blocks.length });
  }
  await audit(req.user.username, 'class_schedule_csv',
    `${applied.length} applied, ${skipped.length} skipped`);
  res.json({ applied, skipped });
}));

// ---------- QR credentials ----------
// Scan validation uses only the SHA-256 hash of the token. So the current
// card can also be VIEWED/reprinted without regenerating (fix #5), the
// payload is additionally stored AES-256-GCM-encrypted at rest
// (payload_enc) — never plaintext. Key: scrypt-derived from
// QR_ENCRYPTION_KEY if set, else JWT_SECRET, with a fixed label for domain
// separation. Changing that secret makes stored QRs unviewable (scans keep
// working via the hash; regenerate once to restore View QR).
let qrKeyCache = { secret: null, key: null };
function qrKey() {
  // Never a known/public fallback secret (fix #40): without env secrets
  // use a per-process random key — scans keep working via hash, View QR
  // just needs a regenerate after restart.
  const secret = process.env.QR_ENCRYPTION_KEY || process.env.JWT_SECRET
    || (qrKeyCache.random ||= crypto.randomBytes(32).toString('hex'));
  if (qrKeyCache.secret !== secret) {
    qrKeyCache = { ...qrKeyCache, secret, key: crypto.scryptSync(secret, 'smc-dtr-qr-payload-v1', 32) };
  }
  return qrKeyCache.key;
}
function encryptPayload(payload) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', qrKey(), iv);
  const ct = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), ct.toString('base64')].join('.');
}
function decryptPayload(enc) {
  const [v, iv, tag, ct] = String(enc).split('.');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('bad format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', qrKey(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString('utf8');
}
async function issueQr(emp, onlyMissing = false) {
  const token = crypto.randomBytes(24).toString('hex');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const payload = `SMCHLI:DTR:${emp.employee_no}:${token}`;
  // Bulk Create (fix #46) is insert-only: "never regenerate an
  // existing QR", even for legacy cards whose payload cannot be
  // viewed. Pre-check + plain INSERT (pg-mem honors neither
  // ON CONFLICT DO NOTHING nor INSERT..SELECT..WHERE NOT EXISTS);
  // the UNIQUE(employee_id) backstop turns an overlapping bulk run
  // into a caught duplicate, never an overwrite. Null = exists.
  if (onlyMissing) {
    const existing = await q(
      `SELECT id FROM qr_credentials WHERE employee_id=$1`, [emp.id]);
    if (existing.rows.length) return null;
  }
  try {
    await q(onlyMissing
      ? `INSERT INTO qr_credentials (employee_id, token_hash, payload_enc) VALUES ($1,$2,$3)`
      : `INSERT INTO qr_credentials (employee_id, token_hash, payload_enc) VALUES ($1,$2,$3)
         ON CONFLICT (employee_id) DO UPDATE SET token_hash=EXCLUDED.token_hash,
           payload_enc=EXCLUDED.payload_enc, created_at=now()`,
      [emp.id, hash, encryptPayload(payload)]);
  } catch (e) {
    if (onlyMissing && (e.code === '23505' || /duplicate|unique/i.test(e.message || ''))) return null;
    throw e;
  }
  const qrDataUrl = await QRCode.toDataURL(payload, { width: 320, margin: 1 });
  return { employee: emp, payload, qrDataUrl };
}
// Current QR without regenerating. Returns {card} or {status, error}:
// 404 none issued, 409 legacy (pre-View-QR) or undecryptable (key changed).
async function existingQr(emp) {
  const r = await q(`SELECT payload_enc FROM qr_credentials WHERE employee_id=$1`, [emp.id]);
  if (!r.rows.length) return { status: 404, error: 'No QR issued yet.' };
  if (!r.rows[0].payload_enc) return { status: 409, error:
    'This QR was issued before View QR existed, so it cannot be shown. Generate a new QR once — after that, View QR will always show the current card.' };
  let payload;
  try { payload = decryptPayload(r.rows[0].payload_enc); }
  catch (e) { return { status: 409, error:
    'This QR cannot be shown because the server encryption key changed (JWT_SECRET / QR_ENCRYPTION_KEY). Scans still work. Generate a new QR once to restore View QR.' }; }
  const qrDataUrl = await QRCode.toDataURL(payload, { width: 320, margin: 1 });
  return { card: { employee: emp, qrDataUrl } }; // raw payload never sent to frontend
}
router.get('/api/employees/:id/qr', auth, requirePerm('qr.view'), wrap(async (req, res) => {
  const emp = await getEmployee(req.params.id);
  if (!emp) return err(res, 404, 'Employee not found.');
  const out = await existingQr(emp);
  if (!out.card) return err(res, out.status, out.error);
  await audit(req.user.username, 'qr_view', emp.employee_no);
  res.json(out.card);
}));
router.post('/api/employees/:id/qr', auth, requirePerm('qr.generate'), wrap(async (req, res) => {
  const emp = await getEmployee(req.params.id);
  if (!emp) return err(res, 404, 'Employee not found.');
  if (!emp.active) return err(res, 409, 'Employee is inactive. Reactivate them before generating a QR.');
  const out = await issueQr(emp);
  await audit(req.user.username, 'qr_issue', emp.employee_no);
  res.json(out);
}));
// Bulk Create QR (fix #46): issue QRs ONLY to active employees who
// have none yet. Existing QRs — viewable or legacy — are skipped and
// never regenerated, so printed cards keep working. The UI sends ids
// in chunks (progress bar); all_active_missing is the one-shot form.
// Superuser only, same as every other QR endpoint (adminOnly).
router.post('/api/employees/qr/bulk-create', auth, requirePerm('qr.bulk'), wrap(async (req, res) => {
  let ids = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
  const allMissing = Boolean(req.body && req.body.all_active_missing);
  if (allMissing) {
    const r = await q(`SELECT e.id FROM employees e
      LEFT JOIN qr_credentials qc ON qc.employee_id=e.id
      WHERE e.active=TRUE AND qc.id IS NULL ORDER BY e.name`);
    ids = r.rows.map(x => x.id);
    if (ids.length > 500) return err(res, 400,
      `Too many employees without QR (${ids.length}) for one request (max 500). Use Bulk Create QR on the Employees page — it sends them in batches.`);
  }
  ids = [...new Set(ids.map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (!ids.length && !allMissing) return err(res, 400, 'Select at least one employee.');
  if (ids.length > 200) return err(res, 400, 'Too many employees in one batch (max 200).');
  if (!ids.length) {
    return res.json({ cards: [], created: 0, skipped_existing: 0,
      skipped_inactive: 0, skipped_not_found: 0, skipped: [] });
  }
  const marks = ids.map((_, i) => `$${i + 1}`).join(',');
  const empRows = (await q(`SELECT e.id, e.employee_no, e.name, e.type, e.position,
      e.active, d.name AS department FROM employees e
      LEFT JOIN departments d ON d.id=e.department_id
      WHERE e.id IN (${marks})`, ids)).rows;
  const byId = new Map(empRows.map(e => [Number(e.id), e]));
  const cards = [], skipped = [];
  let skippedExisting = 0, skippedInactive = 0, skippedNotFound = 0;
  // Small parallel batches like QR print; insert-only keeps each
  // employee's first QR final even if two bulk runs overlap.
  for (let i = 0; i < ids.length; i += 20) {
    const outcomes = await Promise.all(ids.slice(i, i + 20).map(async id => {
      const emp = byId.get(id);
      if (!emp) return { skipped: { id, reason: 'not_found' } };
      if (!emp.active) return { skipped: { id, employee_no: emp.employee_no,
        name: emp.name, reason: 'inactive' } };
      const card = await issueQr(emp, true);
      if (!card) return { skipped: { id, employee_no: emp.employee_no,
        name: emp.name, reason: 'existing' } };
      const { payload, ...safeCard } = card; // raw payload never sent in bulk
      return { card: safeCard };
    }));
    for (const out of outcomes) {
      if (out.card) cards.push(out.card);
      else {
        skipped.push(out.skipped);
        if (out.skipped.reason === 'existing') skippedExisting++;
        else if (out.skipped.reason === 'inactive') skippedInactive++;
        else skippedNotFound++;
      }
    }
  }
  await audit(req.user.username, 'qr_bulk_create',
    `${cards.length} created, ${skippedExisting} existing skipped, ` +
    `${skippedInactive} inactive skipped, ${skippedNotFound} not found`);
  res.json({ cards, created: cards.length, skipped_existing: skippedExisting,
    skipped_inactive: skippedInactive, skipped_not_found: skippedNotFound, skipped });
}));
router.post('/api/employees/qr/print', auth, requirePerm('qr.view'), wrap(async (req, res) => {
  let ids = Array.isArray(req.body.ids) ? req.body.ids : [];
  if (req.body.all_active) {
    const r = await q(`SELECT id FROM employees WHERE active=TRUE ORDER BY name`);
    ids = r.rows.map(x => x.id);
    if (!ids.length) return err(res, 400, 'No active employees to print.');
    if (ids.length > 500) return err(res, 400,
      `Too many active employees (${ids.length}) to print at once (max 500). Print by selection instead.`);
  }
  if (!ids.length) return err(res, 400, 'Select at least one employee.');
  if (ids.length > 500) return err(res, 400, 'Too many employees to print at once (max 500).');
  ids = [...new Set(ids.map(Number).filter(n => Number.isInteger(n) && n > 0))];
  // Batched (fix #40): one employee query + one credential query for the
  // whole print run instead of two queries (incl. photo) per card.
  const marks = ids.map((_, i) => `$${i + 1}`).join(',');
  const empRows = (await q(`SELECT e.id, e.employee_no, e.name, e.type, e.position,
      e.active, d.name AS department FROM employees e
      LEFT JOIN departments d ON d.id=e.department_id
      WHERE e.id IN (${marks})`, ids)).rows;
  const byId = new Map(empRows.map(e => [e.id, e]));
  const credRows = (await q(`SELECT employee_id, payload_enc FROM qr_credentials
    WHERE employee_id IN (${marks})`, ids)).rows;
  const credById = new Map(credRows.map(r => [r.employee_id, r.payload_enc]));
  const emps = ids.map(id => byId.get(id)).filter(e => e && e.active);
  const makeCard = async emp => {
    // Reuse the current QR when viewable — printing must not invalidate
    // cards already handed out. Only issue new for none/legacy/key-changed.
    const enc = credById.get(emp.id);
    if (enc) {
      try {
        const payload = decryptPayload(enc);
        return { card: { employee: emp,
          qrDataUrl: await QRCode.toDataURL(payload, { width: 320, margin: 1 }) }, reused: true };
      } catch (e) { /* key changed — fall through and issue new */ }
    }
    return { card: await issueQr(emp), reused: false };
  };
  const done = [];
  for (let i = 0; i < emps.length; i += 20) {
    done.push(...await Promise.all(emps.slice(i, i + 20).map(makeCard)));
  }
  const cards = done.map(x => x.card);
  const reused = done.filter(x => x.reused).length;
  const generated = done.length - reused;
  await audit(req.user.username, 'qr_print', `${cards.length} cards (${reused} existing, ${generated} new)`);
  res.json({ cards, reused, generated });
}));

// ---------- dashboard ----------
router.get('/api/dashboard', auth, requirePerm('dashboard.view'), wrap(async (req, res) => {
  const today = T.todayPH();
  const [c, emps] = await Promise.all([ctx(today, today), allEmployees(true)]);
  const logsByEmp = await logsForMany(emps.map(e => Number(e.id)),
    T.addDays(today, -1), T.addDays(today, 1));
  let present = 0, absent = 0, noLog = 0, incomplete = 0, leave = 0, late = 0;
  const attention = [];
  // Fix #46: the four dashboard cards open a mini list on the
  // dashboard itself, so the same computeDay pass that makes the
  // counts also returns who is in each group (counts and lists can
  // never disagree). Present includes Incomplete, like the count.
  const groups = { present: [], absent: [], noLog: [], incomplete: [] };
  const groupItem = (emp, day) => ({
    id: emp.id, name: emp.name, employee_no: emp.employee_no,
    department: emp.department || '', type: emp.type,
    schedule_name: emp.schedule_name || null, status: day.status,
    times: emp.type === 'regular'
      ? [['AM In', day.amIn], ['AM Out', day.amOut], ['PM In', day.pmIn], ['PM Out', day.pmOut]]
          .filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(' · ')
      : (day.pairs || []).map(x => `${x.in} → ${x.out || '…'}`).join(' · '),
    hours: day.hours, late_minutes: day.late_minutes || 0,
    missing: day.missing || [], remark: day.remark || null,
    leave_type: day.leave_type || null,
  });
  for (const emp of emps) {
    const logs = logsByEmp[emp.id] || [];
    const day = computeDay(emp, today, logs, c);
    const item = groupItem(emp, day);
    if (['present', 'incomplete'].includes(day.status)) { present++; groups.present.push(item); }
    if (day.status === 'absent') { absent++; groups.absent.push(item); }
    // Part-timers count in No log only on declared class days (fix #22).
    if (day.logIds.length === 0 && !['no_class', 'leave', 'weekend', 'holiday'].includes(day.status)) {
      noLog++; groups.noLog.push(item);
    }
    if (day.status === 'leave') leave++;
    if (day.incomplete) { incomplete++; groups.incomplete.push(item); }
    if ((day.late_minutes || 0) > 0) late++;
    if (day.status === 'absent') attention.push({ tag: 'Absent', cls: 't-red', name: emp.name, employee_no: emp.employee_no, note: 'No log today' });
    else if (day.incomplete) attention.push({ tag: 'Incomplete', cls: 't-gry', name: emp.name, employee_no: emp.employee_no, note: 'Missing time out' });
  }
  const session = await activeGuardSession();
  const recent = await q(`SELECT al.*, e.name, e.type, d.name AS department,
    s.name AS schedule_name, s.mode AS schedule_mode,
    s.shift_start, s.shift_end FROM attendance_logs al
    JOIN employees e ON e.id=al.employee_id LEFT JOIN departments d ON d.id=e.department_id
    LEFT JOIN schedules s ON s.id=e.schedule_id
    ORDER BY al.scanned_at DESC, al.id DESC LIMIT 6`);
  const countOf = async sql => Number((await q(sql)).rows[0].c);
  const [departments, employees, qrIssued, guardsReady, holidays] = await Promise.all([
    countOf(`SELECT COUNT(*) AS c FROM departments`),
    countOf(`SELECT COUNT(*) AS c FROM employees WHERE active=TRUE`),
    countOf(`SELECT COUNT(*) AS c FROM qr_credentials qc JOIN employees e ON e.id=qc.employee_id WHERE e.active=TRUE`),
    countOf(`SELECT COUNT(*) AS c FROM employees e JOIN qr_credentials qc ON qc.employee_id=e.id WHERE e.active=TRUE AND e.type='guard'`), // fix47: guard QR unlocks terminal, no account needed
    countOf(`SELECT COUNT(*) AS c FROM holidays`),
  ]);
  const setup = { departments, employees, qrIssued, guardsReady, holidays };
  res.json({
    today, totalEmployees: emps.length, present, absent, noLog, incomplete, leave, late, setup, groups,
    guardOnDuty: guardDutyInfo(session),
    recent: recent.rows.map(r => ({ name: r.name, department: r.department || '',
      type: r.type, schedule_name: r.schedule_name || null, schedule_mode: r.schedule_mode || null,
      shift_label: r.schedule_mode === 'guard' && r.shift_start
        ? `${r.shift_start}–${r.shift_end}` : null,
      action: r.slot ? SLOT_LABEL[r.slot] : (r.kind === 'in' ? 'Time In' : 'Time Out'),
      time: T.fmtTimePH(normInstant(r.scanned_at)) })),
    attention: attention.slice(0, 8),
  });
}));

module.exports = router;
