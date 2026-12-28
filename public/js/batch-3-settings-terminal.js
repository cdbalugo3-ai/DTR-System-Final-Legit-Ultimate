// Batch 3 batch-3-settings-terminal.js — owns: Settings + Scan Terminal incl. camera/USB scan, beeps, boot init().
// Classic script; load order in index.html matters. Edit only this batch for changes here.
'use strict';
// ---------- settings ----------
// Fix #18 finalization: section mini-nav, in-place refreshes (scroll and
// content stay), Holidays & Suspensions rename, Positions management,
// change-own-password, audit search + readable action labels. Guard
// employees fetched lite (no photo data URLs).
// Fix #19: Working Hours is admin-defined schedules (add your own for
// any department), not a fixed High School / College pair.
// Fix #20: the section chips became official tab navigation — big
// buttons, only the clicked section shows, switching is instant
// (data already loaded, no re-fetch), last section remembered.
let auditOffset = 0, auditTotal = 0, auditQuery = '', auditCategory = 'all';
let leaveTypes = [];
let holidayById = {}, deptById = {}, userById = {}, posById = {}, schedById = {}, leaveById = {};
let settingsSeq = 0;
let settingsSection = 'setHours'; // remembered for the session
let settingsSearch = {}; // per-section list filter, kept across refreshes (fix #25)
let rolesData = null; // fix #50 roles + permission catalog (Superuser)
let selectedRoleId = null;
// Client-side list filter: hides non-matching rows in place (input,
// focus and scroll stay), with a no-match line. Lists that grow
// (accounts/departments/positions/holidays/schedules) get a search box.
function setSearchHtml(key, placeholder) {
  return `<div class="row" style="margin-bottom:8px"><input data-set-search="${key}"
    placeholder="${placeholder}" value="${esc(settingsSearch[key] || '')}" autocomplete="off"></div>`;
}
function applySettingsSearch(key) {
  const feed = document.querySelector(`[data-set-feed="${key}"]`);
  if (!feed) return;
  const term = (settingsSearch[key] || '').trim().toLowerCase();
  let visible = 0;
  feed.querySelectorAll('.item,.item-row,.set-row').forEach(item => {
    const show = !term || item.textContent.toLowerCase().includes(term);
    item.style.display = show ? '' : 'none';
    if (show) visible++;
  });
  feed.querySelectorAll('.set-group').forEach(g => {
    const any = [...g.querySelectorAll('.item,.item-row,.set-row')]
      .some(i => i.style.display !== 'none');
    g.style.display = (!term || any) ? '' : 'none';
    if (term && any) g.open = true;
  });
  let none = feed.querySelector('.set-no-match');
  if (!visible && term) {
    if (!none) { none = document.createElement('div');
      none.className = 'empty set-no-match'; feed.appendChild(none); }
    none.textContent = 'No matches for your search.';
    none.style.display = '';
  } else if (none) none.style.display = 'none';
}
function wireSettingsSearch() {
  document.querySelectorAll('[data-set-search]').forEach(input => {
    const key = input.dataset.setSearch;
    applySettingsSearch(key);
    input.oninput = () => { settingsSearch[key] = input.value; applySettingsSearch(key); };
  });
}
const countLabel = x => `${x.employee_count} employee(s)` +
  (x.active_employee_count !== undefined && x.active_employee_count !== x.employee_count
    ? ` · ${x.active_employee_count} active` : '');
// Fix #31: title-card pattern — title left, actions far right.
function setHead(title, sub, actions) {
  return `<div class="set-head"><div><h3>${title}</h3>${sub ? `<p class="sub">${sub}</p>` : ''}</div>
    ${actions ? `<div class="set-head-actions">${actions}</div>` : ''}</div>`;
}
function setGroup(title, count, body, open) {
  return `<details class="set-group" ${open === false ? '' : 'open'}>
    <summary>${title}<span class="set-group-count">${count}</span></summary>
    <div class="feed">${body || '<div class="empty">None yet.</div>'}</div></details>`;
}
function setMenu(items) {
  return `<details class="set-menu"><summary aria-label="More actions" title="More actions">⋮</summary>
    <div class="set-menu-pop">${items}</div></details>`;
}
// Fix #36: ⋮ menus flip/clamp inside the viewport (fixed positioning
// escapes table overflow clipping) and deselect on outside click,
// item click, Escape, scroll, or opening another menu.
function closeSetMenus(except) {
  document.querySelectorAll('.set-menu[open]').forEach(m => { if (m !== except) m.open = false; });
}
function positionSetMenu(menu) {
  const pop = menu.querySelector('.set-menu-pop');
  const sum = menu.querySelector('summary');
  if (!pop || !sum) return;
  const r = sum.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight;
  let left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
  let top = r.bottom + 6;
  if (top + h > window.innerHeight - 8) top = r.top - h - 6; // flip up
  pop.style.left = left + 'px';
  pop.style.top = Math.max(8, top) + 'px';
  pop.style.right = 'auto';
}
document.addEventListener('toggle', ev => {
  const menu = ev.target;
  if (!menu.classList || !menu.classList.contains('set-menu') || !menu.open) return;
  closeSetMenus(menu);
  positionSetMenu(menu);
}, true);
document.addEventListener('pointerdown', ev => {
  if (!ev.target.closest || !ev.target.closest('.set-menu')) closeSetMenus();
});
document.addEventListener('click', ev => {
  if (ev.target.closest && ev.target.closest('.set-menu-pop button'))
    setTimeout(() => closeSetMenus(), 0);
});
document.addEventListener('keydown', ev => { if (ev.key === 'Escape') closeSetMenus(); });
window.addEventListener('scroll', () => closeSetMenus(), true);
window.addEventListener('resize', () => closeSetMenus());
const SETTINGS_TABS = [
  ['setHours', 'Working Hours / Schedules', '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'],
  ['setHolidays', 'Holidays & Suspensions', '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'],
  ['setAccounts', 'Accounts', '<circle cx="9" cy="8" r="3.5"/><path d="M3.5 20c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><path d="M16 11l2 2 3.5-3.5"/>'],
  ['setDepts', 'Departments', '<path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/><path d="M16 9h3a1 1 0 0 1 1 1v11"/><path d="M2 21h20M8 7h2m-2 4h2m-2 4h2"/>'],
  ['setPositions', 'Positions', '<rect x="3" y="8" width="18" height="12" rx="2"/><path d="M9 8V6a3 3 0 0 1 3-3v0a3 3 0 0 1 3 3v2M3 13h18"/>'],
  ['setLeave', 'Leave', '<path d="M12 21c-4-3.5-8-6.6-8-11a5 5 0 0 1 8-3.6A5 5 0 0 1 20 10c0 4.4-4 7.5-8 11z"/>'],
];
function allowedSettingsTabs() {
  return SETTINGS_TABS.filter(([id]) =>
    id === 'setHours' ? can('settings.schedules')
    : id === 'setHolidays' ? can('settings.holidays')
    : id === 'setAccounts' ? can('accounts.manage')
    : id === 'setDepts' ? canAny('settings.departments','employees.view')
    : id === 'setPositions' ? can('settings.positions')
    : id === 'setLeave' ? canAny('leave.view','leave.manage') : false);
}
function settingsTabIcon(paths) {
  return `<svg class="set-tab-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}
// Show one section only; instant, no fetch. Also usable as a deep link
// (openSettingsSection('setAccounts')) before/without a re-render.
function showSettingsSection(id, focusTab) {
  if (!allowedSettingsTabs().some(([x]) => x === id)) id = (allowedSettingsTabs()[0] || ['setHours'])[0];
  settingsSection = id;
  document.querySelectorAll('.set-tab').forEach(t => {
    const on = t.dataset.section === id;
    t.classList.toggle('on', on);
    t.setAttribute('aria-selected', on ? 'true' : 'false');
    t.tabIndex = on ? 0 : -1;
    if (on && focusTab) t.focus();
  });
  document.querySelectorAll('.set-section').forEach(sec => {
    sec.hidden = sec.id !== id;
  });
}
function openSettingsSection(id) {
  settingsSection = SETTINGS_TABS.some(([x]) => x === id) ? id : (allowedSettingsTabs()[0] || ['setHours'])[0];
  if (currentPage === 'settings' && document.querySelector('.set-tab')) showSettingsSection(settingsSection);
  else go('settings');
}
const AUDIT_LABEL = {
  setup: 'Setup', settings_hours: 'Working hours changed',
  schedule_create: 'Schedule added', schedule_edit: 'Schedule edited',
  schedule_delete: 'Schedule deleted', schedule_default: 'Default schedule changed',
  holiday_add: 'Holiday / suspension added', holiday_edit: 'Holiday / suspension edited',
  holiday_delete: 'Holiday / suspension deleted',
  department_create: 'Department added', department_rename: 'Department renamed',
  department_delete: 'Department deleted',
  position_create: 'Position added', position_rename: 'Position renamed', position_delete: 'Position deleted',
  holiday_annual_seed: 'Annual holidays added',
  user_create: 'Account created', user_reset_password: 'Password reset',
  user_set_password: 'Password set',
  user_link: 'Account linked to employee', user_unlink: 'Account unlinked',
  user_change_password: 'Password changed', user_activate: 'Account activated',
  user_deactivate: 'Account deactivated',
  user_role: 'Account role changed', user_access: 'Account access changed',
  role_create: 'Role added', role_update: 'Role access changed', role_delete: 'Role deleted', view_as: 'View-as preview',
  leave_balance: 'Leave balances set', leave_type_create: 'Leave type added',
  leave_type_edit: 'Leave type edited', leave_type_delete: 'Leave type deleted', leave_record: 'Leave recorded', leave_delete: 'Leave deleted (balance restored)',
  employee_create: 'Employee added',
  employee_update: 'Employee edited', employee_deactivate: 'Employee deactivated',
  employee_reactivate: 'Employee reactivated', employee_delete: 'Employee deleted',
  employee_import: 'Employees imported', class_schedule_declare: 'Class schedule declared',
  class_schedule_csv: 'Part-time schedules uploaded (CSV)', auto_account_cleanup: 'Auto accounts cleaned up', qr_view: 'QR viewed', qr_issue: 'QR issued',
  qr_print: 'QR cards printed', qr_login: 'Logged in with QR', qr_bulk_create: 'Bulk QR created', log_add: 'Log added manually',
  log_edit: 'Log fixed', log_delete: 'Log deleted',
};
const AUDIT_ICON = a => {
  const paths = a.startsWith('leave') ? '<path d="M12 21c-4-3.5-8-6.6-8-11a5 5 0 0 1 8-3.6A5 5 0 0 1 20 10c0 4.4-4 7.5-8 11z"/>'
    : a.startsWith('user') || a.startsWith('view') ? '<circle cx="9" cy="8" r="3.5"/><path d="M3.5 20c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/>'
    : a.startsWith('log') ? '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'
    : a.startsWith('qr') ? '<rect x="4" y="4" width="6" height="6"/><rect x="14" y="4" width="6" height="6"/><rect x="4" y="14" width="6" height="6"/><path d="M14 14h3v3h-3zM20 20h.01"/>'
    : a.startsWith('employee') || a.startsWith('class') ? '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.4 3.6-5 7-5s6.2 1.6 7 5"/>'
    : '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>';
  return `<span class="audit-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg></span>`;
};
function auditItemHtml(a) {
  return `<div class="set-row" data-audit-date="${a.date}">${AUDIT_ICON(a.action)}
    <div class="set-row-main"><b>${esc(AUDIT_LABEL[a.action] || a.action)}</b>
    <span>${esc(a.details || '')}</span></div>
    <div class="time">${a.at}<br><span class="small">${esc(a.username || 'system')}</span></div></div>`;
}
function auditDayLabel(date) {
  const today = todayStr();
  const y = new Date(today + 'T12:00:00'); y.setDate(y.getDate() - 1);
  const yStr = y.toLocaleDateString('en-CA');
  if (date === today) return 'Today';
  if (date === yStr) return 'Yesterday';
  return new Date(date + 'T12:00:00').toLocaleDateString('en-PH',
    { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' });
}
function auditListHtml(rows) {
  let last = null, html = '';
  for (const a of rows) {
    if (a.date !== last) { html += `<div class="audit-day">${auditDayLabel(a.date)}</div>`; last = a.date; }
    html += auditItemHtml(a);
  }
  return html;
}

function leaveSectionHtml(leave, readOnly) {
  const types = leave.types || [];
  const rows = (leave.employees || []).map(e => `<tr class="item-row">
    <td><b>${esc(e.name)}</b><br><span class="small">${esc(e.employee_no)}${e.active ? '' : ' · Inactive'}</span></td>
    <td>${esc(e.department || '—')}</td>
    ${types.map(t => `<td><b>${(e.balances || {})[t.id] || 0}</b></td>`).join('')}
    ${readOnly ? '' : `<td>${setMenu(`
      <button onclick="leaveBalanceModal(${e.id})">Set Credits</button>
      <button onclick="leaveRecordModal(${e.id})">Record Leave</button>`)}</td>`}</tr>`).join('');
  const recs = (leave.records || []).map(r => `<div class="set-row"><div class="set-row-main">
    <b>${esc(r.employee_name)} · ${r.paid === false ? 'LWP (Leave Without Pay)' : esc(r.type_name) + ' (' + esc(r.type) + ') · Official Leave'}</b>
    <span>${r.start_date}${r.end_date !== r.start_date ? ' – ' + r.end_date : ''} · ${r.days} day(s)${r.half_day ? ' · half day' : ''}${r.reason ? ' · ' + esc(r.reason) : ''}</span></div>
    ${readOnly ? '' : setMenu(`<button onclick="deleteLeaveRecord(${r.id})">Delete${r.paid === false ? '' : ' (restore balance)'}</button>`)}</div>`).join('');
  // Fix #47: chips are labels only — rename/edit/delete moved into the
  // Edit Leave Type modal beside Add Leave Type / Record Leave.
  const chips = types.map(t => `<span class="leave-type-chip">${esc(t.name)}
    <span class="code">${esc(t.code)}</span></span>`).join('');
  return `${setHead('Leave', readOnly ? 'Balances per employee · view only (managed by the Superuser)'
      : 'Balances per employee · set credits, then record leave to deduct',
    readOnly ? '' : `<button class="ghost" onclick="leaveTypeModal()">+ Add Leave Type</button>
      <button class="ghost" onclick="editLeaveTypeModal()">Edit Leave Type</button>
      <button class="btn" onclick="leaveRecordModal()">Record Leave</button>`)}
    <div class="leave-type-chips">${chips}</div>
    ${setSearchHtml('leave', 'Search employee or department')}
    <div class="tablewrap"><table><thead><tr><th>Name</th><th>Department</th>
      ${types.map(t => `<th>${esc(t.name)}<br><span class="small">(${esc(t.code)})</span></th>`).join('')}
      ${readOnly ? '' : '<th></th>'}</tr></thead>
      <tbody data-set-feed="leave">${rows || `<tr><td colspan="${types.length + 3}" class="empty">No employees yet.</td></tr>`}</tbody></table></div>
    ${setGroup('Leave Records', (leave.records || []).length, recs)}`;
}
function leaveTypeModal(id) {
  const t = id ? leaveTypes.find(x => String(x.id) === String(id)) : null;
  showModal(`<h3>${t ? 'Edit' : 'Add'} Leave Type</h3>
    <p class="sub">e.g. Emergency Leave (EL), Maternity Leave (ML), Paternity Leave (PL). The code shows on the Official DTR.</p>
    <div class="err" id="ltErr"></div>
    <div class="field"><label>Leave Type Name</label>
      <input id="ltName" maxlength="60" placeholder="e.g. Emergency Leave" value="${t ? esc(t.name) : ''}"></div>
    <div class="field"><label>Code (2–4 letters)</label>
      <input id="ltCode" maxlength="4" placeholder="EL" style="text-transform:uppercase" value="${t ? esc(t.code) : ''}"></div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="ltSave">${t ? 'Save Leave Type' : 'Add Leave Type'}</button></div>`);
  $('#ltSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      await api(t ? `/api/leave/types/${id}` : '/api/leave/types', {
        method: t ? 'PUT' : 'POST',
        body: { name: $('#ltName').value, code: $('#ltCode').value } });
      hideModal(); toast(t ? 'Leave type saved.' : 'Leave type added.'); refreshSettings();
    } catch (err) { const b = $('#ltErr'); b.textContent = err.message; b.style.display = 'block'; }
  }, 'Saving…');
}
// Fix #47: pick a leave type, then rename / edit code / delete — all
// in one modal (no per-chip menu).
function editLeaveTypeModal() {
  if (!leaveTypes.length) return toast('No leave types yet. Add one first.');
  showModal(`<h3>Edit Leave Type</h3>
    <p class="sub">Choose a leave type to rename, change its code, or delete it.</p>
    <div class="err" id="eltErr"></div>
    <div class="field"><label>Leave Type</label><select id="eltPick">
      ${leaveTypes.map(t => `<option value="${t.id}">${esc(t.name)} (${esc(t.code)})</option>`).join('')}</select></div>
    <div class="field"><label>Leave Type Name</label>
      <input id="eltName" maxlength="60"></div>
    <div class="field"><label>Code (2–4 letters)</label>
      <input id="eltCode" maxlength="4" style="text-transform:uppercase"></div>
    <div class="row" style="justify-content:space-between">
      <button class="ghost" id="eltDelete" style="color:var(--red)">Delete Leave Type</button>
      <span style="display:flex;gap:8px">
        <button class="ghost" onclick="hideModal()">Cancel</button>
        <button class="btn" id="eltSave">Save Leave Type</button></span></div>`);
  const sync = () => {
    const t = leaveTypes.find(x => String(x.id) === String($('#eltPick').value));
    if (!t) return;
    $('#eltName').value = t.name; $('#eltCode').value = t.code;
  };
  $('#eltPick').onchange = sync; sync();
  $('#eltSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      await api(`/api/leave/types/${$('#eltPick').value}`, { method: 'PUT',
        body: { name: $('#eltName').value, code: $('#eltCode').value } });
      hideModal(); toast('Leave type saved.'); refreshSettings();
    } catch (err) { const b = $('#eltErr'); b.textContent = err.message; b.style.display = 'block'; }
  }, 'Saving…');
  $('#eltDelete').onclick = async () => {
    const id = Number($('#eltPick').value);
    hideModal();
    await deleteLeaveType(id);
  };
}
async function deleteLeaveType(id) {
  const t = leaveTypes.find(x => String(x.id) === String(id));
  const ok = await confirmDialog({ title: 'Delete leave type?',
    message: `${t ? t.name + ' (' + t.code + ')' : 'This leave type'} will be removed. This only works if it has no leave records and no employee balances.`,
    confirmText: 'Delete Leave Type', danger: true });
  if (!ok) return;
  try { await api(`/api/leave/types/${id}`, { method: 'DELETE' });
    toast('Leave type deleted.'); refreshSettings(); }
  catch (e) { toast(e.message); }
}

