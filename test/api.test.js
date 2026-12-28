'use strict';
process.env.NODE_ENV = 'test';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../src/app');

let server, base, adminToken, guardToken;
const ids = {}; const payloads = {};
const ph = (date, time) => new Date(`${date}T${time}+08:00`).toISOString();

async function req(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch (e) { data = text; }
  return { status: res.status, data, headers: res.headers };
}
async function clock(date, time) { await req('/api/test/clock', { method: 'POST', body: { now: ph(date, time) } }); }

before(async () => {
  server = await start(0);
  base = `http://127.0.0.1:${server.address().port}`;
  await clock('2026-12-16', '06:50:00'); // Wednesday
});
after(() => server.close());

test('health returns build id for frontend version check', async () => {
  const r = await req('/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.equal(r.data.build, '2026-12-21-fix50');
});

test('first open needs setup; create admin; specific login errors', async () => {
  let r = await req('/api/auth/status');
  assert.equal(r.data.needsSetup, true);
  r = await req('/api/auth/setup', { method: 'POST', body: { username: 'admin', password: 'admin123' } });
  assert.equal(r.status, 200); adminToken = r.data.token;
  r = await req('/api/auth/setup', { method: 'POST', body: { username: 'second', password: 'admin123' } });
  assert.equal(r.status, 403);
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'wrong-pass' } });
  assert.equal(r.status, 401); assert.match(r.data.error, /Wrong password/);
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'nobody', password: 'x123456' } });
  assert.equal(r.status, 401); assert.match(r.data.error, /No account was found/);
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'admin123' } });
  assert.equal(r.status, 200); adminToken = r.data.token;
});

test('create department and employees of each type', async () => {
  let r = await req('/api/departments', { method: 'POST', token: adminToken, body: { name: 'College' } });
  assert.equal(r.status, 200); ids.dept = r.data.id;
  const mk = async (employee_no, name, type, schedule) => {
    const out = await req('/api/employees', { method: 'POST', token: adminToken,
      body: { employee_no, name, department_id: ids.dept, type, schedule } });
    assert.equal(out.status, 200, JSON.stringify(out.data));
    return out.data.id;
  };
  ids.college = await mk('EMP-001', 'Test College Regular', 'regular', 'college');
  ids.hs = await mk('EMP-002', 'Test HS Regular', 'regular', 'hs');
  ids.absent = await mk('EMP-003', 'Test Absent Regular', 'regular', 'college');
  ids.parttime = await mk('EMP-004', 'Test Part Timer', 'parttime', 'flexible');
  ids.guard = await mk('EMP-005', 'Test Guard', 'guard', 'flexible');
  r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-001', name: 'Duplicate', type: 'regular', schedule: 'college' } });
  assert.equal(r.status, 409);
});

test('CSV import creates employees and departments', async () => {
  const csv = 'employee_no,name,department,type,schedule\nEMP-100,Imported Person,Registrar,regular,college\nEMP-001,Duplicate Row,College,regular,college';
  const r = await req('/api/employees/import', { method: 'POST', token: adminToken, body: { csv } });
  assert.equal(r.data.created, 1);
  assert.deepEqual(r.data.skipped, [{ employee_no: 'EMP-001', reason: 'Duplicate employee number' }]);
});

test('QR generate, regenerate invalidates old QR', async () => {
  let r = await req(`/api/employees/${ids.college}/qr`, { method: 'POST', token: adminToken });
  assert.match(r.data.payload, /^SMCHLI:DTR:EMP-001:[a-f0-9]+$/);
  assert.match(r.data.qrDataUrl, /^data:image\/png/);
  const oldPayload = r.data.payload;
  r = await req(`/api/employees/${ids.college}/qr`, { method: 'POST', token: adminToken });
  payloads.college = r.data.payload;
  assert.notEqual(payloads.college, oldPayload);
  const scanOld = await req('/api/scan', { method: 'POST', token: adminToken, body: { payload: oldPayload } });
  assert.equal(scanOld.status, 400);
  assert.match(scanOld.data.error, /revoked/);
  for (const key of ['hs', 'parttime', 'guard']) {
    const out = await req(`/api/employees/${ids[key]}/qr`, { method: 'POST', token: adminToken });
    payloads[key] = out.data.payload;
  }
});

test('guard account; guard token blocked from admin APIs', async () => {
  // Fix #23: NO auto account — guard employee has none until the
  // Superuser creates one manually and links it.
  let r = await req('/api/users', { token: adminToken });
  assert.ok(!r.data.some(u => u.employee_id === ids.guard), 'no auto guard account');
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'EMP-005', password: 'guard123' } });
  assert.equal(r.status, 401); assert.match(r.data.error, /No account was found/);
  r = await req('/api/users', { method: 'POST', token: adminToken,
    body: { username: 'EMP-005', password: 'guard123', role: 'guard', employee_id: ids.guard } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.role, 'guard');
  r = await req('/api/users', { method: 'POST', token: adminToken,
    body: { username: 'guard2', password: 'guard123', role: 'guard', employee_id: ids.college } });
  assert.equal(r.status, 400); // must link to guard-type employee
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'EMP-005', password: 'guard123' } });
  assert.equal(r.status, 200); guardToken = r.data.token;
  for (const path of ['/api/employees', '/api/attendance', '/api/settings', '/api/dashboard', '/api/dtr', '/api/users', '/api/departments']) {
    const out = await req(path, { token: guardToken });
    assert.equal(out.status, 403, `${path} should be 403 for guard, got ${out.status}`);
  }
});

test('employee scan before guard check-in is rejected; guard check-in works', async () => {
  await clock('2026-12-16', '06:55:00');
  let r = await req('/api/scan', { method: 'POST', token: adminToken, body: { payload: payloads.college } });
  assert.equal(r.status, 403);
  assert.match(r.data.error, /No guard on duty/);
  r = await req('/api/scan', { method: 'POST', token: guardToken, body: { payload: payloads.guard } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.guardCheckIn, true);
  assert.match(r.data.action, /Guard Duty Time In/);
  const s = await req('/api/scan/status', { token: guardToken });
  assert.equal(s.data.guardOnDuty.name, 'Test Guard');
});

test('AM in after schedule start (HS 7:12), duplicate scan rejected', async () => {
  await clock('2026-12-16', '07:12:00');
  let r = await req('/api/scan', { method: 'POST', token: guardToken, body: { payload: payloads.hs } });
  assert.equal(r.data.action, 'AM Time In');
  await clock('2026-12-16', '07:58:00');
  r = await req('/api/scan', { method: 'POST', token: guardToken, body: { payload: payloads.college } });
  assert.equal(r.data.action, 'AM Time In');
  await clock('2026-12-16', '07:58:30');
  r = await req('/api/scan', { method: 'POST', token: guardToken, body: { payload: payloads.college } });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /Duplicate scan/);
});

test('part-time flexible pairs', async () => {
  for (const time of ['09:00:00', '10:30:00', '13:00:00', '14:00:00']) {
    await clock('2026-12-16', time);
    const r = await req('/api/scan', { method: 'POST', token: guardToken, body: { payload: payloads.parttime } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.match(r.data.action, /Time (In|Out) #\d/); // flexible pair number (fix #21)
    assert.equal(r.data.employee.type, 'parttime');
    assert.equal(r.data.employee.schedule_mode, 'flexible');
  }
});

test('regular full day scans; credited hours capped at 8', async () => {
  for (const [time, action] of [['12:01:00', 'AM Time Out'], ['12:59:00', 'PM Time In'], ['17:02:00', 'PM Time Out']]) {
    await clock('2026-12-16', time);
    const r = await req('/api/scan', { method: 'POST', token: guardToken, body: { payload: payloads.college } });
    assert.equal(r.data.action, action, JSON.stringify(r.data));
  }
  const r = await req('/api/attendance?date=2026-12-16', { token: adminToken });
  const byNo = Object.fromEntries(r.data.rows.map(row => [row.employee.employee_no, row]));
  assert.equal(byNo['EMP-001'].day.hours, 8); // 8.1 actual, capped
  assert.equal(byNo['EMP-001'].day.status, 'present');
  assert.equal(byNo['EMP-002'].day.status, 'incomplete'); // AM In only, no Out yet
  assert.equal(byNo['EMP-002'].day.late_minutes, 0); // HS 7:12 before 7:15 start (fix #39)
  assert.equal(byNo['EMP-004'].day.hours, 2.5);
  assert.equal(byNo['EMP-004'].day.pairs.length, 2);
  const dash = await req('/api/dashboard', { token: adminToken });
  assert.equal(typeof dash.data.late, 'number'); // fix #39 late count
  assert.ok(dash.data.noLog >= 1); // absent regular has zero logs
  assert.ok(dash.data.present >= 3);
  assert.equal(dash.data.guardOnDuty.name, 'Test Guard');
});

test('absent on past weekday and Saturday, Sunday not absent, holiday range excludes absence', async () => {
  let r = await req('/api/attendance?date=2026-12-15', { token: adminToken }); // Tuesday, no logs
  let row = r.data.rows.find(x => x.employee.employee_no === 'EMP-003');
  assert.equal(row.day.status, 'absent');
  r = await req('/api/attendance?date=2026-12-12', { token: adminToken }); // past Saturday = working day (fix #15)
  row = r.data.rows.find(x => x.employee.employee_no === 'EMP-003');
  assert.equal(row.day.status, 'absent');
  r = await req('/api/attendance?date=2026-12-13', { token: adminToken }); // Sunday only off
  row = r.data.rows.find(x => x.employee.employee_no === 'EMP-003');
  assert.equal(row.day.status, 'weekend');
  r = await req('/api/holidays', { method: 'POST', token: adminToken,
    body: { name: 'Christmas Break', start_date: '2026-12-21', end_date: '2026-12-25' } });
  assert.equal(r.status, 200);
  await clock('2026-12-28', '09:00:00'); // after the break
  r = await req('/api/attendance?date=2026-12-21', { token: adminToken }); // Monday inside break
  row = r.data.rows.find(x => x.employee.employee_no === 'EMP-003');
  assert.equal(row.day.status, 'holiday');
  await clock('2026-12-16', '17:05:00');
});

test('admin fix log requires reason and writes audit entry', async () => {
  let r = await req('/api/attendance?date=2026-12-16', { token: adminToken });
  const hs = r.data.rows.find(x => x.employee.employee_no === 'EMP-002');
  const amIn = hs.logs.find(l => l.slot === 'am_in');
  r = await req(`/api/attendance/logs/${amIn.id}`, { method: 'PUT', token: adminToken,
    body: { at: '2026-12-16T06:58', reason: '' } });
  assert.equal(r.status, 400);
  r = await req(`/api/attendance/logs/${amIn.id}`, { method: 'PUT', token: adminToken,
    body: { at: '2026-12-16T06:58', reason: 'Scanner clock verified with logbook' } });
  assert.equal(r.status, 200);
  r = await req('/api/attendance?date=2026-12-16', { token: adminToken });
  assert.equal(r.data.rows.find(x => x.employee.employee_no === 'EMP-002').day.amIn, '6:58 AM');
  r = await req('/api/audit', { token: adminToken });
  assert.ok(r.data.some(a => a.action === 'log_edit' && /logbook/.test(a.details)));
  // orphan Out manual add rejected
  r = await req('/api/attendance/logs', { method: 'POST', token: adminToken,
    body: { employee_id: ids.absent, at: '2026-12-16T12:00', slot: 'am_out', reason: 'test' } });
  assert.equal(r.status, 409);
});

test('DTR month data and CSV export agree with attendance', async () => {
  let r = await req(`/api/dtr?month=2026-12&employee_id=${ids.college}`, { token: adminToken });
  assert.equal(r.data.sheets.length, 1);
  const sheet = r.data.sheets[0];
  assert.equal(sheet.days.length, 31);
  const dec16 = sheet.days.find(d => d.date === '2026-12-16');
  assert.equal(dec16.hours, 8);
  assert.equal(dec16.amIn, '7:58 AM');
  assert.equal(sheet.days.find(d => d.date === '2026-12-21').status, 'holiday');
  r = await req('/api/dtr.csv?month=2026-12', { token: adminToken });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/csv/);
  assert.match(r.data, /Employee No,Name/);
  assert.match(r.data, /EMP-001.*2026-12-16.*7:58 AM/);
  r = await req('/api/dtr.csv?month=2026-12', { token: guardToken });
  assert.equal(r.status, 403);
});

test('end duty records guard time out; scans then rejected', async () => {
  await clock('2026-12-16', '17:10:00');
  let r = await req('/api/scan/end-duty', { method: 'POST', token: guardToken });
  assert.equal(r.status, 200);
  assert.match(r.data.action, /Guard Duty Time Out/);
  r = await req('/api/attendance?date=2026-12-16', { token: adminToken });
  const guard = r.data.rows.find(x => x.employee.employee_no === 'EMP-005');
  assert.equal(guard.day.pairs.length, 1);
  assert.ok(guard.day.hours > 10);
  await clock('2026-12-16', '17:15:00');
  r = await req('/api/scan', { method: 'POST', token: guardToken, body: { payload: payloads.parttime } });
  assert.equal(r.status, 403);
});

test('deactivated employee cannot scan; deactivated account cannot log in', async () => {
  await req(`/api/employees/${ids.parttime}/active`, { method: 'POST', token: adminToken, body: { active: false } });
  await clock('2026-12-17', '06:55:00');
  let r = await req('/api/scan', { method: 'POST', token: guardToken, body: { payload: payloads.guard } });
  assert.equal(r.status, 200); // guard back on duty next day
  r = await req('/api/scan', { method: 'POST', token: guardToken, body: { payload: payloads.parttime } });
  assert.equal(r.status, 403);
  assert.match(r.data.error, /inactive/);
  const users = await req('/api/users', { token: adminToken });
  const guardUser = users.data.find(u => u.username === 'EMP-005');
  await req(`/api/users/${guardUser.id}/active`, { method: 'POST', token: adminToken, body: { active: false } });
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'EMP-005', password: 'guard123' } });
  assert.equal(r.status, 403);
  // Fix #18: deactivation also kills the already-issued token at once
  r = await req('/api/scan/status', { token: guardToken });
  assert.equal(r.status, 401);
  // Reactivate + fresh login so later guard-403 tests keep working
  await req(`/api/users/${guardUser.id}/active`, { method: 'POST', token: adminToken, body: { active: true } });
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'EMP-005', password: 'guard123' } });
  assert.equal(r.status, 200); guardToken = r.data.token;
});

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';

test('setup confirm-password mismatch is rejected', async () => {
  const r = await req('/api/auth/setup', { method: 'POST',
    body: { username: 'another', password: 'secret123', confirm_password: 'secret999' } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /do not match/);
});

test('verify-password: correct 200, wrong 401, guard token 403', async () => {
  let r = await req('/api/auth/verify-password', { method: 'POST', token: adminToken, body: { password: 'admin123' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  r = await req('/api/auth/verify-password', { method: 'POST', token: adminToken, body: { password: 'wrong-pass' } });
  assert.equal(r.status, 401);
  r = await req('/api/auth/verify-password', { method: 'POST', token: guardToken, body: { password: 'guard123' } });
  assert.equal(r.status, 403);
  r = await req('/api/auth/verify-password', { method: 'POST', body: { password: 'admin123' } });
  assert.equal(r.status, 401);
});

test('employee photo: valid stored and returned, invalid and oversize rejected, update/remove', async () => {
  let r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-200', name: 'Test Photo Person', type: 'regular', schedule: 'college', photo: TINY_PNG } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.photo, TINY_PNG);
  ids.photo = r.data.id;
  r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-201', name: 'Bad Photo', type: 'regular', schedule: 'college',
      photo: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' } });
  assert.equal(r.status, 400);
  r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-202', name: 'Huge Photo', type: 'regular', schedule: 'college',
      photo: 'data:image/png;base64,' + 'A'.repeat(2 * 1024 * 1024) } });
  assert.equal(r.status, 400);
  // QR card response carries the photo
  r = await req(`/api/employees/${ids.photo}/qr`, { method: 'POST', token: adminToken });
  assert.equal(r.data.employee.photo, TINY_PNG);
  const photoPayload = r.data.payload;
  // Scan confirmation carries the photo (guard checked in on 2026-12-17 above)
  await clock('2026-12-17', '07:00:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken, body: { payload: photoPayload } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.employee.photo, TINY_PNG);
  // Remove, then set again via update
  r = await req(`/api/employees/${ids.photo}`, { method: 'PUT', token: adminToken,
    body: { employee_no: 'EMP-200', name: 'Test Photo Person', type: 'regular', schedule: 'college', photo: null } });
  assert.equal(r.status, 200);
  assert.ok(!r.data.photo);
  r = await req(`/api/employees/${ids.photo}`, { method: 'PUT', token: adminToken,
    body: { employee_no: 'EMP-200', name: 'Test Photo Person', type: 'regular', schedule: 'college', photo: 'not-a-data-url' } });
  assert.equal(r.status, 400);
  r = await req(`/api/employees/${ids.photo}`, { method: 'PUT', token: adminToken,
    body: { employee_no: 'EMP-200', name: 'Test Photo Person', type: 'regular', schedule: 'college', photo: TINY_PNG } });
  assert.equal(r.status, 200);
  assert.equal(r.data.photo, TINY_PNG);
});

test('employees pagination params; no page param still returns array', async () => {
  let r = await req('/api/employees', { token: adminToken });
  assert.ok(Array.isArray(r.data));
  const total = r.data.length;
  r = await req('/api/employees?page=1&per_page=2', { token: adminToken });
  assert.equal(r.data.rows.length, 2);
  assert.equal(r.data.total, total);
  assert.equal(r.data.page, 1);
  assert.equal(r.data.per_page, 2);
  const page1Ids = r.data.rows.map(e => e.id);
  r = await req('/api/employees?page=2&per_page=2', { token: adminToken });
  assert.equal(r.data.rows.length, 2);
  assert.equal(r.data.page, 2);
  assert.ok(r.data.rows.every(e => !page1Ids.includes(e.id)));
  r = await req('/api/employees?page=1&per_page=2&search=Photo', { token: adminToken });
  assert.equal(r.data.total, 1);
  assert.equal(r.data.rows[0].employee_no, 'EMP-200');
});

test('attendance pagination params with status filter applied first', async () => {
  let r = await req('/api/attendance?date=2026-12-16&page=1&per_page=2', { token: adminToken });
  assert.equal(r.data.rows.length, 2);
  assert.ok(r.data.total >= 7);
  assert.equal(r.data.page, 1);
  assert.equal(r.data.per_page, 2);
  const firstIds = r.data.rows.map(x => x.employee.id);
  r = await req('/api/attendance?date=2026-12-16&page=2&per_page=2', { token: adminToken });
  assert.equal(r.data.rows.length, 2);
  assert.ok(r.data.rows.every(x => !firstIds.includes(x.employee.id)));
  r = await req('/api/attendance?date=2026-12-16&status=absent&page=1&per_page=1', { token: adminToken });
  assert.equal(r.data.rows.length, 1);
  assert.ok(r.data.total >= 2);
  assert.equal(r.data.rows[0].day.status, 'absent');
  // No page param keeps the original shape
  r = await req('/api/attendance?date=2026-12-16', { token: adminToken });
  assert.ok(Array.isArray(r.data.rows));
  assert.equal(r.data.rows.length, r.data.total);
});

test('audit limit/offset; default still returns array', async () => {
  let r = await req('/api/audit', { token: adminToken });
  assert.ok(Array.isArray(r.data));
  r = await req('/api/audit?limit=2&offset=0', { token: adminToken });
  assert.equal(r.data.rows.length, 2);
  assert.ok(r.data.total > 2);
  assert.equal(r.data.limit, 2);
  assert.equal(r.data.offset, 0);
  const firstIds = r.data.rows.map(a => a.id);
  r = await req('/api/audit?limit=2&offset=2', { token: adminToken });
  assert.equal(r.data.rows.length, 2);
  assert.ok(r.data.rows.every(a => !firstIds.includes(a.id)));
});


// ---------- Phase 2 ----------
test('dashboard setup counts; attendance present_all, department filter, summary, guard name', async () => {
  let r = await req('/api/dashboard', { token: adminToken });
  assert.deepEqual(Object.keys(r.data.setup).sort(),
    ['departments', 'employees', 'guardsReady', 'holidays', 'qrIssued']);
  assert.equal(r.data.setup.departments, 2); // College + Registrar (from import)
  assert.equal(r.data.setup.employees, 6); // active only (part-timer deactivated)
  assert.equal(r.data.setup.qrIssued, 4);
  assert.equal(r.data.setup.guardsReady, 1); // guard employee with QR (fix #47, no account needed)
  assert.equal(r.data.setup.holidays, 1);

  // 2026-12-16: 4 present (incl. incomplete HS), 3 absent, 1 incomplete
  r = await req('/api/attendance?date=2026-12-16', { token: adminToken });
  assert.deepEqual(r.data.summary, { present: 4, absent: 3, incomplete: 1, no_log: 3, leave: 0, late: 0, not_yet: 0, no_class: 0, total: 7 });
  r = await req('/api/attendance?date=2026-12-16&status=present_all', { token: adminToken });
  assert.equal(r.data.total, 4);
  assert.ok(r.data.rows.every(x => ['present', 'incomplete'].includes(x.day.status)));
  assert.equal(r.data.summary.present, 4);
  r = await req('/api/attendance?date=2026-12-16&status=incomplete', { token: adminToken });
  assert.equal(r.data.total, 1);
  assert.equal(r.data.rows[0].employee.employee_no, 'EMP-002');

  r = await req(`/api/attendance?date=2026-12-16&department_id=${ids.dept}`, { token: adminToken });
  assert.equal(r.data.total, 5);
  assert.ok(r.data.rows.every(x => x.employee.department === 'College'));
  assert.deepEqual(r.data.summary, { present: 4, absent: 1, incomplete: 1, no_log: 1, leave: 0, late: 0, not_yet: 0, no_class: 0, total: 5 });
  // Summary is over the filtered set before pagination slicing
  r = await req(`/api/attendance?date=2026-12-16&department_id=${ids.dept}&page=1&per_page=2`, { token: adminToken });
  assert.equal(r.data.rows.length, 2);
  assert.equal(r.data.summary.total, 5);

  r = await req('/api/attendance?date=2026-12-16', { token: adminToken });
  const college = r.data.rows.find(x => x.employee.employee_no === 'EMP-001');
  assert.equal(college.logs.find(l => l.slot === 'am_in').guard_name, 'Test Guard');
  assert.equal(college.logs.find(l => l.slot === 'am_in').recorded_by, 'Test Guard');
  const hs = r.data.rows.find(x => x.employee.employee_no === 'EMP-002');
  assert.equal(hs.logs.find(l => l.slot === 'am_in').recorded_by, 'manual'); // admin-edited above
});

test('employee position: create, update, CSV with and without position column, skipped reasons', async () => {
  let r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-210', name: 'Test Position Person', department_id: ids.dept,
      type: 'regular', schedule: 'college', position: 'Instructor' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.position, 'Instructor');
  const posId = r.data.id;
  r = await req(`/api/employees/${posId}`, { method: 'PUT', token: adminToken,
    body: { employee_no: 'EMP-210', name: 'Test Position Person', department_id: ids.dept,
      type: 'regular', schedule: 'college', position: 'Assistant Professor' } });
  assert.equal(r.data.position, 'Assistant Professor');

  const csv = [
    'employee_no,name,department,type,schedule,position',
    'EMP-211,Imported With Position,College,regular,college,Registrar Staff',
    'EMP-210,Duplicate Row,College,regular,college,Clerk',
    'EMP-212,,College,regular,college,Clerk',
    ',No Number Row,College,regular,college,Clerk',
  ].join('\n');
  r = await req('/api/employees/import', { method: 'POST', token: adminToken, body: { csv } });
  assert.equal(r.data.created, 1);
  assert.equal(r.data.skipped.length, 3);
  assert.deepEqual(r.data.skipped[0], { employee_no: 'EMP-210', reason: 'Duplicate employee number' });
  assert.match(r.data.skipped[1].reason, /Missing employee number or name/);
  assert.match(r.data.skipped[2].reason, /Missing employee number or name/);
  r = await req('/api/employees?search=EMP-211', { token: adminToken });
  assert.equal(r.data[0].position, 'Registrar Staff');

  // Old header without position still imports, position empty
  r = await req('/api/employees/import', { method: 'POST', token: adminToken,
    body: { csv: 'employee_no,name,department,type,schedule\nEMP-213,Old Style Import,College,regular,hs' } });
  assert.equal(r.data.created, 1);
  assert.deepEqual(r.data.skipped, []);
  r = await req('/api/employees?search=EMP-213', { token: adminToken });
  assert.ok(!r.data[0].position);
});

test('quincena summary first vs second half, department filter, summary CSV', async () => {
  await clock('2026-12-31', '18:00:00'); // month over, so absences are final
  let r = await req(`/api/dtr?month=2026-12&employee_id=${ids.college}&period=first`, { token: adminToken });
  assert.equal(r.data.period, 'first');
  assert.equal(r.data.summary.length, 1);
  assert.deepEqual(r.data.summary[0].totals, { present: 0, absent: 13, incomplete: 0, hours: 0, leave: 0, official_leave: 0, lwp: 0, late_minutes: 0, late_days: 0 }); // Mon-Sat, Sundays 6+13 off
  r = await req(`/api/dtr?month=2026-12&employee_id=${ids.college}&period=second`, { token: adminToken });
  // Dec 16 full day (8h capped); absent 17,18,19(Sat),26(Sat),28-31; Dec 21-25 holiday, Sun 20+27 off
  assert.deepEqual(r.data.summary[0].totals, { present: 1, absent: 8, incomplete: 0, hours: 8, leave: 0, official_leave: 0, lwp: 0, late_minutes: 0, late_days: 0 });

  r = await req(`/api/dtr?month=2026-12&period=second&department_id=${ids.dept}`, { token: adminToken });
  assert.ok(r.data.summary.length >= 5);
  assert.ok(r.data.summary.every(x => x.employee.department === 'College'));
  assert.ok(!r.data.summary.some(x => x.employee.employee_no === 'EMP-100')); // Registrar
  r = await req(`/api/dtr?month=2026-12&department_id=${ids.dept}`, { token: adminToken });
  assert.ok(r.data.sheets.every(x => x.employee.department === 'College'));

  r = await req('/api/dtr.csv?month=2026-12&period=second', { token: adminToken });
  assert.equal(r.status, 200);
  assert.match(r.data, /Employee No,Name,Department,Position,Type,Period,Days Present,Absent,Incomplete,Total Hours/);
  assert.match(r.data, /"EMP-001"[^]*"2026-12 16-end","1","8","0","8"/);
  r = await req('/api/dtr?month=2026-12&period=third', { token: adminToken });
  assert.equal(r.status, 400);
});

test('holiday edit and overlap validation on create and edit', async () => {
  let r = await req('/api/settings', { token: adminToken });
  const xmas = r.data.holidays.find(h => h.name === 'Christmas Break');
  assert.ok(xmas);
  r = await req('/api/holidays', { method: 'POST', token: adminToken,
    body: { name: 'Overlap Try', start_date: '2026-12-24', end_date: '2026-12-26' } });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /Christmas Break/);
  r = await req('/api/holidays', { method: 'POST', token: adminToken,
    body: { name: 'New Year', start_date: '2027-01-01', end_date: '2027-01-01' } });
  assert.equal(r.status, 200);
  const newYear = r.data;
  // Editing onto another holiday is rejected, naming the conflict
  r = await req(`/api/holidays/${xmas.id}`, { method: 'PUT', token: adminToken,
    body: { name: 'Christmas Break', start_date: '2026-12-21', end_date: '2027-01-01' } });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /New Year/);
  // Editing itself (same range, new name) is allowed — self excluded
  r = await req(`/api/holidays/${newYear.id}`, { method: 'PUT', token: adminToken,
    body: { name: "New Year's Day", start_date: '2027-01-01', end_date: '2027-01-01' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.name, "New Year's Day");
  // Normal edit works
  r = await req(`/api/holidays/${xmas.id}`, { method: 'PUT', token: adminToken,
    body: { name: 'Christmas Break', start_date: '2026-12-21', end_date: '2026-12-26' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.end_date, '2026-12-26');
  r = await req(`/api/holidays/${xmas.id}`, { method: 'PUT', token: adminToken,
    body: { name: 'Christmas Break', start_date: '2026-12-21', end_date: '2026-12-25' } });
  assert.equal(r.status, 200);
  r = await req('/api/holidays/99999', { method: 'PUT', token: adminToken,
    body: { name: 'Nope', start_date: '2027-02-01', end_date: '2027-02-01' } });
  assert.equal(r.status, 404);
  r = await req(`/api/holidays/${xmas.id}`, { method: 'PUT', token: adminToken,
    body: { name: 'Christmas Break', start_date: '2026-12-25', end_date: '2026-12-21' } });
  assert.equal(r.status, 400);
});

test('scan slot override: valid, duplicate, orphan, invalid-for-type, guard check-in ignores it', async () => {
  // Guard is still on duty from 2026-12-17 check-in.
  let r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-300', name: 'Test Override Regular', department_id: ids.dept,
      type: 'regular', schedule: 'college', position: 'Instructor' } });
  const regId = r.data.id;
  r = await req(`/api/employees/${regId}/qr`, { method: 'POST', token: adminToken });
  const regPayload = r.data.payload;
  await clock('2026-12-17', '07:10:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken, body: { payload: regPayload } });
  assert.equal(r.data.action, 'AM Time In');
  // At 1:05 PM auto would record PM In; override records the missed AM Out
  await clock('2026-12-17', '13:05:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken,
    body: { payload: regPayload, slot_override: 'am_out' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.action, 'AM Time Out');
  await clock('2026-12-17', '13:10:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken,
    body: { payload: regPayload, slot_override: 'am_out' } });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /already has AM Time Out/);
  await clock('2026-12-17', '13:15:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken,
    body: { payload: regPayload, slot_override: 'pm_out' } });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /without PM Time In/);
  await clock('2026-12-17', '13:20:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken,
    body: { payload: regPayload, slot_override: 'in' } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /fixed schedule/);
  await clock('2026-12-17', '13:22:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken,
    body: { payload: regPayload, slot_override: 'bogus' } });
  assert.equal(r.status, 400);

  r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-301', name: 'Test Override Parttime', type: 'parttime', schedule: 'flexible' } });
  const ptId = r.data.id;
  r = await req(`/api/employees/${ptId}/qr`, { method: 'POST', token: adminToken });
  const ptPayload = r.data.payload;
  await clock('2026-12-17', '13:25:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken,
    body: { payload: ptPayload, slot_override: 'am_in' } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Time In or Time Out/);
  await clock('2026-12-17', '13:30:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken,
    body: { payload: ptPayload, slot_override: 'out' } });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /no matching Time In/);
  await clock('2026-12-17', '13:35:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken,
    body: { payload: ptPayload, slot_override: 'in' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.action, 'Time In #1');
  await clock('2026-12-17', '13:40:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken,
    body: { payload: ptPayload, slot_override: 'in' } });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /already timed in/);
  await clock('2026-12-17', '13:45:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken,
    body: { payload: ptPayload, slot_override: 'out' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.action, 'Time Out #1');

  // Guard check-in ignores the override selector
  await clock('2026-12-17', '13:50:00');
  r = await req('/api/scan/end-duty', { method: 'POST', token: adminToken });
  assert.equal(r.status, 200);
  await clock('2026-12-17', '13:55:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken,
    body: { payload: payloads.guard, slot_override: 'am_in' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.guardCheckIn, true);
});

