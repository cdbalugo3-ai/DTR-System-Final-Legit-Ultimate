'use strict';
// ============================================================
// BATCH 2 — ATTENDANCE + GENERATE DTR (backend)
// Owns: attendance list/summary, admin log add/edit/delete,
// DTR sheets data, quincena summary, CSV export.
// Future changes to attendance/DTR go HERE only —
// Batch 1 and Batch 3 stay untouched.
// ============================================================
const express = require('express');
const { q, err, wrap, auth, adminOnly, recordsOnly, attendanceRead, audit, requirePerm, hasPerm, getEmployee, logsFor, logsForMany,
  normLog, ctx, allEmployees, T } = require('./batch-0-core');
const { SLOT_LABEL, computeDay, computeRange, isHoliday, isFlexible } = require('./compute');

const router = express.Router();

// ---------- attendance ----------
// Shared daily-attendance computation/filtering for the list page and the
// CSV/print export (fix #11) — one code path so exported rows always match
// what the Attendance page shows for the same filters.
function validDateStr(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v || '')) return false;
  const [y,m,d]=v.split('-').map(Number);
  const dt=new Date(Date.UTC(y,m-1,d));
  return dt.getUTCFullYear()===y && dt.getUTCMonth()===m-1 && dt.getUTCDate()===d;
}
async function attendanceData(query) {
  const date = validDateStr(query.date) ? query.date : T.todayPH();
  const [c, allEmps] = await Promise.all([ctx(date, date), allEmployees(false)]);
  let emps = allEmps;
  // Department + type scope the summary counts; search/status only narrow
  // the table rows, so dropdown counts stay stable while filtering (fix #10/#42).
  if (query.department_id) {
    emps = emps.filter(e => String(e.department_id) === String(query.department_id));
  }
  if (['regular', 'parttime', 'guard'].includes(query.type)) {
    emps = emps.filter(e => e.type === query.type);
  }
  // One batched logs query for everyone (fix #40 — was one query per
  // employee, the Attendance page's main cost on Neon).
  const logsByEmp = await logsForMany(emps.map(e => Number(e.id)),
    T.addDays(date, -1), T.addDays(date, 1)); // +1: overnight Out
  const rows = [];
  for (const emp of emps) {
    const logs = logsByEmp[emp.id] || [];
    const day = computeDay(emp, date, logs, c);
    const dayLogs = logs.filter(l => l.log_date === date);
    const { account_id, account_username, account_role, account_role_label, account_active, ...pubEmp } = emp;
    rows.push({ employee: pubEmp, day, logs: dayLogs.map(l => ({
      id: l.id, slot: l.slot, kind: l.kind, source: l.source,
      guard_name: l.guard_name || null,
      recorded_by: l.source === 'manual' ? 'manual' : (l.guard_name || null),
      label: l.slot ? SLOT_LABEL[l.slot] : (l.kind === 'in' ? 'Time In' : 'Time Out'),
      time: T.fmtTimePH(l.scanned_at), at: l.scanned_at.toISOString(),
    })) });
  }
  // Inactive employees only appear on days they actually have logs
  // (history preserved; they never count absent/total after leaving).
  const visibleRows = rows.filter(r => r.employee.active || r.logs.length > 0);
  rows.length = 0; rows.push(...visibleRows);
  // Daily summary over the department+type scope, before search/status
  // filtering and pagination. Present includes incomplete (dashboard).
  // no_log = zero logs that day (any type/status), matching the status
  // filter below so the dropdown count equals its filtered row count (fix #11/#42).
  const summary = { present: 0, absent: 0, incomplete: 0, no_log: 0, leave: 0, late: 0, not_yet: 0, no_class: 0, total: rows.length };
  for (const r of rows) {
    if (['present', 'incomplete'].includes(r.day.status)) summary.present++;
    if (r.day.status === 'absent') summary.absent++;
    if (r.day.status === 'leave') summary.leave++;
    if (r.day.status === 'not_yet') summary.not_yet++;
    if (r.day.status === 'no_class') summary.no_class++;
    if (r.day.incomplete) summary.incomplete++;
    if ((r.day.late_minutes || 0) > 0) summary.late++;
    if (r.logs.length === 0 && !['no_class','leave','weekend','holiday','scheduled'].includes(r.day.status)) summary.no_log++;
  }
  let filtered = rows;
  if (query.search) {
    const q = String(query.search).trim().toLowerCase();
    filtered = filtered.filter(r => r.employee.name.toLowerCase().includes(q)
      || r.employee.employee_no.toLowerCase().includes(q));
  }
  const status = ['present_all','present','absent','incomplete','no_log','not_yet','weekend','holiday','scheduled','no_class','leave','late'].includes(query.status) ? query.status : '';
  // 'present_all' matches the dashboard Present count (present +
  // incomplete); 'incomplete' matches the dashboard flag. 'no_log'
  // means zero logs that day — regulars show as absent/not_yet/weekend/
  // holiday, part-time/guard as no_log; all count as no log (fix #11).
  // 'weekend' status value = Sunday only since fix #15 (Saturday works).
  const matches = r => {
    if (!status) return true;
    if (status === 'present_all') return ['present', 'incomplete'].includes(r.day.status);
    if (status === 'incomplete') return r.day.incomplete;
    if (status === 'late') return (r.day.late_minutes || 0) > 0;
    if (status === 'no_log') return r.logs.length === 0 && !['no_class','leave','weekend','holiday','scheduled'].includes(r.day.status);
    return r.day.status === status;
  };
  filtered = filtered.filter(matches);
  // Sorting on computed rows, before pagination (fix #10).
  const sortKey = ['name', 'hours', 'status'].includes(query.sort) ? query.sort : 'name';
  const dir = query.dir === 'desc' ? -1 : 1;
  const byName = (a, b) => a.employee.name.localeCompare(b.employee.name);
  filtered.sort((a, b) => {
    let cmp = 0;
    if (sortKey === 'hours') cmp = a.day.hours - b.day.hours;
    else if (sortKey === 'status') cmp = a.day.status.localeCompare(b.day.status);
    else cmp = byName(a, b);
    return cmp !== 0 ? cmp * dir : byName(a, b);
  });
  const wd = T.weekdayOf(date);
  const holiday = isHoliday(date, c.holidays); // annual-aware (fix #21)
  const day_info = {
    date,
    weekday: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][wd],
    is_weekend: wd === 0, // Sunday only; Saturday is a working day (fix #15)
    is_sunday: wd === 0,
    holiday: holiday ? holiday.name : null,
    is_future: date > T.todayPH(),
  };
  return { date, day_info, rows: filtered, summary };
}
router.get('/api/attendance', auth, attendanceRead, wrap(async (req, res) => {
  const { date, day_info, rows: filtered, summary } = await attendanceData(req.query);
  if (req.query.page !== undefined) {
    const perPage = Math.min(100, Math.max(1, Math.floor(Number(req.query.per_page)) || 25));
    const total = filtered.length;
    const page = Math.min(Math.max(1, Math.floor(Number(req.query.page)) || 1), Math.max(1, Math.ceil(total / perPage)));
    return res.json({ date, day_info, rows: filtered.slice((page - 1) * perPage, page * perPage), total, page, per_page: perPage, summary });
  }
  res.json({ date, day_info, rows: filtered, total: filtered.length, summary });
}));
// Daily attendance export (fix #11): all filtered rows, not paginated.
// CSV by default; ?format=json returns rows+summary+day_info for the
// print sheet. Same attendanceData() path as the list page.
router.get('/api/attendance/export', auth, requirePerm('attendance.export'), wrap(async (req, res) => {
  const { date, day_info, rows, summary } = await attendanceData(req.query);
  if (rows.length > 2000) {
    return err(res, 400, `Too many rows to export (${rows.length}). Narrow the filters — export is capped at 2000 employees.`);
  }
  if (req.query.format === 'json') {
    return res.json({ date, day_info, rows, total: rows.length, summary });
  }
  const esc = v => { const t=String(v ?? ''); return `"${(/^\s*[=+\-@\t\r]/.test(t) ? "'"+t : t).replace(/"/g, '""')}"`; };
  const lines = ['Employee No,Name,Department,Type,AM In,AM Out,PM In,PM Out,Declared Schedule,Logs,Hours,Status,Late (min),Missing'];
  for (const r of rows) {
    const e = r.employee, d = r.day;
    const logs = isFlexible(e) ? d.pairs.map(p => `${p.in} -> ${p.out || '...'}`).join('; ') : '';
    lines.push([e.employee_no, e.name, e.department || '', e.type,
      d.amIn || '', d.amOut || '', d.pmIn || '', d.pmOut || '',
      d.declared_shift ? `${d.declared_shift.name} ${d.declared_shift.label}` : d.declared_shift ? `${d.declared_shift.name} ${d.declared_shift.label}` : (d.declared_blocks || []).map(b => b.label).join('; '), logs,
      d.hours, d.status, d.late_minutes || 0, (d.missing || []).join(' + ')].map(esc).join(','));
  }
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="attendance-${date}.csv"`);
  res.send('\uFEFF' + lines.join('\r\n'));
}));

// Admin manual log fix — reason required, audited. Validation (fix #13):
// real calendar datetime, not in the future, no duplicate slot, Out needs
// an earlier In, In must precede its Out, part-time/guard sequence sane.
function cleanReason(v) { return typeof v === 'string' ? v.trim() : ''; }
function parseLogInstant(at) {
  if (typeof at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(at)) return null;
  const [date, time] = at.split('T');
  if (!validDateStr(date)) return null;
  const [hh, mm, ss] = time.split(':').map(Number);
  if (hh > 23 || mm > 59 || (ss || 0) > 59) return null;
  const instant = T.phLocalToInstant(at);
  return Number.isNaN(instant.getTime()) ? null : instant;
}
async function validateLogPlacement(emp, slot, kind, instant, excludeId) {
  if (instant.getTime() > T.now().getTime() + 5 * 60000) {
    return 'Log date and time cannot be in the future.';
  }
  const dateStr = T.phDateStr(instant);
  if (!isFlexible(emp)) {
    if (!Object.hasOwn(SLOT_LABEL, slot || '')) return 'Select AM In, AM Out, PM In, or PM Out.';
    const logs = (await logsFor(emp.id, dateStr, dateStr)).filter(l => l.id !== excludeId);
    if (logs.some(l => l.slot === slot)) return `${SLOT_LABEL[slot]} already exists for that day. Edit it instead.`;
    const pairSlot = slot.endsWith('_in') ? slot.replace('_in', '_out') : slot.replace('_out', '_in');
    const pair = logs.find(l => l.slot === pairSlot);
    if (slot.endsWith('_out') && !pair) return `Cannot add ${SLOT_LABEL[slot]} without ${SLOT_LABEL[pairSlot]} first.`;
    if (pair && slot.endsWith('_out') && instant <= pair.scanned_at) return `${SLOT_LABEL[slot]} must be after ${SLOT_LABEL[pairSlot]}.`;
    if (pair && slot.endsWith('_in') && instant >= pair.scanned_at) return `${SLOT_LABEL[slot]} must be before ${SLOT_LABEL[pairSlot]}.`;
    return null;
  }
  if (!['in', 'out'].includes(kind)) return 'Select Time In or Time Out.';
  // Simulate the in/out sequence around the placement (prev day included
  // for overnight pairs; next day so an edit cannot break a later pair).
  const logs = (await logsFor(emp.id, T.addDays(dateStr, -1), T.addDays(dateStr, 1)))
    .filter(l => l.id !== excludeId);
  const seq = [...logs, { kind, scanned_at: instant, log_date: dateStr, id: -1 }]
    .sort((a, b) => a.scanned_at - b.scanned_at);
  let open = null;
  for (const l of seq) {
    if (l.kind === 'in') {
      if (open && l.id === -1) return 'Cannot add Time In — the previous Time In has no Time Out yet.';
      if (!open) open = l;
    } else if (l.kind === 'out') {
      if (!open && l.id === -1) return 'Cannot add Time Out without a Time In first.';
      if (open && l.scanned_at <= open.scanned_at && (l.id === -1 || open.id === -1)) {
        return 'Time Out must be after Time In.';
      }
      open = null;
    }
  }
  return null;
}
router.post('/api/attendance/logs', auth, requirePerm('attendance.edit'), wrap(async (req, res) => {
  const { employee_id, at, slot, kind } = req.body || {};
  const reason = cleanReason(req.body && req.body.reason);
  if (!reason) return err(res, 400, 'A reason is required to add a log.');
  const emp = await getEmployee(employee_id);
  if (!emp) return err(res, 404, 'Employee not found.');
  const instant = parseLogInstant(at);
  // Inactive: historical corrections allowed, new logs today are not.
  if (!emp.active && instant && T.phDateStr(instant) >= T.todayPH()) {
    return err(res, 409, 'Employee is inactive. Reactivate them before adding a log.');
  }
  if (!instant) return err(res, 400, 'Enter a valid date and time.');
  const flex = isFlexible(emp);
  const useSlot = flex ? null : slot;
  const useKind = flex ? kind : (Object.hasOwn(SLOT_LABEL, slot || '') ? (slot.endsWith('_in') ? 'in' : 'out') : kind);
  const problem = await validateLogPlacement(emp, useSlot, useKind, instant, null);
  if (problem) return err(res, 409, problem);
  const dateStr = T.phDateStr(instant);
  const r = await q(`INSERT INTO attendance_logs (employee_id, log_date, slot, kind, scanned_at, source)
    VALUES ($1,$2,$3,$4,$5,'manual') RETURNING *`, [emp.id, dateStr, useSlot, useKind, instant.toISOString()]);
  await audit(req.user.username, 'log_add', `${emp.employee_no} ${useSlot ? SLOT_LABEL[useSlot] : useKind} ${dateStr} ${T.fmtTimePH(instant)} — ${reason}`);
  res.json(normLog(r.rows[0]));
}));
router.put('/api/attendance/logs/:id', auth, requirePerm('attendance.edit'), wrap(async (req, res) => {
  const reason = cleanReason(req.body && req.body.reason);
  if (!reason) return err(res, 400, 'A reason is required to edit a log.');
  const instant = parseLogInstant(req.body && req.body.at);
  if (!instant) return err(res, 400, 'Enter a valid date and time.');
  const cur = await q(`SELECT al.*, e.employee_no, e.type, e.active, s.mode AS schedule_mode
    FROM attendance_logs al JOIN employees e ON e.id=al.employee_id
    LEFT JOIN schedules s ON s.id=e.schedule_id WHERE al.id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Log not found.');
  const row = cur.rows[0];
  const emp = { id: row.employee_id, type: row.type, active: row.active, schedule_mode: row.schedule_mode };
  const problem = await validateLogPlacement(emp, row.slot, row.kind, instant, row.id);
  if (problem) return err(res, 409, problem);
  await q(`UPDATE attendance_logs SET scanned_at=$1, log_date=$2, source='manual' WHERE id=$3`,
    [instant.toISOString(), T.phDateStr(instant), req.params.id]);
  await audit(req.user.username, 'log_edit', `${row.employee_no} log #${req.params.id} -> ${T.phDateStr(instant)} ${T.fmtTimePH(instant)} — ${reason}`);
  res.json({ ok: true });
}));
router.delete('/api/attendance/logs/:id', auth, requirePerm('attendance.edit'), wrap(async (req, res) => {
  const reason = cleanReason((req.body && req.body.reason) || req.query.reason);
  if (!reason) return err(res, 400, 'A reason is required to delete a log.');
  const cur = await q(`SELECT al.*, e.employee_no, e.type FROM attendance_logs al JOIN employees e ON e.id=al.employee_id WHERE al.id=$1`, [req.params.id]);
  if (!cur.rows.length) return err(res, 404, 'Log not found.');
  const row = cur.rows[0];
  // Deleting an In that still has its Out would orphan the Out — delete
  // the Out first (fix #13).
  if (row.kind === 'in') {
    const rowDate = T.phDateStr(new Date(row.scanned_at));
    const logs = await logsFor(row.employee_id, rowDate, T.addDays(rowDate, 1));
    const later = logs.filter(l => l.id !== row.id && new Date(l.scanned_at) > new Date(row.scanned_at));
    const pairedOut = row.slot
      ? later.find(l => l.slot === row.slot.replace('_in', '_out') && l.log_date === rowDate)
      : (later[0] && later[0].kind === 'out' ? later[0] : null);
    if (pairedOut) return err(res, 409, 'Delete the matching Time Out first, then this Time In.');
  }
  await q(`DELETE FROM attendance_logs WHERE id=$1`, [req.params.id]);
  await audit(req.user.username, 'log_delete', `${row.employee_no} log #${req.params.id} — ${reason}`);
  res.json({ ok: true });
}));