function holidayRowHtml(x) {
  const dt = new Date(x.start_date + 'T12:00:00');
  const badge = `<div class="date-badge"><b>${dt.getDate()}</b><span>${dt.toLocaleDateString('en-PH', { month: 'short' })}</span></div>`;
  const when = x.annual ? 'Every year'
    : x.end_date !== x.start_date ? `${x.start_date} – ${x.end_date}` : x.start_date;
  return `<div class="set-row">${badge}<div class="set-row-main"><b>${esc(x.name)}</b>
    <span>${when}</span></div>
    ${setMenu(`<button onclick="editHolidayModal(${x.id})">Edit</button>
      <button onclick="deleteHoliday(${x.id})">Delete</button>`)}</div>`;
}
function accountRowHtml(u) {
  const meta = [u.role_label || roleLabel(u.role), u.permissions_override ? 'Custom access' : '',
    u.employee_name, u.employee_type ? typeLabel(u.employee_type) : '',
    u.department, u.active ? '' : 'Deactivated',
    u.employee_active === false ? 'Employee inactive' : ''].filter(Boolean).join(' · ');
  return `<div class="set-row"><div class="avatar">${initials(u.username)}</div>
    <div class="set-row-main"><b>${esc(u.username)}${me && u.id === me.id ? ' (you)' : ''}</b>
    <span>${esc(meta || 'No linked employee')}</span></div>
    ${setMenu(`
      ${!(me && u.id === me.id) ? `<label>Role</label>
        <select aria-label="Role for ${esc(u.username)}" onchange="changeUserRole(${u.id},this)">
          ${roleOptionsHtml(u.role_value || u.role)}
        </select>` : ''}
      ${isSuper() && u.role !== 'superuser' ? `<button onclick="userAccessModal(${u.id})">Access${u.permissions_override ? ' (custom)' : ''}</button>` : ''}
      ${u.employee_id
        ? `<button onclick="linkAccountModal(${u.id})">Change Link</button>${!['guard', 'user'].includes(u.role) ? `<button onclick="unlinkAccount(${u.id})">Unlink</button>` : ''}`
        : `<button onclick="linkAccountModal(${u.id})">Link Employee</button>`}
      ${me && u.id === me.id ? `<button onclick="changePwModal()">Change My Password</button>`
        : `<button onclick="resetPwModal(${u.id})">${u.login_enabled ? 'Reset Password' : 'Set Password'}</button>
           <button onclick="toggleUser(${u.id},${!u.active})">${u.active ? 'Deactivate' : 'Activate'}</button>`}`)}
    </div>`;
}
async function addAnnualHolidays(ev) {
  return withBusy(ev.currentTarget, async () => {
    try {
      const out = await api('/api/holidays/annual', { method: 'POST', body: {} });
      toast(out.added.length
        ? `Added ${out.added.length} annual holiday(s)${out.skipped.length ? `, skipped ${out.skipped.length} already present` : ''}.`
        : 'All annual holidays are already in the list.');
      refreshSettings();
    } catch (e) { toast(e.message); }
  }, 'Adding…');
}
function addHolidayModal() {
  showModal(`<h3>Add Holiday / Suspension</h3>
    <p class="sub">These days never count as absent. Movable holidays (Holy Week, Eid, National Heroes Day) change date yearly — add those manually each year.</p>
    <div class="err" id="holErr"></div>
    <div class="field"><label>Name</label><input id="holName" maxlength="80" placeholder="e.g. Suspension – Typhoon"></div>
    <div class="row"><div class="field"><label>Start Date</label><input type="date" id="holStart" value="${todayStr()}"></div>
    <div class="field"><label>End Date</label><input type="date" id="holEnd" value="${todayStr()}"></div></div>
    <label class="check-row"><input type="checkbox" id="holAnnual"> Repeats every year (annual holiday, single day)</label>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="holSave">Add Holiday / Suspension</button></div>`);
  $('#holAnnual').onchange = ev => {
    $('#holEnd').disabled = ev.target.checked;
    if (ev.target.checked) $('#holEnd').value = $('#holStart').value;
  };
  $('#holSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      const annual = $('#holAnnual').checked;
      await api('/api/holidays', { method: 'POST', body: { name: $('#holName').value,
        start_date: $('#holStart').value,
        end_date: annual ? $('#holStart').value : ($('#holEnd').value || $('#holStart').value),
        annual } });
      hideModal(); toast(annual ? 'Annual holiday added — repeats every year.' : 'Holiday / suspension added.');
      refreshSettings();
    } catch (err) { const b = $('#holErr'); b.textContent = err.message; b.style.display = 'block'; }
  }, 'Saving…');
}
function addNameModal(kind) {
  const isDept = kind === 'department';
  showModal(`<h3>Add ${isDept ? 'Department' : 'Position'}</h3>
    <div class="err" id="nameErr"></div>
    <div class="field"><label>${isDept ? 'Department' : 'Position'} Name</label>
      <input id="newName" maxlength="80" placeholder="${isDept ? 'e.g. College of Education' : 'e.g. Instructor I'}"></div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="nameSave">Add ${isDept ? 'Department' : 'Position'}</button></div>`);
  $('#newName').focus();
  const save = ev => withBusy(ev.currentTarget, async () => {
    try {
      await api(isDept ? '/api/departments' : '/api/positions',
        { method: 'POST', body: { name: $('#newName').value } });
      hideModal(); toast((isDept ? 'Department' : 'Position') + ' added.'); refreshSettings();
    } catch (err) { const b = $('#nameErr'); b.textContent = err.message; b.style.display = 'block'; }
  }, 'Saving…');
  $('#nameSave').onclick = save;
  $('#newName').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(e); } });
}
const AUDIT_CATS = [['all','All'],['employees','Employees'],['attendance','Attendance'],
  ['dtr','DTR'],['settings','Settings'],['accounts','Accounts'],['leave','Leave']];
