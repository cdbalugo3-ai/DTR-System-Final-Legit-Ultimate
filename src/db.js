'use strict';
// BATCH 0 shared module (core) — see batch-0-core.js / README BACKEND-BATCHES.
// PostgreSQL via pg (Neon DATABASE_URL). If DATABASE_URL is missing, fall
// back to in-memory pg-mem with a clear warning so the system can be
// demoed/tested without a database — data is lost on restart in that mode.
const { BUILTIN_ROLES } = require('./permissions');
let pool;
let usingMemory = false;

function getPool() {
  if (pool) return pool;
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    let dbHost = '';
    try { dbHost = new URL(process.env.DATABASE_URL).hostname; } catch (e) { /* pg will error clearly */ }
    const localDb = ['localhost', '127.0.0.1', '::1'].includes(dbHost);
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      // Verify the DB server certificate (Neon has a valid one); only a
      // local database skips TLS. sslmode=disable in the URL opts out.
      ssl: localDb || /sslmode=disable/.test(process.env.DATABASE_URL)
        ? false : { rejectUnauthorized: true },
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    });
  } else {
    usingMemory = true;
    console.warn('WARNING: DATABASE_URL is not set — using in-memory database. Data will be LOST on restart. Set DATABASE_URL in .env for real use.');
    const { newDb } = require('pg-mem');
    const mem = newDb();
    const pg = mem.adapters.createPg();
    pool = new pg.Pool();
  }
  return pool;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS departments (
  id SERIAL PRIMARY KEY,
  name TEXT UNIQUE NOT NULL
);
CREATE TABLE IF NOT EXISTS schedules (
  id SERIAL PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  mode TEXT NOT NULL DEFAULT 'fixed',
  am_in TEXT,
  am_out TEXT,
  pm_in TEXT,
  pm_out TEXT,
  shift_start TEXT,
  shift_end TEXT,
  grace_minutes INTEGER NOT NULL DEFAULT 0,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS employees (
  id SERIAL PRIMARY KEY,
  employee_no TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  department_id INTEGER REFERENCES departments(id),
  type TEXT NOT NULL DEFAULT 'regular',
  schedule TEXT NOT NULL DEFAULT 'college',
  schedule_id INTEGER REFERENCES schedules(id),
  position TEXT,
  photo TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT,
  role TEXT NOT NULL,
  employee_id INTEGER REFERENCES employees(id),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  token_version INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS roles (
  id SERIAL PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  builtin_key TEXT UNIQUE,
  permissions TEXT NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS qr_credentials (
  id SERIAL PRIMARY KEY,
  employee_id INTEGER UNIQUE NOT NULL REFERENCES employees(id),
  token_hash TEXT NOT NULL,
  payload_enc TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS guard_sessions (
  id SERIAL PRIMARY KEY,
  guard_employee_id INTEGER NOT NULL REFERENCES employees(id),
  started_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS attendance_logs (
  id SERIAL PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  log_date DATE NOT NULL,
  slot TEXT,
  kind TEXT NOT NULL,
  scanned_at TIMESTAMPTZ NOT NULL,
  guard_employee_id INTEGER REFERENCES employees(id),
  source TEXT NOT NULL DEFAULT 'scan',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS holidays (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  annual BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS positions (
  id SERIAL PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS employee_class_blocks (
  id SERIAL PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  weekday INTEGER NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS leave_balances (
  employee_id INTEGER PRIMARY KEY REFERENCES employees(id),
  vacation_leave DOUBLE PRECISION NOT NULL DEFAULT 0,
  sick_leave DOUBLE PRECISION NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS leave_types (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT UNIQUE NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS leave_type_balances (
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id),
  balance DOUBLE PRECISION NOT NULL DEFAULT 0,
  PRIMARY KEY (employee_id, leave_type_id)
);
CREATE TABLE IF NOT EXISTS leave_records (
  id SERIAL PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  type TEXT NOT NULL,
  leave_type_id INTEGER REFERENCES leave_types(id),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  days DOUBLE PRECISION NOT NULL,
  half_day BOOLEAN NOT NULL DEFAULT FALSE,
  paid BOOLEAN NOT NULL DEFAULT TRUE,
  reason TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS audit_log (
  id SERIAL PRIMARY KEY,
  username TEXT,
  action TEXT NOT NULL,
  details TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

async function initDb() {
  const p = getPool();
  for (const stmt of SCHEMA.split(';').map(s => s.trim()).filter(Boolean)) {
    try { await p.query(stmt); }
    catch (e) {
      // pg-mem (in-memory fallback only) cannot re-run CREATE TABLE
      // IF NOT EXISTS against an existing table; real PostgreSQL/Neon
      // handles it. Never swallow errors on a real database.
      if (!(usingMemory && /Not supported/.test(e.message))) throw e;
    }
  }
  // Migration-safe additions for databases created before these columns existed.
  await p.query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS photo TEXT`);
  await p.query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS position TEXT`);
  // Fix #5: encrypted QR payload so the current card can be viewed/printed
  // again (View QR). QRs issued before this column existed have NULL here
  // and must be regenerated once to become viewable.
  await p.query(`ALTER TABLE qr_credentials ADD COLUMN IF NOT EXISTS payload_enc TEXT`);
  // Fix #18: session invalidation — deactivating an account or resetting
  // its password bumps token_version, killing already-issued JWTs.
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0`);
  // Fix #21: annual holidays, flexible schedules, employee accounts.
  // Annual = repeats every year on the same month-day (single day only).
  await p.query(`ALTER TABLE holidays ADD COLUMN IF NOT EXISTS annual BOOLEAN NOT NULL DEFAULT FALSE`);
  // Flexible schedules store NULL times (multiple In/Out pairs, no AM/PM).
  await p.query(`ALTER TABLE schedules ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'fixed'`);
  // Fix #28: Guard Shift schedules store one shift pair (overnight
  // allowed, e.g. 22:00-06:00) instead of AM/PM times.
  await p.query(`ALTER TABLE schedules ADD COLUMN IF NOT EXISTS shift_start TEXT`);
  await p.query(`ALTER TABLE schedules ADD COLUMN IF NOT EXISTS shift_end TEXT`);
  // Fix #39: late grace period per Fixed schedule (minutes after the
  // AM/PM start that still count as on time; 0 = no grace).
  await p.query(`ALTER TABLE schedules ADD COLUMN IF NOT EXISTS grace_minutes INTEGER NOT NULL DEFAULT 0`);
  for (const col of ['am_in', 'am_out', 'pm_in', 'pm_out']) {
    await p.query(`ALTER TABLE schedules ALTER COLUMN ${col} DROP NOT NULL`);
  }
  // Accounts are manual only (fix #23). password_hash may be NULL for
  // a manually created User/Guard account with no password set yet.
  await p.query(`ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL`);
  // Fix #19: custom schedules. Working hours used to be a fixed
  // High School / College pair in settings JSON; now admins add their
  // own schedules (any department) and assign one per employee.
  // Migration is idempotent and JS-side so it behaves the same on Neon
  // and pg-mem: create the table/column, seed HS + College from the
  // saved hours JSON (or defaults) only when no schedules exist yet,
  // then map employees by their legacy schedule value. The legacy
  // employees.schedule column is kept and synced ('hs' for the
  // High School schedule, 'college' otherwise, 'flexible' for
  // part-time/guard) so rolling back to older code keeps working.
  // (schedules table itself is in SCHEMA above, created before this runs
  // on both fresh and existing databases.)
  await p.query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS schedule_id INTEGER REFERENCES schedules(id)`);
  const validTime = v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  const seedTimes = (saved, fallback) => {
    const t = saved || {};
    const out = { amIn: t.amIn, amOut: t.amOut, pmIn: t.pmIn, pmOut: t.pmOut };
    return ['amIn', 'amOut', 'pmIn', 'pmOut'].every(f => validTime(out[f])) ? out : fallback;
  };
  let schedRows = (await p.query(`SELECT * FROM schedules ORDER BY id`)).rows;
  if (!schedRows.length) {
    let saved = {};
    try {
      const r = await p.query(`SELECT value FROM settings WHERE key='hours'`);
      if (r.rows.length) saved = JSON.parse(r.rows[0].value) || {};
    } catch (e) { saved = {}; }
    const hs = seedTimes(saved.hs, { amIn: '07:15', amOut: '12:00', pmIn: '13:00', pmOut: '17:00' });
    const college = seedTimes(saved.college, { amIn: '08:00', amOut: '12:00', pmIn: '13:00', pmOut: '17:00' });
    await p.query(`INSERT INTO schedules (name, am_in, am_out, pm_in, pm_out, grace_minutes, is_default) VALUES ($1,$2,$3,$4,$5,0,FALSE)`,
      ['High School', hs.amIn, hs.amOut, hs.pmIn, hs.pmOut]);
    await p.query(`INSERT INTO schedules (name, am_in, am_out, pm_in, pm_out, grace_minutes, is_default) VALUES ($1,$2,$3,$4,$5,15,TRUE)`,
      ['College', college.amIn, college.amOut, college.pmIn, college.pmOut]);
    schedRows = (await p.query(`SELECT * FROM schedules ORDER BY id`)).rows;
  }
  // Fix #39 one-time: College / non-teaching gets the 15-minute grace,
  // High School faculty none (7:15 start, counted from 7:15). Only the
  // untouched seeded HS 07:00 start moves to 07:15; a customized HS
  // start is left alone. Marker-guarded so later admin edits stick.
  const graceMarker = await p.query(`SELECT value FROM settings WHERE key='fix39_grace_seeded'`);
  if (!graceMarker.rows.length) {
    await p.query(`UPDATE schedules SET grace_minutes=15 WHERE lower(name)='college' AND mode='fixed'`);
    await p.query(`UPDATE schedules SET grace_minutes=0 WHERE lower(name)='high school' AND mode='fixed'`);
    await p.query(`UPDATE schedules SET am_in='07:15' WHERE lower(name)='high school' AND mode='fixed' AND am_in='07:00'`);
    await p.query(`INSERT INTO settings (key, value) VALUES ('fix39_grace_seeded','1')
      ON CONFLICT (key) DO NOTHING`);
    schedRows = (await p.query(`SELECT * FROM schedules ORDER BY id`)).rows;
  }
  // Fix #21: seed a Flexible / Part-time schedule (multiple In/Out pairs)
  // when none exists yet, so part-time/irregular staff have a home.
  if (!schedRows.some(x => x.mode === 'flexible')) {
    const taken = new Set(schedRows.map(x => x.name.toLowerCase()));
    let flexName = 'Flexible / Part-time';
    if (taken.has(flexName.toLowerCase())) flexName = 'Flexible Schedule';
    let n = 2;
    while (taken.has(flexName.toLowerCase())) flexName = `Flexible Schedule ${n++}`;
    await p.query(`INSERT INTO schedules (name, mode, am_in, am_out, pm_in, pm_out, is_default)
      VALUES ($1,'flexible',NULL,NULL,NULL,NULL,FALSE)`, [flexName]);
    schedRows = (await p.query(`SELECT * FROM schedules ORDER BY id`)).rows;
  }
  // Exactly one default, and it must be a FIXED schedule (fix #21;
  // guard shifts cannot be default either, fix #28): repair if a
  // previous state left none/many or a flexible/guard default.
  const defaults = schedRows.filter(x => x.is_default && x.mode === 'fixed');
  if (defaults.length !== 1 || schedRows.some(x => x.is_default && x.mode !== 'fixed')) {
    const keep = defaults[0] || schedRows.find(x => x.name.toLowerCase() === 'college' && x.mode === 'fixed')
      || schedRows.find(x => x.mode === 'fixed') || schedRows[0];
    await p.query(`UPDATE schedules SET is_default=FALSE`);
    await p.query(`UPDATE schedules SET is_default=TRUE WHERE id=$1`, [keep.id]);
    schedRows = (await p.query(`SELECT * FROM schedules ORDER BY id`)).rows;
  }
  const byName = Object.fromEntries(schedRows.map(x => [x.name.toLowerCase(), x]));
  const defSched = schedRows.find(x => x.is_default) || schedRows[0];
  const flexSched = schedRows.find(x => x.mode === 'flexible') || defSched;
  const unmapped = (await p.query(
    `SELECT id, schedule, type FROM employees WHERE schedule_id IS NULL`)).rows;
  for (const e of unmapped) {
    const target = (e.type !== 'regular' || e.schedule === 'flexible') ? flexSched
      : e.schedule === 'hs' ? (byName['high school'] || defSched)
      : (byName['college'] || defSched);
    await p.query(`UPDATE employees SET schedule_id=$1 WHERE id=$2`, [target.id, e.id]);
  }
  // One-time (fix #21): part-time/guard employees who were parked on a
  // fixed schedule by the fix #19 migration move to the flexible one.
  // Marker-guarded so an admin later assigning a fixed schedule to a
  // part-timer on purpose is never reverted on restart.
  const flexMarker = await p.query(`SELECT value FROM settings WHERE key='fix21_flexible_migrated'`);
  if (!flexMarker.rows.length) {
    await p.query(`UPDATE employees SET schedule_id=$1, schedule='flexible'
      WHERE type IN ('parttime','guard')`, [flexSched.id]);
    await p.query(`INSERT INTO settings (key, value) VALUES ('fix21_flexible_migrated','1')
      ON CONFLICT (key) DO NOTHING`);
  }
  // Fix #22: flexible schedule = PART-TIME automatically. Any regular
  // employee parked on a flexible schedule (fix #21 irregular regular)
  // becomes part-time; every part-timer sits on a flexible schedule.
  // Fix #28: guards are NOT forced back to flexible here — a guard may
  // sit on an assigned Guard Shift schedule (or flexible = no shift
  // declared); only guards stranded on a fixed schedule move.
  await p.query(`UPDATE employees SET type='parttime'
    WHERE type='regular' AND schedule_id IN (SELECT id FROM schedules WHERE mode='flexible')`);
  await p.query(`UPDATE employees SET schedule_id=$1, schedule='flexible'
    WHERE type='parttime' AND (schedule_id IS NULL OR schedule_id NOT IN
      (SELECT id FROM schedules WHERE mode='flexible'))`, [flexSched.id]);
  await p.query(`UPDATE employees SET schedule_id=$1, schedule='flexible'
    WHERE type='guard' AND schedule_id IN (SELECT id FROM schedules WHERE mode='fixed')`,
    [flexSched.id]);
  // Fix #22 roles (old system): Superuser / Admin / Guard / User.
  // 'employee' accounts become User (QR/account only, no system access).
  // The FIRST existing Admin becomes Superuser, once only (marker), so
  // Admins created later stay limited Admins and nobody is locked out.
  await p.query(`UPDATE users SET role='user' WHERE role='employee'`);
  const roleMarker = await p.query(`SELECT value FROM settings WHERE key='fix22_roles_migrated'`);
  if (!roleMarker.rows.length) {
    const firstAdmin = await p.query(`SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1`);
    if (firstAdmin.rows.length) {
      await p.query(`UPDATE users SET role='superuser' WHERE id=$1`, [firstAdmin.rows[0].id]);
    }
    await p.query(`INSERT INTO settings (key, value) VALUES ('fix22_roles_migrated','1')
      ON CONFLICT (key) DO NOTHING`);
  }
  // Fix #23: NO auto accounts. Employees without an account stay
  // without one; accounts are created manually only (Settings ->
  // Accounts -> Create Account + link). One-time cleanup of the
  // fix #21/#22 gap-filled accounts: role user/guard, password NULL
  // (never usable), linked to an employee. Accounts with a password,
  // Admin and Superuser accounts are always kept.
  const cleanupMarker = await p.query(`SELECT value FROM settings WHERE key='fix23_auto_account_cleanup'`);
  if (!cleanupMarker.rows.length) {
    const doomed = (await p.query(`SELECT id, username FROM users
      WHERE role IN ('user','guard') AND password_hash IS NULL AND employee_id IS NOT NULL`)).rows;
    for (const u of doomed) await p.query(`DELETE FROM users WHERE id=$1`, [u.id]);
    if (doomed.length) {
      await p.query(`INSERT INTO audit_log (username, action, details) VALUES ('system','auto_account_cleanup',$1)`,
        [`Removed ${doomed.length} auto-created account(s) with no password: ${doomed.map(u=>u.username).join(', ')}`]);
    }
    await p.query(`INSERT INTO settings (key, value) VALUES ('fix23_auto_account_cleanup','1')
      ON CONFLICT (key) DO NOTHING`);
  }

  // Fix #50: Superuser-managed role permissions + per-user override.
  // Built-in role rows are seeded once with the exact old role matrix;
  // later Superuser edits are never overwritten on restart.
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS custom_role_id INTEGER REFERENCES roles(id)`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions_override TEXT`);
  for (const [key, role] of Object.entries(BUILTIN_ROLES)) {
    const ex = await p.query(`SELECT id FROM roles WHERE builtin_key=$1`, [key]);
    if (!ex.rows.length) await p.query(
      `INSERT INTO roles (name, builtin_key, permissions) VALUES ($1,$2,$3)`,
      [role.name, key, JSON.stringify(role.permissions)]);
  }
  // Fix #31: custom leave types. Seed Vacation/Sick once, migrate the
  // old VL/SL balance columns into per-type balance rows, and link
  // existing records to their type. Legacy columns stay synced for
  // VL/SL so older code/exports keep working.
  await p.query(`ALTER TABLE leave_records ADD COLUMN IF NOT EXISTS leave_type_id INTEGER REFERENCES leave_types(id)`);
  // Fix #36: Official Leave (paid, deducts credits) vs LWP (no deduction).
  await p.query(`ALTER TABLE leave_records ADD COLUMN IF NOT EXISTS paid BOOLEAN NOT NULL DEFAULT TRUE`);
  const ltMarker = await p.query(`SELECT value FROM settings WHERE key='fix31_leave_types_seeded'`);
  if (!ltMarker.rows.length) {
    for (const [name, code, sort] of [['Vacation Leave','VL',1],['Sick Leave','SL',2]]) {
      const ex = await p.query(`SELECT id FROM leave_types WHERE upper(code)=$1`, [code]);
      if (!ex.rows.length) await p.query(
        `INSERT INTO leave_types (name, code, sort_order) VALUES ($1,$2,$3)`, [name, code, sort]);
    }
    await p.query(`INSERT INTO settings (key, value) VALUES ('fix31_leave_types_seeded','1')
      ON CONFLICT (key) DO NOTHING`);
  }
  const ltRows = (await p.query(`SELECT * FROM leave_types ORDER BY sort_order, id`)).rows;
  const ltByCode = Object.fromEntries(ltRows.map(t => [String(t.code).toUpperCase(), t]));
  const ltBalMarker = await p.query(`SELECT value FROM settings WHERE key='fix31_leave_balances_migrated'`);
  if (!ltBalMarker.rows.length) {
    for (const b of (await p.query(`SELECT * FROM leave_balances`)).rows) {
      for (const [code, col] of [['VL','vacation_leave'],['SL','sick_leave']]) {
        if (!ltByCode[code]) continue;
        await p.query(`INSERT INTO leave_type_balances (employee_id, leave_type_id, balance)
          VALUES ($1,$2,$3) ON CONFLICT (employee_id, leave_type_id) DO NOTHING`,
          [b.employee_id, ltByCode[code].id, Number(b[col] || 0)]);
      }
    }
    await p.query(`INSERT INTO settings (key, value) VALUES ('fix31_leave_balances_migrated','1')
      ON CONFLICT (key) DO NOTHING`);
  }
  for (const t of ltRows) {
    await p.query(`UPDATE leave_records SET leave_type_id=$1
      WHERE leave_type_id IS NULL AND upper(type)=$2`, [t.id, String(t.code).toUpperCase()]);
  }
  // Batch 1: backfill the positions dropdown from existing employee data
  // (one row per distinct position, case-insensitive, first spelling wins).
  // Done in JS so it works on both Neon and the pg-mem fallback.
  const existing = await p.query(`SELECT DISTINCT position FROM employees WHERE position IS NOT NULL`);
  const seen = new Set((await p.query(`SELECT name FROM positions`)).rows.map(r => r.name.toLowerCase()));
  for (const row of existing.rows) {
    const name = String(row.position).trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    await p.query(`INSERT INTO positions (name) VALUES ($1) ON CONFLICT (name) DO NOTHING`, [name]);
  }
  // Fix #40 indexes: every hot lookup (attendance by employee/date,
  // leave overlap, audit paging, guard session, class blocks, account
  // link) was a sequential scan. Idempotent; safe on Neon + pg-mem.
  for (const stmt of [
    `CREATE INDEX IF NOT EXISTS idx_logs_emp_date ON attendance_logs (employee_id, log_date)`,
    `CREATE INDEX IF NOT EXISTS idx_logs_date ON attendance_logs (log_date)`,
    `CREATE INDEX IF NOT EXISTS idx_leave_emp_dates ON leave_records (employee_id, start_date, end_date)`,
    `CREATE INDEX IF NOT EXISTS idx_audit_id ON audit_log (id DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_guard_open ON guard_sessions (ended_at)`,
    `CREATE INDEX IF NOT EXISTS idx_class_blocks_emp ON employee_class_blocks (employee_id)`,
    `CREATE INDEX IF NOT EXISTS idx_users_employee ON users (employee_id)`,
    `CREATE INDEX IF NOT EXISTS idx_employees_dept ON employees (department_id)`,
    `CREATE INDEX IF NOT EXISTS idx_employees_sched ON employees (schedule_id)`,
  ]) {
    try { await p.query(stmt); }
    catch (e) { if (!usingMemory) throw e; }
  }
  // Fix #40 uniqueness backstops (case-insensitive identity, one account
  // per employee, one open guard session). Best-effort: if legacy
  // duplicates exist, warn instead of refusing to start — the app-level
  // checks still apply and the duplicates can be cleaned up.
  for (const stmt of [
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_employees_no_lower ON employees (lower(employee_no))`,
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_users_name_lower ON users (lower(username))`,
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_users_employee ON users (employee_id) WHERE employee_id IS NOT NULL`,
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_guard_open ON guard_sessions ((1)) WHERE ended_at IS NULL`,
    `CREATE INDEX IF NOT EXISTS idx_logs_scanned ON attendance_logs (scanned_at DESC)`,
  ]) {
    try { await p.query(stmt); }
    catch (e) { console.warn('Index skipped (clean duplicates to enable):', stmt.split(' ON ')[0], '-', e.message); }
  }
  return p;
}

module.exports = { getPool, initDb, isMemory: () => usingMemory };