// ---------- generate DTR (fix #14) ----------
// Selection semantics: employee_id / ids = explicitly chosen people
// (inactive included — a separated employee may still need their DTR);
// no explicit selection = All Employees / Quincena over ACTIVE employees
// only, optionally narrowed by department, so separated staff do not
// keep printing forever. Bulk ids capped at 200, deduped.
const DTR_BULK_CAP = 200;
const DTR_ALL_CAP = 1000;
function parseDtrQuery(query) {
  const month = query.month || T.todayPH().slice(0, 7);
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12 || Number(m[1]) < 2000 || Number(m[1]) > 2100) {
    return { error: 'Month must be a valid YYYY-MM.' };
  }
  if (!validPeriod(query.period)) return { error: 'Period must be month, first, or second.' };
  // Fix #24: HR-picked date range. from/to take precedence over
  // month/period (kept for compatibility); both must be real dates,
  // from <= to, span capped at 62 days so sheets stay printable.
  let from = null, to = null;
  if ((query.from !== undefined && query.from !== '') || (query.to !== undefined && query.to !== '')) {
    if (!validDateStr(query.from) || !validDateStr(query.to)) {
      return { error: 'Date range needs valid from and to dates (YYYY-MM-DD).' };
    }
    from = query.from; to = query.to;
    if (from > to) return { error: 'Date range start must be on or before the end date.' };
    const span = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
    if (span > 62) return { error: `Date range is capped at 62 days (selected ${span}). Pick a shorter range.` };
  }
  if (query.view !== undefined && query.view !== '' && !['sheets', 'summary', 'official', 'logbook', 'hours', 'guard'].includes(query.view)) {
    return { error: 'View must be sheets, summary, official, logbook, hours, or guard.' };
  }
  const posInt = v => (/^\d+$/.test(String(v)) && Number(v) > 0 ? Number(v) : null);
  let employeeId = null, departmentId = null, ids = null;
  if (query.employee_id !== undefined && query.employee_id !== '') {
    employeeId = posInt(query.employee_id);
    if (!employeeId) return { error: 'employee_id must be a positive number.' };
  }
  if (query.department_id !== undefined && query.department_id !== '') {
    departmentId = posInt(query.department_id);
    if (!departmentId) return { error: 'department_id must be a positive number.' };
  }
  if (query.ids !== undefined && query.ids !== '') {
    const parts = String(query.ids).split(',').map(x => x.trim()).filter(Boolean);
    if (!parts.length || parts.some(x => !posInt(x))) {
      return { error: 'ids must be a comma-separated list of employee numbers (ids), e.g. ids=1,2,3.' };
    }
    ids = [...new Set(parts.map(Number))];
    if (ids.length > DTR_BULK_CAP) {
      return { error: `Bulk DTR is capped at ${DTR_BULK_CAP} employees per generate. Select fewer employees.` };
    }
  }
  const period = from ? 'range' : (query.period || 'month');
  if (!from) {
    // Legacy month/period resolves to the same range machinery.
    const last = T.daysInMonth(month);
    if (period === 'first') { from = `${month}-01`; to = `${month}-15`; }
    else if (period === 'second') { from = `${month}-16`; to = `${month}-${T.pad(last)}`; }
    else { from = `${month}-01`; to = `${month}-${T.pad(last)}`; }
  }
  // Conflicting selections are a caller bug — fail loudly instead of
  // silently ignoring one of them (fix #17).
  if (employeeId && ids) return { error: 'Use either employee_id or ids, not both.' };
  if ((employeeId || ids) && departmentId) {
    return { error: 'department_id only applies to All Employees / Quincena, not an explicit employee selection.' };
  }
  // Sheets are the default view for every period (whole month or quincena
  // half, fix #15). Summary is explicit view=summary; legacy calls with
  // period=first|second and no view still return the quincena summary.
  const official = query.view === 'official';
  const logbook = query.view === 'logbook';
  const hours = query.view === 'hours'; // fix #36 Total Hours report
  const guard = query.view === 'guard'; // fix #37 separate Guard DTR
  const summary = query.view === 'summary' ||
    (!query.view && period !== 'month' && period !== 'range');
  // A legacy quincena summary needs a half — period=month used to
  // silently behave like the second half (fix #17). A date-range
  // summary (fix #24) works for any range.
  if (summary && period === 'month') {
    return { error: 'Quincena Summary period must be first (1-15) or second (16-end).' };
  }
  return { month: from.slice(0, 7), period, summary, official, logbook, hours, guard, search: typeof query.search==='string'?query.search.trim().toLowerCase():'', employeeId, departmentId, ids,
    from, to, isRange: period === 'range' };
}
async function dtrSheets(sel) {
  const c = await ctx(sel.from, sel.to);
  const all = await allEmployees(false);
  let emps;
  if (sel.employeeId) {
    emps = all.filter(e => e.id === sel.employeeId);
    if (!emps.length) return { error: 'Employee not found.', status: 404 };
  } else if (sel.ids) {
    const byId = new Map(all.map(e => [e.id, e]));
    const missing = sel.ids.filter(id => !byId.has(id));
    if (missing.length) return { error: `Employee not found: ${missing.join(', ')}. Refresh the employee list and try again.`, status: 404 };
    emps = sel.ids.map(id => byId.get(id)).sort((a, b) => a.name.localeCompare(b.name));
  } else {
    emps = all.filter(e => e.active);
    if (sel.search) emps = emps.filter(e => e.name.toLowerCase().includes(sel.search) || e.employee_no.toLowerCase().includes(sel.search));
    if (sel.departmentId) {
      const dept = await q(`SELECT id FROM departments WHERE id=$1`, [sel.departmentId]);
      if (!dept.rows.length) return { error: 'Department not found.', status: 404 };
      emps = emps.filter(e => e.department_id === sel.departmentId);
    }
    if (emps.length > DTR_ALL_CAP) {
      return { error: `Too many employees (${emps.length}) for one generate — capped at ${DTR_ALL_CAP}. Use a department filter or Bulk Create.`, status: 400 };
    }
  }
  // Fix #37: guards are fully separate — excluded from every regular
  // DTR view; Guard DTR (view=guard) contains guards only.
  if (sel.guard) emps = emps.filter(e => e.type === 'guard');
  else if (sel.employeeId && emps.length && emps[0].type === 'guard') {
    return { error: 'Guards have a separate Guard DTR. Use Generate DTR → Guard DTR.', status: 400 };
  } else emps = emps.filter(e => e.type !== 'guard');
  const from = T.addDays(sel.from, -1); // prev day for overnight pairs
  const to = T.addDays(sel.to, 1); // next day: overnight Out belongs to In date
  // One batched log query for everyone (fix #17) — All Employees used to
  // run one query per employee (N+1) on every generate/CSV.
  const logsByEmp = new Map(emps.map(e => [e.id, []]));
  if (emps.length) {
    const marks = emps.map((_, i) => `$${i + 1}`).join(',');
    const r = await q(`SELECT al.*, g.name AS guard_name FROM attendance_logs al
      LEFT JOIN employees g ON g.id=al.guard_employee_id
      WHERE al.employee_id IN (${marks}) AND al.log_date>=$${emps.length + 1}
        AND al.log_date<=$${emps.length + 2} ORDER BY al.scanned_at`,
      [...emps.map(e => e.id), from, to]);
    for (const row of r.rows) {
      const log = normLog(row);
      if (logsByEmp.has(log.employee_id)) logsByEmp.get(log.employee_id).push(log);
    }
  }
  const sheets = emps.map(emp => {
    const sheet = computeRange(emp, sel.from, sel.to, logsByEmp.get(emp.id) || [], c);
    // Fix #45: account metadata is Superuser-only and DTR never needs
    // it — strip from every sheet employee (Admin generates DTR too).
    const { account_id, account_username, account_role, account_active, ...pubEmp } = sheet.employee;
    return { ...sheet, employee: pubEmp,
      period: sel.period, period_label: sel.isRange ? rangeLabel(sel.from, sel.to) : periodLabel(sel.month, sel.period) };
  });
  return { sheets };
}