function auditUrl(offset) {
  return `/api/audit?limit=20&offset=${offset}` +
    (auditCategory !== 'all' ? '&category=' + auditCategory : '') +
    (auditQuery ? '&q=' + encodeURIComponent(auditQuery) : '');
}
function refreshSettings() { return renderPage(renderSettings); }

// ---------- Roles & Access (fix #50) ----------
function roleOptionsHtml(selected) {
  const builtins = [['superuser','Superuser'],['admin','Admin'],['secretary','BOT Secretary'],
    ['guard','Guard'],['user','User']].filter(([v]) => v !== 'superuser' || isSuper());
  const customs = ((rolesData && rolesData.roles) || []).filter(r => r.custom)
    .map(r => [`custom:${r.id}`, r.name]);
  return [...builtins, ...customs].map(([v, label]) =>
    `<option value="${v}" ${selected === v ? 'selected' : ''}>${esc(label)}</option>`).join('');
}
function roleValueLabel(value) {
  const custom = ((rolesData && rolesData.roles) || []).find(r => `custom:${r.id}` === value);
  return custom ? custom.name : roleLabel(value);
}
function permissionCheckboxesHtml(selected, locked, prefix) {
  const set = new Set(selected || []);
  return ((rolesData && rolesData.catalog) || []).map(g => `
    <fieldset class="perm-group"><legend>${esc(g.group)}</legend>
      ${g.items.map(item => `<label class="perm-check">
        <input type="checkbox" class="${prefix}-perm" value="${item.key}"
          ${set.has(item.key) ? 'checked' : ''} ${locked ? 'disabled' : ''}>
        <span>${esc(item.label)}</span></label>`).join('')}
    </fieldset>`).join('');
}
function checkedPermissions(prefix) {
  return [...document.querySelectorAll(`.${prefix}-perm:checked`)].map(x => x.value);
}
function rolesAccessHtml() {
  if (!isSuper() || !rolesData) return '';
  const roles = rolesData.roles || [];
  if (!roles.some(r => String(r.id) === String(selectedRoleId))) {
    selectedRoleId = (roles.find(r => r.builtin_key === 'admin') || roles[0] || {}).id;
  }
  const role = roles.find(r => String(r.id) === String(selectedRoleId));
  if (!role) return '';
  return `<div class="roles-access">
    <div class="set-head"><div><h3>Roles & Access</h3>
      <p class="sub">Check what each role can access. Superuser is always full access. Saving a role logs affected accounts out so their access refreshes.</p></div>
      <div class="set-head-actions"><button class="btn" onclick="addRoleModal()">+ Add Role</button></div></div>
    <div class="role-picker" role="tablist" aria-label="Roles">
      ${roles.map(r => `<button type="button" class="role-pick${String(r.id) === String(role.id) ? ' on' : ''}"
        onclick="selectRoleAccess(${r.id})">${esc(r.name)}<span>${r.account_count} account(s)${r.locked ? ' · locked' : ''}</span></button>`).join('')}
    </div>
    ${role.custom ? `<div class="field"><label>Role Name</label>
      <input id="roleName" maxlength="60" value="${esc(role.name)}"></div>` : ''}
    <div class="perm-grid">${permissionCheckboxesHtml(role.permissions, role.locked, 'role')}</div>
    <div class="row" style="justify-content:space-between;margin-top:14px">
      <span>${role.custom ? `<button class="ghost" style="color:var(--red)" onclick="deleteRole(${role.id})">Delete Role</button>` : ''}</span>
      <button class="btn" ${role.locked ? 'disabled title="Superuser always has full access"' : `onclick="saveRoleAccess(${role.id}, this)"`}>Save ${esc(role.name)} Access</button>
    </div>
  </div><hr class="set-sep">`;
}
function selectRoleAccess(id) { selectedRoleId = id; refreshSettings(); }
async function saveRoleAccess(id, btn) {
  const role = ((rolesData && rolesData.roles) || []).find(r => String(r.id) === String(id));
  await withBusy(btn, async () => {
    try {
      rolesData = await api(`/api/roles/${id}`, { method: 'PUT', body: {
        name: role && role.custom ? $('#roleName').value : undefined,
        permissions: checkedPermissions('role') } });
      toast(`${role ? role.name : 'Role'} access saved. Affected accounts will log in again.`);
      refreshSettings();
    } catch (e) { toast(e.message); }
  }, 'Saving…');
}
function addRoleModal() {
  showModal(`<h3>Add Role</h3><p class="sub">Name the role, then check what it can access.</p>
    <div class="err" id="roleErr"></div>
    <div class="field"><label>Role Name</label><input id="newRoleName" maxlength="60" placeholder="e.g. HR Assistant"></div>
    <div class="perm-grid">${permissionCheckboxesHtml([], false, 'newrole')}</div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="roleSave">Add Role</button></div>`, true);
  $('#roleSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      const out = await api('/api/roles', { method: 'POST', body: {
        name: $('#newRoleName').value, permissions: checkedPermissions('newrole') } });
      rolesData = out; selectedRoleId = out.role.id;
      hideModal(); toast('Role added. Assign it in Create Account or an account Role menu.');
      refreshSettings();
    } catch (e) { const b = $('#roleErr'); b.textContent = e.message; b.style.display = 'block'; }
  }, 'Adding…');
}
async function deleteRole(id) {
  const role = ((rolesData && rolesData.roles) || []).find(r => String(r.id) === String(id));
  const ok = await confirmDialog({ title: 'Delete role?',
    message: `${role ? role.name : 'This role'} will be removed. If accounts still use it, change those accounts to another role first.`,
    confirmText: 'Delete Role', danger: true });
  if (!ok) return;
  try {
    rolesData = await api(`/api/roles/${id}`, { method: 'DELETE' });
    selectedRoleId = null; toast('Role deleted.'); refreshSettings();
  } catch (e) { toast(e.message); }
}
function userAccessModal(id) {
  const u = userById[id]; if (!u || !rolesData) return;
  const custom = Boolean(u.permissions_override);
  showModal(`<h3>Access — ${esc(u.username)}</h3>
    <p class="sub">Role: ${esc(u.role_label || roleLabel(u.role))}. Use the role default, or give this account its own checkbox access. Saving logs this account out so access refreshes.</p>
    <div class="err" id="accessErr"></div>
    <label class="check-row"><input type="radio" name="accessMode" value="role" ${custom ? '' : 'checked'}> Use role default</label>
    <label class="check-row"><input type="radio" name="accessMode" value="custom" ${custom ? 'checked' : ''}> Custom access for this account</label>
    <div class="perm-grid" id="userPermGrid">${permissionCheckboxesHtml(
      u.permissions_override || u.effective_permissions || [], false, 'useraccess')}</div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="accessSave">Save Access</button></div>`, true);
  const sync = () => {
    const isCustom = document.querySelector('input[name="accessMode"]:checked').value === 'custom';
    document.querySelectorAll('.useraccess-perm').forEach(x => x.disabled = !isCustom);
    $('#userPermGrid').style.opacity = isCustom ? '1' : '.55';
  };
  document.querySelectorAll('input[name="accessMode"]').forEach(x => x.onchange = sync);
  sync();
  $('#accessSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    const mode = document.querySelector('input[name="accessMode"]:checked').value;
    try {
      await api(`/api/users/${id}/access`, { method: 'PUT', body: {
        mode, permissions: mode === 'custom' ? checkedPermissions('useraccess') : undefined } });
      hideModal(); toast(mode === 'custom' ? 'Custom access saved.' : 'Access reset to role default.');
      refreshSettings();
    } catch (e) { const b = $('#accessErr'); b.textContent = e.message; b.style.display = 'block'; }
  }, 'Saving…');
}
let customPreviewLoadedFor = null;
async function loadCustomPreviewRoles() {
  if (!me || me.real_role !== 'superuser' || customPreviewLoadedFor === me.id) return;
  customPreviewLoadedFor = me.id;
  try {
    const data = await api('/api/roles');
    rolesData = data;
    const wrap = $('#previewWrap');
    if (!wrap) return;
    wrap.querySelectorAll('[data-preview^="custom:"]').forEach(x => x.remove());
    const exitBtn = $('#exitPreviewMenuBtn');
    for (const r of data.roles.filter(x => x.custom)) {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('role', 'menuitem');
      b.dataset.preview = `custom:${r.id}`;
      b.innerHTML = `${esc(r.name)}<span>Custom role</span>`;
      b.onclick = () => { closeWhoMenu(); switchViewAs(b.dataset.preview); };
      wrap.insertBefore(b, exitBtn);
    }
  } catch (e) { customPreviewLoadedFor = null; }
}

