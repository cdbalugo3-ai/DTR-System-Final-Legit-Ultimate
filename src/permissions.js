'use strict';
// Fix #50 permission catalog + built-in defaults. Defaults reproduce
// the pre-fix50 role matrix exactly; Superuser is always full/locked.
const PERMISSION_GROUPS = [
  ['Dashboard', [['dashboard.view', 'View dashboard']]],
  ['Employees', [
    ['employees.view', 'View employees'], ['employees.create', 'Create employee'],
    ['employees.edit', 'Edit / activate / deactivate employee'],
    ['employees.delete', 'Delete employee'], ['employees.import', 'Import employees (CSV)'],
    ['employees.schedule', 'Declare part-time class schedule'],
  ]],
  ['QR', [
    ['qr.view', 'View / print QR'], ['qr.generate', 'Generate / regenerate QR'],
    ['qr.bulk', 'Bulk create QR'],
  ]],
  ['Attendance', [
    ['attendance.view', 'View attendance'], ['attendance.edit', 'Add / edit / delete logs'],
    ['attendance.export', 'Export / print attendance'],
  ]],
  ['Generate DTR', [
    ['dtr.official', 'Official DTR'], ['dtr.time', 'Time DTR (individual)'],
    ['dtr.bulk', 'Time DTR (bulk / summary)'], ['dtr.logbook', 'Logbook DTR + Total Hours'],
    ['dtr.guard', 'Guard DTR'],
  ]],
  ['Leave', [['leave.view', 'View leave'], ['leave.manage', 'Manage leave']]],
  ['Settings', [
    ['settings.schedules', 'Schedules'], ['settings.holidays', 'Holidays & suspensions'],
    ['settings.departments', 'Departments'], ['settings.positions', 'Positions'],
  ]],
  ['Administration', [
    ['accounts.manage', 'Accounts & roles'], ['activity.view', 'Activity Log'],
    ['scan.terminal', 'Scan Terminal'],
  ]],
];
const ALL_PERMISSIONS = PERMISSION_GROUPS.flatMap(([, items]) => items.map(([key]) => key));
const BUILTIN_ROLES = {
  superuser: { name: 'Superuser', permissions: ALL_PERMISSIONS },
  admin: { name: 'Admin', permissions: [
    'dashboard.view', 'employees.view', 'employees.create', 'employees.delete',
    'employees.schedule', 'attendance.view', 'attendance.export',
    'dtr.official', 'dtr.time', 'dtr.logbook', 'dtr.guard', 'leave.view',
  ] },
  secretary: { name: 'BOT Secretary', permissions: ['attendance.view'] },
  guard: { name: 'Guard', permissions: ['scan.terminal'] },
  user: { name: 'User', permissions: [] },
};
function cleanPermissions(input) {
  if (!Array.isArray(input)) return null;
  const set = new Set(input.filter(x => typeof x === 'string'));
  return ALL_PERMISSIONS.filter(x => set.has(x));
}
function parsePermissions(text, fallback) {
  if (text == null || text === '') return fallback ? [...fallback] : null;
  try { return cleanPermissions(JSON.parse(text)) || (fallback ? [...fallback] : null); }
  catch (e) { return fallback ? [...fallback] : null; }
}
module.exports = { PERMISSION_GROUPS, ALL_PERMISSIONS, BUILTIN_ROLES, cleanPermissions, parsePermissions };