// Range label (fix #24): "December 1\u201331, 2026" same month,
// "November 28 \u2013 December 5, 2026" cross-month same year, full
// dates across years, single day plain.
const MONTH_NAMES = ['January','February','March','April','May','June','July',
  'August','September','October','November','December'];
function rangeLabel(from, to) {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  if (from === to) return `${MONTH_NAMES[fm - 1]} ${fd}, ${fy}`;
  if (fy === ty && fm === tm) return `${MONTH_NAMES[fm - 1]} ${fd}\u2013${td}, ${fy}`;
  if (fy === ty) return `${MONTH_NAMES[fm - 1]} ${fd} \u2013 ${MONTH_NAMES[tm - 1]} ${td}, ${fy}`;
  return `${MONTH_NAMES[fm - 1]} ${fd}, ${fy} \u2013 ${MONTH_NAMES[tm - 1]} ${td}, ${ty}`;
}
function periodLabel(month, period) {
  const last = T.daysInMonth(month);
  if (period === 'first') return rangeLabel(`${month}-01`, `${month}-15`);
  if (period === 'second') return rangeLabel(`${month}-16`, `${month}-${T.pad(last)}`);
  const [y, m] = month.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}
// Summary totals over the selected range (fix #24; quincena halves are
// just preset ranges now). Sheets already cover only [from, to].
function rangeSummary(sheets) {
  return sheets.map(sheet => ({
    employee: sheet.employee, period: sheet.period,
    from: sheet.from, to: sheet.to, totals: sheet.totals,
  }));
}
const validPeriod = p => p === undefined || p === '' || p === 'month' || p === 'first' || p === 'second';