async function renderSettings() {
  const seq = ++settingsSeq;
  const emptyLeave = { types: [], employees: [], records: [] };
  const [settings, users, depts, linkable, positions, leave] = await Promise.all([
    canAny('settings.schedules','settings.holidays') ? api('/api/settings') : { schedules: [], holidays: [] },
    can('accounts.manage') ? api('/api/users') : [],
    canAny('settings.departments','employees.view','attendance.view','dashboard.view') ? api('/api/departments') : [],
    can('accounts.manage') ? api('/api/users/linkable-employees') : { employees: [], without_account: 0, unlinked_accounts: [] },
    canAny('settings.positions','employees.view','employees.create','employees.edit') ? api('/api/positions') : [],
    canAny('leave.view','leave.manage') ? api('/api/leave') : emptyLeave]);
  if (isSuper()) rolesData = await api('/api/roles');
  if (seq !== settingsSeq || currentPage !== 'settings') return; // stale / navigated away
  departments = depts;
  holidayById = Object.fromEntries(settings.holidays.map(x => [x.id, x]));
  deptById = Object.fromEntries(depts.map(d => [d.id, d]));
  userById = Object.fromEntries(users.map(u => [u.id, u]));
  posById = Object.fromEntries(positions.map(x => [x.id, x]));
  schedById = Object.fromEntries((settings.schedules || []).map(x => [x.id, x]));
  leaveById = Object.fromEntries((leave.employees || []).map(x => [x.id, x]));
  leaveTypes = leave.types || [];
  window._leaveRecords = leave.records || [];
  window._linkableEmps = linkable.employees;
  window._withoutAccount = linkable.without_account;
  window._unlinkedAccounts = linkable.unlinked_accounts || [];
  if (!allowedSettingsTabs().some(([x]) => x === settingsSection)) settingsSection = (allowedSettingsTabs()[0] || ['setHours'])[0];
  const navTab = ([id, label, icon]) => `<button type="button" role="tab" id="tab-${id}"
    class="set-tab${settingsSection === id ? ' on' : ''}" data-section="${id}"
    aria-selected="${settingsSection === id}" aria-controls="${id}"
    tabindex="${settingsSection === id ? '0' : '-1'}">${settingsTabIcon(icon)}<span>${label}</span></button>`;
  const secAttrs = id => `class="card set-section" id="${id}" role="tabpanel" aria-labelledby="tab-${id}"${settingsSection === id ? '' : ' hidden'}`;
  $('#main').innerHTML = `
  <div class="topbar"><div><div class="date">Schedules, holidays & suspensions, accounts</div><h2>Settings</h2></div></div>
  <div class="set-nav" role="tablist" aria-label="Settings sections">${allowedSettingsTabs().map(navTab).join('')}</div>
  <div class="set-sections">
    <div ${secAttrs('setHours')}>${setHead('Working Hours / Schedules',
      'Monday–Saturday · Sunday off · assign per employee',
      '<button class="btn" onclick="scheduleModal()">+ Add Schedule</button>')}
      ${setSearchHtml('schedules', 'Search schedules')}
      <div class="feed set-feed" data-set-feed="schedules">${(settings.schedules || []).length ? settings.schedules.map(x => `
        <div class="set-row"><div class="set-row-main"><b>${esc(x.name)}${x.is_default ? ' <span class="tag t-grn">Default</span>' : ''}${x.mode === 'flexible' ? ' <span class="tag t-amb">Flexible</span>' : x.mode === 'guard' ? ' <span class="tag t-amb">Guard Shift</span>' : ''}</b><span>${x.mode === 'flexible' ? 'Multiple In/Out — part-time / guard, no shift declared' : x.mode === 'guard' ? 'Guard shift · ' + esc(guardShiftLabel(x)) : schedTimesLabel(x)} · ${countLabel(x)}</span></div>
        ${setMenu(`${x.is_default || x.mode !== 'fixed' ? '' : `<button onclick="setDefaultSchedule(${x.id})">Set Default</button>`}
          <button onclick="scheduleModal(${x.id})">Edit</button>
          <button ${x.is_default || x.employee_count ? `disabled title="${x.is_default ? 'Default schedule — set another default first' : 'Assigned to employees — move them first'}"` : `onclick="deleteSchedule(${x.id})"`}>Delete</button>`)}
        </div>`).join('')
        : '<div class="empty">No schedules yet.</div>'}</div></div>
    <div ${secAttrs('setHolidays')}>${setHead('Holidays & Suspensions',
      'These days never count as absent',
      `<button class="ghost" onclick="addAnnualHolidays(event)">Add Annual Holidays</button>
       <button class="btn" onclick="addHolidayModal()">+ Add Holiday</button>`)}
      ${setSearchHtml('holidays', 'Search holidays / suspensions')}
      <div data-set-feed="holidays">
      ${(() => { const annual = settings.holidays.filter(x => x.annual)
          .sort((a,b) => a.start_date.slice(5).localeCompare(b.start_date.slice(5)));
        const once = settings.holidays.filter(x => !x.annual)
          .sort((a,b) => a.start_date.localeCompare(b.start_date));
        return setGroup('Annual Holidays', annual.length, annual.map(holidayRowHtml).join(''))
          + setGroup('Holidays & Suspensions', once.length, once.map(holidayRowHtml).join('')); })()}
      </div></div>
    <div ${secAttrs('setAccounts')}>${rolesAccessHtml()}${setHead('Accounts',
      'Created manually here only — link each account to an employee',
      '<button class="btn" onclick="addUserModal()">+ Create Account</button>')}
      ${window._withoutAccount ? setGroup('Employees Without an Account', window._withoutAccount,
        window._linkableEmps.filter(e => !e.has_account).map(e => `
          <div class="set-row"><div class="set-row-main"><b>${esc(e.name)}</b>
          <span>${esc(e.employee_no)} · ${typeLabel(e.type)}${e.department ? ' · ' + esc(e.department) : ''}</span></div>
          ${setMenu(`<button onclick="addUserModal(${e.id})">Create Account</button>
            ${window._unlinkedAccounts.length ? `<button onclick="linkExistingModal(${e.id})">Link Existing Account</button>` : ''}`)}
          </div>`).join(''), false) : ''}
      ${setSearchHtml('accounts', 'Search accounts (username, employee, role, department)')}
      <div data-set-feed="accounts">
      ${[['superuser','Superuser'],['admin','Admin'],['secretary','BOT Secretary'],['custom','Custom Roles'],['guard','Guard'],['user','User']]
        .map(([role, label]) => { const list = users.filter(u => u.role === role);
          return list.length ? setGroup(label, list.length, list.map(accountRowHtml).join('')) : ''; }).join('')}
      </div></div>
    <div ${secAttrs('setDepts')}>${setHead('Departments',
      can('settings.departments') ? 'Used in employee records and filters' : 'Used in employee records and filters · view only',
      can('settings.departments') ? `<button class="btn" onclick="addNameModal('department')">+ Add Department</button>` : '')}
      ${setSearchHtml('depts', 'Search departments')}
      <div class="feed set-feed" data-set-feed="depts">${depts.length ? depts.map(d => `
        <div class="set-row"><div class="set-row-main"><b>${esc(d.name)}</b><span>${countLabel(d)}</span></div>
        ${can('settings.departments') ? setMenu(`<button onclick="renameDept(${d.id})">Rename</button>
          <button ${d.employee_count ? 'disabled title="Still has employees — move them first"' : `onclick="deleteDept(${d.id})"`}>Delete</button>`) : ''}
        </div>`).join('')
        : '<div class="empty">No departments yet.</div>'}</div></div>
    <div ${secAttrs('setPositions')}>${setHead('Positions',
      'Dropdown list in Add / Edit Employee — rename updates employee records',
      `<button class="btn" onclick="addNameModal('position')">+ Add Position</button>`)}
      ${setSearchHtml('positions', 'Search positions')}
      <div class="feed set-feed" data-set-feed="positions">${positions.length ? positions.map(x => `
        <div class="set-row"><div class="set-row-main"><b>${esc(x.name)}</b><span>${countLabel(x)}</span></div>
        ${setMenu(`<button onclick="renamePosition(${x.id})">Rename</button>
          <button onclick="deletePosition(${x.id})">Delete</button>`)}
        </div>`).join('')
        : '<div class="empty">No positions yet.</div>'}</div></div>
    <div ${secAttrs('setLeave')}>${leaveSectionHtml(leave, !can('leave.manage'))}</div>
  </div>`;
  const tabs = [...document.querySelectorAll('.set-tab')];
  tabs.forEach((t, i) => {
    t.onclick = () => showSettingsSection(t.dataset.section);
    t.onkeydown = e => {
      let j = null;
      if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') j = 0;
      else if (e.key === 'End') j = tabs.length - 1;
      if (j !== null) { e.preventDefault(); showSettingsSection(tabs[j].dataset.section, true); }
    };
  });
  wireSettingsSearch();
}
// Activity Log (fix #36): own sidebar page (Superuser only, above
// Scan Terminal), no longer a Settings tab.
async function renderActivity() {
  const audit = await api(auditUrl(0));
  if (currentPage !== 'activity') return;
  auditOffset = audit.rows.length; auditTotal = audit.total;
  window._auditRows = audit.rows;
  $('#main').innerHTML = `
  <div class="topbar"><div><div class="date">Everything that changed, newest first</div><h2>Activity Log</h2></div></div>
  <div class="card set-section">${setHead('Activity Log', 'Everything that changed, newest first', '')}
    <div class="toolbar audit-toolbar">
      <select id="auditCat" class="filter-select" aria-label="Activity category" title="Filter by category">
        ${AUDIT_CATS.map(([key, label]) => `<option value="${key}" ${auditCategory === key ? 'selected' : ''}>${key === 'all' ? 'All Categories' : label}</option>`).join('')}
      </select>
      <span class="search-wrap"><input id="auditSearch" placeholder="Search activity (name, action, details)" value="${esc(auditQuery)}"></span>
    </div>
    <div class="feed set-feed" id="auditList">${audit.rows.length ? auditListHtml(audit.rows)
      : `<div class="empty">${auditQuery || auditCategory !== 'all' ? 'No activity matches.' : 'No activity yet.'}</div>`}</div>
    <button class="ghost" id="auditMore" style="margin-top:14px;${auditOffset >= auditTotal ? 'display:none' : ''}">Load More (${auditTotal - auditOffset} older)</button></div>`;
  const paintAudit = (out, append) => {
    auditOffset = append ? auditOffset + out.rows.length : out.rows.length;
    auditTotal = out.total;
    const list = $('#auditList');
    if (!list) return;
    if (append) {
      window._auditRows = [...(window._auditRows || []), ...out.rows];
      list.innerHTML = auditListHtml(window._auditRows);
    } else {
      window._auditRows = out.rows;
      list.innerHTML = out.rows.length ? auditListHtml(out.rows)
        : '<div class="empty">No activity matches.</div>';
    }
    const more = $('#auditMore');
    more.style.display = auditOffset >= auditTotal ? 'none' : '';
    more.textContent = `Load More (${auditTotal - auditOffset} older) · ${auditTotal} total`;
  };
  const reloadAudit = async () => {
    const out = await api(auditUrl(0));
    if (currentPage !== 'activity' || !$('#auditList')) return;
    paintAudit(out, false);
  };
  $('#auditCat').onchange = async e => {
    auditCategory = e.target.value;
    try { await reloadAudit(); } catch (err) { toast(err.message); }
  };
  let auditDeb;
  $('#auditSearch').oninput = e => {
    clearTimeout(auditDeb);
    auditDeb = setTimeout(async () => {
      auditQuery = e.target.value.trim();
      try { await reloadAudit(); } catch (err) { toast(err.message); }
    }, 300);
  };
  $('#auditMore').onclick = ev => withBusy(ev.currentTarget, async () => {
    try { paintAudit(await api(auditUrl(auditOffset)), true); }
    catch (e) { toast(e.message); }
  }, 'Loading…');
}