test('positions: list/add/duplicate case-insensitive, auto-add via employee + CSV, guard blocked', async () => {
  // Positions used by earlier employee/CSV tests were auto-added to the list.
  let r = await req('/api/positions', { token: adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const names = r.data.map(p => p.name);
  assert.ok(names.includes('Instructor'), JSON.stringify(names));
  assert.ok(names.includes('Registrar Staff'), JSON.stringify(names));

  // Add a new position
  r = await req('/api/positions', { method: 'POST', token: adminToken, body: { name: '  Guidance Counselor  ' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.name, 'Guidance Counselor');
  assert.equal(r.data.created, true);

  // Duplicate with different case returns existing, no error, no second row
  r = await req('/api/positions', { method: 'POST', token: adminToken, body: { name: 'guidance counselor' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.name, 'Guidance Counselor');
  assert.equal(r.data.created, false);
  r = await req('/api/positions', { token: adminToken });
  assert.equal(r.data.filter(p => p.name.toLowerCase() === 'guidance counselor').length, 1);

  // Empty name rejected
  r = await req('/api/positions', { method: 'POST', token: adminToken, body: { name: '   ' } });
  assert.equal(r.status, 400);

  // Employee create with a brand-new position auto-adds it (canonical spelling kept)
  r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-401', name: 'Test Librarian', department_id: ids.dept,
      type: 'regular', schedule: 'college', position: 'Librarian' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.position, 'Librarian');
  r = await req('/api/positions', { token: adminToken });
  assert.ok(r.data.some(p => p.name === 'Librarian'));

  // Employee create with differently-cased existing position uses canonical name
  r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-402', name: 'Test Librarian Two', department_id: ids.dept,
      type: 'regular', schedule: 'college', position: 'librarian' } });
  assert.equal(r.data.position, 'Librarian');

  // CSV import adds new positions from rows
  r = await req('/api/employees/import', { method: 'POST', token: adminToken,
    body: { csv: 'employee_no,name,department,type,schedule,position\nEMP-403,Imported Nurse,College,regular,college,School Nurse' } });
  assert.equal(r.data.created, 1);
  r = await req('/api/positions', { token: adminToken });
  assert.ok(r.data.some(p => p.name === 'School Nurse'));

  // Guard token blocked from both positions endpoints
  r = await req('/api/positions', { token: guardToken });
  assert.equal(r.status, 403);
  r = await req('/api/positions', { method: 'POST', token: guardToken, body: { name: 'Hacker' } });
  assert.equal(r.status, 403);
});

test('auth/status never 401s: no token, garbage token, deactivated user, valid token', async () => {
  // No token
  let r = await req('/api/auth/status');
  assert.equal(r.status, 200);
  assert.equal(r.data.needsSetup, false);
  assert.equal(r.data.user, null);

  // Garbage token (stale/expired session in localStorage)
  r = await req('/api/auth/status', { token: 'not.a.real.token' });
  assert.equal(r.status, 200);
  assert.equal(r.data.needsSetup, false);
  assert.equal(r.data.user, null);

  // Deactivated account: status yields user:null and the token is dead
  const users2 = await req('/api/users', { token: adminToken });
  const g2 = users2.data.find(u => u.username === 'EMP-005');
  await req(`/api/users/${g2.id}/active`, { method: 'POST', token: adminToken, body: { active: false } });
  r = await req('/api/auth/status', { token: guardToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.user, null);
  await req(`/api/users/${g2.id}/active`, { method: 'POST', token: adminToken, body: { active: true } });
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'EMP-005', password: 'guard123' } });
  guardToken = r.data.token;

  // Valid token returns the signed-in user, login-response shape + id
  r = await req('/api/auth/status', { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.needsSetup, false);
  assert.equal(r.data.user.username, 'admin');
  assert.equal(r.data.user.role, 'superuser');
  assert.ok(r.data.user.id);
  assert.equal(r.data.user.employee_id, null);
});

test('employees status filter: active/inactive counts, invalid ignored', async () => {
  const all = await req('/api/employees', { token: adminToken });
  assert.equal(all.status, 200);
  const active = await req('/api/employees?status=active', { token: adminToken });
  const inactive = await req('/api/employees?status=inactive', { token: adminToken });
  assert.ok(active.data.every(e => e.active));
  assert.ok(inactive.data.every(e => !e.active));
  assert.ok(inactive.data.length >= 1); // part-timer deactivated earlier
  assert.equal(active.data.length + inactive.data.length, all.data.length);

  // Invalid status value is ignored, not an error
  const bogus = await req('/api/employees?status=bogus', { token: adminToken });
  assert.equal(bogus.status, 200);
  assert.equal(bogus.data.length, all.data.length);

  // Filter applies before pagination totals
  const paged = await req('/api/employees?status=inactive&page=1&per_page=25', { token: adminToken });
  assert.equal(paged.data.total, inactive.data.length);
});

test('view existing QR: no regenerate, scan still works, encrypted at rest, legacy 409, none 404, guard 403', async () => {
  const { getPool } = require('../src/db');
  const mk = async (no, name) => (await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: no, name, department_id: ids.dept, type: 'regular', schedule: 'college' } })).data.id;
  ids.viewQr = await mk('EMP-500', 'View Qr Person');
  ids.noQr = await mk('EMP-501', 'No Qr Person');
  ids.legacyQr = await mk('EMP-502', 'Legacy Qr Person');

  // No QR yet -> 404; guard token -> 403
  let r = await req(`/api/employees/${ids.noQr}/qr`, { token: adminToken });
  assert.equal(r.status, 404);
  assert.match(r.data.error, /No QR issued yet/);
  r = await req(`/api/employees/${ids.viewQr}/qr`, { token: guardToken });
  assert.equal(r.status, 403);

  // Generate, then view repeatedly — same card, raw payload never returned
  r = await req(`/api/employees/${ids.viewQr}/qr`, { method: 'POST', token: adminToken });
  assert.equal(r.status, 200);
  const payload = r.data.payload;
  const firstImg = r.data.qrDataUrl;
  r = await req(`/api/employees/${ids.viewQr}/qr`, { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.qrDataUrl, firstImg);
  assert.equal(r.data.payload, undefined);
  assert.equal(r.data.employee.employee_no, 'EMP-500');

  // Stored encrypted, not plaintext; list flags viewable without leaking enc
  const enc = (await getPool().query(
    `SELECT payload_enc FROM qr_credentials WHERE employee_id=$1`, [ids.viewQr])).rows[0].payload_enc;
  assert.ok(enc && enc.startsWith('v1.'));
  assert.ok(!enc.includes(payload));
  assert.ok(!enc.includes(payload.split(':').pop()));
  r = await req('/api/employees?search=EMP-500', { token: adminToken });
  assert.equal(r.data[0].has_qr, true);
  assert.equal(r.data[0].qr_viewable, true);
  assert.equal(r.data[0].payload_enc, undefined);

  // Viewing did not invalidate: original payload still scans
  await clock('2026-12-18', '07:50:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken, body: { payload: payloads.guard } });
  assert.equal(r.status, 200, JSON.stringify(r.data)); // guard check-in
  r = await req('/api/scan', { method: 'POST', token: adminToken, body: { payload } });
  assert.equal(r.status, 200, JSON.stringify(r.data));

  // Legacy credential (issued before View QR): payload_enc NULL -> 409
  r = await req(`/api/employees/${ids.legacyQr}/qr`, { method: 'POST', token: adminToken });
  assert.equal(r.status, 200);
  await getPool().query(`UPDATE qr_credentials SET payload_enc=NULL WHERE employee_id=$1`, [ids.legacyQr]);
  r = await req(`/api/employees/${ids.legacyQr}/qr`, { token: adminToken });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /before View QR existed/);
  r = await req('/api/employees?search=EMP-502', { token: adminToken });
  assert.equal(r.data[0].has_qr, true);
  assert.equal(r.data[0].qr_viewable, false);
  ids.viewQrPayload = payload;
  ids.viewQrImg = firstImg;
});

test('bulk print reuses existing QR; only legacy/none generate new', async () => {
  // Existing viewable QR printed as-is, identical image, twice
  let r = await req('/api/employees/qr/print', { method: 'POST', token: adminToken, body: { ids: [ids.viewQr] } });
  assert.equal(r.status, 200);
  assert.equal(r.data.reused, 1);
  assert.equal(r.data.generated, 0);
  assert.equal(r.data.cards[0].qrDataUrl, ids.viewQrImg);
  assert.equal(r.data.cards[0].payload, undefined);
  r = await req('/api/employees/qr/print', { method: 'POST', token: adminToken, body: { ids: [ids.viewQr] } });
  assert.equal(r.data.cards[0].qrDataUrl, ids.viewQrImg);

  // Original payload still valid after bulk prints (next day scan)
  await clock('2026-12-21', '07:50:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken, body: { payload: payloads.guard } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req('/api/scan', { method: 'POST', token: adminToken, body: { payload: ids.viewQrPayload } });
  assert.equal(r.status, 200, JSON.stringify(r.data));

  // Legacy + none generate; viewable reuses — counts accurate
  r = await req('/api/employees/qr/print', { method: 'POST', token: adminToken,
    body: { ids: [ids.viewQr, ids.legacyQr, ids.noQr] } });
  assert.equal(r.status, 200);
  assert.equal(r.data.reused, 1);
  assert.equal(r.data.generated, 2);
  assert.equal(r.data.cards.length, 3);
  // Legacy employee is viewable now
  r = await req(`/api/employees/${ids.legacyQr}/qr`, { token: adminToken });
  assert.equal(r.status, 200);
  assert.match(r.data.qrDataUrl, /^data:image\/png/);
});

test('inactive employee cannot generate QR; active still can', async () => {
  // ids.parttime was deactivated earlier in the suite
  let r = await req(`/api/employees/${ids.parttime}/qr`, { method: 'POST', token: adminToken });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /inactive.*Reactivate/i);
  r = await req(`/api/employees/${ids.viewQr}/qr`, { method: 'POST', token: adminToken });
  assert.equal(r.status, 200);
  assert.match(r.data.qrDataUrl, /^data:image\/png/);
});

test('print all_active: only active, reused/generated counts', async () => {
  const all = (await req('/api/employees', { token: adminToken })).data;
  const actives = all.filter(e => e.active);
  const inactives = all.filter(e => !e.active);
  assert.ok(inactives.length >= 1); // parttime
  const expectGenerated = actives.filter(e => !e.qr_viewable).length;
  let r = await req('/api/employees/qr/print', { method: 'POST', token: adminToken, body: { all_active: true } });
  assert.equal(r.status, 200);
  assert.equal(r.data.cards.length, actives.length);
  assert.equal(r.data.generated, expectGenerated);
  assert.equal(r.data.reused, actives.length - expectGenerated);
  const printedNos = r.data.cards.map(c => c.employee.employee_no);
  for (const e of inactives) assert.ok(!printedNos.includes(e.employee_no));
  // Second run: everything viewable now, all reused
  r = await req('/api/employees/qr/print', { method: 'POST', token: adminToken, body: { all_active: true } });
  assert.equal(r.data.generated, 0);
  assert.equal(r.data.reused, actives.length);
});

test('employees sorting: department desc, status, invalid ignored', async () => {
  let r = await req('/api/employees?sort=department&dir=desc', { token: adminToken });
  assert.equal(r.status, 200);
  const depts = r.data.map(e => (e.department || '').toLowerCase());
  assert.deepEqual(depts, [...depts].sort().reverse());
  r = await req('/api/employees?sort=status&dir=asc', { token: adminToken });
  const statuses = r.data.map(e => (e.active ? 'active' : 'inactive'));
  assert.deepEqual(statuses, [...statuses].sort());
  r = await req('/api/employees?sort=name&dir=desc', { token: adminToken });
  const names = r.data.map(e => e.name.toLowerCase());
  assert.deepEqual(names, [...names].sort().reverse());
  // Invalid sort ignored -> default name ascending
  r = await req('/api/employees?sort=evil;DROP&dir=sideways', { token: adminToken });
  assert.equal(r.status, 200);
  const def = r.data.map(e => e.name.toLowerCase());
  assert.deepEqual(def, [...def].sort());
});

test('employee attendance history: newest first, empty, 404, guard 403', async () => {
  // ids.college scanned several times earlier in the suite
  let r = await req(`/api/employees/${ids.college}/attendance`, { token: adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.employee.id, ids.college);
  assert.ok(r.data.logs.length >= 2);
  const stamps = r.data.logs.map(l => l.scanned_at);
  assert.deepEqual(stamps, [...stamps].sort().reverse()); // newest first
  for (const l of r.data.logs) {
    assert.ok(l.log_date && l.time && l.action && l.kind);
    assert.equal(l.payload, undefined);
    assert.equal(l.token_hash, undefined);
  }
  assert.ok(r.data.logs.some(l => l.guard_name)); // guard who recorded joined
  // Fresh employee: empty history, not an error
  r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-900', name: 'No Logs Yet', type: 'regular', schedule: 'college' } });
  assert.equal(r.status, 200);
  ids.noLogs = r.data.id;
  r = await req(`/api/employees/${ids.noLogs}/attendance`, { token: adminToken });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.logs, []);
  // Missing employee 404; guard token 403
  r = await req('/api/employees/999999/attendance', { token: adminToken });
  assert.equal(r.status, 404);
  r = await req(`/api/employees/${ids.college}/attendance`, { token: guardToken });
  assert.equal(r.status, 403);
});