// Admin (limited) may view/print an INDIVIDUAL DTR only — Bulk, All,
// and Quincena are Superuser territory (fix #22 role matrix).
function adminDtrBlock(req, sel) {
  const need = sel.official ? 'dtr.official'
    : sel.logbook || sel.hours ? 'dtr.logbook'
    : sel.guard ? 'dtr.guard'
    : sel.employeeId ? 'dtr.time' : 'dtr.bulk';
  return hasPerm(req, need) ? null
    : 'You do not have access to this DTR type. Ask the Superuser to update your role access.';
}
// Official DTR (fix #29, totals fix #36): EMPLOYEE ID | NAME |
// DEPARTMENT | each date | TOTAL DAYS PRESENT | OFFICIAL LEAVE | LWP.
// Sunday cells are blank. Codes P/A/I/<VL/SL/…>/H/– (fix #37:
// leave day = type code even when LWP; LWP only in totals).
function officialRows(sheets) {
  const code = d => d.status === 'present' ? 'P' : d.status === 'absent' ? 'A'
    : d.status === 'incomplete' ? 'I'  : d.status === 'leave' ? (d.leave_type || 'L')
    : d.status === 'holiday' ? 'H' : d.status === 'weekend' ? '' : '–';
  return sheets.map(s => ({ employee: s.employee,
    cells: s.days.map(d => ({ date: d.date, code: new Date(d.date + 'T12:00:00Z').getUTCDay() === 0 && !['present','incomplete','leave'].includes(d.status) ? '' : code(d),
      leave_type: d.leave_type || null, leave_paid: d.leave_paid, status: d.status })),
    totals: { present: s.totals.present, absent: s.totals.absent,
      leave: s.totals.leave || 0, official_leave: s.totals.official_leave || 0,
      lwp: s.totals.lwp || 0, incomplete: s.totals.incomplete, hours: s.totals.hours } }));
}
// Total Hours (fix #36) + Total Late (fix #39): per employee over
// the picked range. Guard DTR reuses this but guards are never late,
// so their late totals stay 0 and are not shown there.
function hoursRows(sheets) {
  const hm = h => { const mins = Math.round(h * 60);
    return `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`; };
  const hmMin = mins => `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`;
  return sheets.map(s => ({ employee: s.employee,
    days_present: s.totals.present, total_hours: s.totals.hours,
    total_hours_hm: hm(s.totals.hours),
    total_late_minutes: s.totals.late_minutes || 0,
    total_late_hm: hmMin(s.totals.late_minutes || 0),
    late_days: s.totals.late_days || 0 }));
}
function officialDates(sel) {
  const dates = [];
  for (let d = sel.from; d <= sel.to; d = T.addDays(d, 1)) dates.push(d);
  return dates;
}