function leaveBalanceModal(id) {
  const e = leaveById[id]; if (!e) return;
  // Fix #36: one leave type at a time — dropdown + days input, so
  // many leave types never make a long form. Current balance shown.
  showModal(`<h3>Set Leave Credits</h3><p class="sub">${esc(e.name)} · ${esc(e.employee_no)}</p>
    <div class="err" id="leaveErr"></div>
    <div class="field"><label>Leave Type</label><select id="lvType">
      ${leaveTypes.map(t => `<option value="${t.id}">${esc(t.name)} (${esc(t.code)})</option>`).join('')}</select></div>
    <p class="small" id="lvCurrent"></p>
    <div class="field"><label>Days</label>
      <input type="number" id="lvDays" min="0" step="0.5"></div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="lvSave">Save Credits</button></div>`);
  const sync = () => {
    const t = leaveTypes.find(x => String(x.id) === String($('#lvType').value));
    const bal = (e.balances || {})[$('#lvType').value] || 0;
    $('#lvCurrent').textContent = t ? `Current ${t.code} balance: ${bal} day(s)` : '';
    $('#lvDays').value = bal;
  };
  $('#lvType').onchange = sync; sync();
  $('#lvSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      const balances = {}; balances[$('#lvType').value] = Number($('#lvDays').value);
      await api(`/api/leave/balance/${id}`, { method: 'PUT', body: { balances } });
      hideModal(); toast('Leave credits saved.'); refreshSettings();
    } catch (err) { const b = $('#leaveErr'); b.textContent = err.message; b.style.display = 'block'; }
  }, 'Saving…');
}
// Dashboard Record Leave shortcut (fix #47): load leave data first so
// the modal works without visiting Settings → Leave.
async function openRecordLeaveShortcut(btn) {
  try {
    const leave = await withBusy(btn, () => api('/api/leave'), 'Loading…');
    leaveTypes = leave.types || [];
    leaveById = Object.fromEntries((leave.employees || []).map(x => [x.id, x]));
    window._leaveRecords = leave.records || [];
    leaveRecordModal();
  } catch (e) { toast(e.message); }
}
function leaveRecordModal(id) {
  const emps = Object.values(leaveById).filter(e => e.active);
  let from = todayStr(), to = todayStr();
  const balLabel = e => leaveTypes.map(t => `${esc(t.code)} ${(e.balances || {})[t.id] || 0}`).join(' · ');
  showModal(`<h3>Record Leave</h3><p class="sub">Working days Mon–Sat count; Sundays/holidays do not.</p>
    <div class="err" id="leaveErr"></div>
    <div class="field"><label>Employee</label><select id="lrEmp">
      ${emps.map(e => `<option value="${e.id}" ${String(id) === String(e.id) ? 'selected' : ''}>${esc(e.name)} (${esc(e.employee_no)}) · ${balLabel(e)}</option>`).join('')}</select></div>
    <div class="field"><label>Classification</label><select id="lrClass">
      <option value="official">Official Leave — deducts credits</option>
      <option value="lwp">LWP (Leave Without Pay) — no deduction</option></select></div>
    <div class="field"><label>Leave Type</label><select id="lrType">
      ${leaveTypes.map(t => `<option value="${t.id}">${esc(t.name)} (${esc(t.code)})</option>`).join('')}</select></div>
    <div class="field"><label>Date Range</label>
      <button type="button" class="cal-btn" id="lrRange" style="width:100%;justify-content:flex-start"><span id="lrRangeLabel"></span></button></div>
    <label class="check-row"><input type="checkbox" id="lrHalf"> Half day (0.5, single day)</label>
    <div class="field"><label>Reason (optional)</label><input id="lrReason" maxlength="200" placeholder="e.g. Family trip / flu"></div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="lrSave">Record Leave</button></div>`);
  const paint = () => { $('#lrRangeLabel').textContent = calRangeLabel(from, to); };
  paint();
  $('#lrRange').onclick = ev => openCalendarPicker(ev.currentTarget, {
    mode: 'range', from, to, maxDays: 62, presets: false,
    onApply: (f, t) => { from = f; to = t; paint(); } });
  const done = out => {
    hideModal();
    toast(out.paid === false ? `LWP recorded (${out.days} day(s), no deduction).`
      : `Official Leave recorded (${out.days} day(s) deducted).`);
    // Fix #36: a generated DTR must never keep showing pre-leave data.
    if (typeof dtrClearGenerated === 'function') dtrClearGenerated();
    refreshSettings();
  };
  $('#lrSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    const fail = msg => { const b = $('#leaveErr'); b.textContent = msg; b.style.display = 'block'; };
    const body = { employee_id: Number($('#lrEmp').value), type_id: Number($('#lrType').value),
      classification: $('#lrClass').value, paid: $('#lrClass').value !== 'lwp',
      start_date: from, end_date: to, half_day: $('#lrHalf').checked,
      reason: $('#lrReason').value };
    try {
      done(await api('/api/leave/records', { method: 'POST', body }));
    } catch (err) {
      if (/Insufficient/.test(err.message)) {
        const ok = await confirmDialog({ title: 'Insufficient balance',
          message: err.message + ' Record anyway (balance goes negative)?',
          confirmText: 'Override & Record', danger: true });
        if (!ok) return fail(err.message);
        try { done(await api('/api/leave/records', { method: 'POST', body: { ...body, override: true } })); }
        catch (e2) { fail(e2.message); }
      } else fail(err.message);
    }
  }, 'Recording…');
}
async function deleteLeaveRecord(id) {
  const rec = (window._leaveRecords || []).find(r => String(r.id) === String(id));
  const ok = await confirmDialog({ title: 'Delete leave record?',
    message: rec && rec.paid === false
      ? 'This LWP record will be removed. No balance was deducted, so none is restored.'
      : 'The deducted days will be restored to the employee balance.',
    confirmText: 'Delete Leave', danger: true });
  if (!ok) return;
  try { await api(`/api/leave/records/${id}`, { method: 'DELETE' });
    toast('Leave deleted.');
    if (typeof dtrClearGenerated === 'function') dtrClearGenerated();
    refreshSettings(); }
  catch (e) { toast(e.message); }
}