test('delete employee: active or inactive, history cascades, clean delete works (fix #45)', async () => {
  // Active employee CAN be deleted now (no deactivate-first)
  let r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-901', name: 'Delete Me', type: 'regular', schedule: 'college' } });
  assert.equal(r.status, 200);
  const delId = r.data.id;
  // Issue QR while active, preview counts, then delete while ACTIVE
  r = await req(`/api/employees/${delId}/qr`, { method: 'POST', token: adminToken });
  assert.equal(r.status, 200);
  r = await req(`/api/employees/${delId}/delete-preview`, { token: adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.can_delete, true); assert.equal(r.data.counts.qr, 1);
  assert.equal(r.data.account_action, 'none');
  r = await req(`/api/employees/${delId}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const all = (await req('/api/employees', { token: adminToken })).data;
  assert.ok(!all.some(e => e.id === delId));
  r = await req(`/api/employees/${delId}/qr`, { token: adminToken });
  assert.equal(r.status, 404); // employee + QR gone
  // Employee WITH attendance history can be deleted too — preview
  // shows the log count that will cascade (not deleted here; later
  // tests still need ids.parttime).
  r = await req(`/api/employees/${ids.parttime}/delete-preview`, { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.can_delete, true);
  assert.ok(r.data.counts.attendance_logs > 0, 'history counted for cascade');
  // Fix #23: no auto account; a manually linked Guard account is
  // removed when the clean inactive employee is deleted.
  r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-902', name: 'Linked Guard', type: 'guard', schedule: 'flexible' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.account_username, null);
  r = await req('/api/users', { method: 'POST', token: adminToken,
    body: { username: 'EMP-902', password: 'guard123', role: 'guard', employee_id: r.data.id } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req('/api/employees?lite=1&search=EMP-902&page=1', { token: adminToken });
  assert.equal(r.data.rows[0].account_username, 'EMP-902');
  const linkedId = r.data.rows[0].id;
  r = await req(`/api/employees/${linkedId}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const usersAfter = await req('/api/users', { token: adminToken });
  assert.ok(!usersAfter.data.some(u => u.username === 'EMP-902'));
  // Guard token cannot delete; missing employee 404
  r = await req(`/api/employees/${ids.noLogs}`, { method: 'DELETE', token: guardToken });
  assert.equal(r.status, 403);
  r = await req('/api/employees/999999', { method: 'DELETE', token: adminToken });
  assert.equal(r.status, 404);
});

test('employees pagination per_page=10 respected (rows-per-page options)', async () => {
  const all = (await req('/api/employees', { token: adminToken })).data;
  const r = await req('/api/employees?page=1&per_page=10', { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.per_page, 10);
  assert.equal(r.data.total, all.length);
  assert.equal(r.data.rows.length, Math.min(10, all.length));
  const r100 = await req('/api/employees?page=1&per_page=100', { token: adminToken });
  assert.equal(r100.data.per_page, 100);
  assert.equal(r100.data.rows.length, all.length);
});

test('regression: no undefined shared page-size global across frontend batches (fix #9)', () => {
  // Fix #8 renamed the shared PER_PAGE global in Batch 1 and Attendance
  // (Batch 2) crashed with "PER_PAGE is not defined". Each page now owns
  // its page-size state; guard against the shared name creeping back.
  const fs = require('node:fs');
  const path = require('node:path');
  const jsDir = path.join(__dirname, '..', 'public', 'js');
  for (const file of fs.readdirSync(jsDir).filter(f => f.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(jsDir, file), 'utf8');
    assert.ok(!/\bPER_PAGE\b/.test(src), `${file} must not reference the removed PER_PAGE global`);
  }
  const batch2 = fs.readFileSync(path.join(jsDir, 'batch-2-attendance-dtr.js'), 'utf8');
  assert.match(batch2, /let attPerPage = 25;/);
  assert.match(batch2, /per_page: attPerPage/);
});

test('attendance pagination per_page=10 respected (rows-per-page options)', async () => {
  const r = await req('/api/attendance?date=2026-12-16&page=1&per_page=10', { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.per_page, 10);
  assert.ok(r.data.rows.length <= 10);
  const r100 = await req('/api/attendance?date=2026-12-16&page=1&per_page=100', { token: adminToken });
  assert.equal(r100.data.per_page, 100);
  assert.equal(r100.data.rows.length, r100.data.total);
});

test('attendance fix10: type filter, sorting, summary scope, day_info', async () => {
  await clock('2026-12-28', '09:00:00'); // Monday, after Christmas Break
  // Type filter (whitelist; invalid ignored)
  let r = await req('/api/attendance?date=2026-12-16&type=parttime', { token: adminToken });
  assert.ok(r.data.rows.length >= 1);
  assert.ok(r.data.rows.every(x => x.employee.type === 'parttime'));
  assert.ok(r.data.rows.some(x => x.employee.employee_no === 'EMP-004'));
  const all = await req('/api/attendance?date=2026-12-16', { token: adminToken });
  r = await req('/api/attendance?date=2026-12-16&type=bogus', { token: adminToken });
  assert.equal(r.data.total, all.data.total);
  // Summary follows department+type scope, not search/status
  r = await req('/api/attendance?date=2026-12-16&status=late', { token: adminToken });
  assert.equal(r.data.total, r.data.summary.late); // fix #39 late filter (badge, status stays Present)
  assert.equal(r.data.summary.total, all.data.summary.total);
  assert.equal(r.data.summary.present, all.data.summary.present);
  r = await req('/api/attendance?date=2026-12-16&search=EMP-001', { token: adminToken });
  assert.equal(r.data.summary.total, all.data.summary.total);
  r = await req('/api/attendance?date=2026-12-16&type=regular', { token: adminToken });
  assert.equal(r.data.summary.total, r.data.total); // no search/status: scope == rows
  assert.ok(r.data.summary.total < all.data.summary.total);
  // Sorting computed rows before pagination
  r = await req('/api/attendance?date=2026-12-16&sort=hours&dir=desc', { token: adminToken });
  const hours = r.data.rows.map(x => x.day.hours);
  assert.deepEqual(hours, [...hours].sort((a, b) => b - a));
  r = await req('/api/attendance?date=2026-12-16&sort=hours&dir=asc&page=1&per_page=2', { token: adminToken });
  assert.ok(r.data.rows[0].day.hours <= r.data.rows[1].day.hours);
  r = await req('/api/attendance?date=2026-12-16&sort=status&dir=asc', { token: adminToken });
  const statuses = r.data.rows.map(x => x.day.status);
  assert.deepEqual(statuses, [...statuses].sort());
  r = await req('/api/attendance?date=2026-12-16&sort=name&dir=desc', { token: adminToken });
  const names = r.data.rows.map(x => x.employee.name);
  assert.deepEqual(names, [...names].sort((a, b) => b.localeCompare(a)));
  r = await req('/api/attendance?date=2026-12-16&sort=bogus', { token: adminToken });
  assert.equal(r.status, 200); // invalid sort falls back to name
  // day_info: holiday range, weekend, future
  r = await req('/api/attendance?date=2026-12-21', { token: adminToken });
  assert.deepEqual(r.data.day_info, { date: '2026-12-21', weekday: 'Monday',
    is_weekend: false, is_sunday: false, holiday: 'Christmas Break', is_future: false });
  r = await req('/api/attendance?date=2026-12-19', { token: adminToken }); // Saturday works
  assert.equal(r.data.day_info.weekday, 'Saturday');
  assert.equal(r.data.day_info.is_weekend, false);
  r = await req('/api/attendance?date=2026-12-20', { token: adminToken }); // Sunday off
  assert.equal(r.data.day_info.weekday, 'Sunday');
  assert.equal(r.data.day_info.is_weekend, true);
  r = await req('/api/attendance?date=2026-12-29', { token: adminToken }); // clock is Dec 28
  assert.equal(r.data.day_info.is_future, true);
  assert.equal(r.data.day_info.holiday, null);
});

test('attendance fix10/16: missing labels, complete day after start is Present', async () => {
  // College regular, AM In 8:12 on a past day, no AM Out
  let r = await req('/api/attendance/logs', { method: 'POST', token: adminToken,
    body: { employee_id: ids.absent, at: '2026-12-15T08:12', slot: 'am_in', reason: 'fix10 test' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req('/api/attendance?date=2026-12-15', { token: adminToken });
  const row = r.data.rows.find(x => x.employee.employee_no === 'EMP-003');
  assert.equal(row.day.late_minutes, 0); // 8:12 within College 15m grace (fix #39)
  assert.equal(row.day.incomplete, true);
  assert.deepEqual(row.day.missing, ['AM Out']);
  // On-time employee: zero minutes, nothing missing
  r = await req('/api/attendance?date=2026-12-16', { token: adminToken });
  const college = r.data.rows.find(x => x.employee.employee_no === 'EMP-001');
  assert.equal(college.day.status, 'present');
  assert.deepEqual(college.day.missing, []);
  // Complete day with 8:12 AM In (after 8:00 start) = Present, no flag
  for (const [at, slot] of [['2026-12-14T08:12', 'am_in'], ['2026-12-14T12:00', 'am_out'],
      ['2026-12-14T13:00', 'pm_in'], ['2026-12-14T17:00', 'pm_out']]) {
    const add = await req('/api/attendance/logs', { method: 'POST', token: adminToken,
      body: { employee_id: ids.absent, at, slot, reason: 'fix16 complete day' } });
    assert.equal(add.status, 200, JSON.stringify(add.data));
  }
  r = await req('/api/attendance?date=2026-12-14', { token: adminToken });
  const full = r.data.rows.find(x => x.employee.employee_no === 'EMP-003');
  assert.equal(full.day.status, 'present');
  assert.equal(full.day.hours, 7.8);
  // Part-time open pair on a past day: missing Out
  r = await req('/api/attendance/logs', { method: 'POST', token: adminToken,
    body: { employee_id: ids.parttime, at: '2026-12-14T09:00', kind: 'in', reason: 'fix10 test' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req('/api/attendance?date=2026-12-14', { token: adminToken });
  const pt = r.data.rows.find(x => x.employee.employee_no === 'EMP-004');
  assert.equal(pt.day.incomplete, true);
  assert.deepEqual(pt.day.missing, ['Out']);
});

test('attendance fix11: export CSV/JSON, no_log chip alignment, picker search', async () => {
  // CSV export: all filtered rows, headers, filename
  let r = await req('/api/attendance/export?date=2026-12-16', { token: adminToken });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/csv/);
  assert.match(r.headers.get('content-disposition'), /attendance-2026-12-16\.csv/);
  const lines = r.data.replace(/^\uFEFF/, '').trim().split('\r\n');
  assert.equal(lines[0], 'Employee No,Name,Department,Type,AM In,AM Out,PM In,PM Out,Declared Schedule,Logs,Hours,Status,Late (min),Missing');
  const list = await req('/api/attendance?date=2026-12-16', { token: adminToken });
  assert.equal(lines.length - 1, list.data.total); // unpaginated, matches list
  assert.ok(lines.some(l => l.includes('"EMP-001"') && l.includes('"Test College Regular"')));
  // Filters apply to export (type + search + status)
  r = await req('/api/attendance/export?date=2026-12-16&type=parttime&format=json', { token: adminToken });
  assert.ok(r.data.rows.length >= 1);
  assert.ok(r.data.rows.every(x => x.employee.type === 'parttime'));
  assert.ok(r.data.rows.some(x => x.employee.employee_no === 'EMP-004'));
  r = await req('/api/attendance/export?date=2026-12-16&search=EMP-002', { token: adminToken });
  assert.equal(r.data.trim().split('\n').length - 1, 1);
  assert.ok(r.data.includes('"EMP-002"'));
  // format=json for print: rows + summary + day_info, same totals
  r = await req('/api/attendance/export?date=2026-12-16&format=json', { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.total, list.data.total);
  assert.deepEqual(r.data.summary, list.data.summary);
  assert.equal(r.data.day_info.weekday, 'Wednesday');
  // Guard blocked from export both formats
  r = await req('/api/attendance/export?date=2026-12-16', { token: guardToken });
  assert.equal(r.status, 403);
  r = await req('/api/attendance/export?date=2026-12-16&format=json', { token: guardToken });
  assert.equal(r.status, 403);
  // No log chip count == status=no_log filtered rows (zero logs that day)
  r = await req('/api/attendance?date=2026-12-16&status=no_log', { token: adminToken });
  assert.equal(r.data.total, list.data.summary.no_log);
  assert.ok(r.data.rows.every(x => x.logs.length === 0));
  r = await req(`/api/attendance?date=2026-12-16&department_id=${ids.dept}&status=no_log`, { token: adminToken });
  assert.equal(r.data.total, r.data.summary.no_log); // dept-scoped chip alignment
  assert.ok(r.data.total >= 1);
  assert.ok(r.data.rows.every(x => x.logs.length === 0 && x.employee.department === 'College'));
  // CSV escaping: comma + quotes in name
  r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-990', name: 'Test "Comma", Person', department_id: ids.dept, type: 'regular', schedule: 'college' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req('/api/attendance/export?date=2026-12-16&search=EMP-990', { token: adminToken });
  assert.ok(r.data.includes('"Test ""Comma"", Person"'), r.data);
  // Picker search API: active only, name/no search, paginated shape
  r = await req('/api/employees?search=EMP-001&status=active&page=1&per_page=20', { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.total, 1);
  assert.equal(r.data.rows[0].employee_no, 'EMP-001');
  r = await req('/api/employees?search=part%20timer&status=active&page=1&per_page=20', { token: adminToken });
  assert.ok(r.data.rows.every(e => e.active)); // deactivated part-timer excluded
  assert.ok(!r.data.rows.some(e => e.employee_no === 'EMP-004'));
});

test('fix12 static: A4 print, gesture-only audio, silent search renders', async () => {
  const fs = require('node:fs');
  const read = f => fs.readFileSync(__dirname + '/../' + f, 'utf8');
  const b0 = read('public/js/batch-0-core.js');
  const b1 = read('public/js/batch-1-dashboard-employees.js');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const css3 = read('public/css/batch-3-settings-terminal.css');
  const css0 = read('public/css/batch-0-base.css');
  // Build id in sync front/back
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
  // Every print path requests A4: named pages + assignments + daily window
  assert.match(css3, /@page\{size:A4 portrait;margin:12mm\}/);
  assert.match(css3, /@page a4-portrait\{size:A4 portrait;margin:12mm\}/);
  assert.match(css3, /@page a4-landscape\{size:A4 landscape;margin:12mm\}/);
  assert.match(css3, /\.qr-page,#printArea\{page:a4-portrait\}/);
  assert.match(css3, /@page dtr-a4\{size:A4 portrait;margin:10mm\}/);
  assert.match(css3, /\.sheet\{page:dtr-a4\}/);
  assert.match(css3, /\.official-dtr,\.logbook-dtr,\.guard-dtr\{page:a4-landscape\}/);
  assert.match(b2, /@page\{size:A4 landscape;margin:10mm;/); // daily attendance window
  // AudioContext created only in the gesture handler, never on terminal open
  assert.equal((b3.match(/new \(window\.AudioContext/g) || []).length, 1);
  assert.match(b3, /function unlockAudio\(\) \{[\s\S]*?new \(window\.AudioContext/);
  assert.match(b3, /addEventListener\('pointerdown', unlockAudio\)/);
  assert.match(b3, /addEventListener\('keydown', unlockAudio\)/);
  assert.ok(!/initAudio/.test(b3), 'old initAudio (called on terminal open) must be gone');
  const openTerminal = b3.slice(b3.indexOf('function openTerminal'), b3.indexOf('function closeTerminal'));
  assert.ok(!/AudioContext|unlockAudio\(\)/.test(openTerminal), 'openTerminal must not touch audio');
  assert.match(b3, /if \(!audioUnlocked \|\| !audioCtx\) return;/); // beep no-ops pre-gesture
  // No full-page loading blank in Employees/Attendance renders
  assert.ok(!/loading\(\)/.test(b1.slice(b1.indexOf('async function renderEmployees'), b1.indexOf('function employeeModalById'))));
  assert.ok(!/loading\(\)/.test(b2.slice(b2.indexOf('async function renderAttendance'), b2.indexOf('// ---------- daily export'))));
  // Partial results swaps + progress bar + suggestions wired both pages
  assert.match(b1, /renderEmployees\(\{ partial: true \}\)/);
  assert.match(b2, /renderAttendance\(\{ partial: true \}\)/);
  assert.match(b0, /function showProgress\(\)/);
  assert.match(css0, /#pageProgress\.on/);
  assert.match(b0, /function attachSearchSuggestions\(input, opts\)/);
  assert.match(b1, /attachSearchSuggestions\(\$\('#empSearch'\)/);
  assert.match(b2, /attachSearchSuggestions\(\$\('#attSearch'\)/);
  assert.match(b0, /per_page: 8/); // max 8 suggestions
  // Cross-batch regression guard (fix #9 lesson)
  for (const src of [b0, b1, b2, b3]) assert.ok(!/\bPER_PAGE\b/.test(src));
});

test('fix13 attendance finalization: validation, inactive, orphan, csv safety', async () => {
  await clock('2026-12-28', '18:00:00'); // Monday after break, day over
  // Invalid calendar date falls back to today; invalid status ignored
  let r = await req('/api/attendance?date=2026-02-31&status=bogus&page=99&per_page=10.9', { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.date, '2026-12-28');
  assert.ok(r.data.total > 0);
  assert.equal(r.data.per_page, 10);
  // Inactive part-timer (no logs today) not in rows/total
  assert.ok(!r.data.rows.some(x => x.employee.employee_no === 'EMP-004'));
  const all = await req('/api/attendance?date=2026-12-28', { token: adminToken });
  assert.ok(!all.data.rows.some(x => x.employee.employee_no === 'EMP-004'));
  // Future / invalid / orphan / out-before-in manual logs rejected
  const post = body => req('/api/attendance/logs', { method: 'POST', token: adminToken, body });
  r = await post({ employee_id: ids.absent, at: '2026-12-29T08:00', slot: 'am_in', reason: 'future' });
  assert.equal(r.status, 409); assert.match(r.data.error, /future/);
  r = await post({ employee_id: ids.absent, at: '2026-02-31T08:00', slot: 'am_in', reason: 'bad date' });
  assert.equal(r.status, 400);
  r = await post({ employee_id: ids.absent, at: '2026-12-28T12:00', slot: 'am_out', reason: 'orphan' });
  assert.equal(r.status, 409); assert.match(r.data.error, /without AM Time In/);
  r = await post({ employee_id: ids.absent, at: '2026-12-28T08:00', slot: 'am_in', reason: 123 });
  assert.equal(r.status, 400); // non-string reason, no crash
  r = await post({ employee_id: ids.absent, at: '2026-12-28T08:05', slot: 'am_in', reason: 'forgot card' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const amInId = r.data.id;
  r = await post({ employee_id: ids.absent, at: '2026-12-28T07:00', slot: 'am_out', reason: 'too early' });
  assert.equal(r.status, 409); assert.match(r.data.error, /must be after/);
  // Edit into a colliding slot day / future rejected; delete In with Out blocked
  r = await post({ employee_id: ids.absent, at: '2026-12-28T12:00', slot: 'am_out', reason: 'forgot card' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req(`/api/attendance/logs/${amInId}`, { method: 'DELETE', token: adminToken, body: { reason: 'wrong' } });
  assert.equal(r.status, 409); assert.match(r.data.error, /Delete the matching Time Out first/);
  r = await req(`/api/attendance/logs/${amInId}`, { method: 'PUT', token: adminToken,
    body: { at: '2026-12-29T08:00', reason: 'future edit' } });
  assert.equal(r.status, 409);
  // Part-time orphan Out rejected
  r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-991', name: '=Formula Person', department_id: ids.dept, type: 'parttime', schedule: 'flexible' } });
  assert.equal(r.status, 200);
  const ptId = r.data.id;
  r = await post({ employee_id: ptId, at: '2026-12-28T10:00', kind: 'out', reason: 'orphan' });
  assert.equal(r.status, 409); assert.match(r.data.error, /without a Time In/);
  // CSV formula injection neutralized + BOM
  r = await req('/api/attendance/export?date=2026-12-28&search=EMP-991', { token: adminToken });
  // (fetch text() strips the BOM; formula neutralization asserted below)
  assert.ok(r.data.includes('"\'=Formula Person"'), r.data);
  // Guard still blocked from log mutation
  r = await req('/api/attendance/logs', { method: 'POST', token: guardToken,
    body: { employee_id: ids.absent, at: '2026-12-28T13:00', slot: 'pm_in', reason: 'x' } });
  assert.equal(r.status, 403);
  await clock('2026-12-16', '17:05:00');
});

test('fix13 static: attendance finalization frontend guards', async () => {
  const fs = require('node:fs');
  const b2 = fs.readFileSync(__dirname + '/../public/js/batch-2-attendance-dtr.js', 'utf8');
  const att = b2.slice(b2.indexOf('async function renderAttendance'), b2.indexOf('// ---------- generate DTR'));
  assert.ok(!att.includes('Present only'), 'confusing duplicate status option removed');
  assert.ok(!/go\('attendance'\)/.test(att), 'add/fix/delete refresh in place, no full navigation');
  assert.match(att, /search-suggest:not\(\[hidden\]\)/); // auto-refresh pauses w/ suggestions
  assert.match(att, /No employees match these filters/);
  assert.match(att, /No active employees yet/);
});

test('fix14 DTR: bulk ids, validation, inactive individual, all-active, csv safety', async () => {
  await clock('2026-12-31', '18:00:00');
  // Bulk ids: dedupe, only those sheets, sorted by name
  let r = await req(`/api/dtr?month=2026-12&ids=${ids.hs},${ids.college},${ids.hs}`, { token: adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.count, 2);
  assert.deepEqual(r.data.sheets.map(s => s.employee.id).sort(), [ids.college, ids.hs].sort());
  // Bulk validation: bad token, nonexistent, over cap
  r = await req('/api/dtr?month=2026-12&ids=1,abc', { token: adminToken });
  assert.equal(r.status, 400); assert.match(r.data.error, /ids must be/);
  r = await req('/api/dtr?month=2026-12&ids=999999', { token: adminToken });
  assert.equal(r.status, 404); assert.match(r.data.error, /not found/);
  r = await req(`/api/dtr?month=2026-12&ids=${Array.from({ length: 201 }, (_, i) => i + 1).join(',')}`, { token: adminToken });
  assert.equal(r.status, 400); assert.match(r.data.error, /capped at 200/);
  // Invalid month/period/employee/department on both endpoints
  for (const path of ['/api/dtr?month=2026-13', '/api/dtr?month=Dec-2026', '/api/dtr.csv?month=2026-00',
    '/api/dtr?month=2026-12&period=third', '/api/dtr.csv?month=2026-12&period=third',
    '/api/dtr?month=2026-12&employee_id=abc']) {
    r = await req(path, { token: adminToken });
    assert.equal(r.status, 400, path);
  }
  r = await req('/api/dtr?month=2026-12&employee_id=999999', { token: adminToken });
  assert.equal(r.status, 404);
  r = await req('/api/dtr?month=2026-12&department_id=999999', { token: adminToken });
  assert.equal(r.status, 404); assert.match(r.data.error, /Department not found/);
  // Individual inactive employee still gets a sheet (part-timer deactivated earlier)
  r = await req(`/api/dtr?month=2026-12&employee_id=${ids.parttime}`, { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.sheets.length, 1);
  assert.equal(r.data.sheets[0].employee.active, false);
  // All Employees = active only (inactive part-timer excluded)
  r = await req('/api/dtr?month=2026-12', { token: adminToken });
  assert.equal(r.status, 200);
  assert.ok(!r.data.sheets.some(s => s.employee.employee_no === 'EMP-004'));
  assert.ok(r.data.sheets.every(s => s.employee.active));
  assert.equal(r.data.count, r.data.sheets.length);
  // Quincena Feb leap year: second half = 16-29 (2028), days counted right
  await clock('2028-03-01', '18:00:00'); // Feb over, absences final
  r = await req(`/api/dtr?month=2028-02&employee_id=${ids.college}&period=second`, { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.summary[0].totals.absent + r.data.summary[0].totals.present, 12); // Mon-Sat 16-29 Feb 2028, Sundays 20+27 off
  r = await req(`/api/dtr?month=2028-02&employee_id=${ids.college}`, { token: adminToken });
  assert.equal(r.data.sheets[0].days.length, 29);
  // CSV matches bulk selection + formula safety + BOM/CRLF (raw fetch for BOM)
  const emps = await req('/api/employees?search=EMP-991', { token: adminToken });
  const formulaId = emps.data[0].id;
  r = await req(`/api/dtr.csv?month=2026-12&ids=${formulaId}`, { token: adminToken });
  assert.equal(r.status, 200);
  assert.ok(r.data.includes('"\'=Formula Person"'), r.data.slice(0, 400));
  assert.ok(!r.data.includes('EMP-001'), 'bulk CSV only selected employees');
  assert.ok(r.data.includes('\r\n'), 'CRLF line endings');
  const raw = await fetch(`${base}/api/dtr.csv?month=2026-12&employee_id=${ids.college}`,
    { headers: { Authorization: 'Bearer ' + adminToken } });
  const buf = Buffer.from(await raw.arrayBuffer());
  assert.deepEqual([...buf.slice(0, 3)], [0xEF, 0xBB, 0xBF], 'UTF-8 BOM for Excel');
  // Guard blocked from DTR data + CSV + bulk
  for (const path of ['/api/dtr?month=2026-12', `/api/dtr?month=2026-12&ids=${ids.college}`, '/api/dtr.csv?month=2026-12']) {
    r = await req(path, { token: guardToken });
    assert.equal(r.status, 403, path);
  }
  await clock('2026-12-16', '17:05:00');
});

test('fix14 static: DTR chooser default, sub-views, A4 print guards', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const dtr = b2.slice(b2.indexOf('// ---------- generate DTR'));
  // Chooser is the default: mode starts null, four cards, no sheet fetch on landing
  assert.match(dtr, /mode: null/);
  for (const title of ['Official DTR', 'Time DTR', 'Logbook DTR']) { // fix #30 merged Individual/Bulk, All -> Logbook
    assert.ok(dtr.includes(title), title);
  }
  const landing = dtr.slice(dtr.indexOf('if (!dtrState.mode)'), dtr.indexOf('const mode = dtrState.mode'));
  assert.ok(!landing.includes('/api/dtr'), 'landing loads no sheets');
  assert.ok(!landing.includes('dtrSheetHtml'), 'landing renders no sheets');
  // Back breadcrumb, Generate-gated print/CSV, stale invalidation, preview cap prints all
  assert.match(dtr, /‹ Generate DTR/);
  assert.match(dtr, /Nothing generated yet/);
  assert.match(dtr, /Settings changed — Generate again/);
  assert.match(dtr, /sheet-overflow/);
  assert.match(dtr, /Print prints all/);
  // Old crash: quincena empty state referenced undefined sum/filtersActive
  assert.ok(!dtr.includes('filtersActive'), 'no undefined quincena empty-state vars');
  // A4 named pages still assigned (batch-3 print CSS) + chooser/controls hidden in print (batch-2)
  const css3 = read('public/css/batch-3-settings-terminal.css');
  assert.match(css3, /@page a4-portrait\{size:A4 portrait/);
  assert.match(css3, /@page a4-landscape\{size:A4 landscape/);
  assert.match(css3, /\.qr-page,#printArea\{page:a4-portrait\}/);
  assert.match(css3, /@page dtr-a4\{size:A4 portrait;margin:10mm\}/);
  assert.match(css3, /\.sheet\{page:dtr-a4\}/);
  assert.match(css3, /\.official-dtr,\.logbook-dtr,\.guard-dtr\{page:a4-landscape\}/);
  assert.match(css3, /\.sheet-overflow\{display:block!important\}/);
  const css2 = read('public/css/batch-2-attendance-dtr.css');
  assert.match(css2, /\.dtr-no-print.*display:none!important/s);
  assert.match(css2, /\.dtr-chooser\{display:grid/);
  // Cross-batch: no PER_PAGE anywhere in frontend
  for (const f of ['batch-0-core.js', 'batch-1-dashboard-employees.js', 'batch-2-attendance-dtr.js', 'batch-3-settings-terminal.js']) {
    assert.ok(!read('public/js/' + f).includes('PER_PAGE'), f);
  }
});

test('fix15: Saturday works, Sunday off, DTR whole-month/quincena period sheets', async () => {
  await clock('2026-12-31', '18:00:00');
  // Saturday incomplete counted like a weekday (Dec 5, 2026 = Saturday)
  let r = await req('/api/attendance/logs', { method: 'POST', token: adminToken,
    body: { employee_id: ids.absent, at: '2026-12-05T08:12', slot: 'am_in', reason: 'fix15 saturday' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req('/api/attendance?date=2026-12-05', { token: adminToken });
  let row = r.data.rows.find(x => x.employee.employee_no === 'EMP-003');
  assert.equal(row.day.weekend, false);
  assert.equal(row.day.late_minutes, 0); // 8:12 within College 15m grace (fix #39)
  assert.equal(row.day.incomplete, true);
  // Sunday: no absence, no incomplete
  r = await req('/api/attendance?date=2026-12-06', { token: adminToken });
  row = r.data.rows.find(x => x.employee.employee_no === 'EMP-003');
  assert.equal(row.day.status, 'weekend');
  assert.equal(row.day.incomplete, false);
  // Period sheets: first half only, label + totals include Saturdays
  r = await req(`/api/dtr?month=2026-12&employee_id=${ids.college}&view=sheets&period=first`, { token: adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.period, 'first');
  assert.equal(r.data.period_label, 'December 1\u201315, 2026');
  assert.equal(r.data.sheets[0].days.length, 15);
  assert.equal(r.data.sheets[0].days[4].date, '2026-12-05'); // Saturday
  assert.equal(r.data.sheets[0].days[4].status, 'absent');
  assert.equal(r.data.sheets[0].days[5].status, 'weekend'); // Sunday Dec 6
  assert.deepEqual(r.data.sheets[0].totals, { hours: 0, present: 0, absent: 13, incomplete: 0, leave: 0, official_leave: 0, lwp: 0, late_minutes: 0, late_days: 0 });
  r = await req(`/api/dtr?month=2026-12&employee_id=${ids.college}&view=sheets&period=second`, { token: adminToken });
  assert.equal(r.data.period_label, 'December 16\u201331, 2026');
  assert.equal(r.data.sheets[0].days.length, 16);
  assert.deepEqual(r.data.sheets[0].totals, { hours: 8, present: 1, absent: 8, incomplete: 0, leave: 0, official_leave: 0, lwp: 0, late_minutes: 0, late_days: 0 });
  // Whole month default unchanged
  r = await req(`/api/dtr?month=2026-12&employee_id=${ids.college}`, { token: adminToken });
  assert.equal(r.data.period, 'month');
  assert.equal(r.data.period_label, 'December 2026');
  assert.equal(r.data.sheets[0].days.length, 31);
  // Bulk period sheets
  r = await req(`/api/dtr?month=2026-12&ids=${ids.college},${ids.hs}&view=sheets&period=first`, { token: adminToken });
  assert.equal(r.data.count, 2);
  assert.ok(r.data.sheets.every(s => s.days.length === 15 && s.period === 'first'));
  // Legacy quincena summary call still works; explicit summary too
  r = await req(`/api/dtr?month=2026-12&employee_id=${ids.college}&period=first`, { token: adminToken });
  assert.ok(Array.isArray(r.data.summary));
  r = await req(`/api/dtr?month=2026-12&employee_id=${ids.college}&view=summary&period=first`, { token: adminToken });
  assert.ok(Array.isArray(r.data.summary));
  // Invalid period/view
  for (const path of ['/api/dtr?month=2026-12&period=third', '/api/dtr?month=2026-12&view=bogus',
    '/api/dtr.csv?month=2026-12&view=sheets&period=third']) {
    r = await req(path, { token: adminToken });
    assert.equal(r.status, 400, path);
  }
  // Period CSV: only first-half dates, period label column, filename suffix
  const raw = await fetch(`${base}/api/dtr.csv?month=2026-12&employee_id=${ids.college}&view=sheets&period=first`,
    { headers: { Authorization: 'Bearer ' + adminToken } });
  assert.equal(raw.status, 200);
  assert.match(raw.headers.get('content-disposition'), /SMC-DTR-2026-12-first\.csv/);
  const csv = await raw.text();
  assert.ok(csv.includes('December 1\u201315, 2026'));
  assert.ok(csv.includes('2026-12-15'));
  assert.ok(!csv.includes('2026-12-16'), 'no second-half rows in first-half CSV');
  await clock('2026-12-16', '17:05:00');
});

test('fix15 static: compact A4 sheet, period select, Sunday labels', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const css2 = read('public/css/batch-2-attendance-dtr.css');
  assert.match(css2, /#main \.sheet\{width:min\(794px,100%\)/);
  assert.match(css2, /#main \.sheet\{width:100%;max-width:none;padding:0;font-size:10\.5px;line-height:1\.25\}/);
  assert.match(css2, /#main \.sheet th,#main \.sheet td\{padding:2\.5px 6px;font-size:10\.5px/);
  assert.match(css2, /#main \.sheet \.sheet-logo\{width:38px/);
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  // Fix #24 replaced Month/Year/Period dropdowns with a calendar
  // date-range; Whole Month / Quincena halves live on as presets.
  assert.match(b2, /dtrRangeBtn/);
  assert.ok(!b2.includes('dtrSheetPeriodSel') && !b2.includes('dtrMonthSel'));
  const b0cal = read('public/js/batch-0-core.js');
  assert.match(b0cal, /Whole Month/);
  assert.match(b0cal, /Quincena 1–15/);
  assert.match(b0cal, /Quincena 16–End/);
  assert.ok(!b2.includes("'Weekend'") && !b2.includes('>Weekend<'), 'Sunday label, not Weekend');
  assert.ok(read('src/compute.js').includes('const weekend = wd === 0;'));
  for (const f of ['batch-0-core.js', 'batch-1-dashboard-employees.js', 'batch-2-attendance-dtr.js', 'batch-3-settings-terminal.js']) {
    assert.ok(!read('public/js/' + f).includes('PER_PAGE'), f);
  }
});

test('fix16/39 static: late is a badge, never a status', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  // Status stays Present/Incomplete; late_minutes is a separate flag.
  assert.ok(!read('src/compute.js').includes("status = 'late'"));
  assert.match(read('src/compute.js'), /late_minutes/);
  assert.match(read('public/js/batch-2-attendance-dtr.js'), /Late \$\{row\.day\.late_minutes\}m/);
  assert.match(read('public/js/batch-1-dashboard-employees.js'), /dashboardGroupModal\('noLog'\)/); // fix #46 card mini list, no redirect
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix17 DTR finalization: summary period, conflicts, lite picker, Sunday work', async () => {
  await clock('2026-12-31', '18:00:00');
  // Quincena summary with whole-month period used to silently mean 16-end
  let r = await req('/api/dtr?month=2026-12&view=summary&period=month', { token: adminToken });
  assert.equal(r.status, 400); assert.match(r.data.error, /Quincena Summary period/);
  r = await req('/api/dtr.csv?month=2026-12&view=summary', { token: adminToken });
  assert.equal(r.status, 400);
  // Conflicting selections fail loudly instead of silently ignoring one
  r = await req(`/api/dtr?month=2026-12&employee_id=${ids.college}&ids=${ids.hs}`, { token: adminToken });
  assert.equal(r.status, 400); assert.match(r.data.error, /either employee_id or ids/);
  r = await req(`/api/dtr?month=2026-12&ids=${ids.college}&department_id=${ids.dept}`, { token: adminToken });
  assert.equal(r.status, 400); assert.match(r.data.error, /department_id only applies/);
  // lite=1 strips photos for pickers/bulk lists
  r = await req('/api/employees?lite=1&page=1&per_page=5', { token: adminToken });
  assert.equal(r.status, 200);
  assert.ok(r.data.rows.every(e => !e.photo));
  // Batched log query: All sheets still carry each employee's own logs
  r = await req('/api/dtr?month=2026-12&view=sheets&period=month', { token: adminToken });
  assert.equal(r.status, 200);
  const collegeSheet = r.data.sheets.find(s => s.employee.employee_no === 'EMP-001');
  assert.ok(collegeSheet.days.some(d => d.amIn), 'batched logs reach the right sheet');
  assert.ok(r.data.sheets.every(s => typeof s.totals.late_minutes === 'number'));
  await clock('2026-12-16', '17:05:00');
});

test('fix17 static: fresh employee list, generate states, stale-on-change, Sunday logs shown', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const dtr = b2.slice(b2.indexOf('// ---------- generate DTR'));
  assert.match(dtr, /api\('\/api\/employees\?lite=1'\)/);
  assert.ok(!/if \(!dtrEmployees\)/.test(dtr), 'employee list must not be session-cached');
  assert.match(dtr, /function dtrUpdateGenerateBtn\(\)/);
  assert.match(dtr, /currentPage !== 'dtr'/);
  assert.match(dtr, /snapshot\.ids\.join\(','\) !== dtrState\.bulkIds\.join\(','\)/);
  assert.ok(!/renderPage\(renderDtr\)/.test(dtr.slice(dtr.indexOf('function bindDtrPeriod'), dtr.indexOf('async function dtrLoadEmployees'))),
    'future badge must not full re-render');
  assert.match(dtr, /hasLogs/); // Sunday/holiday worked day shows times
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix18 settings: holiday validation, dept/position management', async () => {
  // Fix #19: fixed HS/College hours endpoint is gone; schedules seeded.
  let r = await req('/api/settings/hours', { method: 'PUT', token: adminToken, body: { hours: {} } });
  assert.equal(r.status, 404);
  r = await req('/api/settings', { token: adminToken });
  assert.equal(r.status, 200);
  assert.ok(!('hours' in r.data) && Array.isArray(r.data.schedules));
  // Holidays/suspensions: invalid calendar date, non-string name, delete 404
  r = await req('/api/holidays', { method: 'POST', token: adminToken,
    body: { name: 'Suspension – Test', start_date: '2027-02-31', end_date: '2027-02-31' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /real dates/);
  r = await req('/api/holidays', { method: 'POST', token: adminToken,
    body: { name: 123, start_date: '2027-03-01', end_date: '2027-03-01' } });
  assert.equal(r.status, 400);
  r = await req('/api/holidays/99999', { method: 'DELETE', token: adminToken });
  assert.equal(r.status, 404);
  r = await req('/api/holidays', { method: 'POST', token: adminToken,
    body: { name: 'Suspension – Typhoon', start_date: '2027-03-01', end_date: '2027-03-01' } });
  assert.equal(r.status, 200);
  const suspId = r.data.id;
  r = await req(`/api/holidays/${suspId}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.status, 200);
  // Departments: rename duplicate 409 (was 500), delete missing 404, audit
  r = await req('/api/departments', { token: adminToken });
  const college = r.data.find(d => d.name === 'College');
  const registrar = r.data.find(d => d.name === 'Registrar');
  r = await req(`/api/departments/${registrar.id}`, { method: 'PUT', token: adminToken, body: { name: 'college' } });
  assert.equal(r.status, 409);
  r = await req('/api/departments/99999', { method: 'DELETE', token: adminToken });
  assert.equal(r.status, 404);
  r = await req('/api/departments', { method: 'POST', token: adminToken, body: { name: 42 } });
  assert.equal(r.status, 400);
  assert.ok(college.employee_count >= 1);
  // Positions: count, rename follows employees, delete unused ok (used clears, fix #45)
  r = await req('/api/positions', { token: adminToken });
  assert.equal(r.status, 200);
  assert.ok(r.data.every(x => typeof x.employee_count === 'number'));
  r = await req('/api/positions', { method: 'POST', token: adminToken, body: { name: 'Fix18 Temp Position' } });
  const posId = r.data.id;
  r = await req(`/api/positions/${posId}`, { method: 'PUT', token: adminToken, body: { name: 'Fix18 Renamed' } });
  assert.equal(r.status, 200); assert.equal(r.data.name, 'Fix18 Renamed');
  r = await req(`/api/positions/${posId}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.status, 200);
  r = await req('/api/positions/99999', { method: 'DELETE', token: adminToken });
  assert.equal(r.status, 404);
});

test('fix18 accounts: username rules, guard link rules, session invalidation, own password', async () => {
  let r = await req('/api/users', { method: 'POST', token: adminToken,
    body: { username: 'bad name!', password: 'secret123', role: 'admin' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /Username must be/);
  r = await req('/api/users', { method: 'POST', token: adminToken,
    body: { username: 'admin2', password: 123456, role: 'admin' } });
  assert.equal(r.status, 400);
  // Guard employee already has a manually linked account — no second account
  const emps = await req('/api/employees?lite=1&status=active&type=guard&page=1&per_page=100', { token: adminToken });
  const guardEmp = emps.data.rows[0];
  r = await req('/api/users', { method: 'POST', token: adminToken,
    body: { username: 'guard2', password: 'secret123', role: 'guard', employee_id: guardEmp.id } });
  assert.equal(r.status, 409); assert.match(r.data.error, /already has an account/);
  // Second admin: reset kills their session; last-admin/self protections
  r = await req('/api/users', { method: 'POST', token: adminToken,
    body: { username: 'admin2', password: 'secret123', role: 'admin' } });
  assert.equal(r.status, 200);
  const admin2Id = r.data.id;
  assert.ok(!('password_hash' in r.data) && !('token_version' in r.data));
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'admin2', password: 'secret123' } });
  const admin2Token = r.data.token;
  r = await req(`/api/users/${admin2Id}/reset-password`, { method: 'POST', token: adminToken, body: { password: 'newsecret123' } });
  assert.equal(r.status, 200);
  r = await req('/api/dashboard', { token: admin2Token });
  assert.equal(r.status, 401); // old session invalidated by reset
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'admin2', password: 'newsecret123' } });
  assert.equal(r.status, 200);
  // Change own password: wrong current 401, success returns fresh token
  r = await req('/api/users/me/password', { method: 'POST', token: adminToken,
    body: { current_password: 'wrong', password: 'secret123', confirm_password: 'secret123' } });
  assert.equal(r.status, 401);
  const users = await req('/api/users', { token: adminToken });
  const meRow = users.data.find(u => u.username === 'admin');
  r = await req(`/api/users/${meRow.id}/active`, { method: 'POST', token: adminToken, body: { active: false } });
  assert.equal(r.status, 400); assert.match(r.data.error, /your own account/);
  r = await req(`/api/users/${admin2Id}/active`, { method: 'POST', token: adminToken, body: { active: 'yes' } });
  assert.equal(r.status, 400);
  // Audit search finds account events, fractional limit floored
  r = await req('/api/audit?limit=2.9&offset=0&q=admin2', { token: adminToken });
  assert.equal(r.status, 200); assert.equal(r.data.limit, 2);
  assert.ok(r.data.rows.length >= 1);
  r = await req('/api/audit?q=%25', { token: adminToken }); // literal %, not wildcard-all
  assert.equal(r.status, 200); assert.ok(r.data.total < 1000);
});

test('fix18 static: suspensions rename, positions card, mini-nav, build sync', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  assert.match(b3, /Holidays & Suspensions/);
  assert.match(b3, /Suspension – Typhoon/);
  assert.match(b3, /setPositions/);
  assert.match(b3, /changePwModal/);
  assert.match(b3, /api\('\/api\/users\/linkable-employees'\)/);
  assert.ok(!/Holidays & Breaks/.test(b3 + read('public/js/batch-1-dashboard-employees.js')));
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix19 custom schedules: seed, CRUD, assign, cut-offs, CSV', async () => {
  // Seeded from old hours: High School 7-12/1-5, College default 8-12/1-5.
  let r = await req('/api/schedules', { token: guardToken });
  assert.equal(r.status, 403); // fix #21: schedules are admin settings data
  r = await req('/api/schedules', { token: adminToken });
  assert.equal(r.status, 200);
  const hs = r.data.find(x => x.name === 'High School');
  const college = r.data.find(x => x.name === 'College');
  assert.ok(hs && hs.amIn === '07:15' && hs.pmOut === '17:00');
  assert.ok(college && college.is_default && college.amIn === '08:00');
  assert.ok(college.employee_count >= 1 && hs.employee_count >= 1);
  // Legacy employee mapping: hs -> High School, college -> College.
  r = await req('/api/employees?lite=1&page=1&search=EMP-002', { token: adminToken });
  assert.equal(r.data.rows[0].schedule_name, 'High School');
  assert.equal(r.data.rows[0].schedule_times.amIn, '07:15');
  // Validation + duplicate (case-insensitive) + guard write 403.
  r = await req('/api/schedules', { method: 'POST', token: adminToken,
    body: { name: 'Bad Order', amIn: '12:00', amOut: '08:00', pmIn: '13:00', pmOut: '17:00' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /in order/);
  r = await req('/api/schedules', { method: 'POST', token: adminToken,
    body: { name: 'college', amIn: '08:00', amOut: '12:00', pmIn: '13:00', pmOut: '17:00' } });
  assert.equal(r.status, 409);
  r = await req('/api/schedules', { method: 'POST', token: guardToken,
    body: { name: 'Guard Made', amIn: '08:00', amOut: '12:00', pmIn: '13:00', pmOut: '17:00' } });
  assert.equal(r.status, 403);
  // Admin adds their own schedule: Admin Office ends 4 PM.
  r = await req('/api/schedules', { method: 'POST', token: adminToken,
    body: { name: 'Admin Office', amIn: '08:00', amOut: '12:00', pmIn: '13:00', pmOut: '16:00' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const office = r.data;
  const mkEmp = async (no, name, extra) => {
    const out = await req('/api/employees', { method: 'POST', token: adminToken,
      body: { employee_no: no, name, department_id: ids.dept, type: 'regular', ...extra } });
    assert.equal(out.status, 200, JSON.stringify(out.data));
    return out.data;
  };
  const officeEmp = await mkEmp('EMP-600', 'Office Hours Person', { schedule_id: office.id });
  assert.equal(officeEmp.schedule_name, 'Admin Office');
  assert.equal(officeEmp.schedule, 'college'); // legacy column synced
  const collegeEmp = await mkEmp('EMP-601', 'College Hours Person', { schedule_id: college.id });
  r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-602', name: 'Bad Schedule', type: 'regular', schedule_id: 99999 } });
  assert.equal(r.status, 400); assert.match(r.data.error, /Schedule not found/);
  // Cut-offs follow the assigned schedule: Wed 2027-01-06 16:45 is past
  // Admin Office PM Out + 30m (16:30) but before College 17:30.
  await clock('2027-01-06', '16:45:00');
  for (const emp of [officeEmp, collegeEmp]) {
    for (const [slot, at] of [['am_in', '2027-01-06T08:00'], ['am_out', '2027-01-06T12:00'], ['pm_in', '2027-01-06T13:00']]) {
      const out = await req('/api/attendance/logs', { method: 'POST', token: adminToken,
        body: { employee_id: emp.id, at, slot, reason: 'fix19 cut-off' } });
      assert.equal(out.status, 200, JSON.stringify(out.data));
    }
  }
  r = await req('/api/attendance?date=2027-01-06', { token: adminToken });
  const byNo = Object.fromEntries(r.data.rows.map(row => [row.employee.employee_no, row]));
  assert.equal(byNo['EMP-600'].day.status, 'incomplete'); // PM Out due 16:30
  assert.deepEqual(byNo['EMP-600'].day.missing, ['PM Out']);
  assert.equal(byNo['EMP-601'].day.status, 'present'); // College PM Out not due yet
  assert.equal(byNo['EMP-600'].employee.schedule_times.pmOut, '16:00');
  // No-log absent cut-off also follows schedule: office-schedule employee
  // with no logs that day is absent at 16:45, College one is not_yet.
  const officeNoLog = await mkEmp('EMP-603', 'Office No Log', { schedule_id: office.id });
  r = await req('/api/attendance?date=2027-01-06', { token: adminToken });
  const byNo2 = Object.fromEntries(r.data.rows.map(row => [row.employee.employee_no, row]));
  assert.equal(byNo2['EMP-603'].day.status, 'absent');
  assert.equal(byNo2['EMP-003'].day.status, 'not_yet');
  // CSV: schedule name, legacy hs alias, unknown name skipped with reason.
  const csv = 'employee_no,name,department,type,schedule,position\n' +
    'EMP-604,CSV Office,College,regular,admin office,Clerk\n' +
    'EMP-605,CSV HS Alias,College,regular,hs,Teacher\n' +
    'EMP-606,CSV Unknown,College,regular,Night Shift,Clerk';
  r = await req('/api/employees/import', { method: 'POST', token: adminToken, body: { csv } });
  assert.equal(r.data.created, 2, JSON.stringify(r.data));
  assert.equal(r.data.skipped.length, 1);
  assert.match(r.data.skipped[0].reason, /Unknown schedule "Night Shift"/);
  r = await req('/api/employees?lite=1&page=1&search=EMP-604', { token: adminToken });
  assert.equal(r.data.rows[0].schedule_name, 'Admin Office');
  r = await req('/api/employees?lite=1&page=1&search=EMP-605', { token: adminToken });
  assert.equal(r.data.rows[0].schedule_name, 'High School');
  // Edit (rename + times), delete blocks, default switch.
  r = await req(`/api/schedules/${office.id}`, { method: 'PUT', token: adminToken,
    body: { name: 'Admin Office', amIn: '08:00', amOut: '12:00', pmIn: '13:00', pmOut: '16:30' } });
  assert.equal(r.status, 200); assert.equal(r.data.pmOut, '16:30');
  assert.ok(r.data.employee_count >= 3);
  r = await req(`/api/schedules/${office.id}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.status, 409); assert.match(r.data.error, /assigned to/);
  r = await req(`/api/schedules/${college.id}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.status, 409); assert.match(r.data.error, /default schedule/);
  r = await req(`/api/schedules/${office.id}/default`, { method: 'POST', token: guardToken, body: {} });
  assert.equal(r.status, 403);
  r = await req(`/api/schedules/${office.id}/default`, { method: 'POST', token: adminToken, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.data.filter(x => x.is_default).length, 1);
  assert.equal(r.data.find(x => x.is_default).name, 'Admin Office');
  // New employee with no schedule gets the (new) default.
  const defEmp = await mkEmp('EMP-607', 'Default Schedule Person', {});
  assert.equal(defEmp.schedule_name, 'Admin Office');
  // Restore College default; delete an unused schedule.
  r = await req(`/api/schedules/${college.id}/default`, { method: 'POST', token: adminToken, body: {} });
  assert.equal(r.data.find(x => x.is_default).name, 'College');
  r = await req('/api/schedules', { method: 'POST', token: adminToken,
    body: { name: 'Temp Schedule', amIn: '09:00', amOut: '12:00', pmIn: '13:00', pmOut: '18:00' } });
  const tempId = r.data.id;
  r = await req(`/api/schedules/${tempId}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.status, 200);
  r = await req('/api/audit?limit=10&q=schedule', { token: adminToken });
  assert.ok(r.data.rows.some(x => x.action === 'schedule_create'));
});

test('fix19 static: schedules UI, no fixed hours endpoint, build sync', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  assert.match(b3, /Working Hours \/ Schedules/);
  assert.match(b3, /function scheduleModal\(/);
  assert.match(b3, /setDefaultSchedule/);
  assert.ok(!/settings\/hours/.test(b3));
  const b1 = read('public/js/batch-1-dashboard-employees.js');
  assert.match(b1, /api\('\/api\/schedules'\)/);
  assert.ok(!/value="hs"|value="college"/.test(b1), 'employee form must use schedule list, not fixed hs/college');
  const all = ['src/batch-0-core.js', 'src/batch-1-dashboard-employees.js',
    'src/batch-2-attendance-dtr.js', 'src/batch-3-settings-terminal.js',
    'public/js/batch-0-core.js', 'public/js/batch-1-dashboard-employees.js',
    'public/js/batch-2-attendance-dtr.js', 'public/js/batch-3-settings-terminal.js']
    .map(read).join('\n');
  assert.ok(!/\bgetHours\b/.test(all), 'removed getHours must not be referenced');
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix20 static: settings official tab navigation, one section only', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const css = read('public/css/batch-3-settings-terminal.css');
  // Six official tabs with tablist semantics + icons.
  assert.match(b3, /role="tablist"/);
  assert.match(b3, /role="tab"/);
  assert.match(b3, /aria-selected/);
  assert.match(b3, /settingsTabIcon/);
  for (const id of ['setHours','setHolidays','setAccounts','setDepts','setPositions','setLeave'])
    assert.ok(b3.includes(`'${id}'`), id);
  // Only the active section is visible; switching is instant (no fetch).
  assert.match(b3, /sec\.hidden = sec\.id !== id/);
  assert.match(b3, /settingsSection === id \? '' : ' hidden'/);
  assert.ok(!/set-nav-chip|scrollIntoView/.test(b3));
  // Default + remembered section, keyboard arrows.
  assert.match(b3, /let settingsSection = 'setHours'/);
  assert.match(b3, /ArrowRight/); assert.match(b3, /ArrowLeft/);
  // Big official buttons, active maroon + gold accent, phone wrap.
  assert.match(css, /\.set-tab\{[^}]*min-height:56px/);
  assert.match(css, /\.set-tab\.on\{[^}]*var\(--m\)/);
  assert.match(css, /\.set-tab\.on::after\{[^}]*var\(--gold\)/);
  assert.match(css, /\.set-section\[hidden\]\{display:none!important\}/);
  assert.match(css, /@media \(max-width:560px\)/);
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix21 annual holidays: seed button, dedupe, expansion, range rejected', async () => {
  await clock('2027-01-06', '09:00:00');
  let r = await req('/api/holidays/annual', { method: 'POST', token: adminToken, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // New Year's Day already exists (one-time), Christmas Day overlaps the
  // Christmas Break range — both skipped, the other seven seeded annual.
  assert.equal(r.data.added.length, 7, JSON.stringify(r.data));
  assert.deepEqual(r.data.skipped.map(x => x.name).sort(), ['Christmas Day', "New Year's Day"]);
  assert.ok(r.data.holidays.filter(h => h.annual).length >= 7);
  r = await req('/api/holidays/annual', { method: 'POST', token: adminToken, body: {} });
  assert.equal(r.data.added.length, 0); // dedupe: second click adds nothing
  assert.equal(r.data.skipped.length, 9);
  // Annual expansion: Labor Day May 1 is a holiday in a later year too.
  r = await req('/api/attendance?date=2028-05-01', { token: adminToken }); // Monday
  let row = r.data.rows.find(x => x.employee.employee_no === 'EMP-003');
  assert.equal(row.day.status, 'holiday');
  assert.equal(row.day.holiday, 'Labor Day');
  assert.equal(r.data.day_info.holiday, 'Labor Day');
  // Annual range is rejected; single-day annual works; Feb 29 leap only.
  r = await req('/api/holidays', { method: 'POST', token: adminToken,
    body: { name: 'Range Annual', start_date: '2027-02-14', end_date: '2027-02-15', annual: true } });
  assert.equal(r.status, 400); assert.match(r.data.error, /single day/);
  r = await req('/api/holidays', { method: 'POST', token: adminToken,
    body: { name: 'Leap Day', start_date: '2028-02-29', end_date: '2028-02-29', annual: true } });
  assert.equal(r.status, 200); assert.equal(r.data.annual, true);
  r = await req('/api/attendance?date=2028-02-29', { token: adminToken });
  assert.equal(r.data.rows.find(x => x.employee.employee_no === 'EMP-003').day.status, 'holiday');
  r = await req('/api/attendance?date=2026-02-27', { token: adminToken }); // past Friday, no leap day
  assert.equal(r.data.rows.find(x => x.employee.employee_no === 'EMP-003').day.status, 'absent');
  // One-time entry overlapping an annual month-day in any year: 409.
  r = await req('/api/holidays', { method: 'POST', token: adminToken,
    body: { name: 'Clash', start_date: '2030-05-01', end_date: '2030-05-01' } });
  assert.equal(r.status, 409); assert.match(r.data.error, /Labor Day/);
  r = await req('/api/holidays/annual', { method: 'POST', token: guardToken, body: {} });
  assert.equal(r.status, 403);
});

test('fix21/22 flexible schedules: CRUD, default block, flexible = part-time pairs', async () => {
  let r = await req('/api/schedules', { token: adminToken });
  const flex = r.data.find(x => x.mode === 'flexible');
  assert.ok(flex, 'seeded flexible schedule');
  assert.equal(flex.amIn, null);
  const college = r.data.find(x => x.name === 'College');
  r = await req(`/api/schedules/${flex.id}/default`, { method: 'POST', token: adminToken, body: {} });
  assert.equal(r.status, 409); assert.match(r.data.error, /can be the default/);
  r = await req(`/api/schedules/${college.id}`, { method: 'PUT', token: adminToken,
    body: { name: 'College', mode: 'flexible' } });
  assert.equal(r.status, 409); assert.match(r.data.error, /default schedule must be Fixed/);
  r = await req('/api/schedules', { method: 'POST', token: adminToken,
    body: { name: 'Irregular Hours', mode: 'flexible' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.mode, 'flexible'); assert.equal(r.data.pmOut, null);
  const irregularId = r.data.id;
  r = await req('/api/schedules', { method: 'POST', token: adminToken,
    body: { name: 'Bogus Mode', mode: 'weekly' } });
  assert.equal(r.status, 400);
  // Regular employee on a flexible schedule becomes PART-TIME
  // automatically (fix #22). No auto account (fix #23).
  r = await req('/api/employees', { method: 'POST', token: adminToken, body: {
    employee_no: 'EMP-701', name: 'Irregular Regular', department_id: ids.dept,
    type: 'regular', schedule_id: irregularId } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.schedule_mode, 'flexible');
  assert.equal(r.data.type, 'parttime');
  assert.equal(r.data.account_username, null);
  ids.irregular = r.data.id;
  r = await req(`/api/employees/${ids.irregular}/qr`, { method: 'POST', token: adminToken });
  payloads.irregular = r.data.payload;
  // Guard on duty, then flexible scans toggle pairs with pair numbers.
  await clock('2027-01-06', '08:00:00');
  let st = await req('/api/scan/status', { token: guardToken });
  if (!st.data.guardOnDuty) {
    r = await req('/api/scan', { method: 'POST', token: guardToken, body: { payload: payloads.guard } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  const actions = [];
  for (const time of ['08:05:00', '10:05:00', '13:05:00', '15:05:00']) {
    await clock('2027-01-06', time);
    r = await req('/api/scan', { method: 'POST', token: guardToken, body: { payload: payloads.irregular } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    actions.push(r.data.action);
    assert.equal(r.data.employee.type, 'parttime');
    assert.equal(r.data.employee.schedule_name, 'Irregular Hours');
    assert.equal(r.data.employee.schedule_mode, 'flexible');
  }
  assert.deepEqual(actions, ['Time In #1', 'Time Out #1', 'Time In #2', 'Time Out #2']);
  r = await req('/api/attendance?date=2027-01-06', { token: adminToken });
  let row = r.data.rows.find(x => x.employee.employee_no === 'EMP-701');
  assert.equal(row.day.pairs.length, 2);
  assert.equal(row.day.hours, 4);
  assert.equal(row.day.status, 'present');
  // No declared class that day = No class, never absent (fix #22).
  r = await req('/api/attendance?date=2027-01-05', { token: adminToken });
  row = r.data.rows.find(x => x.employee.employee_no === 'EMP-701');
  assert.equal(row.day.status, 'no_class');
  // DTR is the log-list sheet with pairs.
  r = await req(`/api/dtr?month=2027-01&employee_id=${ids.irregular}`, { token: adminToken });
  const jan6 = r.data.sheets[0].days.find(d => d.date === '2027-01-06');
  assert.equal(jan6.pairs.length, 2);
  // Manual Add Log for flexible: In/Out pair entry.
  await clock('2027-01-07', '09:00:00');
  r = await req('/api/attendance/logs', { method: 'POST', token: adminToken, body: {
    employee_id: ids.irregular, at: '2027-01-07T08:00', kind: 'in', reason: 'Forgot QR' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.slot, null);
});

test('fix23 no auto accounts: create/import/manual link, login gates', async () => {
  // CSV import: part-time blank schedule -> flexible, NO account.
  let r = await req('/api/employees/import', { method: 'POST', token: adminToken, body: {
    csv: 'employee_no,name,department,type,schedule,position\nEMP-777,Imported Part Timer,College,parttime,,Instructor' } });
  assert.equal(r.data.created, 1, JSON.stringify(r.data));
  r = await req('/api/employees?lite=1&search=EMP-777&page=1', { token: adminToken });
  assert.equal(r.data.rows[0].schedule_mode, 'flexible');
  assert.equal(r.data.rows[0].account_username, null);
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'EMP-777', password: 'whatever1' } });
  assert.equal(r.status, 401); assert.match(r.data.error, /No account was found/);
  // Employee number matching an existing username still gets NO account.
  r = await req('/api/users', { method: 'POST', token: adminToken,
    body: { username: 'EMP-778', password: 'secret123', role: 'admin' } });
  assert.equal(r.status, 200);
  r = await req('/api/employees', { method: 'POST', token: adminToken, body: {
    employee_no: 'EMP-778', name: 'Clash Number', type: 'regular', schedule: 'college' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.account_username, null);
  // Manual create + link is the only way an employee gets an account.
  r = await req('/api/users', { method: 'POST', token: adminToken, body: {
    username: 'EMP-701', password: 'irreg123', role: 'user', employee_id: ids.irregular } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req('/api/users', { token: adminToken });
  const acct = r.data.find(u => u.username === 'EMP-701');
  assert.equal(acct.role, 'user');
  assert.equal(acct.employee_type, 'parttime');
  assert.equal(acct.department, 'College');
  assert.ok(!('password_hash' in acct));
  // User login rejected: account/QR only, no system access (fix #22).
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'EMP-701', password: 'irreg123' } });
  assert.equal(r.status, 403, JSON.stringify(r.data));
  assert.equal(r.data.error,
    'This account has no system access yet. It is for QR purposes only.');
  r = await req('/api/my/attendance?month=2027-01', { token: adminToken });
  assert.equal(r.status, 403); assert.match(r.data.error, /QR purposes only/);
  r = await req('/api/my/dtr.csv?month=2027-01', { token: adminToken });
  assert.equal(r.status, 403);
});

test('fix21 scan recognition: fixed regular shows type + schedule, QR payload unchanged', async () => {
  let r = await req('/api/employees', { method: 'POST', token: adminToken, body: {
    employee_no: 'EMP-702', name: 'Fixed Regular', department_id: ids.dept,
    type: 'regular', schedule: 'college' } });
  const fixedId = r.data.id;
  r = await req(`/api/employees/${fixedId}/qr`, { method: 'POST', token: adminToken });
  assert.match(r.data.payload, /^SMCHLI:DTR:EMP-702:[a-f0-9]+$/); // payload format unchanged
  const payload = r.data.payload;
  await clock('2027-01-07', '08:10:00');
  let st = await req('/api/scan/status', { token: guardToken });
  if (!st.data.guardOnDuty) {
    await req('/api/scan', { method: 'POST', token: guardToken, body: { payload: payloads.guard } });
  }
  r = await req('/api/scan', { method: 'POST', token: guardToken, body: { payload } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.action, 'AM Time In');
  assert.equal(r.data.employee.type, 'regular');
  assert.equal(r.data.employee.type_label, 'Regular');
  assert.equal(r.data.employee.schedule_name, 'College');
  assert.equal(r.data.employee.schedule_mode, 'fixed');
  st = await req('/api/scan/status', { token: guardToken });
  assert.equal(st.data.recent[0].type_label, 'Regular');
  assert.equal(st.data.recent[0].schedule_name, 'College');
});

test('fix21/22 static: annual/flexible/accounts UI, no My Attendance', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b0 = read('public/js/batch-0-core.js');
  const b1 = read('public/js/batch-1-dashboard-employees.js');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const idx = read('public/index.html');
  assert.match(b3, /Add Annual Holidays/);
  assert.match(b3, /Repeats every year \(annual holiday, single day\)/);
  assert.match(b3, /Movable holidays \(Holy Week, Eid, National Heroes Day\)/);
  assert.match(b3, /removes it for ALL years/);
  assert.match(b3, /Flexible Part-time/);
  assert.match(b3, /Flexible = Part-time automatically/);
  assert.match(b3, /Create Account/);
  assert.match(b3, /Link to Employee/);
  assert.ok(!/Login disabled|Login enabled/.test(b1 + b3), 'no login badges (fix #23)');
  assert.match(b3, /Set Password/);
  assert.ok(!/account_password|fAcctPass/.test(b1), 'no auto-account form fields (fix #23)');
  assert.match(b1, /No account/);
  assert.match(b1, /Weekly Class Schedule \(Sunday–Saturday\)/);
  assert.match(b1, /Copy Monday to Tue–Sat/);
  assert.ok(!/renderMyAttendance/.test(b2));
  assert.ok(!/My Attendance/.test(idx));
  assert.match(b0, /roleLabel/);
  assert.match(b0, /Preview-as|data-preview/);
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix22 part-time weekly class schedule: declare, absent/no-class, cap, Sunday class', async () => {
  await clock('2027-01-05', '09:00:00'); // Tuesday
  const blocks = [
    { weekday: 1, start_time: '09:00', end_time: '12:00' },
    { weekday: 1, start_time: '14:00', end_time: '15:00' },
    { weekday: 1, start_time: '16:00', end_time: '17:00' },
    { weekday: 1, start_time: '18:00', end_time: '19:00' },
    { weekday: 0, start_time: '09:00', end_time: '11:00' },
  ];
  let r = await req('/api/employees', { method: 'POST', token: adminToken, body: {
    employee_no: 'EMP-800', name: 'Balugo Part Timer', department_id: ids.dept,
    type: 'parttime', position: 'Instructor', class_blocks: blocks } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.type, 'parttime');
  assert.equal(r.data.schedule_mode, 'flexible');
  assert.equal(r.data.class_blocks.length, 5);
  ids.balugo = r.data.id;
  // Overlap + end<=start rejected; part-time on fixed schedule rejected.
  r = await req('/api/employees', { method: 'POST', token: adminToken, body: {
    employee_no: 'EMP-801', name: 'Overlap', type: 'parttime',
    class_blocks: [{ weekday: 1, start_time: '09:00', end_time: '12:00' },
      { weekday: 1, start_time: '11:00', end_time: '13:00' }] } });
  assert.equal(r.status, 400); assert.match(r.data.error, /overlap on Monday/);
  r = await req('/api/employees', { method: 'POST', token: adminToken, body: {
    employee_no: 'EMP-801', name: 'Backwards', type: 'parttime',
    class_blocks: [{ weekday: 2, start_time: '12:00', end_time: '09:00' }] } });
  assert.equal(r.status, 400); assert.match(r.data.error, /must end after it starts/);
  r = await req('/api/employees', { method: 'POST', token: adminToken, body: {
    employee_no: 'EMP-801', name: 'Fixed Part Timer', type: 'parttime', schedule: 'college' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /Flexible schedule/);
  // Mon Jan 4 declared, no logs, past -> Absent; Sun Jan 3 declared -> Absent;
  // Tue Jan 5 no declaration -> No class (not counted absent/no-log).
  r = await req('/api/attendance?date=2027-01-04', { token: adminToken });
  let row = r.data.rows.find(x => x.employee.employee_no === 'EMP-800');
  assert.equal(row.day.status, 'absent');
  assert.equal(row.day.declared_blocks.length, 4);
  assert.equal(row.day.declared_hours, 6); // 3+1+1+1
  r = await req('/api/attendance?date=2027-01-03', { token: adminToken });
  assert.equal(r.data.rows.find(x => x.employee.employee_no === 'EMP-800').day.status, 'absent');
  r = await req('/api/attendance?date=2027-01-05', { token: adminToken });
  row = r.data.rows.find(x => x.employee.employee_no === 'EMP-800');
  assert.equal(row.day.status, 'no_class');
  // Actual pairs 9h capped at declared 6h.
  for (const [at, kind] of [['2027-01-04T08:00', 'in'], ['2027-01-04T13:00', 'out'],
      ['2027-01-04T13:30', 'in'], ['2027-01-04T17:30', 'out']]) {
    r = await req('/api/attendance/logs', { method: 'POST', token: adminToken,
      body: { employee_id: ids.balugo, at, kind, reason: 'test' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  r = await req('/api/attendance?date=2027-01-04', { token: adminToken });
  row = r.data.rows.find(x => x.employee.employee_no === 'EMP-800');
  assert.equal(row.day.status, 'present');
  assert.equal(row.day.hours, 6);
  // DTR sheet carries declared blocks; CSV class_schedule import + bad row.
  r = await req(`/api/dtr?month=2027-01&employee_id=${ids.balugo}`, { token: adminToken });
  const jan4 = r.data.sheets[0].days.find(d => d.date === '2027-01-04');
  assert.equal(jan4.declared_blocks.length, 4);
  assert.equal(r.data.sheets[0].employee.class_blocks.length, 5);
  r = await req('/api/employees/import', { method: 'POST', token: adminToken, body: {
    csv: 'employee_no,name,department,type,schedule,position,class_schedule\n' +
      'EMP-802,CSV Part Timer,College,parttime,,Instructor,"Mon 09:00-12:00,14:00-15:00; Wed 09:00-12:00"\n' +
      'EMP-803,Bad Schedule,College,parttime,,Instructor,"Funday 9-12"' } });
  assert.equal(r.data.created, 1, JSON.stringify(r.data));
  assert.equal(r.data.skipped.length, 1);
  assert.match(r.data.skipped[0].reason, /class_schedule/);
  r = await req('/api/employees?lite=1&search=EMP-802&page=1', { token: adminToken });
  assert.equal(r.data.rows[0].class_blocks.length, 3);
  // Type change part-time -> regular falls back to default fixed schedule.
  r = await req(`/api/employees/${ids.balugo}`, { method: 'PUT', token: adminToken,
    body: { type: 'regular' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.type, 'regular');
  assert.equal(r.data.schedule_mode, 'fixed');
  assert.equal(r.data.class_blocks.length, 0);
});

test('fix22 accounts create/link + role change rules', async () => {
  let r = await req('/api/users/linkable-employees', { token: adminToken });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.data.employees));
  assert.equal(typeof r.data.without_account, 'number');
  // No auto account (fix #23): manual create+link works, duplicate blocked.
  r = await req('/api/users', { method: 'POST', token: adminToken, body: {
    username: 'balugo.user', password: 'secret123', role: 'user', employee_id: ids.balugo } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req('/api/users', { method: 'POST', token: adminToken, body: {
    username: 'balugo.user2', password: 'secret123', role: 'user', employee_id: ids.balugo } });
  assert.equal(r.status, 409); assert.match(r.data.error, /already has an account \(balugo\.user\)/);
  // Fix #44: Superuser CAN be created (by a Superuser); Guard/User
  // must link correctly.
  r = await req('/api/users', { method: 'POST', token: adminToken, body: {
    username: 'super2', password: 'secret123', role: 'superuser' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.role, 'superuser'); assert.equal(r.data.active, true);
  r = await req('/api/users', { method: 'POST', token: adminToken, body: {
    username: 'nolink.user', password: 'secret123', role: 'user' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /must link/);
  r = await req('/api/users', { method: 'POST', token: adminToken, body: {
    username: 'guard.user', password: 'secret123', role: 'user', employee_id: ids.guard } });
  assert.equal(r.status, 400); assert.match(r.data.error, /Guard type/);
  // Role change (fix #44): Superuser grant/demote allowed for others;
  // own role change blocked (self lockout).
  const users = await req('/api/users', { token: adminToken });
  const superRow = users.data.find(u => u.username === 'admin');
  assert.ok(superRow && superRow.role === 'superuser', 'setup account is Superuser');
  const balugoAcct = users.data.find(u => u.employee_id === ids.balugo);
  r = await req(`/api/users/${balugoAcct.id}/role`, { method: 'PUT', token: adminToken,
    body: { role: 'superuser' } });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.role, 'superuser');
  r = await req(`/api/users/${balugoAcct.id}/role`, { method: 'PUT', token: adminToken,
    body: { role: 'user' } });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.role, 'user');
  r = await req(`/api/users/${superRow.id}/role`, { method: 'PUT', token: adminToken,
    body: { role: 'admin' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /cannot change your own role/);
  r = await req(`/api/users/${balugoAcct.id}/role`, { method: 'PUT', token: adminToken,
    body: { role: 'guard' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /Guard type/);
});

test('fix22 role matrix: Admin limited, Guard terminal, User rejected, view-as read-only', async () => {
  // admin2 created in fix18 test, password newsecret123.
  let r = await req('/api/auth/login', { method: 'POST',
    body: { username: 'admin2', password: 'newsecret123' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.user.role, 'admin');
  const limited = r.data.token;
  for (const path of ['/api/dashboard', '/api/employees', '/api/attendance',
      '/api/departments', '/api/positions', '/api/schedules',
      `/api/dtr?month=2027-01&employee_id=${ids.college}`,
      `/api/dtr.csv?month=2027-01&employee_id=${ids.college}`]) {
    const out = await req(path, { token: limited });
    assert.equal(out.status, 200, `Admin GET ${path} should pass, got ${out.status}`);
  }
  for (const [method, path, body] of [
      ['GET', '/api/settings'], ['GET', '/api/users'], ['GET', '/api/audit'],
      ['GET', '/api/scan/status'],
      ['GET', `/api/dtr?month=2027-01&ids=${ids.college},${ids.hs}`],
      ['GET', '/api/dtr?month=2027-01'],
      ['GET', '/api/dtr?month=2027-01&view=summary&period=first'],
      ['POST', '/api/departments', { name: 'Nope Dept' }],
      ['PUT', `/api/employees/${ids.college}`, { name: 'Hacked' }],
      ['POST', `/api/employees/${ids.college}/active`, { active: false }],
      ['POST', '/api/employees/import', { csv: 'employee_no,name\nX-1,X' }],
      ['POST', `/api/employees/${ids.college}/qr`, {}],
      ['GET', `/api/employees/${ids.college}/qr`],
      ['POST', '/api/attendance/logs', { employee_id: ids.college, at: '2027-01-05T08:00', slot: 'am_in', reason: 'x' }],
      ['POST', '/api/schedules', { name: 'Nope', mode: 'flexible' }],
      ['POST', '/api/holidays', { name: 'Nope', start_date: '2027-02-01', end_date: '2027-02-01' }],
  ]) {
    const out = await req(path, { method, token: limited, body });
    assert.equal(out.status, 403, `Admin ${method} ${path} should be 403, got ${out.status}`);
  }
  // Admin CAN create + delete (inactive) employees.
  r = await req('/api/employees', { method: 'POST', token: limited, body: {
    employee_no: 'EMP-950', name: 'Admin Created', type: 'regular', schedule: 'college' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const createdId = r.data.id;
  await req(`/api/employees/${createdId}/active`, { method: 'POST', token: adminToken,
    body: { active: false } });
  r = await req(`/api/employees/${createdId}`, { method: 'DELETE', token: limited });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // Guard: terminal + today logbook only.
  r = await req('/api/scan/status', { token: guardToken });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.data.todayLogs));
  // View-as: preview admin read-only, switch guard, user, exit.
  r = await req('/api/auth/view-as', { method: 'POST', token: limited, body: { role: 'guard' } });
  assert.equal(r.status, 403); // Admin cannot view-as
  r = await req('/api/auth/view-as', { method: 'POST', token: adminToken, body: { role: 'admin' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.user.role, 'admin');
  assert.equal(r.data.user.real_role, 'superuser');
  assert.equal(r.data.user.preview, true);
  const previewAdmin = r.data.token;
  r = await req('/api/dashboard', { token: previewAdmin });
  assert.equal(r.status, 200);
  r = await req('/api/employees', { method: 'POST', token: previewAdmin,
    body: { employee_no: 'EMP-951', name: 'Preview', type: 'regular' } });
  assert.equal(r.status, 403); assert.match(r.data.error, /read-only/);
  r = await req('/api/auth/view-as', { method: 'POST', token: previewAdmin, body: { role: 'guard' } });
  assert.equal(r.status, 200);
  const previewGuard = r.data.token;
  r = await req('/api/scan/status', { token: previewGuard });
  assert.equal(r.status, 200);
  r = await req('/api/scan', { method: 'POST', token: previewGuard, body: { payload: payloads.college } });
  assert.equal(r.status, 403); assert.match(r.data.error, /read-only/);
  r = await req('/api/auth/view-as', { method: 'POST', token: previewGuard, body: { role: 'user' } });
  const previewUser = r.data.token;
  r = await req('/api/dashboard', { token: previewUser });
  assert.equal(r.status, 403);
  r = await req('/api/auth/view-as/exit', { method: 'POST', token: previewUser, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.role, 'superuser');
  r = await req('/api/settings', { token: r.data.token });
  assert.equal(r.status, 200);
});

test('fix22 static: class editor, create/link account, view-as, role nav', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b0 = read('public/js/batch-0-core.js');
  const b1 = read('public/js/batch-1-dashboard-employees.js');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const idx = read('public/index.html');
  assert.match(b1, /classBlocksSummary/);
  assert.match(b1, /data-addday/);
  assert.match(b2, /Declared:/);
  assert.match(b2, /Declared Class/);
  assert.match(b2, /perm: 'dtr\.official'/); assert.match(b2, /can\('dtr\.bulk'\)/);
  assert.match(b3, /Employees Without an Account/);
  assert.match(b3, /changeUserRole/);
  assert.match(b3, /Today's logbook \(read-only\)/);
  assert.match(b3, /Class today:/);
  assert.match(b0, /switchViewAs/);
  assert.match(b0, /No system access/);
  assert.match(idx, /data-preview="admin"/);
  assert.match(idx, /Preview as/);
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
});

test('fix23 declare class schedule: Admin+Superuser only, CSV upload replace/report', async () => {
  // EMP-802 is the CSV-imported part-timer from the fix22 test.
  let r = await req('/api/employees?lite=1&search=EMP-802&page=1', { token: adminToken });
  const ptId = r.data.rows[0].id;
  // Superuser declares via dedicated endpoint.
  r = await req(`/api/employees/${ptId}/class-schedule`, { method: 'PUT', token: adminToken,
    body: { class_blocks: [
      { weekday: 1, start_time: '09:00', end_time: '12:00' },
      { weekday: 1, start_time: '14:00', end_time: '15:00' }] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.class_blocks.length, 2);
  // Regular employee rejected; overlap rejected; guard 403.
  r = await req(`/api/employees/${ids.college}/class-schedule`, { method: 'PUT', token: adminToken,
    body: { class_blocks: [] } });
  assert.equal(r.status, 400); assert.match(r.data.error, /part-time employees only/);
  r = await req(`/api/employees/${ptId}/class-schedule`, { method: 'PUT', token: adminToken,
    body: { class_blocks: [
      { weekday: 1, start_time: '09:00', end_time: '12:00' },
      { weekday: 1, start_time: '11:00', end_time: '13:00' }] } });
  assert.equal(r.status, 400); assert.match(r.data.error, /overlap/);
  r = await req(`/api/employees/${ptId}/class-schedule`, { method: 'PUT', token: guardToken,
    body: { class_blocks: [] } });
  assert.equal(r.status, 403);
  // Admin (limited) CAN declare + upload, despite no employee edit.
  r = await req('/api/auth/login', { method: 'POST',
    body: { username: 'admin2', password: 'newsecret123' } });
  const limited = r.data.token;
  r = await req(`/api/employees/${ptId}/class-schedule`, { method: 'PUT', token: limited,
    body: { class_blocks: [{ weekday: 3, start_time: '10:00', end_time: '11:00' }] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // CSV upload replaces EMP-802; unknown + regular + overlap skipped whole.
  const csv = 'employee_no,day,start,end\n' +
    'EMP-802,Mon,09:00,12:00\nEMP-802,Monday,14:00,15:00\nEMP-802,Wed,09:00,12:00\n' +
    'EMP-999,Mon,09:00,12:00\nEMP-001,Mon,09:00,12:00\n' +
    'EMP-777,Mon,09:00,12:00\nEMP-777,Mon,11:00,13:00\n' +
    'EMP-004,Funday,09:00,12:00';
  r = await req('/api/employees/class-schedules/import', { method: 'POST', token: limited, body: { csv } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.applied.map(x => x.employee_no), ['EMP-802']);
  assert.equal(r.data.applied[0].blocks, 3);
  const reasons = Object.fromEntries(r.data.skipped.map(x => [x.employee_no, x.reason]));
  assert.match(reasons['EMP-999'], /not found/);
  assert.match(reasons['EMP-001'], /Not a part-time/);
  assert.match(reasons['EMP-777'], /overlap/);
  assert.match(reasons['EMP-004'], /Invalid day/);
  r = await req('/api/employees?lite=1&search=EMP-802&page=1', { token: adminToken });
  assert.equal(r.data.rows[0].class_blocks.length, 3); // replaced, Wed kept
  r = await req('/api/employees/class-schedules/import', { method: 'POST', token: guardToken, body: { csv } });
  assert.equal(r.status, 403);
  r = await req('/api/employees/class-schedules/import', { method: 'POST', token: adminToken, body: { csv: '' } });
  assert.equal(r.status, 400);
});

test('fix23 static: declare modal, CSV upload, no auto accounts, build sync', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b1 = read('public/js/batch-1-dashboard-employees.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const db = read('src/db.js');
  const core = read('src/batch-0-core.js');
  assert.match(b1, /Declare Class Schedule/);
  assert.match(b1, /declareClassScheduleModal/);
  assert.match(b1, /Upload Part-time Schedules \(CSV\)/);
  assert.match(b1, /parttimeScheduleCsvModal/);
  assert.match(b1, /downloadParttimeScheduleTemplate/);
  assert.match(b1, /employee_no,day,start,end/);
  assert.match(b1, /No account/);
  assert.ok(!/Login disabled|Login enabled/.test(b1 + b3));
  assert.ok(!/ensureEmployeeAccount/.test(core + read('src/batch-1-dashboard-employees.js')));
  assert.match(db, /fix23_auto_account_cleanup/);
  assert.match(db, /password_hash IS NULL AND employee_id IS NOT NULL/);
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(core.includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix24 DTR date range: validation, cross-month, totals, summary, CSV', async () => {
  // Validation: bad dates, reversed, missing half, over 62 days
  for (const path of [
    '/api/dtr?from=2026-12-31&to=2026-12-01&employee_id=' + ids.college,
    '/api/dtr?from=2026-02-30&to=2026-03-01&employee_id=' + ids.college,
    '/api/dtr?from=2026-12-01&employee_id=' + ids.college,
    '/api/dtr?to=2026-12-31&employee_id=' + ids.college,
    '/api/dtr?from=2026-11-01&to=2027-01-15&employee_id=' + ids.college,
    '/api/dtr.csv?from=2026-12-01&to=bad&employee_id=' + ids.college,
  ]) {
    const out = await req(path, { token: adminToken });
    assert.equal(out.status, 400, path + ' -> ' + JSON.stringify(out.data));
  }
  let r = await req('/api/dtr?from=2026-11-01&to=2027-01-15&employee_id=' + ids.college, { token: adminToken });
  assert.match(r.data.error, /capped at 62 days/);
  // Exactly 62 days is allowed
  r = await req('/api/dtr?from=2026-11-01&to=2027-01-01&employee_id=' + ids.college, { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.sheets[0].days.length, 62);
  // Cross-month range: only range dates, label spans both months
  r = await req('/api/dtr?from=2026-12-28&to=2027-01-03&employee_id=' + ids.college, { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.period, 'range');
  assert.equal(r.data.from, '2026-12-28');
  assert.equal(r.data.to, '2027-01-03');
  assert.equal(r.data.period_label, 'December 28, 2026 – January 3, 2027');
  assert.deepEqual(r.data.sheets[0].days.map(d => d.date),
    ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31',
     '2027-01-01', '2027-01-02', '2027-01-03']);
  assert.equal(r.data.sheets[0].period_label, 'December 28, 2026 – January 3, 2027');
  // Same-month label + totals cover only the range (Dec 16-18: 3 days)
  r = await req('/api/dtr?from=2026-12-16&to=2026-12-18&employee_id=' + ids.college, { token: adminToken });
  assert.equal(r.data.period_label, 'December 16–18, 2026');
  assert.equal(r.data.sheets[0].days.length, 3);
  const daySum = r.data.sheets[0].days.reduce((a, d) => a + d.hours, 0);
  assert.equal(r.data.sheets[0].totals.hours, Math.round(daySum * 100) / 100);
  // Single-day range
  r = await req('/api/dtr?from=2026-12-16&to=2026-12-16&employee_id=' + ids.college, { token: adminToken });
  assert.equal(r.data.sheets[0].days.length, 1);
  assert.equal(r.data.period_label, 'December 16, 2026');
  // Range summary (any range, incl. quincena preset shape)
  r = await req('/api/dtr?from=2026-12-01&to=2026-12-15&view=summary&department_id=' + ids.dept, { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.period_label, 'December 1–15, 2026');
  assert.ok(r.data.summary.length > 0);
  assert.equal(r.data.summary[0].from, '2026-12-01');
  // Range CSV: filename carries range, rows only range dates
  const raw = await fetch(`${base}/api/dtr.csv?from=2026-12-16&to=2026-12-18&employee_id=${ids.college}`,
    { headers: { Authorization: 'Bearer ' + adminToken } });
  assert.equal(raw.status, 200);
  assert.match(raw.headers.get('content-disposition') || '',
    /SMC-DTR-2026-12-16_to_2026-12-18\.csv/);
  const csv = await raw.text();
  assert.ok(csv.includes('2026-12-16') && csv.includes('2026-12-18'));
  assert.ok(!csv.includes('2026-12-19') && !csv.includes('2026-12-15'));
  assert.ok(csv.includes('December 16–18, 2026'));
  // Summary CSV filename
  const rawSum = await fetch(`${base}/api/dtr.csv?from=2026-12-16&to=2026-12-31&view=summary&department_id=${ids.dept}`,
    { headers: { Authorization: 'Bearer ' + adminToken } });
  assert.match(rawSum.headers.get('content-disposition') || '',
    /SMC-DTR-2026-12-16_to_2026-12-31-summary\.csv/);
  // Legacy month/period still works
  r = await req('/api/dtr?month=2026-12&employee_id=' + ids.college + '&view=sheets&period=first', { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.sheets[0].days.length, 15);
  assert.equal(r.data.period_label, 'December 1–15, 2026');
  r = await req('/api/dtr?month=2026-12&employee_id=' + ids.college, { token: adminToken });
  assert.equal(r.data.period_label, 'December 2026');
  assert.equal(r.data.sheets[0].days.length, 31);
});

test('fix24 static: custom calendar, presets, attendance picker, build sync', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b0 = read('public/js/batch-0-core.js');
  const css0 = read('public/css/batch-0-base.css');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const css2 = read('public/css/batch-2-attendance-dtr.css');
  // Shared calendar component in Batch 0
  assert.match(b0, /function openCalendarPicker\(anchor, opts\)/);
  assert.match(b0, /function calPresets\(ref\)/);
  for (const label of ['Whole Month', 'Quincena 1–15', 'Quincena 16–End', 'This Week', 'Last 7 Days']) {
    assert.ok(b0.includes(label), label);
  }
  assert.match(b0, /calRangeLabel/);
  assert.match(b0, /ArrowLeft/);
  assert.match(b0, /Escape/);
  assert.match(b0, /calOutside/);
  assert.match(css0, /\.cal-pop\{/);
  assert.match(css0, /\.cal-day\.sel\{/);
  assert.match(css0, /\.cal-day\.inrange\{/);
  assert.match(css0, /\.cal-day\.today\{/);
  // Attendance: calendar button, no native date input
  assert.match(b2, /id="attDateBtn"/);
  assert.ok(!b2.includes('type="date" id="attDate"'));
  assert.match(b2, /mode: 'single', value: attFilter\.date/);
  // Generate DTR: range button, no Month/Year/Period dropdowns
  assert.match(b2, /id="dtrRangeBtn"/);
  assert.match(b2, /mode: 'range', from: dtrState\.from, to: dtrState\.to, maxDays: 62/);
  assert.ok(!b2.includes('dtrMonthSel') && !b2.includes('dtrYearSel') && !b2.includes('dtrSheetPeriodSel'));
  assert.match(b2, /title: 'Official DTR'/);
  assert.match(css2, /\.sheet-long/);
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix25 link existing account: link/change/unlink, 409, role sync, self link', async () => {
  const mkEmp = async (no, name, type) => {
    const out = await req('/api/employees', { method: 'POST', token: adminToken,
      body: { employee_no: no, name, department_id: ids.dept, type } });
    assert.equal(out.status, 200, JSON.stringify(out.data));
    return out.data.id;
  };
  const regId = await mkEmp('LNK-001', 'Link Regular', 'regular');
  const reg2Id = await mkEmp('LNK-002', 'Link Regular Two', 'regular');
  const guardId = await mkEmp('LNK-003', 'Link Guard', 'guard');
  // Unlinked Admin account appears in linkable unlinked_accounts.
  let r = await req('/api/users', { method: 'POST', token: adminToken, body: {
    username: 'linkme.admin', password: 'secret123', role: 'admin' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const linkAdminId = r.data.id;
  r = await req('/api/users/linkable-employees', { token: adminToken });
  assert.ok(r.data.unlinked_accounts.some(a => a.username === 'linkme.admin'));
  // Link Admin -> regular employee: role unchanged.
  r = await req(`/api/users/${linkAdminId}/link`, { method: 'PUT', token: adminToken,
    body: { employee_id: regId } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.role, 'admin'); assert.equal(r.data.employee_id, regId);
  // Same link again = no-op success.
  r = await req(`/api/users/${linkAdminId}/link`, { method: 'PUT', token: adminToken,
    body: { employee_id: regId } });
  assert.equal(r.status, 200);
  // User account linked elsewhere cannot steal the employee (409 names holder).
  r = await req('/api/users', { method: 'POST', token: adminToken, body: {
    username: 'linkme.user', password: 'secret123', role: 'user', employee_id: reg2Id } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const linkUserId = r.data.id;
  r = await req(`/api/users/${linkUserId}/link`, { method: 'PUT', token: adminToken,
    body: { employee_id: regId } });
  assert.equal(r.status, 409); assert.match(r.data.error, /already has an account \(linkme\.admin\)/);
  // Guard/User unlink blocked with clear message.
  r = await req(`/api/users/${linkUserId}/link`, { method: 'PUT', token: adminToken,
    body: { employee_id: null } });
  assert.equal(r.status, 400); assert.match(r.data.error, /must stay linked/);
  // Role sync: User -> guard employee becomes Guard; sessions die.
  r = await req(`/api/users/${linkUserId}/link`, { method: 'PUT', token: adminToken,
    body: { employee_id: guardId } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.role, 'guard');
  r = await req('/api/auth/login', { method: 'POST',
    body: { username: 'linkme.user', password: 'secret123' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.user.role, 'guard');
  const linkGuardToken = r.data.token;
  r = await req(`/api/users/${linkUserId}/link`, { method: 'PUT', token: adminToken,
    body: { employee_id: reg2Id } });
  assert.equal(r.status, 200); assert.equal(r.data.role, 'user');
  r = await req('/api/me', { token: linkGuardToken });
  assert.equal(r.status, 401); // token_version bump killed the session
  r = await req('/api/auth/login', { method: 'POST',
    body: { username: 'linkme.user', password: 'secret123' } });
  assert.equal(r.status, 403); assert.match(r.data.error, /QR purposes only/);
  // Admin unlink ok, then link to guard employee keeps Admin role.
  r = await req(`/api/users/${linkAdminId}/link`, { method: 'PUT', token: adminToken,
    body: { employee_id: null } });
  assert.equal(r.status, 200); assert.equal(r.data.employee_id, null);
  r = await req(`/api/users/${linkAdminId}/link`, { method: 'PUT', token: adminToken,
    body: { employee_id: guardId } });
  assert.equal(r.status, 200); assert.equal(r.data.role, 'admin');
  await req(`/api/users/${linkAdminId}/link`, { method: 'PUT', token: adminToken,
    body: { employee_id: null } });
  // Validation + permissions.
  r = await req(`/api/users/${linkAdminId}/link`, { method: 'PUT', token: adminToken, body: {} });
  assert.equal(r.status, 400);
  r = await req(`/api/users/${linkAdminId}/link`, { method: 'PUT', token: adminToken,
    body: { employee_id: 999999 } });
  assert.equal(r.status, 404);
  r = await req('/api/auth/login', { method: 'POST',
    body: { username: 'linkme.admin', password: 'secret123' } });
  const limitedToken = r.data.token;
  r = await req(`/api/users/${linkAdminId}/link`, { method: 'PUT', token: limitedToken,
    body: { employee_id: regId } });
  assert.equal(r.status, 403); // Admin cannot link accounts
  r = await req(`/api/users/${linkAdminId}/link`, { method: 'PUT', token: guardToken,
    body: { employee_id: regId } });
  assert.equal(r.status, 403); // Guard cannot
  // Superuser self link/unlink: role stays, own session survives.
  const users = await req('/api/users', { token: adminToken });
  const superRow = users.data.find(u => u.role === 'superuser');
  const selfEmpId = await mkEmp('LNK-004', 'Link Self', 'regular');
  if (!superRow.employee_id) {
    r = await req(`/api/users/${superRow.id}/link`, { method: 'PUT', token: adminToken,
      body: { employee_id: selfEmpId } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.role, 'superuser');
    r = await req('/api/settings', { token: adminToken });
    assert.equal(r.status, 200); // not logged out
    r = await req(`/api/users/${superRow.id}/link`, { method: 'PUT', token: adminToken,
      body: { employee_id: null } });
    assert.equal(r.status, 200);
    r = await req('/api/settings', { token: adminToken });
    assert.equal(r.status, 200);
  }
  // Audit: link actions recorded and searchable by label-ish words.
  r = await req('/api/audit?limit=100&offset=0&q=user%20link', { token: adminToken });
  assert.equal(r.status, 200);
  assert.ok(r.data.rows.some(a => a.action === 'user_link'), 'user_link in audit');
  // Self password reset blocked (use Change My Password).
  r = await req(`/api/users/${superRow.id}/reset-password`, { method: 'POST',
    token: adminToken, body: { password: 'whatever123' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /Change My Password/);
  // Counts carry active breakdown.
  r = await req('/api/departments', { token: adminToken });
  assert.ok(r.data.every(d => typeof d.active_employee_count === 'number'));
  r = await req('/api/schedules', { token: adminToken });
  assert.ok(r.data.every(x => typeof x.active_employee_count === 'number'));
  r = await req('/api/positions', { token: adminToken });
  assert.ok(r.data.every(x => typeof x.active_employee_count === 'number'));
});

test('fix25 static: link UI, settings search, admin departments view, build sync', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b0 = read('public/js/batch-0-core.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const css3 = read('public/css/batch-3-settings-terminal.css');
  assert.match(b3, /function linkAccountModal\(accountId\)/);
  assert.match(b3, /function linkExistingModal\(employeeId\)/);
  assert.match(b3, /async function unlinkAccount\(id\)/);
  assert.match(b3, /Link Existing Account/);
  assert.match(b3, /\/link`/);
  assert.match(b3, /user_link: 'Account linked to employee'/);
  assert.match(b3, /data-set-search/);
  assert.match(b3, /allowedSettingsTabs/); assert.match(b3, /view only/);
  assert.ok(!/login disabled|login enabled/i.test(b3), 'no login badge wording');
  assert.match(b0, /allowedPages\(\)/);
  assert.ok(!b0.includes("me.role === 'admin' && page === 'settings'"));
  assert.match(css3, /\.set-section \.feed \.time\{display:flex;flex-wrap:wrap/);
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix26/27 static: sidebar icons, cleanup, collapse, account menu, build sync', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const html = read('public/index.html');
  const b0 = read('public/js/batch-0-core.js');
  const css0 = read('public/css/batch-0-base.css');
  // SVG icons, no emoji nav glyphs; badges + today summary + menu.
  assert.equal((html.match(/class="nav-icon"/g) || []).length, 9); // +Activity Log (fix36)
  assert.ok(!/👥|🕐|🖨|▦/.test(html), 'no emoji nav icons');
  assert.ok(!/sideToday|data-side-status|sideSetup/.test(html), 'no Today summary in sidebar (fix #27)');
  assert.ok(!/viewAsSel|viewAsWrap/.test(html), 'no View As in sidebar body (fix #27)');
  assert.match(html, /id="previewWrap"[^>]*hidden/);
  assert.match(html, /class="scan-compact"/);
  assert.match(html, /id="sideEmpBadge"/);
  assert.match(html, /id="sideAttBadge"/);
  assert.match(html, /Preview as/);
  assert.match(html, /id="whoMenu"[^>]*role="menu"/);
  assert.match(html, /id="changePwBtn">Change My Password/);
  assert.match(html, /id="logoutBtn">Log out/);
  assert.match(html, /id="sidebarToggle"/);
  assert.match(html, /id="sideVersion"/);
  // Refresh: dashboard endpoint, 30s, paused hidden/modal, stale guard.
  assert.match(b0, /async function refreshSidebar\(force\)/); // fix #46 force after mutation
  assert.match(b0, /api\('\/api\/dashboard'\)/);
  assert.match(b0, /setInterval\(refreshSidebar, 30000\)/);
  assert.match(b0, /!force && \(document\.hidden \|\| modalOpen\(\)\)/);
  assert.match(b0, /seq !== sidebarSeq/);
  assert.match(b0, /paintSideGuard\(d\.guardOnDuty\)/);
  assert.match(b0, /guard-dot \$\{g \? 'green' : 'amber'\}/);
  assert.ok(!/sideToday|sideSetup|data-side-status/.test(b0), 'sidebar refresh badges/guard only');
  assert.match(b0, /previewWrap\.hidden = me\.real_role !== 'superuser'/);
  // Collapse remembered, account name, aria-current, page title.
  assert.match(b0, /dtr_sidebar_collapsed/);
  assert.match(b0, /me\.employee_name \|\| me\.username/);
  assert.match(b0, /setAttribute\('aria-current', 'page'\)/);
  assert.match(b0, /document\.title =/);
  assert.match(css0, /#sidebar \.nav\.on::before/);
  assert.match(css0, /#app\.sidebar-collapsed\{grid-template-columns:78px/);
  assert.match(css0, /#sidebar \.nav\.on\{background:var\(--m\);color:#fff/);
  assert.ok(!/\.side-today|\.viewas-wrap|\.scan-cta/.test(css0), 'dead sidebar CSS removed');
  assert.match(css0, /\.scan-compact\{display:flex/);
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
  assert.match(read('src/batch-0-core.js'), /employee_name: u\.employee_name \|\| null/);
});

test('fix28 guard shift schedules: CRUD, assign validation, overnight compute, scan recognition', async () => {
  await clock('2027-02-10', '09:00:00'); // Wednesday
  // Create Morning + Night guard shifts; invalid durations rejected.
  let r = await req('/api/schedules', { method: 'POST', token: adminToken, body: {
    name: 'Morning Guard', mode: 'guard', shiftStart: '06:00', shiftEnd: '14:00' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.mode, 'guard');
  assert.equal(r.data.shiftStart, '06:00'); assert.equal(r.data.shiftEnd, '14:00');
  const morningId = r.data.id;
  r = await req('/api/schedules', { method: 'POST', token: adminToken, body: {
    name: 'Night Guard', mode: 'guard', shiftStart: '22:00', shiftEnd: '06:00' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const nightId = r.data.id;
  r = await req('/api/schedules', { method: 'POST', token: adminToken, body: {
    name: 'Bad Guard', mode: 'guard', shiftStart: '06:00', shiftEnd: '06:00' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /different from Shift Start/);
  r = await req('/api/schedules', { method: 'POST', token: adminToken, body: {
    name: 'Long Guard', mode: 'guard', shiftStart: '00:00', shiftEnd: '17:00' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /maximum is 16 hours/);
  // Guard shift cannot be default.
  r = await req(`/api/schedules/${morningId}/default`, { method: 'POST', token: adminToken, body: {} });
  assert.equal(r.status, 409); assert.match(r.data.error, /Fixed AM\/PM/);
  // Assign only to Guard type: regular/part-time rejected, guard ok, CSV name ok.
  r = await req('/api/employees', { method: 'POST', token: adminToken, body: {
    employee_no: 'G-REG', name: 'Regular On Guard Shift', type: 'regular', schedule_id: morningId } });
  assert.equal(r.status, 400); assert.match(r.data.error, /Guard-type employees can be assigned/);
  r = await req('/api/employees', { method: 'POST', token: adminToken, body: {
    employee_no: 'G-PT', name: 'Parttime On Guard Shift', type: 'parttime', schedule: 'Morning Guard' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /Guard-type employees can be assigned/);
  r = await req('/api/employees', { method: 'POST', token: adminToken, body: {
    employee_no: 'G-001', name: 'Morning Guard Person', type: 'guard', schedule_id: morningId } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.schedule_mode, 'guard');
  assert.deepEqual(r.data.schedule_shift, { start: '06:00', end: '14:00' });
  const morningGuard = r.data.id;
  r = await req('/api/employees/import', { method: 'POST', token: adminToken, body: {
    csv: 'employee_no,name,department,type,schedule\nG-002,Night Guard Person,College,guard,Night Guard\nG-003,Flex Guard Person,College,guard,flexible' } });
  assert.equal(r.data.created, 2, JSON.stringify(r.data));
  r = await req('/api/employees?lite=1&search=G-002&page=1', { token: adminToken });
  const nightGuard = r.data.rows[0].id;
  assert.equal(r.data.rows[0].schedule_mode, 'guard');
  r = await req('/api/employees?lite=1&search=G-003&page=1', { token: adminToken });
  assert.equal(r.data.rows[0].schedule_mode, 'flexible'); // no shift declared
  // Conversion stranding assigned guards/part-timers blocked.
  r = await req(`/api/schedules/${morningId}`, { method: 'PUT', token: adminToken, body: {
    name: 'Morning Guard', mode: 'fixed', amIn: '08:00', amOut: '12:00', pmIn: '13:00', pmOut: '17:00' } });
  assert.equal(r.status, 409); assert.match(r.data.error, /cannot use a Fixed/);
  // Holiday Feb 8: shift guard still expected (absent), Sunday Feb 7 worked = present capped.
  r = await req('/api/holidays', { method: 'POST', token: adminToken, body: {
    name: 'Fix28 Suspension', start_date: '2027-02-08', end_date: '2027-02-08' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const addLog = async (employee_id, at, kind) => {
    const out = await req('/api/attendance/logs', { method: 'POST', token: adminToken,
      body: { employee_id, at, kind, reason: 'fix28 test' } });
    assert.equal(out.status, 200, JSON.stringify(out.data));
  };
  await addLog(morningGuard, '2027-02-07T05:50', 'in');   // Sunday
  await addLog(morningGuard, '2027-02-07T15:00', 'out');  // 9.17h -> cap 8
  await addLog(morningGuard, '2027-02-09T06:05', 'in');   // open -> incomplete
  await addLog(nightGuard, '2027-02-07T21:55', 'in');     // overnight pair
  await addLog(nightGuard, '2027-02-08T06:10', 'out');    // belongs to Feb 7, cap 8
  await addLog(nightGuard, '2027-02-09T22:00', 'in');     // open overnight -> incomplete Feb 10
  const rowOn = async (date, no) => {
    const out = await req(`/api/attendance?date=${date}`, { token: adminToken });
    return out.data.rows.find(x => x.employee.employee_no === no);
  };
  let row = await rowOn('2027-02-07', 'G-001');
  assert.equal(row.day.status, 'present'); assert.equal(row.day.hours, 8);
  assert.equal(row.day.declared_shift.name, 'Morning Guard');
  row = await rowOn('2027-02-08', 'G-001'); // holiday, no log -> Absent (guard duty)
  assert.equal(row.day.status, 'absent');
  row = await rowOn('2027-02-09', 'G-001');
  assert.equal(row.day.status, 'incomplete');
  row = await rowOn('2027-02-07', 'G-002'); // overnight attributed to start date
  assert.equal(row.day.status, 'present'); assert.equal(row.day.hours, 8);
  assert.equal(row.day.declared_shift.overnight, true);
  row = await rowOn('2027-02-08', 'G-002'); // morning Out was yesterday's pair; no In today
  assert.equal(row.day.status, 'absent'); assert.equal(row.day.pairs.length, 0);
  row = await rowOn('2027-02-09', 'G-002'); // open pair past Feb 10 06:30 due
  assert.equal(row.day.status, 'incomplete');
  row = await rowOn('2027-02-08', 'G-003'); // no shift declared -> never absent
  assert.notEqual(row.day.status, 'absent');
  // Guard DTR (fix #37 separate) carries declared shift.
  r = await req(`/api/dtr?from=2027-02-07&to=2027-02-09&view=guard&search=G-001`, { token: adminToken });
  assert.equal(r.data.guard[0].days[1].status, 'absent');
  assert.match(r.data.guard[0].shift, /Morning Guard/);
  // Scan recognition: guard check-in shows shift; part-time still auto-recognized.
  r = await req(`/api/employees/${morningGuard}/qr`, { method: 'POST', token: adminToken });
  const guardPayload = r.data.payload;
  await clock('2027-02-11', '06:05:00'); // Thursday
  r = await req('/api/scan', { method: 'POST', token: adminToken, body: { payload: guardPayload } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.guardCheckIn, true);
  assert.equal(r.data.employee.type_label, 'Guard');
  assert.equal(r.data.employee.schedule_name, 'Morning Guard');
  assert.equal(r.data.employee.shift_label, '6:00 AM–2:00 PM');
  r = await req('/api/scan/status', { token: adminToken });
  assert.equal(r.data.guardOnDuty.shift.name, 'Morning Guard');
  assert.equal(r.data.guardOnDuty.shift.label, '06:00–14:00');
  r = await req('/api/employees', { method: 'POST', token: adminToken, body: {
    employee_no: 'PT-28', name: 'Thursday Part Timer', type: 'parttime',
    class_blocks: [{ weekday: 4, start_time: '09:00', end_time: '12:00' }] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const ptId = r.data.id;
  r = await req(`/api/employees/${ptId}/qr`, { method: 'POST', token: adminToken });
  const ptPayload = r.data.payload;
  await clock('2027-02-11', '08:55:00');
  r = await req('/api/scan', { method: 'POST', token: adminToken, body: { payload: ptPayload } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.employee.type_label, 'Part-time');
  assert.equal(r.data.employee.schedule_mode, 'flexible');
  assert.deepEqual(r.data.employee.declared_today, ['9:00 AM–12:00 PM']);
  assert.equal(r.data.action, 'Time In #1');
});

test('fix28 static: guard shift UI, build sync', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b0 = read('public/js/batch-0-core.js');
  const b1 = read('public/js/batch-1-dashboard-employees.js');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  assert.match(b3, /value="guard"/);
  assert.match(b3, /Guard Shift/);
  assert.match(b3, /scShiftStart/);
  assert.match(b3, /shift_label/);
  assert.match(b1, /modeOk/);
  assert.match(b1, /Guard Shift schedule, or Flexible if no shift declared/);
  assert.match(b2, /declared_shift/);
  assert.match(b0, /function guardShiftLabel/);
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix29 leave: balances, record/deduct, half day, insufficient, restore, official DTR', async () => {
  await clock('2027-02-22', '08:00:00'); // Monday, after leave range
  let r = await req('/api/leave', { token: adminToken });
  assert.equal(r.status, 200);
  const empRow = r.data.employees.find(e => e.id === ids.college);
  assert.equal(empRow.vacation_leave, 0); assert.equal(empRow.sick_leave, 0);
  r = await req(`/api/leave/balance/${ids.college}`, { method: 'PUT', token: adminToken,
    body: { vacation_leave: 15, sick_leave: 15 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // VL Mon-Tue Feb 15-16 2027 = 2 working days
  r = await req('/api/leave/records', { method: 'POST', token: adminToken, body: {
    employee_id: ids.college, type: 'VL', start_date: '2027-02-15', end_date: '2027-02-16', reason: 'Trip' } });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.days, 2);
  const vlId = r.data.id;
  assert.equal(r.data.employees.find(e => e.id === ids.college).vacation_leave, 13);
  // overlap blocked
  r = await req('/api/leave/records', { method: 'POST', token: adminToken, body: {
    employee_id: ids.college, type: 'SL', start_date: '2027-02-16', end_date: '2027-02-16' } });
  assert.equal(r.status, 409); assert.match(r.data.error, /already has leave/);
  // half-day SL Wed Feb 17
  r = await req('/api/leave/records', { method: 'POST', token: adminToken, body: {
    employee_id: ids.college, type: 'SL', start_date: '2027-02-17', end_date: '2027-02-17', half_day: true } });
  assert.equal(r.status, 200); assert.equal(r.data.days, 0.5);
  assert.equal(r.data.employees.find(e => e.id === ids.college).sick_leave, 14.5);
  const slId = r.data.id;
  // insufficient blocked, override works then delete restores
  r = await req('/api/leave/records', { method: 'POST', token: adminToken, body: {
    employee_id: ids.hs, type: 'VL', start_date: '2027-02-15', end_date: '2027-02-16' } });
  assert.equal(r.status, 409); assert.match(r.data.error, /Insufficient VL balance/);
  r = await req('/api/leave/records', { method: 'POST', token: adminToken, body: {
    employee_id: ids.hs, type: 'VL', start_date: '2027-02-15', end_date: '2027-02-16', override: true } });
  assert.equal(r.status, 200); const overrideId = r.data.id;
  r = await req(`/api/leave/records/${overrideId}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.data.employees.find(e => e.id === ids.hs).vacation_leave, 0);
  // Attendance on leave day: Leave status, not absent/no-log
  r = await req('/api/attendance?date=2027-02-15&search=EMP-001', { token: adminToken });
  assert.equal(r.data.rows[0].day.status, 'leave');
  assert.equal(r.data.rows[0].day.leave_type, 'VL');
  // Official DTR Feb 15-21: L L L A A A S, leave 2.5, absent 3
  r = await req('/api/dtr?from=2027-02-15&to=2027-02-21&view=official&search=EMP-001', { token: adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.dates.length, 7);
  assert.deepEqual(r.data.official[0].cells.map(c => c.code), ['VL','VL','SL','A','A','A','']); // Sunday blank (fix36)
  assert.equal(r.data.official[0].totals.leave, 2.5);
  assert.equal(r.data.official[0].totals.absent, 3);
  assert.equal(r.data.official[0].totals.present, 0);
  // Official CSV shape
  const raw = await fetch(`${base}/api/dtr.csv?from=2027-02-15&to=2027-02-21&view=official&search=EMP-001`,
    { headers: { Authorization: 'Bearer ' + adminToken } });
  const csv = await raw.text();
  assert.match(raw.headers.get('content-disposition'), /SMC-OFFICIAL-DTR-2027-02-15_to_2027-02-21\.csv/);
  assert.match(csv, /EMPLOYEE ID.*EMPLOYEE NAME.*DEPARTMENT.*2027-02-15.*TOTAL DAYS PRESENT.*OFFICIAL LEAVE.*LWP/);
  assert.match(csv, /EMP-001.*Test College Regular.*"VL","VL","SL","A","A","A","","0","2\.5","0"/);
  // Admin: leave view + official allowed, record/balance blocked
  r = await req('/api/users', { method: 'POST', token: adminToken, body: {
    username: 'hr.admin29', password: 'secret123', role: 'admin' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'hr.admin29', password: 'secret123' } });
  const hrToken = r.data.token;
  r = await req('/api/leave', { token: hrToken }); assert.equal(r.status, 200);
  r = await req('/api/dtr?from=2027-02-15&to=2027-02-21&view=official', { token: hrToken });
  assert.equal(r.status, 200);
  r = await req('/api/leave/records', { method: 'POST', token: hrToken, body: {
    employee_id: ids.college, type: 'VL', start_date: '2027-03-01', end_date: '2027-03-01' } });
  assert.equal(r.status, 403);
  r = await req(`/api/leave/balance/${ids.college}`, { method: 'PUT', token: hrToken,
    body: { vacation_leave: 99, sick_leave: 99 } });
  assert.equal(r.status, 403);
  // delete VL restores
  r = await req(`/api/leave/records/${vlId}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.data.employees.find(e => e.id === ids.college).vacation_leave, 15);
  await req(`/api/leave/records/${slId}`, { method: 'DELETE', token: adminToken });
});

test('fix29 static: official primary, leave tab, build sync', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const css2 = read('public/css/batch-2-attendance-dtr.css');
  assert.ok(b2.indexOf("title: 'Official DTR'") < b2.indexOf("title: 'Time DTR'"));
  assert.match(b2, /EMPLOYEE ID/); assert.match(b2, /TOTAL DAYS PRESENT/);
  assert.match(b2, /OFFICIAL LEAVE/); assert.match(b2, /<th>LWP<\/th>/); assert.match(b2, /OFFICIAL DAILY TIME RECORD/);
  assert.match(b2, /Prepared by/); assert.match(b2, /Checked by/);
  assert.match(b3, /setLeave/); assert.match(b3, /leaveTypes\.map/); // dynamic type columns (fix31)
  assert.match(b3, /leaveRecordModal/); assert.match(b3, /leaveBalanceModal/);
  assert.match(css2, /official-table/); assert.match(css2, /dtr-card-primary/);
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix30 logbook: slots, part-time pairs/extra, leave label, CSV, roles', async () => {
  await clock('2027-03-10', '08:00:00'); // Wednesday
  await req(`/api/employees/${ids.parttime}/active`, { method: 'POST', token: adminToken, body: { active: true } });
  // Regular slots Mon Mar 8 2027
  for (const [at, slot] of [['2027-03-08T08:00','am_in'],['2027-03-08T12:00','am_out'],
      ['2027-03-08T13:00','pm_in'],['2027-03-08T17:00','pm_out']]) {
    const add = await req('/api/attendance/logs', { method: 'POST', token: adminToken,
      body: { employee_id: ids.college, at, slot, reason: 'fix30 logbook' } });
    assert.equal(add.status, 200, JSON.stringify(add.data));
  }
  // Part-time 3 pairs same day -> AM pair, PM pair, extra pair
  for (const [at, kind] of [['2027-03-08T09:00','in'],['2027-03-08T12:00','out'],
      ['2027-03-08T14:00','in'],['2027-03-08T15:00','out'],
      ['2027-03-08T16:00','in'],['2027-03-08T17:00','out']]) {
    const add = await req('/api/attendance/logs', { method: 'POST', token: adminToken,
      body: { employee_id: ids.parttime, at, kind, reason: 'fix30 logbook' } });
    assert.equal(add.status, 200, JSON.stringify(add.data));
  }
  // Leave Tue Mar 9 for college regular (balance 15 after fix29 restore)
  let r = await req('/api/leave/records', { method: 'POST', token: adminToken, body: {
    employee_id: ids.college, type: 'VL', start_date: '2027-03-09', end_date: '2027-03-09' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const leaveId = r.data.id;

  r = await req('/api/dtr?from=2027-03-08&to=2027-03-09&view=logbook&search=EMP-001', { token: adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.dates, ['2027-03-08', '2027-03-09']);
  const reg = r.data.logbook[0];
  assert.equal(reg.employee.employee_no, 'EMP-001');
  assert.deepEqual([reg.days[0].amIn, reg.days[0].amOut, reg.days[0].pmIn, reg.days[0].pmOut],
    ['8:00 AM', '12:00 PM', '1:00 PM', '5:00 PM']);
  assert.equal(reg.days[1].label, 'VL');

  r = await req('/api/dtr?from=2027-03-08&to=2027-03-08&view=logbook&search=EMP-004', { token: adminToken });
  const pt = r.data.logbook[0].days[0];
  assert.deepEqual([pt.amIn, pt.amOut, pt.pmIn, pt.pmOut], ['9:00 AM', '12:00 PM', '2:00 PM', '3:00 PM']);
  assert.deepEqual(pt.extra, [{ in: '4:00 PM', out: '5:00 PM' }]);

  const raw = await fetch(`${base}/api/dtr.csv?from=2027-03-08&to=2027-03-09&view=logbook&search=EMP-001`,
    { headers: { Authorization: 'Bearer ' + adminToken } });
  const csv = await raw.text();
  assert.match(raw.headers.get('content-disposition'), /SMC-LOGBOOK-DTR-2027-03-08_to_2027-03-09\.csv/);
  assert.match(csv, /EMPLOYEE NO\..*EMPLOYEE NAME.*2027-03-08 AM IN.*2027-03-08 PM OUT.*2027-03-09 AM IN/);
  assert.match(csv, /EMP-001.*8:00 AM.*5:00 PM.*"VL"/);

  // Admin: logbook + individual allowed, bulk ids blocked
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'hr.admin29', password: 'secret123' } });
  const hrToken = r.data.token;
  r = await req('/api/dtr?from=2027-03-08&to=2027-03-09&view=logbook', { token: hrToken });
  assert.equal(r.status, 200);
  r = await req(`/api/dtr?from=2027-03-08&to=2027-03-09&view=sheets&employee_id=${ids.college}`, { token: hrToken });
  assert.equal(r.status, 200);
  r = await req(`/api/dtr?from=2027-03-08&to=2027-03-09&view=sheets&ids=${ids.college},${ids.hs}`, { token: hrToken });
  assert.equal(r.status, 403);
  r = await req('/api/dtr?from=2027-03-08&to=2027-03-09&view=sheets', { token: hrToken });
  assert.equal(r.status, 403);
  await req(`/api/leave/records/${leaveId}`, { method: 'DELETE', token: adminToken });
});

test('fix30 static: merged Time DTR dropdown, Logbook A4 chunking, build sync', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const css2 = read('public/css/batch-2-attendance-dtr.css');
  const css3 = read('public/css/batch-3-settings-terminal.css');
  assert.match(b2, /title: 'Time DTR'/); assert.match(b2, /title: 'Logbook DTR'/);
  assert.ok(!b2.includes('All Time DTR')); assert.ok(!b2.includes('Bulk Time DTR'));
  assert.match(b2, /id="dtrTimeMode"/); assert.match(b2, /dtr\.bulk/);
  assert.match(b2, /LOGBOOK_DATES_PER_CHUNK = 3/);
  assert.match(b2, /EMPLOYEE NO\./); assert.match(b2, /AM IN/); assert.match(b2, /Page \$\{pageInfo\.page\} of/);
  assert.match(css2, /logbook-table/); assert.match(css2, /lb-print-page/);
  assert.match(css2, /position:sticky/);
  assert.match(css3, /\.logbook-dtr,\.guard-dtr\{page:a4-landscape\}/);
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix31 custom leave types: CRUD, dynamic balance/record/code, delete block, activity filter', async () => {
  await clock('2027-04-06', '08:00:00');
  let r = await req('/api/leave', { token: adminToken });
  assert.deepEqual(r.data.types.map(t => t.code), ['VL', 'SL']);
  r = await req('/api/leave/types', { method: 'POST', token: adminToken,
    body: { name: 'Emergency Leave', code: 'el' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const el = r.data.types.find(t => t.code === 'EL'); assert.ok(el);
  r = await req('/api/leave/types', { method: 'POST', token: adminToken,
    body: { name: 'Other', code: 'EL' } }); assert.equal(r.status, 409);
  r = await req('/api/leave/types', { method: 'POST', token: adminToken,
    body: { name: 'Bad', code: 'E1' } }); assert.equal(r.status, 400);
  r = await req(`/api/leave/balance/${ids.college}`, { method: 'PUT', token: adminToken,
    body: { balances: { [el.id]: 5 } } });
  assert.equal(r.data.employees.find(e => e.id === ids.college).balances[el.id], 5);
  r = await req('/api/leave/records', { method: 'POST', token: adminToken, body: {
    employee_id: ids.college, type_id: el.id, start_date: '2027-04-05', end_date: '2027-04-05' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const recId = r.data.id;
  assert.equal(r.data.employees.find(e => e.id === ids.college).balances[el.id], 4);
  assert.equal(r.data.records.find(x => x.id === recId).type, 'EL');
  r = await req('/api/attendance?date=2027-04-05', { token: adminToken });
  assert.equal(r.data.rows.find(x => x.employee.id === ids.college).day.leave_type, 'EL');
  r = await req('/api/dtr?from=2027-04-05&to=2027-04-05&view=official', { token: adminToken });
  assert.equal(r.data.official.find(x => x.employee.id === ids.college).cells[0].code, 'EL');
  r = await req(`/api/leave/types/${el.id}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.status, 409); assert.match(r.data.error, /cannot be deleted/);
  r = await req(`/api/leave/types/${el.id}`, { method: 'PUT', token: adminToken,
    body: { name: 'Emergency Leave', code: 'EM' } });
  assert.equal(r.data.records.find(x => x.id === recId).type, 'EM');
  r = await req(`/api/leave/records/${recId}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.data.employees.find(e => e.id === ids.college).balances[el.id], 5);
  await req(`/api/leave/balance/${ids.college}`, { method: 'PUT', token: adminToken,
    body: { balances: { [el.id]: 0 } } });
  r = await req(`/api/leave/types/${el.id}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.status, 200); assert.ok(!r.data.types.some(t => t.id === el.id));
  // Activity category filters
  r = await req('/api/audit?limit=50&offset=0&category=leave', { token: adminToken });
  assert.ok(r.data.rows.length && r.data.rows.every(a => a.action.startsWith('leave')));
  r = await req('/api/audit?limit=50&offset=0&category=accounts', { token: adminToken });
  assert.ok(r.data.rows.every(a => /^(user_|view_as|setup|auto_account)/.test(a.action)));
  // Admin read-only leave types
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'hr.admin29', password: 'secret123' } });
  const hr = r.data.token;
  r = await req('/api/leave/types', { method: 'POST', token: hr, body: { name: 'X Leave', code: 'XL' } });
  assert.equal(r.status, 403);
  r = await req('/api/leave', { token: hr }); assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.data.types));
});

test('fix31 static: grouped settings, title actions, modal adds, audit chips, build sync', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const css3 = read('public/css/batch-3-settings-terminal.css');
  assert.match(b3, /setHead\('Departments'/); assert.match(b3, /addNameModal\('department'\)/);
  assert.match(b3, /addNameModal\('position'\)/);
  assert.ok(!b3.includes('id="deptName"')); assert.ok(!b3.includes('id="posName"'));
  assert.match(b3, /setGroup\('Annual Holidays'/);
  assert.match(b3, /setGroup\('Holidays & Suspensions'/);
  assert.match(b3, /accountRowHtml/); assert.match(b3, /\['superuser','Superuser'\]/);
  assert.match(b3, /Add Leave Type/); assert.match(b3, /leaveTypeModal/);
  assert.match(b3, /AUDIT_CATS/); assert.match(b3, /id="auditCat"/); // fix42 dropdown
  assert.match(b3, /auditListHtml/); assert.match(b3, /date-badge/);
  assert.match(css3, /\.set-head\{/); assert.match(css3, /\.set-group\{/);
  assert.match(css3, /\.set-menu-pop\{/); assert.match(css3, /\.audit-toolbar\{/); // fix42
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix32 static: audit chips not squeezed by dashboard .chip icon', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const css3 = read('public/css/batch-3-settings-terminal.css');
  // fix42 superseded audit chips with a category dropdown
  assert.ok(b3.includes('id="auditCat" class="filter-select"'));
  assert.ok(!b3.includes('audit-chip'));
  assert.match(css3, /\.audit-toolbar\{margin:10px 0\}/);
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix33 static: elderly terminal, jsQR fallback, big slot buttons, no payload input', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const html = read('public/index.html');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const css3 = read('public/css/batch-3-settings-terminal.css');
  assert.ok(!html.includes('/js/vendor/jsQR.js')); // fix40: lazy-loaded by terminal only
  assert.ok(b3.includes("'/js/vendor/jsQR.js'"));
  assert.ok(fs.existsSync(__dirname + '/../public/js/vendor/jsQR.js'));
  assert.ok(fs.existsSync(__dirname + '/../public/js/vendor/jsQR-LICENSE.txt'));
  assert.ok(!html.includes('wedgeInput')); assert.ok(!html.includes('slotOverride'));
  assert.ok(!b3.includes('wedgeInput')); assert.ok(!b3.includes('slotOverride'));
  for (const slot of ['auto', 'am_in', 'am_out', 'pm_in', 'pm_out'])
    assert.ok(html.includes(`data-slot="${slot}"`), slot);
  assert.ok(html.includes('Ilagay ang QR sa loob ng kahon'));
  assert.ok(html.includes('USB scanner ready'));
  assert.ok(html.includes('Type code manually'));
  assert.match(b3, /BarcodeDetector/); assert.match(b3, /jsQR\(img\.data/);
  assert.match(b3, /isSecureContext/); assert.match(b3, /NotAllowedError/);
  assert.match(b3, /camRetryBtn/); assert.match(b3, /enumerateDevices/);
  assert.match(css3, /#terminal\{background:#f6efe6/);
  assert.match(css3, /\.slotbtn\{min-height:76px/);
  assert.match(css3, /\.slotbtn\.on\{background:var\(--m\)/);
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix34 static: terminal fits 100dvh, side recent panel, logbook modal', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const html = read('public/index.html');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const css3 = read('public/css/batch-3-settings-terminal.css');
  assert.ok(html.includes('class="term-main"'));
  assert.ok(html.includes('class="term-left"'));
  assert.match(css3, /#terminal\{height:100dvh;max-height:100dvh;overflow:hidden;flex-direction:column/);
  assert.match(css3, /\.term-main\{[^}]*grid-template-columns:minmax\(0,1fr\) 300px/);
  assert.match(css3, /#terminal \.scanbox\{width:min\(38vh,340px,100%\);height:min\(38vh,340px\)/);
  assert.match(css3, /#terminal \.clock\{font-size:clamp\(34px,6vh,44px\)/);
  assert.match(css3, /\.slotbtn\{min-height:52px;height:52px;font-size:18px/);
  assert.ok(!css3.includes('.recent-scans')); // fix40: dead recent-panel CSS removed
  assert.ok(css3.includes('@media(max-width:900px){.term-main{grid-template-columns:minmax(0,1fr)}}'));
  assert.match(css3, /#terminal \.scanbox\{width:min\(32vh,300px,100%\);height:min\(32vh,300px\)\}/);
  assert.match(css3, /\.confirm-card\{max-height:calc\(100dvh - 24px\);overflow-y:auto/);
  assert.ok(b3.includes("$('#terminal').style.display = 'flex'"));
  assert.ok(b3.includes('termTodayLogs'));
  assert.ok(b3.includes("Today's logbook"));
  assert.ok(!b3.includes("scrollTo({ top: el.offsetTop"));
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix35 static: pure scanner, no recent panel, camera focus, normal letters', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const html = read('public/index.html');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const css3 = read('public/css/batch-3-settings-terminal.css');
  assert.ok(!html.includes('recentScans'));
  assert.ok(!html.includes('RECENT SCANS'));
  assert.ok(!b3.includes('recentScans'));
  assert.ok(b3.includes("Today's logbook")); // logbook popup kept
  assert.match(css3, /\.term-main\{width:min\(760px,100%\);display:block/);
  assert.match(css3, /#terminal \.scanbox\{width:min\(52vh,520px,100%\);height:min\(52vh,520px\)\}/);
  assert.match(css3, /#terminal \.clock\{font-size:32px\}/);
  assert.match(css3, /\.scan-instruct\{font-size:20px/);
  assert.match(css3, /\.slotbtn\{min-height:48px;height:48px;font-size:16px/);
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix36 Official vs LWP: deduction, official totals, Sunday blank, instant DTR', async () => {
  await clock('2027-05-10', '08:00:00');
  let r = await req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'admin123' } });
  adminToken = r.data.token;
  r = await req('/api/leave', { token: adminToken });
  const vl = r.data.types.find(t => t.code === 'VL');
  r = await req(`/api/leave/balance/${ids.college}`, { method: 'PUT', token: adminToken,
    body: { balances: { [vl.id]: 5 } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // Official Mon May 3 (deducts), LWP Tue May 4 (no deduction, even type VL)
  r = await req('/api/leave/records', { method: 'POST', token: adminToken, body: {
    employee_id: ids.college, type_id: vl.id, classification: 'official',
    start_date: '2027-05-03', end_date: '2027-05-03' } });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.paid, true);
  const offId = r.data.id;
  assert.equal(r.data.employees.find(e => e.id === ids.college).balances[vl.id], 4);
  r = await req('/api/leave/records', { method: 'POST', token: adminToken, body: {
    employee_id: ids.college, type_id: vl.id, classification: 'lwp',
    start_date: '2027-05-04', end_date: '2027-05-04' } });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.paid, false);
  const lwpId = r.data.id;
  assert.equal(r.data.employees.find(e => e.id === ids.college).balances[vl.id], 4); // unchanged
  assert.equal(r.data.records.find(x => x.id === lwpId).paid, false);
  // Immediately reflected in Official DTR (no stale cache server-side)
  r = await req('/api/dtr?from=2027-05-03&to=2027-05-09&view=official&search=EMP-001', { token: adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.official[0].cells.map(c => c.code),
    ['VL', 'VL', 'A', 'A', 'A', 'A', '']); // fix37: LWP day shows type code; Sun blank
  assert.equal(r.data.official[0].totals.official_leave, 1);
  assert.equal(r.data.official[0].totals.lwp, 1);
  assert.equal(r.data.official[0].totals.present, 0);
  // LWP with zero balance still records (no insufficient block)
  await req(`/api/leave/balance/${ids.college}`, { method: 'PUT', token: adminToken,
    body: { balances: { [vl.id]: 0 } } });
  r = await req('/api/leave/records', { method: 'POST', token: adminToken, body: {
    employee_id: ids.college, type_id: vl.id, paid: false,
    start_date: '2027-05-05', end_date: '2027-05-05' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const lwp2 = r.data.id;
  // Delete LWP restores nothing; delete Official restores 1
  r = await req(`/api/leave/records/${lwpId}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.data.employees.find(e => e.id === ids.college).balances[vl.id], 0);
  r = await req(`/api/leave/records/${offId}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.data.employees.find(e => e.id === ids.college).balances[vl.id], 1);
  await req(`/api/leave/records/${lwp2}`, { method: 'DELETE', token: adminToken });
});

test('fix36 Total Hours report: rows, hh:mm, CSV, admin allowed', async () => {
  // Mar 8 2027 college regular has 8h from fix30 logs
  let r = await req('/api/dtr?from=2027-03-08&to=2027-03-08&view=hours&search=EMP-001', { token: adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.hours[0].days_present, 1);
  assert.equal(r.data.hours[0].total_hours, 8);
  assert.equal(r.data.hours[0].total_hours_hm, '8:00');
  const raw = await fetch(`${base}/api/dtr.csv?from=2027-03-08&to=2027-03-08&view=hours&search=EMP-001`,
    { headers: { Authorization: 'Bearer ' + adminToken } });
  const csv = await raw.text();
  assert.match(raw.headers.get('content-disposition'), /SMC-TOTAL-HOURS-2027-03-08_to_2027-03-08\.csv/);
  assert.match(csv, /EMPLOYEE NO\..*DAYS PRESENT.*TOTAL HOURS.*HH:MM/);
  assert.match(csv, /EMP-001.*8.*8:00/);
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'hr.admin29', password: 'secret123' } });
  r = await req('/api/dtr?from=2027-03-08&to=2027-03-08&view=hours', { token: r.data.token });
  assert.equal(r.status, 200);
  r = await req('/api/dtr?from=2027-03-08&to=2027-03-08&view=bogus', { token: adminToken });
  assert.equal(r.status, 400);
});

test('fix36 static: menus, calendar, activity sidebar, leave modals, hours', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const html = read('public/index.html');
  const b0 = read('public/js/batch-0-core.js');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const css3 = read('public/css/batch-3-settings-terminal.css');
  // Activity in sidebar above terminal, not a Settings tab
  assert.ok(html.indexOf('data-p="activity"') < html.indexOf('scan-row'));
  assert.match(html, /nav nav-small" data-p="activity"/);
  assert.ok(!b3.includes("['setAudit'")); assert.ok(!b3.includes("secAttrs('setAudit')"));
  assert.match(b3, /async function renderActivity/);
  assert.match(b0, /activity: renderActivity/);
  assert.match(css3, /grid-template-columns:repeat\(6/);
  // menus flip/clamp/deselect
  assert.match(b3, /function positionSetMenu/); assert.match(b3, /closeSetMenus/);
  assert.match(b3, /pointerdown/); assert.match(css3, /\.set-menu-pop\{position:fixed/);
  // calendar presets opt-out + clamp
  assert.match(b0, /opts\.presets !== false/); assert.match(b0, /maxHeight/);
  assert.match(b3, /presets: false/);
  // leave classification + credits dropdown + DTR clear
  assert.match(b3, /Official Leave — deducts credits/); assert.match(b3, /LWP \(Leave Without Pay\)/);
  assert.match(b3, /id="lvType"/); assert.match(b3, /Current .* balance/);
  assert.ok(!b3.includes('lvBal'));
  assert.match(b3, /dtrClearGenerated/); assert.match(b2, /function dtrClearGenerated/);
  // official totals + hours button/report
  assert.match(b2, /OFFICIAL LEAVE/); assert.match(b2, /id="dtrHoursBtn"|dtrHoursBtn/);
  assert.match(b2, /Total Hours/); assert.match(b2, /TOTAL HOURS \(HH:MM\)/);
  assert.match(css3, /\.hours-dtr\{page:a4-portrait\}/);
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix37 leave code cell + LWP total; guards separate Guard DTR', async () => {
  let r = await req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'admin123' } });
  adminToken = r.data.token;
  r = await req('/api/leave', { token: adminToken });
  const sl = r.data.types.find(x => x.code === 'SL');
  r = await req('/api/leave/records', { method: 'POST', token: adminToken, body: {
    employee_id: ids.college, type_id: sl.id, classification: 'lwp',
    start_date: '2027-05-06', end_date: '2027-05-06' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const recId = r.data.id;
  r = await req('/api/dtr?from=2027-05-06&to=2027-05-06&view=official&search=EMP-001', { token: adminToken });
  assert.equal(r.data.official[0].cells[0].code, 'SL'); // not LWP
  assert.equal(r.data.official[0].totals.lwp, 1);
  assert.equal(r.data.official[0].totals.official_leave, 0);
  r = await req('/api/attendance?date=2027-05-06&search=EMP-001', { token: adminToken });
  assert.equal(r.data.rows[0].day.leave_type, 'SL');
  r = await req('/api/dtr?from=2027-05-06&to=2027-05-06&view=logbook&search=EMP-001', { token: adminToken });
  assert.equal(r.data.logbook[0].days[0].label, 'SL');
  await req(`/api/leave/records/${recId}`, { method: 'DELETE', token: adminToken });
  // Guards excluded from regular DTRs
  for (const view of ['official', 'logbook', 'hours']) {
    r = await req(`/api/dtr?from=2027-05-03&to=2027-05-09&view=${view}`, { token: adminToken });
    const rows = r.data[view === 'hours' ? 'hours' : view];
    assert.ok(!rows.some(x => x.employee.employee_no === 'EMP-005'), view + ' excludes guard');
  }
  r = await req(`/api/dtr?from=2027-05-03&to=2027-05-09&ids=${ids.college},${ids.guard}`, { token: adminToken });
  assert.deepEqual(r.data.sheets.map(s => s.employee.employee_no), ['EMP-001']);
  r = await req(`/api/dtr?from=2027-05-03&to=2027-05-09&employee_id=${ids.guard}`, { token: adminToken });
  assert.equal(r.status, 400); assert.match(r.data.error, /Guard DTR/);
  // Guard DTR: guards only, shift + totals, CSV, Admin allowed
  r = await req('/api/dtr?from=2027-05-03&to=2027-05-09&view=guard', { token: adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.guard.length >= 1);
  assert.ok(r.data.guard.every(x => x.employee.type === 'guard'));
  assert.ok('shift' in r.data.guard[0] && 'total_hours_hm' in r.data.guard[0]);
  const raw = await fetch(`${base}/api/dtr.csv?from=2027-05-03&to=2027-05-09&view=guard`,
    { headers: { Authorization: 'Bearer ' + adminToken } });
  assert.match(raw.headers.get('content-disposition'), /SMC-GUARD-DTR-/);
  assert.match(await raw.text(), /SHIFT.*TOTAL HOURS/);
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'hr.admin29', password: 'secret123' } });
  r = await req('/api/dtr?from=2027-05-03&to=2027-05-09&view=guard', { token: r.data.token });
  assert.equal(r.status, 200);
});

test('fix37 static: scan sketch layout, guard card, legend', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const html = read('public/index.html');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const css3 = read('public/css/batch-3-settings-terminal.css');
  assert.ok(html.indexOf('confirm-left') < html.indexOf('confirm-right'));
  assert.match(html, /id="confirmEmpId"/);
  assert.ok(html.indexOf('confirmEmpId') < html.indexOf('confirmName'));
  assert.ok(html.indexOf('confirmTime') < html.indexOf('confirmAction'));
  assert.match(b3, /Time In \/ Morning/); assert.match(b3, /initials\(out\.employee\.name/);
  assert.match(css3, /\.confirm-main\{display:flex/);
  assert.match(b2, /title: 'Guard DTR'/); assert.match(b2, /function dtrGuardHtml/);
  assert.match(b2, /e\.type !== 'guard'/);
  assert.match(b2, /LWP counted in the LWP column/);
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix38 static: scan modal square, 20px padding, Scan Next spacing', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const css3 = read('public/css/batch-3-settings-terminal.css');
  assert.match(css3, /\.confirm-card\{padding:20px;border-radius:0\}/);
  assert.match(css3, /\.confirm-photo,\.confirm-initials\{border-radius:0\}/);
  assert.match(css3, /#confirmBtn\{margin-top:20px;border-radius:0\}/);
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix39 late+grace: College 15m, HS 7:15 none, part-time/guard never, Total Late', async () => {
  let r = await req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'admin123' } });
  adminToken = r.data.token;
  await clock('2027-06-01', '18:00:00');
  // Seeded grace: College 15, High School 0 at 07:15
  r = await req('/api/schedules', { token: adminToken });
  const collegeSched = r.data.find(x => x.name === 'College');
  const hsSched = r.data.find(x => x.name === 'High School');
  assert.equal(collegeSched.grace_minutes, 15);
  assert.equal(hsSched.grace_minutes, 0);
  assert.equal(hsSched.amIn, '07:15');
  // Schedule form API: checkbox on + minutes, off = 0, invalid rejected
  r = await req('/api/schedules', { method: 'POST', token: adminToken, body: {
    name: 'Grace Test Office', mode: 'fixed', amIn: '08:00', amOut: '12:00',
    pmIn: '13:00', pmOut: '17:00', grace_enabled: true, grace_minutes: 10 } });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.grace_minutes, 10);
  const graceId = r.data.id;
  r = await req(`/api/schedules/${graceId}`, { method: 'PUT', token: adminToken, body: {
    name: 'Grace Test Office', mode: 'fixed', amIn: '08:00', amOut: '12:00',
    pmIn: '13:00', pmOut: '17:00', grace_enabled: false, grace_minutes: 10 } });
  assert.equal(r.data.grace_minutes, 0);
  r = await req('/api/schedules', { method: 'POST', token: adminToken, body: {
    name: 'Bad Grace', mode: 'fixed', amIn: '08:00', amOut: '12:00',
    pmIn: '13:00', pmOut: '17:00', grace_enabled: true, grace_minutes: 999 } });
  assert.equal(r.status, 400); assert.match(r.data.error, /Grace period/);
  await req(`/api/schedules/${graceId}`, { method: 'DELETE', token: adminToken });
  const add = async (employee_id, at, slot) => {
    const out = await req('/api/attendance/logs', { method: 'POST', token: adminToken,
      body: { employee_id, at, slot, reason: 'fix39 test' } });
    assert.equal(out.status, 200, JSON.stringify(out.data));
  };
  // College May 3: AM 8:15 on time (grace boundary), PM 13:16 = Late 1m
  for (const [at, slot] of [['2027-05-03T08:15','am_in'],['2027-05-03T12:00','am_out'],
      ['2027-05-03T13:16','pm_in'],['2027-05-03T17:00','pm_out'],
      // College May 4: AM 8:16 = Late 1m, PM on time
      ['2027-05-04T08:16','am_in'],['2027-05-04T12:00','am_out'],
      ['2027-05-04T13:00','pm_in'],['2027-05-04T17:00','pm_out']]) await add(ids.college, at, slot);
  // HS May 3: 7:15 on time; May 4: 7:16 = Late 1m (no grace)
  for (const [at, slot] of [['2027-05-03T07:15','am_in'],['2027-05-03T12:00','am_out'],
      ['2027-05-03T13:00','pm_in'],['2027-05-03T17:00','pm_out'],
      ['2027-05-04T07:16','am_in'],['2027-05-04T12:00','am_out'],
      ['2027-05-04T13:00','pm_in'],['2027-05-04T17:00','pm_out']]) await add(ids.hs, at, slot);
  // Part-time + guard pairs late in the day: never late
  for (const [employee_id, at, kind] of [
      [ids.parttime, '2027-05-03T09:30', 'in'], [ids.parttime, '2027-05-03T11:00', 'out'],
      [ids.guard, '2027-05-03T09:30', 'in'], [ids.guard, '2027-05-03T17:30', 'out']]) {
    const out = await req('/api/attendance/logs', { method: 'POST', token: adminToken,
      body: { employee_id, at, kind, reason: 'fix39 test' } });
    assert.equal(out.status, 200, JSON.stringify(out.data));
  }
  r = await req('/api/attendance?date=2027-05-03', { token: adminToken });
  const byNo = Object.fromEntries(r.data.rows.map(x => [x.employee.employee_no, x]));
  assert.equal(byNo['EMP-001'].day.late_am_minutes, 0);
  assert.equal(byNo['EMP-001'].day.late_pm_minutes, 1);
  assert.equal(byNo['EMP-001'].day.late_minutes, 1);
  assert.equal(byNo['EMP-001'].day.status, 'present'); // badge only
  assert.equal(byNo['EMP-002'].day.late_minutes, 0);
  assert.equal(byNo['EMP-004'].day.late_minutes, 0);
  assert.equal(byNo['EMP-005'].day.late_minutes, 0);
  assert.ok(r.data.summary.late >= 1);
  r = await req('/api/attendance?date=2027-05-04&status=late', { token: adminToken });
  assert.ok(r.data.rows.some(x => x.employee.employee_no === 'EMP-001'));
  assert.ok(r.data.rows.some(x => x.employee.employee_no === 'EMP-002'));
  assert.ok(r.data.rows.every(x => x.day.late_minutes > 0));
  // Total Hours report: Total Late sums both days
  r = await req('/api/dtr?from=2027-05-03&to=2027-05-04&view=hours', { token: adminToken });
  const hCollege = r.data.hours.find(x => x.employee.employee_no === 'EMP-001');
  const hHs = r.data.hours.find(x => x.employee.employee_no === 'EMP-002');
  assert.equal(hCollege.total_late_minutes, 2);
  assert.equal(hCollege.total_late_hm, '0:02');
  assert.equal(hCollege.late_days, 2);
  assert.equal(hHs.total_late_minutes, 1);
  assert.ok(!r.data.hours.some(x => x.employee.employee_no === 'EMP-005')); // guard separate
  const raw = await fetch(`${base}/api/dtr.csv?from=2027-05-03&to=2027-05-04&view=hours`,
    { headers: { Authorization: 'Bearer ' + adminToken } });
  const csv = await raw.text();
  assert.match(csv, /TOTAL LATE \(HH:MM\).*TOTAL LATE \(MINUTES\)/);
  assert.match(csv, /EMP-001.*0:02.*2/);
  // Guard DTR carries no late column
  const graw = await fetch(`${base}/api/dtr.csv?from=2027-05-03&to=2027-05-04&view=guard`,
    { headers: { Authorization: 'Bearer ' + adminToken } });
  assert.ok(!(await graw.text()).includes('LATE'));
});

test('fix39 static: grace checkbox, late badge/chip, Total Late column', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b1 = read('public/js/batch-1-dashboard-employees.js');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  assert.match(b3, /id="scGraceOn"/); assert.match(b3, /Apply grace period/);
  assert.match(b3, /id="scGrace"/); assert.match(b3, /grace_enabled/);
  assert.match(b3, /Part-time and Guard are never late/);
  assert.match(b2, /\['late', 'Late', s\.late \|\| 0\]/); // fix42 dropdown option
  assert.match(b2, /TOTAL LATE \(HH:MM\)/); assert.match(b2, /total_late_minutes/);
  assert.match(b2, /Total late:/);
  assert.match(b1, /late today/);
  assert.match(read('src/db.js'), /grace_minutes/);
  assert.match(read('src/compute.js'), /BEYOND start\+grace/);
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix40 audit: security headers, cache policy, lite payloads, batched queries', async () => {
  const home = await fetch(base + '/');
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(home.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(home.headers.get('x-powered-by'), null);
  assert.match(home.headers.get('cache-control') || '', /no-cache/);
  const logo = await fetch(base + '/logo.png');
  assert.match(logo.headers.get('cache-control') || '', /max-age=86400/);
  const js = await fetch(base + '/js/batch-0-core.js');
  assert.match(js.headers.get('cache-control') || '', /no-cache/);
  // lite employees: no photo key at all; dashboard/attendance still work
  let r = await req('/api/employees?lite=1', { token: adminToken });
  assert.equal(r.status, 200);
  assert.ok(r.data.length > 0);
  assert.ok(r.data.every(e => !('photo' in e) || e.photo === undefined));
  r = await req('/api/dashboard', { token: adminToken });
  assert.equal(r.status, 200); assert.ok(r.data.totalEmployees > 0);
  r = await req('/api/attendance', { token: adminToken });
  assert.equal(r.status, 200); assert.ok(Array.isArray(r.data.rows));
  r = await req('/api/departments', { token: adminToken });
  assert.equal(r.status, 200);
  assert.ok(r.data.every(d => typeof d.employee_count === 'number'));
  r = await req('/api/positions', { token: adminToken });
  assert.equal(r.status, 200);
  r = await req('/api/schedules', { token: adminToken });
  assert.equal(r.status, 200);
  // unknown API route is a clean JSON 404, no stack/internal leak
  r = await req('/api/nope', { token: adminToken });
  assert.equal(r.status, 404); assert.equal(r.data.error, 'Not found.');
});

test('fix40 static: cleanup, lazy jsQR, XSS hardening, indexes, print fixes', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b0 = read('public/js/batch-0-core.js');
  const b1 = read('public/js/batch-1-dashboard-employees.js');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const html = read('public/index.html');
  const css2 = read('public/css/batch-2-attendance-dtr.css');
  const css3 = read('public/css/batch-3-settings-terminal.css');
  // dead code gone
  for (const dead of ['pagerHtml', 'restoreSearchFocus']) assert.ok(!b0.includes(dead), dead);
  assert.ok(!b1.includes('function importModal'));
  for (const dead of ['.recent-scans', '.slotrow', '.qrgrid', '.scanwrap', '.crest', '.sample'])
    assert.ok(!css3.includes(dead) && !read('public/css/batch-0-base.css').includes(dead), dead);
  // XSS: no esc() inside inline onclick JS-string; dataset pattern instead
  assert.ok(!b1.includes("dashboardToAttendance('', '${esc"));
  assert.ok(b1.includes('this.dataset.search'));
  assert.ok(!b2.includes("fixLogModal(${log.id},'"));
  assert.match(b3, /esc\(t\.code\)/);
  assert.match(b2, /esc\(c\.code\)/);
  // lazy jsQR + camera guards
  assert.ok(!html.includes('<script src="/js/vendor/jsQR.js">'));
  assert.match(b3, /loadJsQr/); assert.match(b3, /camGen/); assert.match(b3, /aria-pressed/);
  // print: overlays hidden, colors kept, official table not clipped
  assert.match(css3, /#login,#terminal,#modal,#dialog,\.confirm\{display:none!important\}/);
  assert.match(css2, /print-color-adjust:exact/);
  assert.match(css2, /\.official-wrap\{overflow:visible!important\}/);
  // backend: indexes, batched logs, lite select, generic 500, timing-safe QR
  const db = read('src/db.js');
  for (const idx of ['idx_logs_emp_date', 'idx_leave_emp_dates', 'idx_audit_id', 'idx_guard_open'])
    assert.ok(db.includes(idx), idx);
  const core = read('src/batch-0-core.js');
  assert.match(core, /logsForMany/); assert.match(core, /EMP_SELECT_LITE/);
  assert.ok(!core.includes("'Server error: ' + e.message"));
  assert.match(read('src/batch-3-settings-terminal.js'), /timingSafeEqual/);
  assert.match(read('src/app.js'), /X-Content-Type-Options/);
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(core.includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix40 backend audit: validation, prototype slot, caps, fail-fast config', async () => {
  // employee_no with colon would break QR payload parsing
  let r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'BAD:1', name: 'Bad No', type: 'regular' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /Employee number/);
  // prototype-key slot must not insert an invalid log
  r = await req('/api/attendance/logs', { method: 'POST', token: adminToken,
    body: { employee_id: ids.college, slot: 'constructor', kind: 'in',
      at: '2026-12-16T08:00', reason: 'audit test' } });
  assert.ok([400, 409].includes(r.status)); assert.match(r.data.error, /Select AM In/);
  // non-string login fields are 400, not 500
  r = await req('/api/auth/login', { method: 'POST', body: { username: 123, password: 'x' } });
  assert.equal(r.status, 400);
  // malformed JSON is a JSON 400
  const bad = await fetch(base + '/api/auth/login', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: '{nope' });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /Invalid request body/);
  // QR print explicit ids capped
  r = await req('/api/employees/qr/print', { method: 'POST', token: adminToken,
    body: { ids: Array.from({ length: 501 }, (_, i) => i + 1) } });
  assert.equal(r.status, 400); assert.match(r.data.error, /max 500/);
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  assert.match(read('server.js'), /Refusing to start in production/);
  assert.ok(!read('src/batch-1-dashboard-employees.js').includes('smc-dtr-dev-secret'));
  assert.match(read('src/batch-3-settings-terminal.js'), /already on duty/);
  assert.match(read('src/db.js'), /uq_employees_no_lower/);
});

test('fix41 BOT Secretary: Attendance view-only, everything else 403', async () => {
  let r = await req('/api/users', { method: 'POST', token: adminToken,
    body: { username: 'botsec', password: 'secret123', role: 'secretary' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.role, 'secretary'); assert.equal(r.data.employee_id, null);
  const secId = r.data.id;
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'botsec', password: 'secret123' } });
  assert.equal(r.status, 200); assert.equal(r.data.user.role, 'secretary');
  const sec = r.data.token;
  for (const path of ['/api/attendance', '/api/departments', '/api/schedules', '/api/me']) {
    r = await req(path, { token: sec }); assert.equal(r.status, 200, path);
  }
  for (const path of ['/api/dashboard', '/api/employees', '/api/positions',
      '/api/attendance/export', '/api/dtr', '/api/dtr.csv', '/api/settings',
      '/api/users', '/api/audit', '/api/leave', '/api/scan/status',
      `/api/employees/${ids.college}/attendance`]) {
    r = await req(path, { token: sec }); assert.equal(r.status, 403, path);
  }
  for (const [method, path, body] of [
      ['POST', '/api/attendance/logs', { employee_id: ids.college, slot: 'am_in', at: '2026-12-16T08:00', reason: 'x' }],
      ['PUT', '/api/attendance/logs/1', { at: '2026-12-16T08:00', reason: 'x' }],
      ['DELETE', '/api/attendance/logs/1', { reason: 'x' }],
      ['POST', '/api/employees', { employee_no: 'SEC-1', name: 'Nope', type: 'regular' }],
      ['POST', '/api/departments', { name: 'Nope Dept' }],
      ['POST', '/api/scan', { payload: 'x' }],
      ['POST', '/api/users', { username: 'nope1', password: 'secret123', role: 'admin' }]]) {
    r = await req(path, { method, token: sec, body });
    assert.equal(r.status, 403, method + ' ' + path);
  }
  // Preview as Secretary from Superuser: same read-only attendance.
  r = await req('/api/auth/view-as', { method: 'POST', token: adminToken, body: { role: 'secretary' } });
  assert.equal(r.status, 200); assert.equal(r.data.user.role, 'secretary');
  const prev = r.data.token;
  r = await req('/api/attendance', { token: prev }); assert.equal(r.status, 200);
  r = await req('/api/dashboard', { token: prev }); assert.equal(r.status, 403);
  r = await req('/api/auth/view-as/exit', { method: 'POST', token: prev, body: {} });
  assert.equal(r.status, 200);
  // Role change into/out of secretary works (link optional).
  r = await req(`/api/users/${secId}/role`, { method: 'PUT', token: adminToken, body: { role: 'admin' } });
  assert.equal(r.status, 200); assert.equal(r.data.role, 'admin');
  r = await req(`/api/users/${secId}/role`, { method: 'PUT', token: adminToken, body: { role: 'secretary' } });
  assert.equal(r.status, 200); assert.equal(r.data.role, 'secretary');
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'botsec', password: 'secret123' } });
  assert.equal(r.status, 200); assert.equal(r.data.user.role, 'secretary');
});

test('fix41 static: dashboard strip, secretary UI, mobile scaling', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b0 = read('public/js/batch-0-core.js');
  const b1 = read('public/js/batch-1-dashboard-employees.js');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const html = read('public/index.html');
  const css1 = read('public/css/batch-1-dashboard-employees.css');
  const css3 = read('public/css/batch-3-settings-terminal.css');
  // hero clean; timed-in + late in strip below
  assert.match(b1, /class="dash-strip"/);
  assert.ok(!/<div class="hero">[\s\S]{0,300}have timed in/.test(b1));
  assert.match(css1, /\.dash-strip\{/);
  // secretary role everywhere it must appear
  assert.match(b0, /secretary: 'BOT Secretary'/);
  assert.match(b0, /function allowedPages\(\)/);
  assert.match(b0, /landingPage\(\)/);
  assert.match(html, /data-preview="secretary"/);
  assert.match(b3, /\['secretary','BOT Secretary'\]/);
  assert.match(b3, /\['secretary','BOT Secretary'\]/);
  assert.match(b2, /can\('attendance\.export'\)/); assert.match(b2, /View only/);
  assert.match(b2, /can\('employees\.view'\)/);
  const core = read('src/batch-0-core.js');
  assert.match(core, /attendanceRead = requirePerm\('attendance\.view'\)/);
  assert.match(read('src/batch-2-attendance-dtr.js'), /router\.get\('\/api\/attendance', auth, attendanceRead/);
  assert.match(read('src/batch-2-attendance-dtr.js'), /requirePerm\('attendance\.export'\)/);
  // mobile: smaller type/icons at 900/600, 2-col stats, full-width modals
  assert.match(css3, /fix41 mobile/);
  assert.ok(css3.includes('@media(max-width:900px){\n  html{font-size:14px}'));
  assert.ok(css3.includes('.stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}'));
  assert.match(css3, /\.modal-card,\.modal-card\.wide-modal\{width:calc\(100vw - 12px\)/);
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(core.includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix42 static: filter chips become dropdowns with counts', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b1 = read('public/js/batch-1-dashboard-employees.js');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const css = ['batch-0-base', 'batch-1-dashboard-employees', 'batch-2-attendance-dtr', 'batch-3-settings-terminal']
    .map(n => read(`public/css/${n}.css`)).join('\n');
  // no filter chips anywhere (dashboard stat icon .chip is not a filter)
  for (const src of [b1, b2, b3, css]) {
    assert.ok(!src.includes('att-chip') && !src.includes('audit-chip') &&
      !src.includes('summary-chip') && !src.includes('summary-row'));
  }
  // Attendance: one status dropdown, counts in options, refreshed partial
  assert.match(b2, /<select id="attStatus" class="filter-select"/);
  assert.match(b2, /\['', 'Total', s\.total \?\? out\.total\], \['present_all', 'Present', s\.present\]/);
  assert.match(b2, /\['late', 'Late', s\.late \|\| 0\], \['leave', 'Leave', s\.leave \|\| 0\]/);
  assert.match(b2, /\['no_log', 'No log', s\.no_log \|\| 0\], \['not_yet', 'Not yet', s\.not_yet \|\| 0\]/);
  assert.match(b2, /statusSel\.innerHTML = attStatusOptions\(sum\); statusSel\.value = attFilter\.status/);
  assert.ok(!b2.includes('att-meta-row'));
  // backend summary carries every dropdown count
  const core2 = read('src/batch-2-attendance-dtr.js');
  assert.match(core2, /not_yet: 0, no_class: 0/);
  assert.match(core2, /if \(r\.day\.status === 'not_yet'\) summary\.not_yet\+\+/);
  // Activity Log: category dropdown beside search
  assert.match(b3, /<select id="auditCat" class="filter-select"/);
  assert.match(b3, /All Categories/);
  assert.match(b3, /\$\('#auditCat'\)\.onchange/);
  assert.ok(!b3.includes('data-audit-cat'));
  // Employees/DTR filter selects share the styling; dashboard late
  // button presets attFilter.status so the dropdown shows Late selected
  assert.match(b1, /<select id="empStatus" class="filter-select">/);
  assert.match(b2, /<select id="dtrDept" class="filter-select">/);
  assert.match(b1, /onclick="dashboardToAttendance\('late'\)"/);
  assert.match(b1, /attFilter = \{ date: todayStr\(\), search: search \|\| '', status: status \|\| ''/);
  assert.match(css, /\.filter-select\{font-weight:650/);
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix43 static: refresh in top actions, stale DTR invalidation, scoped ctx', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b0 = read('public/js/batch-0-core.js');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  const css2 = read('public/css/batch-2-attendance-dtr.css');
  // Updated+Refresh in top actions, no stranded meta row / empty gap
  assert.match(b2, /att-top-actions">\s*<span class="att-updated" id="attUpdated">/);
  assert.match(b2, /id="attRefresh" title="Refresh attendance"/);
  assert.ok(!b2.includes('att-meta-row') && !css2.includes('att-meta-row'));
  assert.match(b2, /const upd = \$\('#attUpdated'\);\s*if \(upd\) upd\.textContent = updatedLabel;/);
  // central invalidation on record mutations
  assert.match(b0, /attendance\\\/logs\|employees\|holidays\|schedules\|departments\|positions\|leave\|scan\|users/);
  assert.match(b0, /dtrClearGenerated\(\);\s*if \(typeof dtrEmployees !== 'undefined'\) dtrEmployees = null;/);
  assert.ok((b0.match(/dtrClearGenerated\(\)/g) || []).length >= 4); // hook + logout + expire + view-as
  // ctx scoped to viewed period; annual holidays always load
  const core = read('src/batch-0-core.js');
  assert.match(core, /async function ctx\(from, to\)/);
  assert.match(core, /annual=TRUE OR \(start_date<=\$1 AND end_date>=\$2\)/);
  assert.match(read('src/batch-2-attendance-dtr.js'), /ctx\(sel\.from, sel\.to\)/);
  assert.match(read('src/batch-1-dashboard-employees.js'), /ctx\(today, today\)/);
  // dead CSS gone
  const cssAll = ['batch-1-dashboard-employees','batch-3-settings-terminal']
    .map(n => read(`public/css/${n}.css`)).join('\n');
  assert.ok(!cssAll.includes('filter-status') && !cssAll.includes('grid2') && !cssAll.includes('qr-photo'));
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(core.includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix44 superuser create/login, guards, Log in wording', async () => {
  // super2 created in fix22 test logs in with full access.
  let r = await req('/api/auth/login', { method: 'POST',
    body: { username: 'super2', password: 'secret123' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.user.role, 'superuser');
  const super2Token = r.data.token;
  r = await req('/api/users', { token: super2Token });
  assert.equal(r.status, 200, 'new Superuser has full access');
  const users = r.data;
  const me = users.find(u => u.username === 'admin');
  const super2 = users.find(u => u.username === 'super2');
  // Self lockout: cannot demote or deactivate your own account.
  r = await req(`/api/users/${me.id}/role`, { method: 'PUT', token: adminToken, body: { role: 'admin' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /cannot change your own role/);
  r = await req(`/api/users/${me.id}/active`, { method: 'POST', token: adminToken, body: { active: false } });
  assert.equal(r.status, 400); assert.match(r.data.error, /cannot deactivate your own/);
  // Non-Superuser cannot create a Superuser (endpoint Superuser-only).
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'admin2', password: 'newsecret123' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req('/api/users', { method: 'POST', token: r.data.token, body: {
    username: 'super.evil', password: 'secret123', role: 'superuser' } });
  assert.equal(r.status, 403);
  // Demote + deactivate the extra Superuser, then re-promote/reactivate.
  r = await req(`/api/users/${super2.id}/role`, { method: 'PUT', token: adminToken, body: { role: 'admin' } });
  assert.equal(r.status, 200); assert.equal(r.data.role, 'admin');
  r = await req(`/api/users/${super2.id}/role`, { method: 'PUT', token: adminToken, body: { role: 'superuser' } });
  assert.equal(r.status, 200); assert.equal(r.data.role, 'superuser');
  // Audit recorded the full-access grant.
  r = await req('/api/audit?category=accounts&limit=100', { token: adminToken });
  assert.equal(r.status, 200);
  assert.ok(r.data.rows.some(a => /super2.*FULL ACCESS/.test(a.details || '')),
    'audit notes Superuser full access');
  // Static: create option + warning, role select includes Superuser,
  // last-Superuser guards in server, no Sign in/out wording in UI.
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  const b0 = read('public/js/batch-0-core.js');
  const html = read('public/index.html');
  const srv = read('src/batch-3-settings-terminal.js');
  assert.match(b3, /\['superuser','Superuser'\]/);
  assert.match(b3, /Create Superuser account\?/);
  assert.match(b3, /roleOptionsHtml/);
  assert.match(srv, /last active Superuser account — it cannot be demoted/);
  assert.match(srv, /last active Superuser account — it cannot be deactivated/);
  for (const src of [html, b0, b3]) {
    assert.ok(!/\bsign (in|out)\b/i.test(src), 'no Sign in/out wording');
    assert.ok(!/\bsigned (in|out)\b/i.test(src), 'no signed in/out wording');
  }
  assert.match(html, />Log In</); assert.match(html, />Log out</);
  assert.match(b0, /Create Superuser & Log In/);
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix45 easy delete cascade, Accounts Superuser-only, position delete clears', async () => {
  // Limited Admin token (admin2 from fix #18).
  let r = await req('/api/auth/login', { method: 'POST',
    body: { username: 'admin2', password: 'newsecret123' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const limited = r.data.token;
  // Accounts column data: Admin payload has NO account fields at all,
  // Superuser payload keeps them.
  r = await req('/api/employees?lite=1&page=1&per_page=100', { token: limited });
  assert.equal(r.status, 200);
  assert.ok(r.data.rows.length > 0);
  for (const e of r.data.rows) {
    assert.ok(!('account_id' in e) && !('account_username' in e)
      && !('account_role' in e) && !('account_active' in e),
      'no account fields for Admin');
  }
  r = await req('/api/employees?lite=1&page=1&per_page=100', { token: adminToken });
  assert.ok(r.data.rows.every(e => 'account_username' in e), 'Superuser sees account fields');
  // Admin create response also carries no account fields.
  r = await req('/api/employees', { method: 'POST', token: limited,
    body: { employee_no: 'EMP-950', name: 'Fix45 Cascade', type: 'parttime', schedule: 'flexible',
      position: 'Fix45 Position' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(!('account_username' in r.data));
  const cascadeId = r.data.id;
  // Give the employee a class block, a manual log, leave + QR.
  r = await req(`/api/employees/${cascadeId}/class-schedule`, { method: 'PUT', token: limited,
    body: { class_blocks: [{ weekday: 1, start_time: '09:00', end_time: '12:00' }] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(!('account_username' in r.data), 'class-schedule response stripped for Admin');
  r = await req('/api/attendance/logs', { method: 'POST', token: adminToken,
    body: { employee_id: cascadeId, at: '2027-04-05T09:00', slot: null, kind: 'in', reason: 'fix45 test' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req('/api/leave/records', { method: 'POST', token: adminToken, body: {
    employee_id: cascadeId, type: 'VL', start_date: '2027-04-06', end_date: '2027-04-06', override: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req(`/api/employees/${cascadeId}/qr`, { method: 'POST', token: adminToken });
  assert.equal(r.status, 200);
  // Linked Guard account (deleted with employee) — preview for Admin
  // hides the account identity, Superuser preview shows it.
  r = await req('/api/users', { method: 'POST', token: adminToken,
    body: { username: 'fix45.user', password: 'secret123', role: 'user', employee_id: cascadeId } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req(`/api/employees/${cascadeId}/delete-preview`, { token: limited });
  assert.equal(r.status, 200);
  assert.equal(r.data.can_delete, true);
  assert.equal(r.data.account_action, 'delete');
  assert.ok(!('account_username' in r.data), 'preview hides account identity from Admin');
  assert.ok(r.data.counts.attendance_logs >= 1 && r.data.counts.leave_records >= 1
    && r.data.counts.class_blocks >= 1 && r.data.counts.qr === 1);
  r = await req(`/api/employees/${cascadeId}/delete-preview`, { token: adminToken });
  assert.equal(r.data.account_username, 'fix45.user');
  // Admin deletes the ACTIVE employee with history — cascade works.
  r = await req(`/api/employees/${cascadeId}`, { method: 'DELETE', token: limited });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.account_action, 'delete');
  r = await req('/api/employees?search=EMP-950', { token: adminToken });
  assert.equal(r.data.length, 0);
  r = await req('/api/users', { token: adminToken });
  assert.ok(!r.data.some(u => u.username === 'fix45.user'), 'linked User account deleted');
  r = await req('/api/audit?category=employees&limit=100', { token: adminToken });
  assert.ok(r.data.rows.some(a => a.action === 'employee_delete' && /EMP-950/.test(a.details || '')),
    'delete audited with counts');
  // Linked Admin/Secretary/Superuser account is unlinked + kept.
  r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-951', name: 'Fix45 Linked Admin', type: 'regular', schedule: 'college' } });
  const linkedAdminEmp = r.data.id;
  r = await req('/api/users', { method: 'POST', token: adminToken,
    body: { username: 'fix45.admin', password: 'secret123', role: 'admin', employee_id: linkedAdminEmp } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req(`/api/employees/${linkedAdminEmp}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.status, 200); assert.equal(r.data.account_action, 'unlink');
  r = await req('/api/users', { token: adminToken });
  const kept = r.data.find(u => u.username === 'fix45.admin');
  assert.ok(kept && kept.employee_id === null, 'linked Admin account kept + unlinked');
  // Own linked employee cannot be deleted.
  r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-952', name: 'Fix45 Own', type: 'regular', schedule: 'college' } });
  const ownEmp = r.data.id;
  r = await req('/api/users', { method: 'POST', token: adminToken,
    body: { username: 'fix45.super', password: 'secret123', role: 'superuser', employee_id: ownEmp } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req('/api/auth/login', { method: 'POST', body: { username: 'fix45.super', password: 'secret123' } });
  const ownToken = r.data.token;
  r = await req(`/api/employees/${ownEmp}`, { method: 'DELETE', token: ownToken });
  assert.equal(r.status, 409); assert.match(r.data.error, /your own linked employee/);
  // Position delete: Admin 403; Superuser deletes assigned position,
  // employees' position text cleared to blank.
  r = await req('/api/employees', { method: 'POST', token: adminToken,
    body: { employee_no: 'EMP-953', name: 'Fix45 Positioned', type: 'regular', schedule: 'college',
      position: 'Fix45 Position' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const positionedId = r.data.id;
  r = await req('/api/positions', { token: adminToken });
  const pos = r.data.find(x => x.name === 'Fix45 Position');
  assert.ok(pos && pos.employee_count >= 1);
  r = await req(`/api/positions/${pos.id}`, { method: 'DELETE', token: limited });
  assert.equal(r.status, 403, 'Admin cannot delete positions');
  r = await req(`/api/positions/${pos.id}`, { method: 'DELETE', token: adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.cleared_employees >= 1);
  r = await req('/api/employees?search=EMP-953', { token: adminToken });
  assert.equal(r.data[0].id, positionedId);
  assert.ok(!r.data[0].position, 'position cleared to blank');
  r = await req('/api/positions', { token: adminToken });
  assert.ok(!r.data.some(x => x.name === 'Fix45 Position'));
  // DTR payloads carry no account fields either (Admin generates DTR).
  r = await req('/api/dtr?from=2027-04-05&to=2027-04-05&view=official', { token: limited });
  assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 200));
  assert.ok(r.data.official.every(x => !('account_username' in x.employee)));
  // Static: Account column/profile/modal Superuser-only, delete always
  // in menu, position delete enabled with count confirm, build sync.
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b1 = read('public/js/batch-1-dashboard-employees.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  assert.match(b1, /can\('accounts\.manage'\) \? '<th>Account<\/th>' : ''/);
  assert.match(b1, /can\('accounts\.manage'\) \? detail\('Account'/);
  assert.ok(!b1.includes("emp.active ? '' : item('delete'"), 'delete not inactive-only');
  assert.match(b1, /delete-preview/);
  assert.match(b1, /Attendance logs: \$\{c\.attendance_logs/);
  assert.ok(!b3.includes('Still used by employees — change their position first'));
  assert.match(b3, /their position will be cleared to blank/);
  assert.ok(read('public/js/batch-0-core.js').includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});


test('fix46 bulk QR no-overwrite, dashboard groups, instant reflect wiring', async () => {
  const { getPool } = require('../src/db');
  let r = await req('/api/auth/login', { method: 'POST',
    body: { username: 'admin2', password: 'newsecret123' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const limited = r.data.token;
  const mk = async (no, name) => {
    const out = await req('/api/employees', { method: 'POST', token: adminToken,
      body: { employee_no: no, name, type: 'regular', schedule: 'college' } });
    assert.equal(out.status, 200, JSON.stringify(out.data));
    return out.data.id;
  };
  const existingId = await mk('EMP-960', 'Fix46 Existing QR');
  const missingId = await mk('EMP-961', 'Fix46 Missing QR');
  const inactiveId = await mk('EMP-962', 'Fix46 Inactive No QR');
  const legacyId = await mk('EMP-963', 'Fix46 Legacy QR');
  r = await req(`/api/employees/${inactiveId}/active`, { method: 'POST',
    token: adminToken, body: { active: false } });
  assert.equal(r.status, 200);
  // Existing viewable QR + legacy QR (payload_enc NULL).
  r = await req(`/api/employees/${existingId}/qr`, { method: 'POST', token: adminToken });
  assert.equal(r.status, 200);
  const existingPayload = r.data.payload;
  r = await req(`/api/employees/${existingId}/qr`, { token: adminToken });
  const existingImg = r.data.qrDataUrl;
  r = await req(`/api/employees/${legacyId}/qr`, { method: 'POST', token: adminToken });
  assert.equal(r.status, 200);
  await getPool().query(`UPDATE qr_credentials SET payload_enc=NULL WHERE employee_id=$1`, [legacyId]);
  const hashOf = async id => (await getPool().query(
    `SELECT token_hash FROM qr_credentials WHERE employee_id=$1`, [id])).rows[0].token_hash;
  const existingHash = await hashOf(existingId);
  const legacyHash = await hashOf(legacyId);
  // Bulk Create is Superuser only.
  r = await req('/api/employees/qr/bulk-create', { method: 'POST', token: limited,
    body: { ids: [missingId] } });
  assert.equal(r.status, 403, 'Admin cannot bulk create QR');
  // Mixed batch: only the missing active employee gets a QR.
  r = await req('/api/employees/qr/bulk-create', { method: 'POST', token: adminToken,
    body: { ids: [existingId, missingId, inactiveId, legacyId, 999999] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.created, 1);
  assert.equal(r.data.skipped_existing, 2, 'viewable + legacy both skipped');
  assert.equal(r.data.skipped_inactive, 1);
  assert.equal(r.data.skipped_not_found, 1);
  assert.equal(r.data.cards.length, 1);
  assert.equal(r.data.cards[0].employee.employee_no, 'EMP-961');
  assert.match(r.data.cards[0].qrDataUrl, /^data:image\/png/);
  assert.equal(r.data.cards[0].payload, undefined, 'raw payload never sent in bulk');
  // Existing QRs untouched: same hash, same viewable card, legacy still legacy.
  assert.equal(await hashOf(existingId), existingHash);
  assert.equal(await hashOf(legacyId), legacyHash);
  r = await req(`/api/employees/${existingId}/qr`, { token: adminToken });
  assert.equal(r.data.qrDataUrl, existingImg);
  assert.ok(existingPayload);
  r = await req(`/api/employees/${legacyId}/qr`, { token: adminToken });
  assert.equal(r.status, 409, 'legacy QR not regenerated by bulk create');
  r = await req('/api/employees?search=EMP-961', { token: adminToken });
  assert.equal(r.data[0].has_qr, true);
  assert.equal(r.data[0].qr_viewable, true);
  r = await req('/api/employees?search=EMP-962', { token: adminToken });
  assert.equal(r.data[0].has_qr, false, 'inactive skipped');
  // Second run: nothing new.
  r = await req('/api/employees/qr/bulk-create', { method: 'POST', token: adminToken,
    body: { ids: [missingId] } });
  assert.equal(r.data.created, 0);
  assert.equal(r.data.skipped_existing, 1);
  // all_active_missing one-shot form, then exhausted.
  const lateId = await mk('EMP-964', 'Fix46 Late Missing QR');
  r = await req('/api/employees/qr/bulk-create', { method: 'POST', token: adminToken,
    body: { all_active_missing: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 200));
  assert.ok(r.data.cards.some(c => c.employee.id === lateId));
  r = await req('/api/employees/qr/bulk-create', { method: 'POST', token: adminToken,
    body: { all_active_missing: true } });
  assert.equal(r.data.created, 0);
  r = await req('/api/audit?category=employees&limit=100', { token: adminToken });
  assert.ok(r.data.rows.some(a => a.action === 'qr_bulk_create'), 'bulk create audited');
  // Dashboard groups: lists match the card counts exactly.
  r = await req('/api/dashboard', { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.data.groups.present.length, r.data.present);
  assert.equal(r.data.groups.absent.length, r.data.absent);
  assert.equal(r.data.groups.noLog.length, r.data.noLog);
  assert.equal(r.data.groups.incomplete.length, r.data.incomplete);
  for (const list of Object.values(r.data.groups)) {
    for (const item of list) {
      assert.ok(item.name && item.employee_no && 'department' in item
        && 'status' in item && 'times' in item, 'group item fields');
    }
  }
  // Static: cards open mini list (no redirect), bulk UI, instant reflect.
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  const b0 = read('public/js/batch-0-core.js');
  const b1 = read('public/js/batch-1-dashboard-employees.js');
  const b2 = read('public/js/batch-2-attendance-dtr.js');
  for (const key of ['present', 'absent', 'noLog', 'incomplete']) {
    assert.match(b1, new RegExp(`dashboardGroupModal\\('${key}'\\)`));
  }
  assert.ok(!b1.includes("dashboardToAttendance('present_all')"), 'present card no redirect');
  assert.ok(!b1.includes("dashboardToAttendance('absent')"), 'absent card no redirect');
  assert.ok(!b1.includes("dashboardToAttendance('no_log')"), 'no-log card no redirect');
  assert.ok(!b1.includes("dashboardToAttendance('incomplete')"), 'incomplete card no redirect');
  assert.match(b1, /View in Attendance/);
  assert.match(b1, /Bulk Create QR/);
  assert.match(b1, /bulk-qr-progress/);
  assert.match(b1, /\/api\/employees\/qr\/bulk-create/);
  assert.match(b1, /refreshEmployeesInPlace/);
  assert.match(b0, /scheduleMutationRefresh\(\)/);
  assert.match(b0, /refreshSidebar\(true\)/);
  assert.match(b0, /renderDashboard\(true, true\)/);
  assert.match(b0, /renderAttendance\(\{ partial: true, force: true \}\)/);
  assert.match(b2, /opts\.force/);
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});

test('fix #47: public scan terminal locked until guard QR, leave edit modal, HR shortcuts', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  // Fresh guard + employee with QRs; make sure no duty session is open.
  await clock('2027-03-01', '06:50:00'); // Monday
  await req('/api/scan/end-duty', { method: 'POST', token: adminToken });
  const mk = async (employee_no, name, type) => {
    const out = await req('/api/employees', { method: 'POST', token: adminToken,
      body: { employee_no, name, type, ...(type === 'guard' ? {} : { schedule: 'college' }) } });
    assert.equal(out.status, 200, JSON.stringify(out.data));
    const qr = await req(`/api/employees/${out.data.id}/qr`, { method: 'POST', token: adminToken, body: {} });
    assert.equal(qr.status, 200, JSON.stringify(qr.data));
    return { id: out.data.id, payload: qr.data.payload };
  };
  const g47 = await mk('GRD-947', 'Fix47 Guard', 'guard');
  const e47 = await mk('EMP-947', 'Fix47 Employee', 'regular');
  const termReq = (path, { method = 'GET', body, terminal } = {}) =>
    fetch(base + path, { method, headers: { 'Content-Type': 'application/json',
      ...(terminal ? { 'X-Terminal-Token': terminal } : {}) },
      body: body ? JSON.stringify(body) : undefined })
      .then(async res => ({ status: res.status, data: await res.json().catch(() => ({})) }));

  // Unauthenticated status: locked, no guard name / logbook leak.
  let r = await termReq('/api/scan/status');
  assert.equal(r.status, 200);
  assert.equal(r.data.locked, true);
  assert.equal(r.data.guardOnDuty, null);
  assert.deepEqual(r.data.todayLogs, []);
  assert.deepEqual(r.data.recent, []);
  // Employee QR before guard duty: rejected, terminal stays locked.
  r = await termReq('/api/scan', { method: 'POST', body: { payload: e47.payload } });
  assert.equal(r.status, 403);
  assert.match(r.data.error, /locked|No guard/i);
  // Public end-duty without token: rejected.
  r = await termReq('/api/scan/end-duty', { method: 'POST', body: {} });
  assert.ok([403, 409].includes(r.status));
  // Guard QR check-in unlocks + issues terminal token.
  r = await termReq('/api/scan', { method: 'POST', body: { payload: g47.payload } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.guardCheckIn, true);
  assert.ok(r.data.terminal_token, 'terminal token issued');
  const tt = r.data.terminal_token;
  // Status without token still leaks nothing even while guard on duty.
  r = await termReq('/api/scan/status');
  assert.equal(r.data.locked, true);
  assert.equal(r.data.guardOnDuty, null);
  assert.deepEqual(r.data.todayLogs, []);
  // Employee scan without terminal token: rejected.
  r = await termReq('/api/scan', { method: 'POST', body: { payload: e47.payload } });
  assert.equal(r.status, 403);
  assert.match(r.data.error, /locked/i);
  // With token: status unlocked with logbook, employee scan works.
  r = await termReq('/api/scan/status', { terminal: tt });
  assert.equal(r.data.locked, false);
  assert.equal(r.data.guardOnDuty.name, 'Fix47 Guard');
  assert.ok(Array.isArray(r.data.todayLogs));
  await clock('2027-03-01', '07:55:00');
  r = await termReq('/api/scan', { method: 'POST', terminal: tt, body: { payload: e47.payload } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.action, /AM Time In/);
  // Guard rescanning own QR public: unlock again, no duplicate log.
  r = await termReq('/api/scan', { method: 'POST', body: { payload: g47.payload } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.unlocked, true);
  assert.ok(r.data.terminal_token);
  // End duty with token locks again; old token no longer unlocks.
  r = await termReq('/api/scan/end-duty', { method: 'POST', terminal: tt, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await termReq('/api/scan/status', { terminal: tt });
  assert.equal(r.data.locked, true);
  assert.equal(r.data.guardOnDuty, null);
  r = await termReq('/api/scan', { method: 'POST', terminal: tt, body: { payload: e47.payload } });
  assert.equal(r.status, 403);

  // Static: no login role clue, big scan button + #scan, locked UI,
  // leave edit modal (no chip menu), HR shortcuts role-aware.
  const index = read('public/index.html');
  const b0 = read('public/js/batch-0-core.js');
  const b1 = read('public/js/batch-1-dashboard-employees.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  assert.ok(!index.includes('Superuser: full access'), 'login clue removed');
  assert.ok(!index.includes('BOT Secretary: Attendance view only · Guard'), 'login clue removed');
  assert.ok(!b0.includes('Superuser, Admin, BOT Secretary, or Guard account'), 'login sub clue removed');
  assert.match(index, /id="loginScanBtn"/);
  assert.match(index, /Scan Terminal/);
  assert.match(index, /Copy direct scan link/);
  assert.match(b0, /location\.hash === '#scan'/);
  assert.match(b3, /loginScanBtn/);
  assert.match(b3, /termLocked/);
  assert.match(b3, /setTerminalToken\(out\.terminal_token\)/);
  assert.match(b3, /Edit Leave Type/);
  assert.match(b3, /editLeaveTypeModal/);
  assert.match(b3, /id="eltPick"/);
  assert.ok(!b3.includes('Rename / Edit Code'), 'chip rename menu removed');
  assert.match(b1, /hrShortcutsHtml/);
  assert.match(b1, /Record Leave/);
  assert.match(b1, /Leave Balances/);
  assert.match(b1, /Official DTR/);
  assert.match(b1, /Bulk Create QR/);
  assert.match(b1, /Holidays & Suspensions/);
  assert.match(b1, /Accounts/);
  assert.match(b1, /isSuper\(\)/);
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));

  // Rate limit: repeated invalid QRs eventually 429 (last — blocks IP).
  let saw429 = false;
  for (let i = 0; i < 40 && !saw429; i++) {
    const out = await termReq('/api/scan', { method: 'POST', body: { payload: 'SMCHLI:DTR:NOPE-' + i + ':abcdef' } });
    if (out.status === 429) saw429 = true;
  }
  assert.ok(saw429, 'invalid scan rate limit');
});

test('fix #48: QR log in roles, generic rejects, old QR, split login, full-width shortcuts', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  await clock('2027-03-02', '07:50:00'); // Tuesday
  const mk = async (employee_no, name, type, role) => {
    const out = await req('/api/employees', { method: 'POST', token: adminToken,
      body: { employee_no, name, type, ...(type === 'guard' ? {} : { schedule: 'college' }) } });
    assert.equal(out.status, 200, JSON.stringify(out.data));
    const qr = await req(`/api/employees/${out.data.id}/qr`, { method: 'POST', token: adminToken, body: {} });
    assert.equal(qr.status, 200, JSON.stringify(qr.data));
    let accountId = null;
    if (role) {
      const acct = await req('/api/users', { method: 'POST', token: adminToken, body: {
        username: 'qr48.' + employee_no.toLowerCase(), password: 'secret123', role, employee_id: out.data.id } });
      assert.equal(acct.status, 200, JSON.stringify(acct.data));
      accountId = acct.data.id;
    }
    return { id: out.data.id, payload: qr.data.payload, accountId };
  };
  const qrLogin = payload => req('/api/auth/qr-login', { method: 'POST', body: { payload } });
  const generic = /QR log in failed\. Use your latest QR card/;

  // Superuser / Admin / BOT Secretary / Guard: session + role landing.
  const cases = [
    ['QR48-01', 'Fix48 Super', 'regular', 'superuser', 'dashboard', '/api/dashboard'],
    ['QR48-02', 'Fix48 Admin', 'regular', 'admin', 'dashboard', '/api/dashboard'],
    ['QR48-03', 'Fix48 Secretary', 'regular', 'secretary', 'attendance', '/api/attendance'],
    ['QR48-G1', 'Fix48 Guard', 'guard', 'guard', 'terminal', '/api/me'],
  ];
  const made = {};
  for (const [no, name, type, role, landing, probe] of cases) {
    made[role] = await mk(no, name, type, role);
    const r = await qrLogin(made[role].payload);
    assert.equal(r.status, 200, role + ' ' + JSON.stringify(r.data));
    assert.equal(r.data.user.role, role);
    assert.equal(r.data.landing, landing);
    assert.ok(r.data.token);
    const me = await req('/api/me', { token: r.data.token });
    assert.equal(me.status, 200); assert.equal(me.data.user.role, role);
    const page = await req(probe, { token: r.data.token });
    assert.equal(page.status, 200, role + ' landing probe ' + probe);
  }
  // Guard QR session cannot reach dashboard APIs (terminal only).
  let r = await qrLogin(made.guard.payload);
  r = await req('/api/dashboard', { token: r.data.token });
  assert.equal(r.status, 403);

  // User role: QR recognized, clear no-dashboard-access message.
  const userEmp = await mk('QR48-04', 'Fix48 User', 'regular', 'user');
  r = await qrLogin(userEmp.payload);
  assert.equal(r.status, 403);
  assert.match(r.data.error, /recognized.*no dashboard access yet/i);
  assert.equal(r.data.token, undefined);

  // Generic rejects: unlinked, inactive employee, deactivated
  // account, invalid payload — same message, no state clue.
  const unlinked = await mk('QR48-05', 'Fix48 Unlinked', 'regular', null);
  r = await qrLogin(unlinked.payload);
  assert.equal(r.status, 401); assert.match(r.data.error, generic);
  const inactive = await mk('QR48-06', 'Fix48 Inactive', 'regular', 'admin');
  await req(`/api/employees/${inactive.id}/active`, { method: 'POST', token: adminToken, body: { active: false } });
  r = await qrLogin(inactive.payload);
  assert.equal(r.status, 401); assert.match(r.data.error, generic);
  r = await qrLogin('SMCHLI:DTR:QR48-01:abcdef0123456789');
  assert.equal(r.status, 401); assert.match(r.data.error, generic);
  r = await qrLogin('not-a-qr');
  assert.equal(r.status, 401); assert.match(r.data.error, generic);

  // Regenerate invalidates old QR for log in; new card works.
  const oldPayload = made.admin.payload;
  const regen = await req(`/api/employees/${made.admin.id}/qr`, { method: 'POST', token: adminToken, body: {} });
  assert.equal(regen.status, 200);
  assert.notEqual(regen.data.payload, oldPayload);
  r = await qrLogin(oldPayload);
  assert.equal(r.status, 401); assert.match(r.data.error, generic);
  r = await qrLogin(regen.data.payload);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.user.role, 'admin');

  // Deactivated account: generic reject.
  await req(`/api/users/${made.secretary.accountId}/active`,
    { method: 'POST', token: adminToken, body: { active: false } });
  r = await qrLogin(made.secretary.payload);
  assert.equal(r.status, 401); assert.match(r.data.error, generic);
  await req(`/api/users/${made.secretary.accountId}/active`,
    { method: 'POST', token: adminToken, body: { active: true } });

  // Audit: QR log ins recorded.
  r = await req('/api/audit?category=accounts&q=qr_login&limit=100', { token: adminToken });
  assert.equal(r.status, 200);
  assert.ok(r.data.rows.some(a => a.action === 'qr_login' && /qr48\.qr48-01|QR48-01/.test(
    (a.username || '') + ' ' + (a.details || ''))), 'qr_login audited');

  // Static: split options (password bigger), QR panel camera/USB/
  // manual, QR-card-as-password warning, full-width shortcuts.
  const index = read('public/index.html');
  const b0 = read('public/js/batch-0-core.js');
  const b1 = read('public/js/batch-1-dashboard-employees.js');
  const css0 = read('public/css/batch-0-base.css');
  const css1 = read('public/css/batch-1-dashboard-employees.css');
  assert.match(index, /id="loginOptions"/);
  assert.match(index, /id="loginModePassword"[^>]*>Username &amp; Password/);
  assert.match(index, /id="loginModeQr"[^>]*>.*Log in with QR/);
  assert.match(index, /id="loginQrCam"/);
  assert.match(index, /id="loginQrManual"/);
  assert.match(index, /USB scanner/);
  assert.match(index, /Scan Terminal/); // guard entry kept
  assert.match(css0, /#loginModePassword\{flex:1\.7\}/);
  assert.match(css0, /#loginModeQr\{flex:1\}/);
  assert.match(b0, /\/api\/auth\/qr-login/);
  assert.match(b0, /setLoginMode/);
  assert.match(b0, /startQrLoginCamera/);
  assert.match(b0, /loadJsQr/);
  assert.match(b0, /qrLoginWedgeBuf/);
  assert.match(b1, /Treat this QR card like a password/);
  assert.match(css1, /\.hr-shortcuts\{display:grid;grid-template-columns:repeat\(auto-fit,minmax\(132px,1fr\)\);gap:8px;margin-bottom:18px;width:100%\}/);
  assert.match(css1, /\.hr-shortcut\{min-width:0/);
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));

  // Fix49: uppercase-scanned/typed QR payload still logs in;
  // stale-token login 401 must not expire-switch the QR panel;
  // index assets cache-busted, SPA fallback no-cache; detector fallback.
  r = await qrLogin(made.superuser.payload.toUpperCase());
  assert.equal(r.status, 200, 'uppercase QR payload ' + JSON.stringify(r.data));
  assert.ok(b0.includes('(login|qr-login|setup)'), 'login 401 no expire');
  assert.match(index, /batch-0-core\.js\?v=2026-12-21-fix50/);
  assert.match(index, /batch-0-base\.css\?v=2026-12-21-fix50/);
  assert.match(read('src/app.js'), /Cache-Control', 'no-cache'[\s\S]*sendFile/);
  assert.match(b0, /detector = null; \} \/\/ fix49/);
  assert.match(read('public/js/batch-3-settings-terminal.js'), /detector = null; \} \/\/ fix49/);

  // Rate limit: repeated bad QR log ins eventually 429 (last).
  let saw429 = false;
  for (let i = 0; i < 15 && !saw429; i++) {
    const out = await qrLogin('SMCHLI:DTR:NOPE48-' + i + ':abcdef');
    if (out.status === 429) saw429 = true;
  }
  assert.ok(saw429, 'QR log in rate limit');
});

test('fix #50: roles checkbox access, custom role, per-user override, superuser locked', async () => {
  const fs = require('node:fs');
  const read = p => fs.readFileSync(__dirname + '/../' + p, 'utf8');
  let r = await req('/api/roles', { token: adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const byKey = Object.fromEntries(r.data.roles.filter(x => x.builtin_key).map(x => [x.builtin_key, x]));
  assert.deepEqual(byKey.admin.permissions, ['dashboard.view','employees.view','employees.create',
    'employees.delete','employees.schedule','attendance.view','attendance.export','dtr.official',
    'dtr.time','dtr.logbook','dtr.guard','leave.view']);
  assert.deepEqual(byKey.secretary.permissions, ['attendance.view']);
  assert.deepEqual(byKey.guard.permissions, ['scan.terminal']);
  assert.deepEqual(byKey.user.permissions, []);
  assert.equal(byKey.superuser.locked, true);
  assert.equal(byKey.superuser.permissions.length, r.data.catalog.reduce((n,g)=>n+g.items.length,0));
  r = await req(`/api/roles/${byKey.superuser.id}`, { method:'PUT', token:adminToken, body:{permissions:[]} });
  assert.equal(r.status, 403);
  r = await req(`/api/roles/${byKey.admin.id}`, { method:'DELETE', token:adminToken });
  assert.equal(r.status, 403);

  // Custom role: dashboard + attendance only.
  r = await req('/api/roles', { method:'POST', token:adminToken,
    body:{ name:'HR Viewer', permissions:['dashboard.view','attendance.view','bogus.perm'] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const customId = r.data.role.id;
  assert.deepEqual(r.data.role.permissions, ['dashboard.view','attendance.view']);
  r = await req('/api/users', { method:'POST', token:adminToken, body:{
    username:'hrviewer50', password:'secret123', role:`custom:${customId}` } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const acctId = r.data.id;
  const login50 = async () => {
    const out = await req('/api/auth/login', { method:'POST',
      body:{ username:'hrviewer50', password:'secret123' } });
    assert.equal(out.status, 200, JSON.stringify(out.data));
    return out.data;
  };
  let session = await login50();
  assert.equal(session.user.role, 'custom');
  assert.equal(session.user.role_label, 'HR Viewer');
  assert.equal(session.user.landing, 'dashboard');
  let tok = session.token;
  assert.equal((await req('/api/dashboard', { token: tok })).status, 200);
  assert.equal((await req('/api/attendance', { token: tok })).status, 200);
  assert.equal((await req('/api/employees', { token: tok })).status, 403);
  assert.equal((await req('/api/users', { token: tok })).status, 403);
  assert.equal((await req('/api/roles', { token: tok })).status, 403);
  assert.equal((await req('/api/dtr?mode=official', { token: tok })).status, 403);

  // Delete blocked while assigned.
  r = await req(`/api/roles/${customId}`, { method:'DELETE', token:adminToken });
  assert.equal(r.status, 409); assert.match(r.data.error, /assigned.*another role/i);

  // Preview-as custom role reflects permissions, read-only.
  r = await req('/api/auth/view-as', { method:'POST', token:adminToken, body:{ role:`custom:${customId}` } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.user.role_label, 'HR Viewer');
  assert.deepEqual(r.data.user.permissions, ['dashboard.view','attendance.view']);
  assert.equal((await req('/api/attendance', { token: r.data.token })).status, 200);
  assert.equal((await req('/api/employees', { token: r.data.token })).status, 403);
  assert.equal((await req('/api/employees', { method:'POST', token:r.data.token,
    body:{ employee_no:'X50', name:'Nope', type:'regular' } })).status, 403);

  // Per-user grant: + employees.view (old session invalidated).
  r = await req(`/api/users/${acctId}/access`, { method:'PUT', token:adminToken,
    body:{ mode:'custom', permissions:['dashboard.view','attendance.view','employees.view'] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await req('/api/dashboard', { token: tok })).status, 401);
  session = await login50(); tok = session.token;
  assert.equal((await req('/api/employees', { token: tok })).status, 200);

  // Per-user revoke: attendance removed, dashboard kept.
  r = await req(`/api/users/${acctId}/access`, { method:'PUT', token:adminToken,
    body:{ mode:'custom', permissions:['dashboard.view','employees.view'] } });
  assert.equal(r.status, 200);
  session = await login50(); tok = session.token;
  assert.equal((await req('/api/attendance', { token: tok })).status, 403);
  assert.equal((await req('/api/dashboard', { token: tok })).status, 200);

  // Accounts manager cannot escalate to Superuser or edit roles.
  r = await req(`/api/users/${acctId}/access`, { method:'PUT', token:adminToken,
    body:{ mode:'custom', permissions:['dashboard.view','accounts.manage'] } });
  assert.equal(r.status, 200);
  session = await login50(); tok = session.token;
  assert.equal((await req('/api/users', { token: tok })).status, 200);
  r = await req('/api/users', { method:'POST', token:tok, body:{
    username:'evil50', password:'secret123', role:'superuser' } });
  assert.equal(r.status, 403);
  assert.equal((await req('/api/roles', { token: tok })).status, 403);
  assert.equal((await req(`/api/users/${acctId}/access`, { method:'PUT', token:tok,
    body:{ mode:'custom', permissions:['dashboard.view'] } })).status, 403);

  // Reset to role default restores attendance, drops employees/accounts.
  r = await req(`/api/users/${acctId}/access`, { method:'PUT', token:adminToken, body:{ mode:'role' } });
  assert.equal(r.status, 200); assert.equal(r.data.permissions_override, null);
  session = await login50(); tok = session.token;
  assert.equal((await req('/api/attendance', { token: tok })).status, 200);
  assert.equal((await req('/api/employees', { token: tok })).status, 403);

  // Built-in role edit applies, then restore exact default.
  r = await req(`/api/roles/${byKey.secretary.id}`, { method:'PUT', token:adminToken,
    body:{ permissions:['dashboard.view','attendance.view'] } });
  assert.equal(r.status, 200);
  r = await req('/api/users', { method:'POST', token:adminToken, body:{
    username:'sec50', password:'secret123', role:'secretary' } });
  assert.equal(r.status, 200);
  r = await req('/api/auth/login', { method:'POST', body:{ username:'sec50', password:'secret123' } });
  assert.equal(r.status, 200); assert.equal(r.data.user.landing, 'dashboard');
  assert.equal((await req('/api/dashboard', { token:r.data.token })).status, 200);
  r = await req(`/api/roles/${byKey.secretary.id}`, { method:'PUT', token:adminToken,
    body:{ permissions:['attendance.view'] } });
  assert.equal(r.status, 200);

  // Superuser account access locked.
  const users = await req('/api/users', { token:adminToken });
  const sup = users.data.find(u => u.role === 'superuser' && u.active);
  r = await req(`/api/users/${sup.id}/access`, { method:'PUT', token:adminToken,
    body:{ mode:'custom', permissions:[] } });
  assert.equal(r.status, 403);

  // Reassign then custom role deletes.
  r = await req(`/api/users/${acctId}/role`, { method:'PUT', token:adminToken, body:{ role:'admin' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await req(`/api/roles/${customId}`, { method:'DELETE', token:adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.data));

  const b0 = read('public/js/batch-0-core.js');
  const b3 = read('public/js/batch-3-settings-terminal.js');
  assert.match(b3, /Roles & Access/);
  assert.match(b3, /permissionCheckboxesHtml/);
  assert.match(b3, /Add Role/);
  assert.match(b3, /userAccessModal/);
  assert.match(b3, /Use role default/);
  assert.match(b3, /Custom access for this account/);
  assert.match(b3, /loadCustomPreviewRoles/);
  assert.match(b0, /function can\(perm\)/);
  assert.ok(b0.includes("EXPECTED_BUILD = '2026-12-21-fix50'"));
  assert.ok(read('src/batch-0-core.js').includes("BUILD_ID = '2026-12-21-fix50'"));
});