// Logbook DTR (fix #30): EMPLOYEE NO. | NAME | per date AM IN/AM OUT/
// PM IN/PM OUT, like the guard logbook. Regular = fixed slots;
// part-time/guard pairs map Pair 1 -> AM, Pair 2 -> PM, extra pairs
// listed in `extra` (shown stacked under PM OUT). Leave/holiday/
// Sunday with no logs = one merged label cell.
function logbookRows(sheets) {
  return sheets.map(s => ({ employee: s.employee, days: s.days.map(d => {
    const hasSlots = d.amIn || d.amOut || d.pmIn || d.pmOut;
    const label = !hasSlots && !(d.pairs && d.pairs.length)
      ? d.status === 'leave' ? (d.leave_type || 'Leave')
        : d.holiday ? d.holiday
        : d.status === 'weekend' ? 'Sunday'
        : d.status === 'no_class' ? 'No class' : null
      : null;
    if (!isFlexible(s.employee)) {
      return { date: d.date, status: d.status, label,
        amIn: d.amIn || '', amOut: d.amOut || '', pmIn: d.pmIn || '', pmOut: d.pmOut || '',
        extra: [] };
    }
    const pairs = d.pairs || [];
    return { date: d.date, status: d.status, label,
      amIn: pairs[0] ? pairs[0].in : '', amOut: pairs[0] ? (pairs[0].out || '') : '',
      pmIn: pairs[1] ? pairs[1].in : '', pmOut: pairs[1] ? (pairs[1].out || '') : '',
      extra: pairs.slice(2).map(x => ({ in: x.in, out: x.out || '' })) };
  }) }));
}
// Guard DTR (fix #37): guards only, logbook-style + shift + total hours.
function guardRows(sheets) {
  const lb = logbookRows(sheets); const hr = hoursRows(sheets);
  return lb.map((r, i) => { const e = r.employee;
    const shift = e.schedule_shift
      ? `${e.schedule_name || 'Guard Shift'} ${e.schedule_shift.start}–${e.schedule_shift.end}`
      : (e.schedule_name || '');
    return { ...r, shift, days_present: hr[i].days_present,
      total_hours: hr[i].total_hours, total_hours_hm: hr[i].total_hours_hm }; });
}
router.get('/api/dtr', auth, requirePerm('dtr.official','dtr.time','dtr.bulk','dtr.logbook','dtr.guard'), wrap(async (req, res) => {
  const sel = parseDtrQuery(req.query);
  if (sel.error) return err(res, 400, sel.error);
  const blocked = adminDtrBlock(req, sel);
  if (blocked) return err(res, 403, blocked);
  const out = await dtrSheets(sel);
  if (out.error) return err(res, out.status || 400, out.error);
  if (sel.guard) {
    const guard = guardRows(out.sheets);
    return res.json({ month: sel.month, period: sel.period, from: sel.from, to: sel.to,
      period_label: rangeLabel(sel.from, sel.to), dates: officialDates(sel),
      count: guard.length, guard });
  }
  if (sel.hours) {
    const hours = hoursRows(out.sheets);
    return res.json({ month: sel.month, period: sel.period, from: sel.from, to: sel.to,
      period_label: rangeLabel(sel.from, sel.to), count: hours.length, hours });
  }
  if (sel.logbook) {
    const logbook = logbookRows(out.sheets);
    return res.json({ month: sel.month, period: sel.period, from: sel.from, to: sel.to,
      period_label: rangeLabel(sel.from, sel.to), dates: officialDates(sel),
      count: logbook.length, logbook });
  }
  if (sel.official) {
    const official = officialRows(out.sheets);
    return res.json({ month: sel.month, period: sel.period, from: sel.from, to: sel.to,
      period_label: rangeLabel(sel.from, sel.to), dates: officialDates(sel),
      count: official.length, official });
  }
  if (sel.summary) {
    const summary = rangeSummary(out.sheets);
    return res.json({ month: sel.month, period: sel.period, from: sel.from, to: sel.to,
      period_label: rangeLabel(sel.from, sel.to), count: summary.length, summary });
  }
  res.json({ month: sel.month, period: sel.period, from: sel.from, to: sel.to,
    period_label: sel.isRange ? rangeLabel(sel.from, sel.to)
      : periodLabel(sel.month, sel.period),
    count: out.sheets.length, sheets: out.sheets });
}));
router.get('/api/dtr.csv', auth, requirePerm('dtr.official','dtr.time','dtr.bulk','dtr.logbook','dtr.guard'), wrap(async (req, res) => {
  const sel = parseDtrQuery(req.query);
  if (sel.error) return err(res, 400, sel.error);
  const blocked = adminDtrBlock(req, sel);
  if (blocked) return err(res, 403, blocked);
  const out = await dtrSheets(sel);
  if (out.error) return err(res, out.status || 400, out.error);
  const sheets = out.sheets;
  // Same CSV safety as the daily export (fix #13): formula-injection
  // neutralized, BOM + CRLF so Excel opens it cleanly.
  const esc = v => { const t = String(v ?? ''); return `"${(/^\s*[=+\-@\t\r]/.test(t) ? "'" + t : t).replace(/"/g, '""')}"`; };
  if (sel.guard) {
    const dates = officialDates(sel);
    const head = ['EMPLOYEE NO.', 'EMPLOYEE NAME', 'DEPARTMENT', 'SHIFT'];
    for (const d of dates) for (const slot of ['AM IN', 'AM OUT', 'PM IN', 'PM OUT']) head.push(`${d} ${slot}`);
    head.push('DAYS PRESENT', 'TOTAL HOURS', 'TOTAL HOURS (HH:MM)');
    const lines = [head.map(esc).join(',')];
    for (const r of guardRows(sheets)) {
      const row = [r.employee.employee_no, r.employee.name, r.employee.department || '', r.shift || ''];
      for (const d of r.days) {
        if (d.label) row.push(d.label, '', '', '');
        else row.push(d.amIn, d.amOut, d.pmIn,
          d.pmOut + (d.extra.length ? d.extra.map(x => ` +${x.in}-${x.out || '...'}`).join('') : ''));
      }
      row.push(r.days_present, r.total_hours, r.total_hours_hm);
      lines.push(row.map(esc).join(','));
    }
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="SMC-GUARD-DTR-${sel.from}_to_${sel.to}.csv"`);
    return res.send('\uFEFF' + lines.join('\r\n'));
  }
  if (sel.hours) {
    const lines = [['EMPLOYEE NO.', 'EMPLOYEE NAME', 'DEPARTMENT', 'DAYS PRESENT', 'TOTAL HOURS', 'TOTAL HOURS (HH:MM)', 'TOTAL LATE (HH:MM)', 'TOTAL LATE (MINUTES)', 'LATE DAYS'].map(esc).join(',')];
    for (const r of hoursRows(sheets)) {
      lines.push([r.employee.employee_no, r.employee.name, r.employee.department || '',
        r.days_present, r.total_hours, r.total_hours_hm,
        r.total_late_hm, r.total_late_minutes, r.late_days].map(esc).join(','));
    }
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="SMC-TOTAL-HOURS-${sel.from}_to_${sel.to}.csv"`);
    return res.send('\uFEFF' + lines.join('\r\n'));
  }
  if (sel.logbook) {
    const dates = officialDates(sel);
    const head = ['EMPLOYEE NO.', 'EMPLOYEE NAME', 'DEPARTMENT'];
    for (const d of dates) for (const slot of ['AM IN', 'AM OUT', 'PM IN', 'PM OUT']) head.push(`${d} ${slot}`);
    const lines = [head.map(esc).join(',')];
    for (const r of logbookRows(sheets)) {
      const row = [r.employee.employee_no, r.employee.name, r.employee.department || ''];
      for (const d of r.days) {
        if (d.label) row.push(d.label, '', '', '');
        else row.push(d.amIn, d.amOut, d.pmIn,
          d.pmOut + (d.extra.length ? d.extra.map(x => ` +${x.in}-${x.out || '...'}`).join('') : ''));
      }
      lines.push(row.map(esc).join(','));
    }
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="SMC-LOGBOOK-DTR-${sel.from}_to_${sel.to}.csv"`);
    return res.send('\uFEFF' + lines.join('\r\n'));
  }
  if (sel.official) {
    const dates = officialDates(sel);
    const lines = [['EMPLOYEE ID','EMPLOYEE NAME','DEPARTMENT',...dates,'TOTAL DAYS PRESENT','OFFICIAL LEAVE','LWP'].map(esc).join(',')];
    for (const r of officialRows(sheets)) {
      lines.push([r.employee.employee_no, r.employee.name, r.employee.department || '',
        ...r.cells.map(c => c.code), r.totals.present, r.totals.official_leave, r.totals.lwp].map(esc).join(','));
    }
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="SMC-OFFICIAL-DTR-${sel.from}_to_${sel.to}.csv"`);
    return res.send('\uFEFF' + lines.join('\r\n'));
  }
  if (sel.summary) {
    const label = sel.isRange ? rangeLabel(sel.from, sel.to)
      : `${sel.month} ${sel.period === 'first' ? '1-15' : '16-end'}`;
    const lines = ['Employee No,Name,Department,Position,Type,Period,Days Present,Absent,Incomplete,Total Hours,Total Late (min)'];
    for (const row of rangeSummary(sheets)) {
      const e = row.employee, t = row.totals;
      lines.push([e.employee_no, e.name, e.department || '', e.position || '', e.type,
        label, t.present, t.absent, t.incomplete, t.hours, t.late_minutes || 0].map(esc).join(','));
    }
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${sel.isRange
      ? `SMC-DTR-${sel.from}_to_${sel.to}-summary`
      : `SMC-DTR-${sel.month}-${sel.period}`}.csv"`);
    return res.send('\uFEFF' + lines.join('\r\n'));
  }
  const lines = ['Employee No,Name,Department,Type,Period,Date,AM In,AM Out,PM In,PM Out,Declared Schedule,Time In,Time Out,Hours,Status,Late (min)'];
  for (const s of sheets) {
    const e = s.employee;
    for (const d of s.days) {
      if (!isFlexible(e)) {
        lines.push([e.employee_no, e.name, e.department || '', e.type, s.period_label, d.date, d.amIn || '', d.amOut || '', d.pmIn || '', d.pmOut || '', '', '', '', d.hours, d.status, d.late_minutes || 0].map(esc).join(','));
      } else if (d.pairs.length) {
        for (const p of d.pairs) {
          lines.push([e.employee_no, e.name, e.department || '', e.type, s.period_label, d.date, '', '', '', '', d.declared_shift ? `${d.declared_shift.name} ${d.declared_shift.label}` : (d.declared_blocks || []).map(b => b.label).join('; '), p.in || '', p.out || '', p.hours, d.status, 0].map(esc).join(','));
        }
      } else {
        lines.push([e.employee_no, e.name, e.department || '', e.type, s.period_label, d.date, '', '', '', '', d.declared_shift ? `${d.declared_shift.name} ${d.declared_shift.label}` : (d.declared_blocks || []).map(b => b.label).join('; '), '', '', 0, d.status, 0].map(esc).join(','));
      }
    }
  }
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${sel.isRange
    ? `SMC-DTR-${sel.from}_to_${sel.to}`
    : `SMC-DTR-${sel.month}${sel.period === 'month' ? '' : '-' + sel.period}`}.csv"`);
  res.send('\uFEFF' + lines.join('\r\n'));
}));

// My Attendance removed (fix #22): User role has no system access
// (account/QR only, login rejected). Old endpoints answer a clear 403.
const noSystemAccess = (req, res) =>
  err(res, 403, 'This account has no system access yet. It is for QR purposes only.');
router.get('/api/my/attendance', auth, noSystemAccess);
router.get('/api/my/dtr.csv', auth, noSystemAccess);

module.exports = router;