function scheduleModal(id) {
  const x = id ? schedById[id] : null;
  const v = x || { name: '', mode: 'fixed', amIn: '08:00', amOut: '12:00', pmIn: '13:00', pmOut: '17:00', shiftStart: '06:00', shiftEnd: '14:00', grace_minutes: 15 };
  const timeField = (fid, label, val) =>
    `<div class="field"><label>${label}</label><input type="time" id="${fid}" value="${val || ''}"></div>`;
  showModal(`
    <h3>${x ? 'Edit' : 'Add'} Schedule</h3>
    <p class="sub">Assign it to employees in Employees → Edit.</p>
    <div class="err" id="schedErr"></div>
    <div class="field"><label>Schedule Name</label>
      <input id="scName" maxlength="60" placeholder="e.g. Admin Office" value="${esc(v.name)}"></div>
    <div class="field"><label>Schedule Type</label>
      <div class="row" role="radiogroup" aria-label="Schedule type">
        <label class="check-row" style="flex:1"><input type="radio" name="scMode" value="fixed" ${v.mode === 'fixed' ? 'checked' : ''}> Fixed AM/PM</label>
        <label class="check-row" style="flex:1"><input type="radio" name="scMode" value="flexible" ${v.mode === 'flexible' ? 'checked' : ''}> Flexible Part-time</label>
        <label class="check-row" style="flex:1"><input type="radio" name="scMode" value="guard" ${v.mode === 'guard' ? 'checked' : ''}> Guard Shift</label>
      </div>
      <p class="small" id="scModeHint" style="margin-top:6px"></p></div>
    <div id="scTimes">
      <div class="row">${timeField('scAmIn', 'AM In', v.amIn || '08:00')}${timeField('scAmOut', 'AM Out', v.amOut || '12:00')}</div>
      <div class="row">${timeField('scPmIn', 'PM In', v.pmIn || '13:00')}${timeField('scPmOut', 'PM Out', v.pmOut || '17:00')}</div>
      <label class="check-row"><input type="checkbox" id="scGraceOn" ${Number(v.grace_minutes || 0) > 0 ? 'checked' : ''}> Apply grace period</label>
      <div class="field" id="scGraceWrap"><label>Grace minutes (after AM/PM start)</label>
        <input type="number" id="scGrace" min="0" max="120" step="1" value="${Number(v.grace_minutes || 0) > 0 ? Number(v.grace_minutes) : 15}"></div>
      <p class="small" style="margin:0 0 8px">Checked: time-in within the grace minutes is on time (e.g. 8:00 + 15 = late only after 8:15). Unchecked: counted from the start (e.g. HS 7:15, 7:16 = Late 1m). Part-time and Guard are never late.</p>
    </div>
    <div id="scShift" style="display:none">
      <div class="row">${timeField('scShiftStart', 'Shift Start', v.shiftStart || '06:00')}${timeField('scShiftEnd', 'Shift End', v.shiftEnd || '14:00')}</div>
      <p class="small" id="scShiftDur" style="margin:0 0 8px"></p>
    </div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="scSave">${x ? 'Save Schedule' : 'Add Schedule'}</button></div>`);
  const syncMode = () => {
    const mode = document.querySelector('input[name="scMode"]:checked').value;
    $('#scTimes').style.display = mode === 'fixed' ? 'block' : 'none';
    $('#scGraceWrap').style.display = $('#scGraceOn').checked ? 'block' : 'none';
    $('#scShift').style.display = mode === 'guard' ? 'block' : 'none';
    if (mode === 'guard') {
      const [sh, sm] = ($('#scShiftStart').value || '06:00').split(':').map(Number);
      const [eh, em] = ($('#scShiftEnd').value || '14:00').split(':').map(Number);
      const dur = ((eh * 60 + em) - (sh * 60 + sm) + 1440) % 1440;
      $('#scShiftDur').textContent = dur === 0
        ? 'Shift End must be different from Shift Start.'
        : `Duration: ${Math.round(dur / 60 * 100) / 100} hours${eh * 60 + em < sh * 60 + sm ? ' · overnight (ends next day)' : ''}${dur > 960 ? ' · over the 16-hour maximum' : ''}`;
    }
    $('#scModeHint').textContent = mode === 'flexible'
      ? 'Flexible = Part-time automatically (declare weekly class blocks in the employee form), or Guard with no shift declared. Scan In/Out many times a day, no AM/PM slots.'
      : mode === 'guard'
      ? 'For Guard employees only — e.g. Morning Guard 6:00 AM–2:00 PM, Night Guard 10:00 PM–6:00 AM (overnight). The guard QR scan is checked against this shift: no log after shift end = Absent, hours capped at shift duration.'
      : 'For Regular employees — AM In · AM Out · PM In · PM Out, absent/incomplete cut-offs and Late (beyond start + grace) from these times.';
    return mode;
  };
  document.querySelectorAll('input[name="scMode"]').forEach(r => r.onchange = syncMode);
  $('#scGraceOn').onchange = syncMode;
  $('#scShiftStart').onchange = syncMode;
  $('#scShiftEnd').onchange = syncMode;
  syncMode();
  $('#scSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    const mode = syncMode();
    const body = { name: $('#scName').value, mode, amIn: $('#scAmIn').value,
      amOut: $('#scAmOut').value, pmIn: $('#scPmIn').value, pmOut: $('#scPmOut').value,
      shiftStart: $('#scShiftStart').value, shiftEnd: $('#scShiftEnd').value,
      grace_enabled: mode === 'fixed' && $('#scGraceOn').checked,
      grace_minutes: Number($('#scGrace').value || 15) };
    const timesChanged = x && (mode !== x.mode || (mode === 'fixed' &&
      (body.amIn !== x.amIn || body.amOut !== x.amOut ||
       body.pmIn !== x.pmIn || body.pmOut !== x.pmOut ||
       (body.grace_enabled ? body.grace_minutes : 0) !== Number(x.grace_minutes || 0))) || (mode === 'guard' &&
      (body.shiftStart !== x.shiftStart || body.shiftEnd !== x.shiftEnd)));
    if (timesChanged) {
      const converting = x && mode === 'flexible' && x.mode === 'fixed' && x.employee_count;
      const ok = await confirmDialog({ title: 'Change schedule?',
        message: 'Changing the schedule type/times recomputes past DTRs — absent/incomplete cut-offs for previous days will be recalculated.' +
          (converting ? ` Flexible = part-time automatically: the ${x.employee_count} employee(s) on this schedule will become Part-time (declare their weekly class blocks after).` : ''),
        confirmText: 'Save Schedule' });
      if (!ok) return;
    }
    try {
      await api(x ? `/api/schedules/${id}` : '/api/schedules',
        { method: x ? 'PUT' : 'POST', body });
      hideModal(); toast(x ? 'Schedule saved.' : 'Schedule added.'); refreshSettings();
    } catch (err) { const b = $('#schedErr'); b.textContent = err.message; b.style.display = 'block'; }
  }, 'Saving…');
}
async function deleteSchedule(id) {
  const x = schedById[id];
  const ok = await confirmDialog({ title: 'Delete schedule?',
    message: x ? `Delete the "${x.name}" schedule (${x.mode === 'flexible' ? 'flexible, multiple In/Out' : schedTimesLabel(x)})? This only works if no employee is assigned to it and it is not the default.`
      : 'Delete this schedule?',
    confirmText: 'Delete Schedule', danger: true });
  if (!ok) return;
  try { await api(`/api/schedules/${id}`, { method: 'DELETE' }); toast('Schedule deleted.'); refreshSettings(); }
  catch (e) { toast(e.message); }
}
async function setDefaultSchedule(id) {
  const x = schedById[id];
  try {
    await api(`/api/schedules/${id}/default`, { method: 'POST', body: {} });
    toast(x ? `"${x.name}" is now the default schedule for new employees.` : 'Default schedule changed.');
    refreshSettings();
  } catch (e) { toast(e.message); }
}
function editHolidayModal(id) {
  const x = holidayById[id];
  if (!x) return;
  showModal(`
    <h3>Edit Holiday / Suspension</h3><p class="sub">These days never count as absent. Dates cannot overlap another entry.</p>
    <div class="err" id="holErr"></div>
    <div class="field"><label>Name</label><input id="ehName" maxlength="80" value="${esc(x.name)}"></div>
    <div class="row"><div class="field"><label>Start Date</label><input type="date" id="ehStart" value="${x.start_date}"></div>
    <div class="field"><label>End Date</label><input type="date" id="ehEnd" value="${x.end_date}" ${x.annual ? 'disabled' : ''}></div></div>
    <label class="check-row"><input type="checkbox" id="ehAnnual" ${x.annual ? 'checked' : ''}> Repeats every year (annual holiday, single day)</label>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="ehSave">Save</button></div>`);
  $('#ehAnnual').onchange = ev => {
    $('#ehEnd').disabled = ev.target.checked;
    if (ev.target.checked) $('#ehEnd').value = $('#ehStart').value;
  };
  $('#ehSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      const annual = $('#ehAnnual').checked;
      await api(`/api/holidays/${id}`, { method: 'PUT', body: {
        name: $('#ehName').value, start_date: $('#ehStart').value,
        end_date: annual ? $('#ehStart').value : $('#ehEnd').value, annual } });
      hideModal(); toast('Saved.'); refreshSettings();
    } catch (err) { const b = $('#holErr'); b.textContent = err.message; b.style.display = 'block'; }
  }, 'Saving…');
}
async function deleteHoliday(id) {
  const x = holidayById[id];
  const ok = await confirmDialog({ title: 'Delete this entry?',
    message: x && x.annual
      ? `${x.name} is an annual holiday — deleting it removes it for ALL years. Those days may count as absent again.`
      : x ? `${x.name} (${x.start_date} – ${x.end_date}) will be removed. Those days may count as absent again.`
      : 'This entry will be removed.',
    confirmText: 'Delete', danger: true });
  if (!ok) return;
  try { await api(`/api/holidays/${id}`, { method: 'DELETE' }); toast('Deleted.'); refreshSettings(); }
  catch (e) { toast(e.message); }
}
async function deleteDept(id) {
  const d = deptById[id];
  const ok = await confirmDialog({ title: 'Delete department?',
    message: `Delete the ${d ? d.name : ''} department? This only works if it has no employees.`,
    confirmText: 'Delete Department', danger: true });
  if (!ok) return;
  try { await api(`/api/departments/${id}`, { method: 'DELETE' }); toast('Department deleted.'); refreshSettings(); }
  catch (e) { toast(e.message); }
}
async function renameDept(id) {
  const d = deptById[id];
  const name = await inputDialog({ title: 'Rename Department', label: 'Department Name',
    value: d ? d.name : '', confirmText: 'Rename' });
  if (!name || (d && name === d.name)) return;
  try { await api(`/api/departments/${id}`, { method: 'PUT', body: { name } }); toast('Department renamed.'); refreshSettings(); }
  catch (e) { toast(e.message); }
}
async function renamePosition(id) {
  const x = posById[id];
  const name = await inputDialog({ title: 'Rename Position', label: 'Position Name',
    value: x ? x.name : '', confirmText: 'Rename' });
  if (!name || (x && name === x.name)) return;
  try { await api(`/api/positions/${id}`, { method: 'PUT', body: { name } });
    toast('Position renamed — employee records updated.'); refreshSettings(); }
  catch (e) { toast(e.message); }
}
async function deletePosition(id) {
  const x = posById[id];
  const used = x ? Number(x.employee_count || 0) : 0;
  const ok = await confirmDialog({ title: 'Delete position?',
    message: used
      ? `Delete "${x.name}" from the dropdown list? ${used} employee(s) currently use it — their position will be cleared to blank.`
      : `Delete "${x ? x.name : ''}" from the dropdown list? No employee uses it.`,
    confirmText: 'Delete Position', danger: true });
  if (!ok) return;
  try {
    const out = await api(`/api/positions/${id}`, { method: 'DELETE' });
    toast(out.cleared_employees
      ? `Position deleted — cleared for ${out.cleared_employees} employee(s).`
      : 'Position deleted.');
    refreshSettings();
  } catch (e) { toast(e.message); }
}
async function toggleUser(id, active) {
  const u = userById[id];
  const ok = await confirmDialog({
    title: active ? 'Activate account?' : 'Deactivate account?',
    message: active ? `${u ? u.username : 'This account'} will be able to log in again.`
      : `${u ? u.username : 'This account'} will be logged out everywhere and cannot log in.`,
    confirmText: active ? 'Activate' : 'Deactivate', danger: !active });
  if (!ok) return;
  try { await api(`/api/users/${id}/active`, { method: 'POST', body: { active } }); refreshSettings(); }
  catch (e) { toast(e.message); }
}
function pwField(id, label) {
  return `<div class="field"><label>${label}</label><div class="row" style="flex-wrap:nowrap">
    <input type="password" id="${id}" autocomplete="new-password">
    <button type="button" class="ghost mini" style="flex:0 0 auto" onclick="togglePwShow('${id}',this)">Show</button></div></div>`;
}
function togglePwShow(id, btn) {
  const input = document.getElementById(id);
  input.type = input.type === 'password' ? 'text' : 'password';
  btn.textContent = input.type === 'password' ? 'Show' : 'Hide';
}
function resetPwModal(id) {
  const u = userById[id];
  const username = u ? u.username : '';
  const enabling = u && !u.login_enabled;
  showModal(`<h3>${enabling ? 'Set Password' : 'Reset Password'}</h3><p class="sub">Account: ${esc(username)}${enabling
    ? ' — no password set yet; setting one lets them log in (role permitting).'
    : ' — they will be logged out everywhere.'}</p>
    <div class="err" id="pwErr"></div>
    ${pwField('newPw', 'New Password')}${pwField('newPw2', 'Confirm New Password')}
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="pwSave">${enabling ? 'Set Password' : 'Reset Password'}</button></div>`);
  $('#pwSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    const errBox = $('#pwErr');
    if ($('#newPw').value !== $('#newPw2').value) {
      errBox.textContent = 'Passwords do not match.'; errBox.style.display = 'block'; return;
    }
    try {
      await api(`/api/users/${id}/reset-password`, { method: 'POST', body: { password: $('#newPw').value } });
      hideModal(); toast(enabling ? 'Password set.' : 'Password reset.'); refreshSettings();
    } catch (e) { errBox.textContent = e.message; errBox.style.display = 'block'; }
  }, 'Saving…');
}
function changePwModal() {
  showModal(`<h3>Change My Password</h3><p class="sub">Other sessions will be logged out; this one stays.</p>
    <div class="err" id="cpErr"></div>
    ${pwField('cpCurrent', 'Current Password')}${pwField('cpNew', 'New Password')}${pwField('cpNew2', 'Confirm New Password')}
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="cpSave">Change Password</button></div>`);
  $('#cpSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    const errBox = $('#cpErr');
    if ($('#cpNew').value !== $('#cpNew2').value) {
      errBox.textContent = 'Passwords do not match.'; errBox.style.display = 'block'; return;
    }
    try {
      const out = await api('/api/users/me/password', { method: 'POST', keepSession: true, body: {
        current_password: $('#cpCurrent').value, password: $('#cpNew').value, confirm_password: $('#cpNew2').value } });
      token = out.token; localStorage.setItem('dtr_token', token);
      hideModal(); toast('Password changed.');
    } catch (e) { errBox.textContent = e.message; errBox.style.display = 'block'; }
  }, 'Saving…');
}
async function changeUserRole(id, sel) {
  const u = userById[id];
  const role = sel.value;
  const ok = await confirmDialog({ title: 'Change account role?',
    message: `${u ? u.username : 'This account'} will become ${roleValueLabel(role)} and be logged out everywhere.` +
      (role === 'superuser' ? ' WARNING: Superuser has FULL ACCESS to everything, including accounts and settings.' : '') +
      (u && u.role === 'superuser' && role !== 'superuser' ? ' They will lose full access.' : ''),
    confirmText: 'Change Role', danger: role === 'superuser' });
  if (!ok) { refreshSettings(); return; }
  try {
    await api(`/api/users/${id}/role`, { method: 'PUT', body: { role } });
    toast(`Role changed to ${roleValueLabel(role)}.`);
    refreshSettings();
  } catch (e) { toast(e.message); refreshSettings(); }
}
// Create Account + link to an existing employee (fix #22): for
// bulk-uploaded employees or a named Admin/Guard/User account.
// Employees without an account are listed first.
function addUserModal(prefillEmployeeId) {
  const emps = window._linkableEmps || [];
  showModal(`<h3>Create Account</h3><p class="sub">Link the account to an existing employee (required for Guard/User, optional for other roles). Access follows the role checkboxes in Roles & Access.</p>
    <div class="err" id="userErr"></div>
    <div class="field"><label>Username</label><input id="uName" maxlength="32" placeholder="letters, numbers, . _ -"></div>
    ${pwField('uPass', 'Password')}${pwField('uPass2', 'Confirm Password')}
    <div class="field"><label>Role</label><select id="uRole">${roleOptionsHtml('user')}</select></div>
    <div class="field"><label>Link to Employee</label>
      <input id="uEmpSearch" placeholder="Search name or employee number" autocomplete="off">
      <select id="uEmp" size="6" style="margin-top:8px"></select>
      <p class="small" id="uEmpHint" style="margin-top:6px"></p></div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="uSave">Create Account</button></div>`);
  const renderEmps = () => {
    const role = $('#uRole').value;
    const term = $('#uEmpSearch').value.trim().toLowerCase();
    const list = emps.filter(e =>
      (role !== 'guard' || e.type === 'guard') &&
      (role !== 'user' || e.type !== 'guard') &&
      (!term || e.name.toLowerCase().includes(term) ||
        e.employee_no.toLowerCase().includes(term)));
    $('#uEmp').innerHTML =
      (!['guard','user'].includes(role) ? '<option value="">— No linked employee —</option>' : '') +
      list.map(e => `<option value="${e.id}" ${e.has_account ? 'disabled' : ''}
        ${String(prefillEmployeeId) === String(e.id) ? 'selected' : ''}>${esc(e.name)} (${esc(e.employee_no)}) · ${typeLabel(e.type)}${e.department ? ' · ' + esc(e.department) : ''}${e.active ? '' : ' · Inactive'}${e.has_account ? ' · has account ' + esc(e.account_username) : ' · no account'}</option>`).join('') ||
      '<option value="">No employees match</option>';
    if (prefillEmployeeId && list.some(e => String(e.id) === String(prefillEmployeeId) && !e.has_account)) {
      $('#uEmp').value = prefillEmployeeId;
    }
    $('#uEmpHint').textContent = !['guard','user'].includes(role)
      ? roleValueLabel(role) + ' link is optional.' + (role === 'superuser' ? ' WARNING: Superuser has FULL ACCESS.' : '') + ' Employees without an account are listed first.'
      : 'Employees without an account are listed first; those with an account cannot be linked again.';
  };
  $('#uRole').onchange = renderEmps;
  $('#uEmpSearch').oninput = renderEmps;
  renderEmps();
  $('#uSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    const errBox = $('#userErr');
    const fail = msg => { errBox.textContent = msg; errBox.style.display = 'block'; };
    if ($('#uPass').value !== $('#uPass2').value) return fail('Passwords do not match.');
    const empVal = $('#uEmp').value;
    if (['guard','user'].includes($('#uRole').value) && !empVal) {
      return fail('Link this account to an existing employee first.');
    }
    if ($('#uRole').value === 'superuser') {
      const ok = await confirmDialog({ title: 'Create Superuser account?',
        message: 'WARNING: ' + $('#uName').value + ' will have FULL ACCESS to everything, including accounts, settings, and records. Continue?',
        confirmText: 'Create Superuser', danger: true });
      if (!ok) return;
    }
    try {
      await api('/api/users', { method: 'POST', body: {
        username: $('#uName').value, password: $('#uPass').value,
        role: $('#uRole').value, employee_id: empVal ? Number(empVal) : null } });
      hideModal(); toast(empVal ? 'Account created and linked.' : 'Account created.'); refreshSettings();
    } catch (err) { fail(err.message); }
  }, 'Creating…');
}

// Link an EXISTING account to an employee (fix #25): account-first
// from the account row (Link Employee / Change Link), employee-first
// from the without-account list (Link Existing Account). One-to-one;
// employees who already have an account are disabled with its username.
function linkAccountModal(accountId) {
  const u = userById[accountId];
  if (!u) return;
  const emps = window._linkableEmps || [];
  showModal(`<h3>${u.employee_id ? 'Change Link' : 'Link Employee'}</h3>
    <p class="sub">Account: <b>${esc(u.username)}</b> · ${esc(u.role_label || roleLabel(u.role))}${u.employee_name ? ' · currently linked to ' + esc(u.employee_name) : ' · not linked to any employee'}.
    ${['guard', 'user'].includes(u.role)
      ? 'Role follows the employee type (Guard type → Guard, otherwise User).'
      : 'Role stays ' + (u.role_label || roleLabel(u.role)) + '.'}</p>
    <div class="err" id="linkErr"></div>
    <div class="field"><label>Employee</label>
      <input id="linkEmpSearch" placeholder="Search name or employee number" autocomplete="off">
      <select id="linkEmp" size="6" style="margin-top:8px"></select>
      <p class="small" style="margin-top:6px">Employees without an account are listed first; those with an account cannot be linked again.</p></div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="linkSave">Link Account</button></div>`);
  const renderEmps = () => {
    const term = $('#linkEmpSearch').value.trim().toLowerCase();
    const list = emps.filter(e => !term || e.name.toLowerCase().includes(term) ||
      e.employee_no.toLowerCase().includes(term));
    $('#linkEmp').innerHTML = list.map(e =>
      `<option value="${e.id}" ${e.has_account && String(e.id) !== String(u.employee_id) ? 'disabled' : ''}
        ${String(e.id) === String(u.employee_id) ? 'selected' : ''}>${esc(e.name)} (${esc(e.employee_no)}) · ${typeLabel(e.type)}${e.department ? ' · ' + esc(e.department) : ''}${e.active ? '' : ' · Inactive'}${e.has_account ? ' · has account ' + esc(e.account_username) : ' · no account'}</option>`).join('') ||
      '<option value="">No employees match</option>';
  };
  $('#linkEmpSearch').oninput = renderEmps;
  renderEmps();
  $('#linkSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    const errBox = $('#linkErr');
    const empVal = $('#linkEmp').value;
    if (!empVal) { errBox.textContent = 'Pick an employee to link.'; errBox.style.display = 'block'; return; }
    try {
      const out = await api(`/api/users/${accountId}/link`,
        { method: 'PUT', body: { employee_id: Number(empVal) } });
      hideModal();
      toast(`${u.username} linked${out.role !== u.role ? ' — role is now ' + roleLabel(out.role) : ''}.`);
      refreshSettings();
    } catch (err) { errBox.textContent = err.message; errBox.style.display = 'block'; }
  }, 'Linking…');
}
function linkExistingModal(employeeId) {
  const emp = (window._linkableEmps || []).find(e => String(e.id) === String(employeeId));
  const accounts = window._unlinkedAccounts || [];
  if (!emp) return;
  if (!accounts.length) {
    toast('No unlinked accounts — use Create Account instead.');
    return;
  }
  showModal(`<h3>Link Existing Account</h3>
    <p class="sub">Employee: <b>${esc(emp.name)}</b> (${esc(emp.employee_no)}) · ${typeLabel(emp.type)}${emp.department ? ' · ' + esc(emp.department) : ''}.
    Pick an account that is not linked to any employee yet. Guard/User role follows the employee type; Admin/Superuser role is unchanged.</p>
    <div class="err" id="linkErr"></div>
    <div class="field"><label>Unlinked Account</label>
      <select id="linkAcct" size="6">${accounts.map(a =>
        `<option value="${a.id}">${esc(a.username)} · ${esc(a.role_label || roleLabel(a.role))}${a.active ? '' : ' · Deactivated'}</option>`).join('')}</select></div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="linkSave">Link Account</button></div>`);
  $('#linkSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    const errBox = $('#linkErr');
    const acctId = $('#linkAcct').value;
    if (!acctId) { errBox.textContent = 'Pick an account to link.'; errBox.style.display = 'block'; return; }
    try {
      const out = await api(`/api/users/${acctId}/link`,
        { method: 'PUT', body: { employee_id: Number(employeeId) } });
      hideModal();
      toast(`${out.username} linked to ${emp.name}.`);
      refreshSettings();
    } catch (err) { errBox.textContent = err.message; errBox.style.display = 'block'; }
  }, 'Linking…');
}
async function unlinkAccount(id) {
  const u = userById[id];
  const self = me && u && u.id === me.id;
  const ok = await confirmDialog({ title: 'Unlink account?',
    message: `${u ? u.username : 'This account'} will no longer be linked to ${u && u.employee_name ? u.employee_name : 'an employee'}.` +
      (self ? ' This is YOUR account — you stay logged in as Superuser, but your employee record will show No account.' : ' They will be logged out everywhere.'),
    confirmText: 'Unlink', danger: true });
  if (!ok) return;
  try {
    await api(`/api/users/${id}/link`, { method: 'PUT', body: { employee_id: null } });
    toast('Account unlinked.');
    refreshSettings();
  } catch (e) { toast(e.message); }
}

// ---------- scan terminal ----------
// Success/error beep via WebAudio (fix #12): the AudioContext is created
// ONLY inside a real user gesture (pointerdown/keydown) — never on page
// load or terminal open — so Chrome logs no autoplay warning. Until the
// first click/keypress (USB scan keystrokes count; guard check-in click
// counts) beep() is a silent no-op.
let audioCtx = null;
let audioUnlocked = false;
function unlockAudio() {
  audioUnlocked = true;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch (e) { /* sound is optional */ }
}
document.addEventListener('pointerdown', unlockAudio);
document.addEventListener('keydown', unlockAudio);
function beep(ok) {
  try {
    if (!audioUnlocked || !audioCtx) return;
    if (audioCtx.state === 'suspended') { audioCtx.resume(); return; }
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = ok ? 880 : 220;
    gain.gain.setValueAtTime(0.18, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + (ok ? 0.18 : 0.35));
    osc.connect(gain); gain.connect(audioCtx.destination);
    osc.start(t); osc.stop(t + (ok ? 0.2 : 0.37));
  } catch (e) { /* sound is optional */ }
}
$('#openTerminalBtn').onclick = () => openTerminal(false);
// Fix #47: guard entry from login — no account log in, direct #scan.
let termPublic = false; // opened without an account (login / #scan)
let termLocked = true; // until a guard is on duty (server-enforced)
const loginScanBtnEl = $('#loginScanBtn');
if (loginScanBtnEl) loginScanBtnEl.onclick = () => openTerminal(false, true);
const copyScanLinkBtnEl = $('#copyScanLinkBtn');
if (copyScanLinkBtnEl) copyScanLinkBtnEl.onclick = async () => {
  const url = location.origin + location.pathname + '#scan';
  try { await navigator.clipboard.writeText(url); toast('Scan link copied: ' + url); }
  catch (e) { toast(url); }
};
// Admin must re-enter their password to leave the terminal (it may be
// unattended at the gate). Guard exit still logs the guard out.
function verifyAdminPassword() {
  return new Promise(resolve => {
    showDialog(`<h3>Exit Scan Terminal</h3><p class="sub">Enter your Superuser password to return to the dashboard.</p>
      <div class="err" id="exitErr"></div>
      <div class="field"><label>Superuser Password</label><input type="password" id="exitPass" autocomplete="current-password"></div>
      <div class="row"><button class="ghost" id="exitCancel">Stay in Terminal</button>
      <button class="btn" id="exitOk">Exit Terminal</button></div>`);
    const input = $('#exitPass'), btn = $('#exitOk');
    const done = v => { closeDialog(); resolve(v); };
    const submit = async () => {
      if (btn.disabled) return;
      btn.disabled = true; btn.textContent = 'Verifying…';
      try {
        await api('/api/auth/verify-password', { method: 'POST', body: { password: input.value }, keepSession: true });
        done(true);
      } catch (e) {
        const b = $('#exitErr'); b.textContent = e.message; b.style.display = 'block';
        btn.disabled = false; btn.textContent = 'Exit Terminal';
        input.value = ''; input.focus();
      }
    };
    $('#exitCancel').onclick = () => done(false);
    btn.onclick = submit;
    input.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
    input.focus();
  });
}
$('#exitTerminalBtn').onclick = async () => {
  if (isPreview()) { closeTerminal(); switchViewAs(''); return; }
  if (termPublic || !me) { closeTerminal(); return; } // back to login
  if (scanOnly()) { closeTerminal(); $('#logoutBtn').click(); return; }
  if (!isSuper() || await verifyAdminPassword()) { closeTerminal(); go(landingPage()); }
};
$('#endDutyBtn').onclick = async () => {
  const ok = await confirmDialog({ title: 'End guard duty?',
    message: 'This records the on-duty guard Time Out and closes the duty session. Employees cannot scan until a guard checks in again.',
    confirmText: 'End Duty', danger: true });
  if (!ok) return;
  try {
    const out = await withBusy($('#endDutyBtn'), () => api('/api/scan/end-duty', { method: 'POST' }), 'Ending…');
    beep(true);
    setTerminalToken(null); // duty over — terminal locks again
    showConfirm(out, true); refreshTerminal();
    // Public/guard terminal returns to login (locked) after the
    // Time Out confirmation; Superuser stays on the locked terminal.
    if (termPublic || !me) {
      setTimeout(() => { hideConfirm(); closeTerminal(); }, 1800);
    } else if (scanOnly()) {
      setTimeout(() => { hideConfirm(); closeTerminal(); $('#logoutBtn').click(); }, 1800);
    }
  } catch (e) { beep(false); toast(e.message); }
};
let termSlot = 'auto';
let camDeviceId = '';
let camGen = 0; // bumped on start/stop so a late getUserMedia can't leak a stream
function setTermSlot(v) {
  termSlot = v || 'auto';
  document.querySelectorAll('#slotBtns .slotbtn').forEach(b => {
    const on = b.dataset.slot === termSlot;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}
document.querySelectorAll('#slotBtns .slotbtn').forEach(b =>
  b.onclick = () => setTermSlot(b.dataset.slot));
function openTerminal(fromGuardLogin, publicMode) {
  termPublic = Boolean(publicMode) || !me;
  stopDashboardRefresh();
  $('#login').style.display = 'none';
  $('#app').style.display = 'none';
  $('#terminal').style.display = 'flex';
  if (location.hash !== '#scan') history.replaceState(null, '', '#scan');
  tickTerminal(); refreshTerminal(); startCamera();
}
function closeTerminal() {
  $('#terminal').style.display = 'none';
  stopCamera(); hideConfirm();
  if (location.hash === '#scan') history.replaceState(null, '', location.pathname);
  if (me && allowedPages().length) {
    $('#app').style.display = 'grid';
  } else if (!me) {
    $('#login').style.display = 'flex'; // public terminal exit -> login
  }
  termPublic = false;
}
function tickTerminal() {
  if ($('#terminal').style.display !== 'flex') return;
  const d = new Date();
  $('#clock').textContent = d.toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' });
  $('#tdate').textContent = d.toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
}
setInterval(tickTerminal, 1000);
async function refreshTerminal() {
  try {
    const s = await api('/api/scan/status');
    // Locked until a guard is on duty: no slots, no logbook, no data.
    termLocked = Boolean(s.locked || !s.guardOnDuty);
    $('#guardPill').textContent = s.guardOnDuty
      ? `● Guard on duty: ${s.guardOnDuty.name}${s.guardOnDuty.shift ? ' · ' + s.guardOnDuty.shift.name + ' ' + s.guardOnDuty.shift.label : ''} (since ${s.guardOnDuty.since})`
      : '🔒 Locked — guard, scan your own QR first';
    $('#scanInstruct').textContent = termLocked
      ? 'Guard: i-scan ang sarili mong QR para ma-unlock'
      : 'Ilagay ang QR sa loob ng kahon';
    $('#slotArea').style.display = termLocked ? 'none' : '';
    $('#logbookBtn').style.display = termLocked ? 'none' : '';
    $('#endDutyBtn').style.display = s.guardOnDuty && !termLocked ? 'inline-block' : 'none';
    if (termLocked) { $('#lastScan').innerHTML = ''; termTodayLogs = []; }
    if (s.recent.length) {
      const r = s.recent[0];
      $('#lastScan').innerHTML = `<span class="ok">✓ Last scan</span> — ${esc(r.name)} · ${esc([r.type_label, r.schedule_name, r.shift_label].filter(Boolean).join(' · '))} · ${esc(r.action)} · ${r.time}`;
    }
    termTodayLogs = s.todayLogs || [];
    refreshSideGuard();
  } catch (e) { /* ignore */ }
}
let termTodayLogs = [];
$('#logbookBtn').onclick = () => {
  showDialog(`<h3>Today's logbook (read-only)</h3><p class="sub">Lahat ng log ngayong araw.</p>
    <div class="term-logbook">${termTodayLogs.length
      ? termTodayLogs.map(r => `<div class="rscan"><b>${esc(r.name)}</b><span>${esc(r.type_label)}</span><span>${esc(r.action)}</span><span>${r.time}</span></div>`).join('')
      : '<p>Wala pang log ngayong araw.</p>'}</div>
    <div class="row"><button class="btn" id="logbookClose">Close</button></div>`);
  $('#logbookClose').onclick = closeDialog;
  $('.dialog-overlay').onclick = e => { if (e.target.classList.contains('dialog-overlay')) closeDialog(); };
};
async function submitScan(payload) {
  if (!payload || scanBusy) return;
  scanBusy = true;
  try {
    const out = await api('/api/scan', { method: 'POST',
      body: { payload, slot_override: termLocked ? 'auto' : termSlot } });
    if (out.terminal_token) setTerminalToken(out.terminal_token);
    beep(true);
    showConfirm(out, true);
  } catch (e) {
    beep(false);
    showConfirm({ employee: { name: 'Scan rejected' }, action: e.message, time: '' }, false);
  } finally {
    scanBusy = false;
    setTermSlot('auto'); // override applies to one scan only
    refreshTerminal();
  }
}
function confirmActionLabel(action) {
  const map = { 'AM Time In': 'Time In / Morning', 'AM Time Out': 'Time Out / Morning',
    'PM Time In': 'Time In / Afternoon', 'PM Time Out': 'Time Out / Afternoon' };
  return map[action] || action || '';
}
function showConfirm(out, ok) {
  const photo = ok && out.employee.photo;
  $('#confirmPhoto').src = photo || '';
  $('#confirmPhoto').style.display = photo ? 'block' : 'none';
  $('#confirmIcon').style.display = photo ? 'none' : 'flex';
  $('#confirmIcon').textContent = ok ? initials(out.employee.name || '?') : '✕';
  $('#confirmIcon').style.background = ok ? '#f7efe3' : '#fdecea';
  $('#confirmIcon').style.color = ok ? 'var(--m)' : 'var(--red)';
  $('#confirmEmpId').textContent = 'Emp ID: ' + (out.employee.employee_no || '—');
  $('#confirmName').textContent = (out.employee.name || '').toUpperCase();
  $('#confirmSub').textContent = [out.employee.department,
    out.employee.type_label || (out.employee.type && typeLabel(out.employee.type)),
    out.employee.schedule_name,
    out.employee.shift_label,
    out.employee.declared_today && out.employee.declared_today.length
      ? 'Class today: ' + out.employee.declared_today.join(', ') : ''].filter(Boolean).join(' · ');
  $('#confirmAction').textContent = ok ? confirmActionLabel(out.action) : out.action;
  $('#confirmAction').style.color = ok ? '#1d7a45' : 'var(--red)';
  $('#confirmTime').textContent = out.time || '';
  $('#confirm').style.display = 'flex';
  let left = ok ? 4 : 6;
  const count = () => { $('#confirmCount').textContent = `Babalik sa scan sa ${left}…`; };
  count();
  clearInterval(showConfirm._i); clearTimeout(showConfirm._h);
  showConfirm._i = setInterval(() => { left--; if (left > 0) count(); }, 1000);
  showConfirm._h = setTimeout(hideConfirm, left * 1000);
}
function hideConfirm() {
  $('#confirm').style.display = 'none';
  clearInterval(showConfirm._i); clearTimeout(showConfirm._h);
}
$('#confirmBtn').onclick = hideConfirm;
// USB scanner (keyboard wedge): captured globally, no visible input.
// Fast burst of keys ending in Enter = scanner; slow typing ignored.
let wedgeBuf = '', wedgeAt = 0;
document.addEventListener('keydown', e => {
  if ($('#terminal').style.display !== 'flex') return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  if ($('#modal').innerHTML || $('#dialog').innerHTML) return;
  const now = Date.now();
  if (now - wedgeAt > 120) wedgeBuf = '';
  wedgeAt = now;
  if (e.key === 'Enter') {
    const code = wedgeBuf.trim(); wedgeBuf = '';
    if (code.length >= 6) { e.preventDefault(); submitScan(code); }
  } else if (e.key.length === 1) wedgeBuf += e.key;
});
$('#manualCodeBtn').onclick = () => {
  showDialog(`<h3>Type code manually</h3><p class="sub">Kung ayaw gumana ng camera at USB scanner, i-type ang QR code dito.</p>
    <div class="field"><label>QR Code</label><input id="manualCode" autocomplete="off" style="font-size:18px;padding:14px"></div>
    <div class="row"><button class="ghost" id="manualCancel">Cancel</button>
    <button class="btn" id="manualOk">Record Scan</button></div>`);
  const input = $('#manualCode');
  $('#manualCancel').onclick = closeDialog;
  const go = () => { const v = input.value.trim(); closeDialog(); if (v) submitScan(v); };
  $('#manualOk').onclick = go;
  input.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  input.focus();
};
// Camera QR: BarcodeDetector (Chrome/Edge) when available, else bundled
// jsQR canvas decode (works in Firefox/Safari too). No CDN. jsQR is
// 257KB, so it lazy-loads only when the terminal actually needs it
// (fix #40) instead of on every page load.
function camError(msg) {
  $('#scanPlaceholder').style.display = 'block';
  $('#camNote').textContent = msg;
  $('#camRetryBtn').style.display = 'inline-block';
}
async function listCameras() {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    const cams = devs.filter(d => d.kind === 'videoinput');
    const wrap = $('#camPickWrap'), sel = $('#camPick');
    if (cams.length > 1) {
      sel.innerHTML = cams.map((c, i) =>
        `<option value="${esc(c.deviceId)}">${esc(c.label || 'Camera ' + (i + 1))}</option>`).join('');
      if (camDeviceId) sel.value = camDeviceId;
      wrap.style.display = 'inline-flex';
      sel.onchange = () => { camDeviceId = sel.value; startCamera(); };
    } else wrap.style.display = 'none';
  } catch (e) { /* picker optional */ }
}
let jsQrPromise = null;
function loadJsQr() {
  if (typeof jsQR === 'function') return Promise.resolve(true);
  if (!jsQrPromise) {
    jsQrPromise = new Promise(resolve => {
      const s = document.createElement('script');
      s.src = '/js/vendor/jsQR.js';
      s.onload = () => resolve(typeof jsQR === 'function');
      s.onerror = () => { jsQrPromise = null; resolve(false); };
      document.head.appendChild(s);
    });
  }
  return jsQrPromise;
}
async function startCamera() {
  stopCamera(true);
  const gen = ++camGen;
  const note = $('#camNote');
  $('#camRetryBtn').style.display = 'none';
  $('#scanPlaceholder').style.display = 'block';
  note.textContent = 'Starting camera…';
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    camError('Hindi pwede ang camera dito. Buksan ang system sa localhost o HTTPS, o gumamit ng USB scanner.');
    return;
  }
  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: camDeviceId ? { deviceId: { exact: camDeviceId } } : { facingMode: 'environment' },
      audio: false });
  } catch (e) {
    if (gen !== camGen) return;
    const name = e && e.name;
    camError(name === 'NotAllowedError'
      ? 'Hindi pinayagan ang camera. I-click ang camera icon sa address bar, piliin ang Allow, tapos Try Again.'
      : name === 'NotFoundError' || name === 'OverconstrainedError'
        ? 'Walang nakitang camera. Ikabit ang camera o gumamit ng USB scanner, tapos Try Again.'
        : 'Ginagamit ng ibang app ang camera, o may problema. Isara ang ibang gumagamit, tapos Try Again.');
    return;
  }
  if (gen !== camGen || $('#terminal').style.display !== 'flex') {
    camStream.getTracks().forEach(t => t.stop()); camStream = null; return;
  }
  const video = $('#cam');
  video.srcObject = camStream;
  try { await video.play(); } catch (e) { /* autoplay muted */ }
  $('#scanPlaceholder').style.display = 'none';
  listCameras();
  let lastPayload = '', lastAt = 0;
  const hit = payload => {
    if (!payload || scanBusy || $('#confirm').style.display === 'flex') return;
    if (payload === lastPayload && Date.now() - lastAt < 4000) return;
    lastPayload = payload; lastAt = Date.now();
    submitScan(payload);
  };
  let detector = null;
  try { if ('BarcodeDetector' in window) detector = new BarcodeDetector({ formats: ['qr_code'] }); }
  catch (e) { detector = null; } // fix49: unsupported format -> jsQR fallback
  if (detector) {
    let detecting = false;
    camTimer = setInterval(async () => {
      if (detecting || document.hidden || scanBusy || $('#confirm').style.display === 'flex' || video.readyState < 2) return;
      detecting = true;
      try {
        const codes = await detector.detect(video);
        if (codes.length) hit(codes[0].rawValue);
      } catch (e) { /* frame not ready */ }
      detecting = false;
    }, 300);
  } else if (await loadJsQr()) {
    const canvas = document.createElement('canvas');
    const ctx2d = canvas.getContext('2d', { willReadFrequently: true });
    camTimer = setInterval(() => {
      if (scanBusy || $('#confirm').style.display === 'flex' || video.readyState < 2) return;
      const w = Math.min(video.videoWidth, 640);
      if (!w) return;
      canvas.width = w; canvas.height = Math.round(video.videoHeight * w / video.videoWidth);
      ctx2d.drawImage(video, 0, 0, canvas.width, canvas.height);
      try {
        const img = ctx2d.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        if (code) hit(code.data);
      } catch (e) { /* frame not ready */ }
    }, 250);
  } else {
    camError('Hindi gumagana ang QR reader sa browser na ito. Gumamit ng Chrome/Edge o USB scanner.');
  }
}
$('#camRetryBtn').onclick = startCamera;
function stopCamera(keepPlaceholder) {
  camGen++;
  if (camTimer) clearInterval(camTimer);
  if (camStream) camStream.getTracks().forEach(t => t.stop());
  camStream = null; camTimer = null;
  const video = $('#cam');
  if (video) video.srcObject = null;
  if (!keepPlaceholder && $('#scanPlaceholder')) $('#scanPlaceholder').style.display = 'block';
}

init();
