// Batch 1 batch-1-dashboard-employees.js — owns: Dashboard + Employees incl. photo, CSV import/template, QR cards/print.
// Classic script; load order in index.html matters. Edit only this batch for changes here.
'use strict';
// ---------- dashboard ----------
let dashGroups = null; // fix #46 mini lists, from the last dashboard fetch
const DASH_GROUP_META = {
  present: { title: 'Present Today', status: 'present_all', empty: 'No one has timed in yet today.' },
  absent: { title: 'Absent Today', status: 'absent', empty: 'No absent employees today.' },
  noLog: { title: 'No Log Today', status: 'no_log', empty: 'Everyone expected today has a log.' },
  incomplete: { title: 'Incomplete Today', status: 'incomplete', empty: 'No incomplete logs today.' },
};
function dashboardGroupModal(key) {
  const meta = DASH_GROUP_META[key];
  if (!meta) return;
  const rows = (dashGroups && dashGroups[key]) || [];
  const rowHtml = r => `<div class="dash-group-row" data-search="${esc((r.name + ' ' + r.employee_no + ' ' + (r.department || '')).toLowerCase())}">
      <div class="avatar">${initials(r.name)}</div>
      <div class="dash-group-main"><b>${esc(r.name)}</b>
        <span>${esc([r.employee_no, r.department, typeLabel(r.type), r.schedule_name].filter(Boolean).join(' · '))}</span>
        <span>${esc(r.times || 'No log yet')}${r.hours ? ` · ${r.hours}h` : ''}${r.late_minutes ? ` · Late ${r.late_minutes}m` : ''}${r.missing && r.missing.length ? ` · Missing ${esc(r.missing.join(' + '))}` : ''}${r.remark && !/^Late \d+m$/.test(r.remark) ? ` · ${esc(r.remark)}` : ''}</span></div>
      ${r.status === 'leave' ? `<span class="tag t-grn">Leave ${esc(r.leave_type || '')}</span>` : statusTag(r.status)}
    </div>`;
  showModal(`
    <h3>${meta.title} <span class="small">(${rows.length})</span></h3>
    <p class="sub">Today · stays on the dashboard — open Attendance only if you need the full page.</p>
    ${rows.length > 8 ? '<div class="field"><input id="dashGroupSearch" placeholder="Search name, employee no., or department"></div>' : ''}
    <div class="dash-group-list" id="dashGroupList">${rows.length ? rows.map(rowHtml).join('')
      : `<div class="empty">${meta.empty}</div>`}</div>
    <div class="row" style="margin-top:16px">
      <button class="ghost" onclick="hideModal()">Close</button>
      ${can('attendance.view') ? '<button class="btn" id="dashGroupAttendance">View in Attendance</button>' : ''}
    </div>`, true);
  const search = $('#dashGroupSearch');
  if (search) search.oninput = () => {
    const term = search.value.trim().toLowerCase();
    let visible = 0;
    document.querySelectorAll('.dash-group-row').forEach(row => {
      const show = !term || row.dataset.search.includes(term);
      row.style.display = show ? '' : 'none';
      if (show) visible++;
    });
    let none = $('#dashGroupNone');
    if (!visible && term) {
      if (!none) {
        none = document.createElement('div');
        none.id = 'dashGroupNone'; none.className = 'empty';
        none.textContent = 'No matches for your search.';
        $('#dashGroupList').appendChild(none);
      }
      none.style.display = '';
    } else if (none) none.style.display = 'none';
  };
  const dashAttBtn = $('#dashGroupAttendance');
  if (dashAttBtn) dashAttBtn.onclick = () => {
    hideModal();
    dashboardToAttendance(meta.status);
  };
}
// Fix #47 HR shortcuts: small, clean, role-aware. Superuser gets the
// full HR set; Admin only what their role can actually open/do
// (leave view-only, no Bulk QR, no Holidays/Accounts).
function dashboardOfficialDtr() {
  if (typeof dtrState !== 'undefined') {
    if (dtrState.mode !== 'official') {
      dtrState.generated = null; dtrState.stale = false; dtrState.preview = 10;
    }
    dtrState.mode = 'official';
  }
  go('dtr');
}
function hrShortcutsHtml() {
  const btn = (label, onclick, title) =>
    `<button type="button" class="hr-shortcut" title="${title}" onclick="${onclick}">${label}</button>`;
  const items = [];
  if (can('leave.manage')) items.push(btn('Record Leave', 'openRecordLeaveShortcut()', 'Record official leave or LWP'));
  if (canAny('leave.view','leave.manage')) items.push(btn('Leave Balances', "openSettingsSection('setLeave')", 'Leave credits per employee'));
  if (can('dtr.official')) items.push(btn('Official DTR', 'dashboardOfficialDtr()', 'Generate the Official DTR summary'));
  if (can('employees.view')) items.push(btn('Employees', "go('employees')", 'Employee records'));
  if (can('qr.bulk')) items.push(btn('Bulk Create QR', 'bulkCreateQrModal(this)', 'Create QR for active employees who have none yet'));
  if (can('attendance.view')) items.push(btn('Attendance', "go('attendance')", 'Daily attendance logs'));
  if (can('settings.holidays')) items.push(btn('Holidays & Suspensions', "openSettingsSection('setHolidays')", 'Holidays and class suspensions'));
  if (can('accounts.manage')) items.push(btn('Accounts', "openSettingsSection('setAccounts')", 'User accounts and roles'));
  return items.length ? `<div class="hr-shortcuts" aria-label="HR shortcuts">${items.join('')}</div>` : '';
}
function dashboardToAttendance(status, search) {
  attFilter = { date: todayStr(), search: search || '', status: status || '', department_id: '', type: '' };
  attPage = 1;
  go('attendance');
}
function setupChecklistHtml(setup) {
  if (!setup) return '';
  const steps = [
    { done: setup.departments > 0, label: 'Add departments', hint: 'College, High School, offices…', page: 'settings', btn: 'Open Settings' },
    { done: setup.employees > 0, label: 'Add employees', hint: 'One by one, or import a CSV', page: 'employees', btn: 'Open Employees' },
    { done: setup.employees > 0 && setup.qrIssued >= setup.employees, label: 'Issue QR cards',
      hint: setup.employees ? `${setup.qrIssued} of ${setup.employees} active employees have a QR` : 'After adding employees',
      page: 'employees', btn: 'Open Employees' },
    { done: setup.guardsReady > 0, label: 'Add a guard employee with QR', hint: 'The guard scans their own QR at the Scan Terminal to unlock it — no guard log in needed', page: 'employees', btn: 'Open Employees' },
    { done: setup.holidays > 0, label: 'Set holidays & suspensions', hint: 'So those days never count as absent', page: 'settings', btn: 'Open Settings' },
  ];
  if (steps.every(x => x.done)) return '';
  return `<div class="card setup-card"><h3>Getting started</h3><p class="sub">Finish setup — this card disappears when all steps are done.</p>
    ${steps.map((x, i) => `<div class="setup-step${x.done ? ' done' : ''}">
      <span class="mark">${x.done ? '✓' : i + 1}</span>
      <div><b>${x.label}</b><span>${esc(x.hint)}</span></div>
      ${x.done ? '' : `<button class="ghost mini" onclick="go('${x.page}')">${x.btn}</button>`}
    </div>`).join('')}</div>`;
}
async function renderDashboard(silent, force) {
  if (!silent) loading();
  const d = await api('/api/dashboard');
  // A silent refresh must not clobber a page/modal the user moved to
  // mid-fetch; force (fix #46, right after a mutation) still updates
  // the dashboard behind an open result modal.
  if (silent && (currentPage !== 'dashboard' || (!force && modalOpen()))) return;
  dashGroups = d.groups || null;
  const dateLabel = new Date().toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  $('#main').innerHTML = `
  <div class="topbar"><div><div class="date">${dateLabel}</div><h2>Good day, ${esc(me.username)}</h2></div>
    ${canAny('dtr.official','dtr.time','dtr.bulk','dtr.logbook','dtr.guard') ? '<button class="btn" onclick="go(\'dtr\')">Generate DTR</button>' : ''}</div>
  <div class="hero"><div><h3>Attendance today</h3></div>
    <div class="clockbox"><div class="clock" id="hclock">--:--</div>
    <div class="guard">● Guard on duty: ${d.guardOnDuty ? esc(d.guardOnDuty.name) + (d.guardOnDuty.shift ? ' · ' + esc(d.guardOnDuty.shift.name) + ' ' + esc(d.guardOnDuty.shift.label) : '') + ' (since ' + d.guardOnDuty.since + ')' : 'none yet'}</div></div></div>
  <div class="dash-strip"><span><b>${d.present}</b> of <b>${d.totalEmployees}</b> employees have timed in.</span>${d.late ? `<button type="button" class="ghost mini dash-late" title="View late employees today" onclick="dashboardToAttendance('late')">${d.late} late today</button>` : '<span class="dash-nolate">No late today</span>'}</div>
  ${isSuper() ? setupChecklistHtml(d.setup) : ''}
  ${hrShortcutsHtml()}
  <div class="stats">
    <button type="button" class="stat stat-btn" title="Show present employees today" onclick="dashboardGroupModal('present')"><div class="chip" style="background:#e6f4ec">✓</div><div class="n">${d.present}</div><div class="t">Present</div></button>
    <button type="button" class="stat stat-btn" title="Show absent employees today" onclick="dashboardGroupModal('absent')"><div class="chip" style="background:#fdecea">✕</div><div class="n">${d.absent}</div><div class="t">Absent</div></button>
    <button type="button" class="stat stat-btn" title="Show employees with no log today" onclick="dashboardGroupModal('noLog')"><div class="chip" style="background:#fff4e5">◷</div><div class="n">${d.noLog}</div><div class="t">No log</div></button>
    <button type="button" class="stat stat-btn" title="Show incomplete employees today" onclick="dashboardGroupModal('incomplete')"><div class="chip" style="background:#f1e9e9">!</div><div class="n">${d.incomplete}</div><div class="t">Incomplete</div></button>
  </div>
  <div class="cols">
    <div class="card"><h3>Recent Scans</h3><p class="sub">Latest QR attendance at the gate</p><div class="feed">
      ${d.recent.length ? d.recent.map(r => `<div class="item"><div class="avatar">${initials(r.name)}</div>
        <div><b>${esc(r.name)}</b><span>${esc([r.department, typeLabel(r.type), r.schedule_name, r.shift_label].filter(Boolean).join(' · '))} · ${esc(r.action)}</span></div><div class="time">${r.time}</div></div>`).join('')
        : '<div class="empty">No scans yet today.</div>'}
    </div></div>
    <div class="card attn"><h3>Needs Attention</h3><p class="sub">Fix these before generating DTR</p>
      ${d.attention.length ? d.attention.map(a => `<button type="button" class="item attn-item" title="Open in Attendance"
          data-search="${esc(a.employee_no || a.name)}" onclick="dashboardToAttendance('', this.dataset.search)"><span class="tag ${esc(a.cls)}">${esc(a.tag)}</span>
        <div><b>${esc(a.name)}</b><span>${esc(a.note)}</span></div></button>`).join('')
        : '<div class="empty">All clear. 🎉</div>'}
    </div>
  </div>`;
  tickClock();
  refreshSideGuard();
  // Auto-refresh stats/recent every 30s while on the dashboard.
  // go() stops the timer when leaving; an open modal/dialog skips a tick.
  stopDashboardRefresh();
  dashboardTimer = setInterval(() => {
    if (document.hidden) return;
    const ae = document.activeElement;
    if (ae && ae !== document.body && $('#main').contains(ae)) return; // don't steal focus
    if (currentPage !== 'dashboard' || modalOpen()) return;
    renderDashboard(true).catch(() => { /* keep showing last good data */ });
  }, 30000);
}
function tickClock() {
  const el = $('#hclock'); if (!el) return;
  el.textContent = new Date().toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' });
}
setInterval(tickClock, 1000);

// ---------- employees ----------
let empFilter = { search: '', department_id: '', type: '', status: '' };
let empSort = { key: 'name', dir: 'asc' };
let empPage = 1;
function sortTh(key, label) {
  const on = empSort.key === key;
  const arrow = on ? (empSort.dir === 'asc' ? ' ↑' : ' ↓') : '';
  return `<th ${on ? `aria-sort="${empSort.dir === 'asc' ? 'ascending' : 'descending'}"` : ''}>` +
    `<button type="button" class="sort-btn${on ? ' on' : ''}" onclick="toggleEmpSort('${key}')" ` +
    `title="Sort by ${label}">${label}${arrow}</button></th>`;
}
function toggleEmpSort(key) {
  if (empSort.key === key) empSort.dir = empSort.dir === 'asc' ? 'desc' : 'asc';
  else empSort = { key, dir: 'asc' };
  empPage = 1;
  renderPage(() => renderEmployees({ partial: true }));
}
let empPerPage = 25;
let empRenderSeq = 0;
let empById = {};
// Pagination footer attached to the employees table card (fix #8):
// "Showing X–Y of Z employees", rows-per-page, Prev / page numbers / Next.
function empPagerHtml(page, total, perPage) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  const from = total === 0 ? 0 : (page - 1) * perPage + 1;
  const to = Math.min(total, page * perPage);
  // Page numbers with ellipsis: 1 … 4 5 6 … 12
  const nums = [];
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - page) <= 1) nums.push(p);
    else if (nums[nums.length - 1] !== '…') nums.push('…');
  }
  return `<div class="emp-pager">
    <span class="emp-pager-info">Showing ${from}–${to} of ${total} ${total === 1 ? 'employee' : 'employees'}</span>
    <span class="emp-pager-spacer"></span>
    <label class="emp-pager-rows">Rows per page
      <select id="empPerPage">${[10, 25, 50, 100].map(n =>
        `<option value="${n}" ${perPage === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <div class="emp-pager-pages">
      <button type="button" class="ghost mini emp-page-btn" id="pgPrev" ${page <= 1 ? 'disabled' : ''}>← Prev</button>
      ${nums.map(p => p === '…'
        ? '<span class="emp-page-ellipsis">…</span>'
        : `<button type="button" class="ghost mini emp-page-btn${p === page ? ' on' : ''}" data-page="${p}" ${p === page ? 'aria-current="page"' : ''}>${p}</button>`).join('')}
      <button type="button" class="ghost mini emp-page-btn" id="pgNext" ${page >= pages ? 'disabled' : ''}>Next →</button>
    </div>
  </div>`;
}
async function renderEmployees(opts = {}) {
  // Partial re-render (fix #12): search/filter/sort/pagination swap only
  // the results area — toolbar, search input, focus and scroll stay put,
  // no Loading blank. Full render only on navigation.
  const partial = Boolean(opts.partial && $('#empResults'));
  if (!partial) closeEmpMenu(); // full re-render removes the kebab anchor
  const seq = ++empRenderSeq;
  departments = await api('/api/departments');
  const qs = new URLSearchParams({ ...Object.fromEntries(Object.entries(empFilter).filter(([, v]) => v)),
    sort: empSort.key, dir: empSort.dir, page: empPage, per_page: empPerPage });
  const out = await api('/api/employees?' + qs);
  if (seq !== empRenderSeq) return; // a newer render superseded this one
  if (partial && currentPage !== 'employees') return;
  const emps = out.rows;
  empPage = out.page;
  empById = Object.fromEntries(emps.map(e => [e.id, e]));
  const filtersActive = Boolean(empFilter.search || empFilter.department_id || empFilter.type || empFilter.status);
  const resultsHtml = `
  <div class="emp-tablecard"><div class="tablewrap emp-tablewrap"><table class="emp-table">
    <colgroup><col class="c-check"><col class="c-emp"><col class="c-dept"><col class="c-type"><col class="c-sched schedule-col">${can('accounts.manage') ? '<col class="c-acct">' : ''}<col class="c-qr"><col class="c-status"><col class="c-act"></colgroup>
    <tr><th class="checkcol"><input type="checkbox" id="checkAll" style="width:auto"></th>
    ${sortTh('name', 'Employee')}${sortTh('department', 'Department')}${sortTh('type', 'Type')}<th class="schedule-col">Schedule</th>${can('accounts.manage') ? '<th>Account</th>' : ''}<th>QR</th>${sortTh('status', 'Status')}<th class="actions-head"><span class="sr-only">Actions</span></th></tr>
  ${emps.length ? emps.map(e => `<tr>
    <td><input type="checkbox" class="empCheck" value="${e.id}" style="width:auto" ${e.active && can('qr.view') ? '' : 'disabled'} ${can('qr.view') ? '' : 'title="No QR print access"'}></td>
    <td><div class="emp">${avatarHtml(e)}<div class="emp-id"><b class="emp-name" title="${esc(e.name)}">${esc(e.name)}</b><span class="emp-no">${esc(e.employee_no)}</span>${e.position ? `<span class="emp-pos" title="${esc(e.position)}">${esc(e.position)}</span>` : ''}</div></div></td>
    <td class="ellipsis" title="${esc(e.department || '')}">${esc(e.department || '—')}</td><td>${typeLabel(e.type)}</td>
    <td class="schedule-col">${esc(schedLabel(e))}${e.type === 'parttime'
      ? `<br><span class="small">${esc(classBlocksSummary(e))}</span>`
      : e.schedule_mode === 'guard'
        ? ` <span class="tag t-amb">Guard Shift</span><br><span class="small">${esc(guardShiftLabel(e))}</span>`
        : e.schedule_mode === 'flexible' ? ' <span class="tag t-amb">Flexible</span>' : ''}</td>
    ${can('accounts.manage') ? `<td>${e.account_username ? `<span class="emp-acct">${esc(e.account_username)}</span><br><span class="small">${esc(e.account_role_label && e.account_role==='custom' ? e.account_role_label : roleLabel(e.account_role))}</span>` : '<span class="small">No account</span>'}</td>` : ''}
    <td>${e.has_qr ? '<span class="tag t-grn">Issued</span>' : '<span class="tag t-gry">None</span>'}</td>
    <td>${e.active ? '<span class="tag t-grn">Active</span>' : '<span class="tag t-red">Inactive</span>'}</td>
    <td class="actions-cell"><button type="button" class="kebab" aria-haspopup="menu" aria-expanded="false"
      aria-label="Actions for ${esc(e.name)}" title="Actions" onclick="empActionsMenu(this, ${e.id})">⋮</button></td></tr>`).join('')
    : `<tr><td colspan="${can('accounts.manage') ? 9 : 8}" class="empty">No employees found. Add one or import a CSV.</td></tr>`}
  </table></div>
  ${empPagerHtml(out.page, out.total, out.per_page)}</div>`;
  // Handlers inside the results area (rebound after every swap).
  const bindResults = () => {
    const syncQrSelection = () => {
      const checks = [...document.querySelectorAll('.empCheck:not(:disabled)')];
      const selected = checks.filter(c => c.checked);
      checks.forEach(c => c.closest('tr').classList.toggle('row-selected', c.checked));
      const btn = $('#printQrBtn');
      if (btn) {
        btn.disabled = selected.length === 0;
        btn.textContent = selected.length ? `Print QR Cards (${selected.length})` : 'Print QR Cards';
        btn.title = selected.length ? '' : 'Select employees first';
      }
      const all = $('#checkAll');
      if (all) {
        all.checked = checks.length > 0 && selected.length === checks.length;
        all.indeterminate = selected.length > 0 && selected.length < checks.length;
      }
    };
    document.querySelectorAll('.empCheck').forEach(c => c.onchange = syncQrSelection);
    const checkAll = $('#checkAll');
    if (checkAll) checkAll.onchange = e => {
      document.querySelectorAll('.empCheck:not(:disabled)').forEach(c => c.checked = e.target.checked);
      syncQrSelection();
    };
    syncQrSelection();
    const prev = $('#pgPrev'), next = $('#pgNext');
    if (prev) prev.onclick = () => { empPage--; renderPage(() => renderEmployees({ partial: true })); };
    if (next) next.onclick = () => { empPage++; renderPage(() => renderEmployees({ partial: true })); };
    document.querySelectorAll('.emp-page-btn[data-page]').forEach(b => b.onclick = () => {
      empPage = Number(b.dataset.page);
      renderPage(() => renderEmployees({ partial: true }));
    });
    const perPageSel = $('#empPerPage');
    if (perPageSel) perPageSel.onchange = () => {
      empPerPage = Number(perPageSel.value) || 25;
      empPage = 1;
      renderPage(() => renderEmployees({ partial: true }));
    };
  };
  if (partial) {
    $('#empResults').innerHTML = resultsHtml;
    const count = $('#empCount');
    if (count) count.textContent = `${out.total} ${out.total === 1 ? 'employee' : 'employees'}`;
    const clearBtn = $('#empClearFilters');
    if (clearBtn) clearBtn.style.display = filtersActive ? '' : 'none';
    bindResults();
    return;
  }
  $('#main').innerHTML = `
  <div class="topbar"><div><div class="date" id="empCount">${out.total} ${out.total === 1 ? 'employee' : 'employees'}</div><h2>Employees</h2></div>
    ${can('employees.create') ? '<button class="btn" onclick="employeeModal()">+ Add Employee</button>' : ''}</div>
  <div class="toolbar emp-toolbar">
    <span class="search-wrap"><input id="empSearch" placeholder="Search name or employee no." value="${esc(empFilter.search)}"></span>
    <select id="empDept" class="filter-select"><option value="">All Departments</option>
      ${departments.map(d => `<option value="${d.id}" ${String(empFilter.department_id) === String(d.id) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
    <select id="empType" class="filter-select"><option value="">All Types</option>
      ${['regular', 'parttime', 'guard'].map(t => `<option value="${t}" ${empFilter.type === t ? 'selected' : ''}>${typeLabel(t)}</option>`).join('')}</select>
    <select id="empStatus" class="filter-select"><option value="">All Status</option>
      <option value="active" ${empFilter.status === 'active' ? 'selected' : ''}>Active</option>
      <option value="inactive" ${empFilter.status === 'inactive' ? 'selected' : ''}>Inactive</option></select>
    <button class="ghost" id="empClearFilters" ${filtersActive ? '' : 'style="display:none"'}>Clear</button>
    <span class="grow"></span>
    ${canAny('employees.schedule','employees.edit') ? '<button class="ghost" onclick="parttimeScheduleCsvModal()" title="Declare part-time class schedules from a CSV (employee_no,day,start,end)">Upload Part-time Schedules (CSV)</button>' : ''}
    <span class="print-actions">
      ${can('qr.bulk') ? '<button class="ghost" id="bulkQrBtn" title="Create QR for active employees who have none yet — existing QRs are never changed" onclick="bulkCreateQrModal(this)">Bulk Create QR</button>' : ''}
      ${can('qr.view') ? '<button class="ghost" id="printQrBtn" disabled title="Select employees first" onclick="printQrSelected(this)">Print QR Cards</button><button class="ghost" onclick="printQrAllActive(this)">Print All Active</button>' : ''}
    </span>
  </div>
  <div id="empResults">${resultsHtml}</div>`;
  const refilter = () => {
    empFilter = { search: $('#empSearch').value, department_id: $('#empDept').value,
      type: $('#empType').value, status: $('#empStatus').value };
    empPage = 1;
    renderPage(() => renderEmployees({ partial: true }));
  };
  let deb; $('#empSearch').oninput = () => { clearTimeout(deb); deb = setTimeout(refilter, 300); };
  $('#empDept').onchange = refilter; $('#empType').onchange = refilter; $('#empStatus').onchange = refilter;
  attachSearchSuggestions($('#empSearch'), {
    params: () => (empFilter.status ? { status: empFilter.status } : {}),
    onPick: emp => {
      $('#empSearch').value = emp.employee_no;
      refilter();
    },
    onEnter: () => { clearTimeout(deb); refilter(); },
  });
  $('#empClearFilters').onclick = () => {
    empFilter = { search: '', department_id: '', type: '', status: '' };
    empPage = 1;
    $('#empSearch').value = ''; $('#empDept').value = ''; $('#empType').value = ''; $('#empStatus').value = '';
    renderPage(() => renderEmployees({ partial: true }));
  };
  bindResults();
}
function employeeModalById(id) { employeeModal(empById[id]); }
// Fix #46: after a change, swap only the results area so search,
// filters, page and scroll stay exactly where they were.
function refreshEmployeesInPlace() {
  if ($('#empResults')) return renderPage(() => renderEmployees({ partial: true }));
  if (currentPage === 'employees') go('employees');
  // From the dashboard (Bulk QR shortcut) stay put — the mutation
  // refresh already updated the dashboard behind the modal.
}
// ---------- employee row actions (3-dots menu) ----------
// One fixed-position menu appended to <body> so .tablewrap overflow cannot
// clip it. Global listeners are installed once (this script loads once);
// closeEmpMenu() removes the element and resets the anchor button.
let empMenuEl = null;
let empMenuBtn = null;
function closeEmpMenu(restoreFocus) {
  if (!empMenuEl) return;
  const btn = empMenuBtn;
  empMenuEl.remove();
  empMenuEl = null; empMenuBtn = null;
  if (btn) {
    btn.setAttribute('aria-expanded', 'false');
    btn.classList.remove('on');
    if (restoreFocus && document.contains(btn)) btn.focus({ preventScroll: true });
  }
}
function empActionsMenu(btn, id) {
  const emp = empById[id];
  if (!emp) return;
  if (empMenuBtn === btn) return closeEmpMenu(true); // second click toggles shut
  closeEmpMenu();
  const menu = document.createElement('div');
  menu.className = 'emp-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', `Actions for ${emp.name}`);
  const icon = paths => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const item = (act, label, paths, cls = '') =>
    `<button type="button" class="emp-menu-item ${cls}" role="menuitem" data-act="${act}">${icon(paths)}${label}</button>`;
  // Role matrix (fix #22): Admin views + deletes only (fix #45: active
  // or inactive, with a permanent-delete confirm listing the counts);
  // edit/deactivate/QR are Superuser actions.
  menu.innerHTML = `
    ${item('profile', 'View Employee Profile', '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/>')}
    ${can('employees.edit') ? item('edit', 'Edit Employee', '<path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>') : ''}
    ${can('qr.view') && emp.has_qr ? item('viewqr', 'View / Print QR Code', '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM21 14v.01M14 21v.01M18 18h3v3h-3z"/>') : ''}
    ${can('qr.generate') && emp.active ? item('qr', emp.has_qr ? 'Regenerate QR Code' : 'Generate QR Code', '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/>') : ''}
    ${emp.type === 'parttime' && canAny('employees.schedule','employees.edit') ? item('declare', 'Declare Class Schedule', '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4M8 14h3M8 17h5"/>') : ''}
    ${can('attendance.view') ? item('history', 'View Attendance History', '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>') : ''}
    <div class="emp-menu-sep"></div>
    ${can('employees.edit') ? item('toggle', emp.active ? 'Deactivate Employee' : 'Reactivate Employee',
      emp.active ? '<circle cx="12" cy="12" r="9"/><path d="m5.5 5.5 13 13"/>' : '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/>',
      emp.active ? 'danger' : 'ok') : ''}
    ${can('employees.delete') ? item('delete', 'Delete Employee', '<path d="M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13"/>', 'danger') : ''}`;
  document.body.appendChild(menu);
  empMenuEl = menu; empMenuBtn = btn;
  btn.setAttribute('aria-expanded', 'true');
  btn.classList.add('on');
  // Anchor under the button, right-aligned; flip up near the viewport
  // bottom and clamp horizontally so the menu is never cut off.
  const r = btn.getBoundingClientRect();
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  let left = Math.max(8, Math.min(r.right - mw, window.innerWidth - mw - 8));
  let top = r.bottom + 6;
  if (top + mh > window.innerHeight - 8) top = r.top - mh - 6;
  if (top < 8) top = 8;
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  menu.querySelectorAll('.emp-menu-item').forEach(item => {
    item.onclick = () => {
      const act = item.dataset.act;
      closeEmpMenu(); // close before any dialog/modal opens
      if (act === 'profile') employeeProfileModal(id);
      else if (act === 'viewqr') viewQrModal(id, btn);
      else if (act === 'qr') qrModal(id, btn);
      else if (act === 'edit') employeeModalById(id);
      else if (act === 'declare') declareClassScheduleModal(id);
      else if (act === 'history') attendanceHistoryModal(id);
      else if (act === 'delete') deleteEmployee(id);
      else toggleActive(id, !emp.active);
    };
  });
  const first = menu.querySelector('.emp-menu-item');
  if (first) first.focus({ preventScroll: true });
}
// Installed once: outside click / Escape / Tab / scroll / resize close the menu.
document.addEventListener('click', e => {
  if (empMenuEl && !empMenuEl.contains(e.target) && !(empMenuBtn && empMenuBtn.contains(e.target))) closeEmpMenu();
});
document.addEventListener('keydown', e => {
  if (!empMenuEl) return;
  if (e.key === 'Escape') { e.preventDefault(); closeEmpMenu(true); }
  else if (e.key === 'Tab') closeEmpMenu();
  else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) && empMenuEl.contains(document.activeElement)) {
    e.preventDefault();
    const items = [...empMenuEl.querySelectorAll('.emp-menu-item')];
    const i = items.indexOf(document.activeElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
      : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next].focus({ preventScroll: true });
  }
});
window.addEventListener('scroll', () => closeEmpMenu(), true);
window.addEventListener('resize', () => closeEmpMenu());
async function toggleActive(id, active) {
  const emp = empById[id];
  const ok = await confirmDialog({
    title: active ? 'Reactivate employee?' : 'Deactivate employee?',
    message: active
      ? `${emp ? emp.name : 'This employee'} will be able to scan again.`
      : `${emp ? emp.name : 'This employee'} will no longer be able to scan. Their records are kept.`,
    confirmText: active ? 'Reactivate' : 'Deactivate', danger: !active });
  if (!ok) return;
  try {
    await api(`/api/employees/${id}/active`, { method: 'POST', body: { active } });
    toast(active ? 'Employee reactivated.' : 'Employee deactivated.');
    refreshEmployeesInPlace();
  } catch (e) { toast(e.message); }
}
// Read-only employee profile (fix #8 ⋮ menu).
function employeeProfileModal(id) {
  const e = empById[id];
  if (!e) return;
  const created = e.created_at
    ? new Date(e.created_at).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', month: 'long', day: 'numeric', year: 'numeric' })
    : null;
  const detail = (label, value) => `<div class="profile-detail"><span>${label}</span><b>${value}</b></div>`;
  showModal(`
    <div class="profile-head">
      ${e.photo ? `<img class="avatar avatar-img profile-avatar" src="${esc(e.photo)}" alt="">`
        : `<span class="avatar profile-avatar">${initials(e.name)}</span>`}
      <div class="profile-title"><h3>${esc(e.name)}</h3>
        <p>${esc([e.position, e.department].filter(Boolean).join(' · ') || '—')}</p></div>
      ${e.active ? '<span class="tag t-grn">Active</span>' : '<span class="tag t-red">Inactive</span>'}
    </div>
    <div class="profile-grid">
      ${detail('Employee No.', esc(e.employee_no))}
      ${detail('Position', esc(e.position || '—'))}
      ${detail('Department', esc(e.department || '—'))}
      ${detail('Type', typeLabel(e.type))}
      ${detail('Schedule', esc(schedLabel(e) + ' · ' + (e.type === 'parttime'
        ? 'Flexible — declared class schedule' : e.schedule_mode === 'guard'
        ? 'Guard Shift · ' + guardShiftLabel(e) : e.schedule_mode === 'flexible'
        ? 'Flexible — no shift declared' : schedTimesLabel(e.schedule_times))))}
      ${e.type === 'parttime' ? detail('Weekly Class Schedule', (e.class_blocks && e.class_blocks.length)
        ? [0,1,2,3,4,5,6].map(d => {
            const dayBlocks = e.class_blocks.filter(b => Number(b.weekday) === d);
            return dayBlocks.length ? `${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][d]} ` +
              dayBlocks.map(b => `${blockTimeLabel(b.start_time)}–${blockTimeLabel(b.end_time)}`).join(', ') : '';
          }).filter(Boolean).join('<br>') + `<br><b>${esc(classBlocksSummary(e))}</b>`
        : 'No declared class schedule') : ''}
      ${can('accounts.manage') ? detail('Account', e.account_username ? esc(e.account_username) : 'No account') : ''}
      ${detail('QR Code', e.has_qr ? (e.qr_viewable ? 'Issued · viewable' : 'Issued') : 'None')}
      ${created ? detail('Added', created) : ''}
    </div>
    <div class="row" style="margin-top:18px">
      <button class="ghost" onclick="hideModal()">Close</button>
      ${e.type === 'parttime' ? '<button class="ghost" id="profileDeclare">Declare Class Schedule</button>' : ''}
      ${can('qr.view') && e.has_qr ? '<button class="ghost" id="profileQr">View / Print QR</button>' : ''}
      ${can('employees.edit') ? '<button class="btn" id="profileEdit">Edit Employee</button>' : ''}
    </div>`);
  const profileEditBtn = $('#profileEdit');
  if (profileEditBtn) profileEditBtn.onclick = () => employeeModalById(id);
  const declareBtn = $('#profileDeclare');
  if (declareBtn) declareBtn.onclick = () => declareClassScheduleModal(id);
  const qrBtn = $('#profileQr');
  if (qrBtn) qrBtn.onclick = ev => viewQrModal(id, ev.currentTarget);
}
// Recent attendance logs for one employee (fix #8 ⋮ menu, Batch 1 endpoint).
async function attendanceHistoryModal(id) {
  const emp = empById[id];
  showModal(`
    <h3>Attendance History</h3>
    <p class="sub">${emp ? `${esc(emp.name)} · ${esc(emp.employee_no)}` : ''} — most recent first</p>
    <div id="historyBody"><div class="empty">Loading…</div></div>
    <div class="row" style="margin-top:16px"><button class="ghost" onclick="hideModal()">Close</button></div>`, true);
  try {
    const out = await api(`/api/employees/${id}/attendance`);
    const body = $('#historyBody');
    if (!body) return; // modal closed while loading
    if (!out.logs.length) { body.innerHTML = '<div class="empty">No attendance logs yet.</div>'; return; }
    const fmtDate = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-PH',
      { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    body.innerHTML = `<div class="history-list">${out.logs.map(l => `
      <div class="history-row">
        <div class="history-when"><b>${fmtDate(l.log_date)}</b><span>${esc(l.time || '')}</span></div>
        <span class="tag ${l.kind === 'in' ? 't-grn' : 't-amb'}">${esc(l.action)}</span>
        <span class="history-guard">${l.guard_name ? 'Recorded by ' + esc(l.guard_name) : (l.source === 'manual' ? 'Manual entry' : '')}</span>
      </div>`).join('')}</div>
      ${out.logs.length >= 50 ? '<p class="small" style="margin-top:10px">Showing the latest 50 logs. See Attendance / Generate DTR for the full record.</p>' : ''}`;
  } catch (e) {
    const body = $('#historyBody');
    if (body) body.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}
// Permanent delete (fix #45): active or inactive, history included.
// The confirm lists exactly what will be removed (counts from the
// delete-preview endpoint) so the permanent part is never a surprise.
async function deleteEmployee(id) {
  const emp = empById[id];
  if (!emp) return;
  let preview;
  try { preview = await api(`/api/employees/${id}/delete-preview`); }
  catch (e) { toast(e.message); return; }
  if (!preview.can_delete) { toast(preview.blocker || 'This employee cannot be deleted.'); return; }
  const c = preview.counts || {};
  const lines = [
    `${emp.name} (${emp.employee_no}) will be permanently deleted. This cannot be undone.`,
    '',
    'Also permanently deleted:',
    `• Attendance logs: ${c.attendance_logs || 0}`,
    `• Guard duty sessions: ${c.guard_sessions || 0}`,
    `• Leave records: ${c.leave_records || 0} (balances: ${c.leave_balances || 0})`,
    `• Class schedule blocks: ${c.class_blocks || 0}`,
    `• QR code: ${c.qr ? 'yes' : 'none'}`,
  ];
  if (preview.account_action === 'delete') {
    lines.push(`• Linked account${preview.account_username ? ' (' + preview.account_username + ')' : ''}: deleted`);
  } else if (preview.account_action === 'unlink') {
    lines.push(`• Linked account${preview.account_username ? ' (' + preview.account_username + ')' : ''}: kept, only unlinked`);
  }
  if (c.recorded_logs) {
    lines.push('', `Logs this guard recorded for other employees (${c.recorded_logs}) are kept; only the guard name is removed from them.`);
  }
  const ok = await confirmDialog({
    title: 'Delete employee permanently?',
    message: lines.join('\n'),
    confirmText: 'Delete Permanently', danger: true });
  if (!ok) return;
  try {
    await api(`/api/employees/${id}`, { method: 'DELETE' });
    toast('Employee deleted.');
    refreshEmployeesInPlace(); // backend clamps the page if the last row was removed
  } catch (e) { toast(e.message); }
}

function showModal(html, wide) {
  $('#modal').innerHTML = `<div class="confirm" style="display:flex" onclick="if(event.target===this)hideModal()">
    <div class="modal-card${wide ? ' wide-modal' : ''}">${html}</div></div>`;
}
function hideModal() { $('#modal').innerHTML = ''; }
// Resize/compress a chosen photo to max 400px JPEG so the data URL stays small.
function photoToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, 400 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image file.')); };
    img.src = url;
  });
}
async function employeeModal(e, startTab) {
  const isEdit = Boolean(e);
  e = e || { employee_no: '', name: '', department_id: '', type: 'regular', schedule_id: null, position: '', photo: null };
  let photo = e.photo || null;
  let positions = [], schedules = [];
  try { [positions, schedules] = await Promise.all([api('/api/positions'), api('/api/schedules')]); }
  catch (err) { positions = positions || []; schedules = schedules || []; }
  const defaultSched = schedules.find(x => x.is_default && x.mode === 'fixed')
    || schedules.find(x => x.mode === 'fixed') || schedules[0];
  const flexSched = schedules.find(x => x.mode === 'flexible');
  const selectedSchedId = e.schedule_id
    || (e.type !== 'regular' && flexSched ? flexSched.id : defaultSched && defaultSched.id);
  // Keep a legacy/current position selectable even if it is not in the list yet.
  if (e.position && !positions.some(x => x.name.toLowerCase() === e.position.toLowerCase())) {
    positions = [...positions, { name: e.position }].sort((a, b) => a.name.localeCompare(b.name));
  }
  const positionOptions = selected => `<option value="">— None —</option>` +
    positions.map(x => `<option value="${esc(x.name)}" ${selected === x.name ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  showModal(`
    <h3>${isEdit ? 'Edit' : 'Add'} Employee</h3>
    <p class="sub">${isEdit ? 'Update the employee details below.' : can('employees.import') ? 'Add one employee, or bulk add many from a CSV file.' : 'Add one employee.'}</p>
    ${isEdit || !can('employees.import') ? '' : `<div class="emp-tabs" role="tablist" aria-label="Add employee method">
      <button type="button" class="emp-tab" id="tabIndividual" role="tab" aria-selected="true" aria-controls="panelIndividual"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/></svg>Individual</button>
      <button type="button" class="emp-tab" id="tabBulk" role="tab" aria-selected="false" aria-controls="panelBulk"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4m0 0 4 4m-4-4L8 8"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg>Bulk Add (CSV)</button>
    </div>`}
    <div id="panelIndividual">
    <div class="err" id="empErr"></div>
    <div class="photo-row">
      <span id="fPhotoPreview">${photo ? `<img class="avatar avatar-img photo-preview" src="${esc(photo)}" alt="">`
        : `<span class="avatar photo-preview">${initials(e.name || '?')}</span>`}</span>
      <div class="field" style="flex:1;margin:0"><label>Photo (optional)</label>
        <input type="file" id="fPhoto" accept="image/*">
        <button type="button" class="ghost mini" id="fPhotoRemove" style="margin-top:8px;${photo ? '' : 'display:none'}">Remove photo</button></div>
    </div>
    <div class="row"><div class="field"><label>Employee No.</label><input id="fNo" value="${esc(e.employee_no)}"></div>
    <div class="field"><label>Full Name</label><input id="fName" value="${esc(e.name)}" placeholder="Last, First Middle"></div></div>
    <div class="field"><label>Position</label>
      <div class="position-row">
        <select id="fPosition">${positionOptions(e.position || '')}</select>
        ${canAny('settings.positions','employees.create','employees.edit') ? '<button type="button" class="ghost" id="posAddToggle">+ Add position</button>' : ''}
      </div>
      <p class="small" id="posEmpty" style="margin-top:6px;${positions.length ? 'display:none' : ''}">No positions yet — add one using the button.</p>
      <div class="position-add" id="posAddRow" style="display:none">
        <input id="posNewName" placeholder="New position, e.g. Instructor">
        <button type="button" class="btn" id="posAddBtn">Add</button>
        <button type="button" class="ghost" id="posAddCancel">Cancel</button>
      </div>
    </div>
    <div class="row"><div class="field"><label>Department</label><select id="fDept"><option value="">— None —</option>
      ${departments.map(d => `<option value="${d.id}" ${String(e.department_id) === String(d.id) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></div>
    <div class="field"><label>Type</label><select id="fType">
      ${['regular', 'parttime', 'guard'].map(t => `<option value="${t}" ${e.type === t ? 'selected' : ''}>${typeLabel(t)}</option>`).join('')}</select></div></div>
    <div class="field" id="fSchedWrap"><label>Schedule</label><select id="fSched">
      ${schedules.map(x => `<option value="${x.id}" data-mode="${x.mode}" ${String(selectedSchedId) === String(x.id) ? 'selected' : ''}>${esc(x.name)} · ${x.mode === 'flexible' ? 'Flexible — multiple In/Out' : schedTimesLabel(x)}${x.is_default ? ' (default)' : ''}</option>`).join('')}
      </select><p class="small" style="margin-top:6px" id="fSchedHint">Regular = Fixed AM/PM schedule. Part-time = Flexible automatically — declare the weekly class schedule below. Guard = Guard Shift schedule, or Flexible if no shift declared.</p></div>
    <div class="field" id="fClassWrap" style="display:none">
      <label>Weekly Class Schedule (Sunday–Saturday)</label>
      <p class="small" style="margin:0 0 8px">Declare class blocks per day, e.g. Mon 9:00 AM–12:00 PM, 2:00–3:00 PM, 4:00–5:00 PM, 6:00–7:00 PM. No class that day = not absent. <b id="fClassTotal"></b></p>
      <div id="fClassEditor"></div>
      <button type="button" class="ghost mini" id="fClassCopyMon" style="margin-top:8px">Copy Monday to Tue–Sat</button>
    </div>
    ${can('accounts.manage') ? `<div class="field"><label>Account</label>
      <p class="small" style="margin:0">${isEdit && e.account_username
        ? `Username <b>${esc(e.account_username)}</b> · ${esc(e.account_role_label && e.account_role==='custom' ? e.account_role_label : roleLabel(e.account_role))}`
        : 'No account. Accounts are created manually in Settings → Accounts (Create Account + link to this employee).'}</p>
    </div>` : ''}
    <div class="row" style="margin-top:8px"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="empSave">${isEdit ? 'Save Changes' : 'Save Employee'}</button></div>
    </div>
    ${isEdit || !can('employees.import') ? '' : `<div id="panelBulk" style="display:none">
      <div class="err" id="impErr"></div>
      <div class="csv-drop" id="csvDrop">
        <svg class="csv-drop-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 16v-5m0 0-2 2m2-2 2 2"/></svg>
        <b>Drag &amp; drop your CSV here</b>
        <span>or browse your files to find it</span>
        <button type="button" class="btn csv-browse" id="csvBrowse">Browse CSV File</button>
        <input type="file" id="impFile" accept=".csv,text/csv" hidden>
      </div>
      <div id="csvPreview"></div>
      <div class="csv-template-row">
        <span>Need the format?</span>
        <button type="button" class="ghost mini" onclick="downloadCsvTemplate()">Download CSV Template</button>
      </div>
      <div class="row" style="margin-top:8px">
        <button class="ghost" onclick="hideModal()">Cancel</button>
        <button class="btn" id="impBtn" disabled>Import Employees</button></div>
    </div>`}`, true);

  // ---- tabs (Add only, Superuser bulk import) ----
  if (!isEdit && can('employees.import')) {
    const showTab = tab => {
      $('#panelIndividual').style.display = tab === 'bulk' ? 'none' : 'block';
      $('#panelBulk').style.display = tab === 'bulk' ? 'block' : 'none';
      $('#tabIndividual').classList.toggle('on', tab !== 'bulk');
      $('#tabBulk').classList.toggle('on', tab === 'bulk');
      $('#tabIndividual').setAttribute('aria-selected', String(tab !== 'bulk'));
      $('#tabBulk').setAttribute('aria-selected', String(tab === 'bulk'));
    };
    $('#tabIndividual').onclick = () => showTab('individual');
    $('#tabBulk').onclick = () => showTab('bulk');
    showTab(startTab === 'bulk' ? 'bulk' : 'individual');
    wireBulkCsv();
  }

  // ---- position dropdown + inline add ----
  const showPosError = msg => { const b = $('#empErr'); b.textContent = msg; b.style.display = 'block'; };
  if ($('#posAddToggle')) $('#posAddToggle').onclick = () => {
    const row = $('#posAddRow');
    row.style.display = row.style.display === 'none' ? 'flex' : 'none';
    if (row.style.display === 'flex') $('#posNewName').focus();
  };
  $('#posAddCancel').onclick = () => { $('#posAddRow').style.display = 'none'; $('#posNewName').value = ''; };
  const addPosition = async btn => {
    const name = $('#posNewName').value.trim();
    if (!name) return showPosError('Type a position name first.');
    try {
      const out = await withBusy(btn, () => api('/api/positions', { method: 'POST', body: { name } }), 'Adding…');
      positions = await api('/api/positions');
      $('#fPosition').innerHTML = positionOptions(out.name);
      $('#fPosition').value = out.name;
      $('#posEmpty').style.display = positions.length ? 'none' : 'block';
      $('#posAddRow').style.display = 'none';
      $('#posNewName').value = '';
      toast(out.created ? `Position "${out.name}" added.` : `Position "${out.name}" already exists — selected.`);
    } catch (err) { showPosError(err.message); }
  };
  $('#posAddBtn').onclick = ev => addPosition(ev.currentTarget);
  $('#posNewName').onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); addPosition($('#posAddBtn')); } };

  // Weekly class schedule editor (fix #22): part-time declares Sun–Sat
  // blocks; flexible schedule = part-time automatically.
  let classBlocks = (e.class_blocks || []).map(b => ({
    weekday: Number(b.weekday), start_time: b.start_time, end_time: b.end_time }));
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const renderClassEditor = () => {
    const wrap = $('#fClassEditor');
    if (!wrap) return;
    wrap.innerHTML = DAY_NAMES.map((day, d) => {
      const dayBlocks = classBlocks.map((b, i) => ({ ...b, i })).filter(b => b.weekday === d);
      return `<div class="class-day"><span class="class-day-name">${day}</span>
        <span class="class-blocks">${dayBlocks.length ? dayBlocks.map(b => `
          <span class="class-block">
            <input type="time" data-block="${b.i}" data-field="start_time" value="${b.start_time}" aria-label="${day} class start">
            <span>–</span>
            <input type="time" data-block="${b.i}" data-field="end_time" value="${b.end_time}" aria-label="${day} class end">
            <button type="button" class="ghost mini" data-remove="${b.i}" title="Remove block" aria-label="Remove ${day} block">✕</button>
          </span>`).join('') : '<span class="small">No class</span>'}</span>
        <button type="button" class="ghost mini" data-addday="${d}">+ Add block</button>
      </div>`;
    }).join('');
    const mins = classBlocks.reduce((sum, b) => {
      const [sh, sm] = b.start_time.split(':').map(Number);
      const [eh, em] = b.end_time.split(':').map(Number);
      return sum + Math.max(0, (eh * 60 + em) - (sh * 60 + sm));
    }, 0);
    const totalEl = $('#fClassTotal');
    if (totalEl) totalEl.textContent = classBlocks.length
      ? `Total: ${Math.round(mins / 60 * 100) / 100}h/week` : '';
    wrap.querySelectorAll('input[data-block]').forEach(input => {
      input.onchange = () => {
        classBlocks[Number(input.dataset.block)][input.dataset.field] = input.value;
        renderClassEditor();
      };
    });
    wrap.querySelectorAll('[data-remove]').forEach(btn => {
      btn.onclick = () => { classBlocks.splice(Number(btn.dataset.remove), 1); renderClassEditor(); };
    });
    wrap.querySelectorAll('[data-addday]').forEach(btn => {
      btn.onclick = () => {
        classBlocks.push({ weekday: Number(btn.dataset.addday),
          start_time: '09:00', end_time: '12:00' });
        classBlocks.sort((a, b) => a.weekday - b.weekday || a.start_time.localeCompare(b.start_time));
        renderClassEditor();
      };
    });
  };
  $('#fClassCopyMon').onclick = () => {
    const mon = classBlocks.filter(b => b.weekday === 1);
    if (!mon.length) return showPosError('Add Monday class blocks first, then copy them.');
    classBlocks = classBlocks.filter(b => b.weekday === 0 || b.weekday === 1);
    for (let d = 2; d <= 6; d++) {
      for (const b of mon) classBlocks.push({ weekday: d, start_time: b.start_time, end_time: b.end_time });
    }
    classBlocks.sort((a, b) => a.weekday - b.weekday || a.start_time.localeCompare(b.start_time));
    renderClassEditor();
    toast('Monday schedule copied to Tuesday–Saturday.');
  };
  // Type <-> schedule sync (fix #22/#28): regular only fixed,
  // part-time only flexible, guard guard-shift + flexible. Picking
  // flexible makes a regular part-time; picking a guard shift
  // makes the employee a guard.
  const modeOk = (type, mode) => type === 'regular' ? mode === 'fixed'
    : type === 'parttime' ? mode === 'flexible'
    : mode === 'guard' || mode === 'flexible';
  const syncTypeSchedule = () => {
    const type = $('#fType').value;
    const sel = $('#fSched');
    [...sel.options].forEach(o => { o.disabled = !modeOk(type, o.dataset.mode); });
    const current = schedules.find(x => String(x.id) === String(sel.value));
    if (!current || !modeOk(type, current.mode)) {
      const want = type !== 'regular' && flexSched ? flexSched : defaultSched;
      if (want) sel.value = want.id;
    }
    $('#fClassWrap').style.display = type === 'parttime' ? 'block' : 'none';
    if (type === 'parttime') renderClassEditor();
  };
  $('#fType').onchange = syncTypeSchedule;
  $('#fSched').onchange = () => {
    const picked = schedules.find(x => String(x.id) === String($('#fSched').value));
    if (picked && picked.mode === 'flexible' && $('#fType').value === 'regular') {
      $('#fType').value = 'parttime'; // flexible = part-time automatically
    }
    if (picked && picked.mode === 'guard' && $('#fType').value !== 'guard') {
      $('#fType').value = 'guard'; // guard shift = guard automatically
    }
    syncTypeSchedule();
  };
  syncTypeSchedule();
  const showPhoto = () => {
    $('#fPhotoPreview').innerHTML = photo
      ? `<img class="avatar avatar-img photo-preview" src="${esc(photo)}" alt="">`
      : `<span class="avatar photo-preview">${initials($('#fName').value || '?')}</span>`;
    $('#fPhotoRemove').style.display = photo ? 'inline-block' : 'none';
  };
  $('#fPhoto').onchange = async ev => {
    const file = ev.target.files[0];
    if (!file) return;
    try { photo = await photoToDataUrl(file); showPhoto(); }
    catch (err) { showPosError(err.message); }
  };
  $('#fPhotoRemove').onclick = () => { photo = null; $('#fPhoto').value = ''; showPhoto(); };
  $('#empSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      const body = { employee_no: $('#fNo').value, name: $('#fName').value,
        department_id: $('#fDept').value || null, type: $('#fType').value, schedule_id: $('#fSched').value ? Number($('#fSched').value) : null,
        class_blocks: $('#fType').value === 'parttime' ? classBlocks : [],
        position: $('#fPosition').value, photo };
      await api(isEdit ? `/api/employees/${e.id}` : '/api/employees', { method: isEdit ? 'PUT' : 'POST', body });
      hideModal(); toast('Employee saved.'); refreshEmployeesInPlace();
    } catch (err) { showPosError(err.message); }
  }, 'Saving…');
}

// Dedicated part-time class schedule declaration (fix #23): Admin +
// Superuser only, from the ⋮ menu / profile. Sun–Sat blocks, copy
// Monday, weekly total. This is the main path; the Add/Edit form
// editor (Superuser) writes the same declaration.
function declareClassScheduleModal(id) {
  const emp = empById[id];
  if (!emp) return;
  if (emp.type !== 'parttime') { toast('Class schedule declaration is for part-time employees only.'); return; }
  let ptBlocks = (emp.class_blocks || []).map(b => ({
    weekday: Number(b.weekday), start_time: b.start_time, end_time: b.end_time }));
  const PT_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  showModal(`
    <h3>Declare Class Schedule</h3>
    <p class="sub"><b>${esc(emp.name)}</b> · ${esc(emp.employee_no)} · Part-time — declare class blocks per day, e.g. Mon 9:00 AM–12:00 PM, 2:00–3:00 PM, 4:00–5:00 PM, 6:00–7:00 PM. No class that day = not absent. <b id="ptTotal"></b></p>
    <div class="err" id="ptErr"></div>
    <div id="ptEditor"></div>
    <button type="button" class="ghost mini" id="ptCopyMon" style="margin-top:8px">Copy Monday to Tue–Sat</button>
    <div class="row" style="margin-top:14px"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="ptSave">Save Class Schedule</button></div>`, true);
  const showErr = msg => { const b = $('#ptErr'); b.textContent = msg; b.style.display = msg ? 'block' : 'none'; };
  const renderPt = () => {
    const wrap = $('#ptEditor');
    if (!wrap) return;
    wrap.innerHTML = PT_DAYS.map((day, d) => {
      const dayBlocks = ptBlocks.map((b, i) => ({ ...b, i })).filter(b => b.weekday === d);
      return `<div class="class-day"><span class="class-day-name">${day}</span>
        <span class="class-blocks">${dayBlocks.length ? dayBlocks.map(b => `
          <span class="class-block">
            <input type="time" data-block="${b.i}" data-field="start_time" value="${b.start_time}" aria-label="${day} class start">
            <span>–</span>
            <input type="time" data-block="${b.i}" data-field="end_time" value="${b.end_time}" aria-label="${day} class end">
            <button type="button" class="ghost mini" data-remove="${b.i}" title="Remove block" aria-label="Remove ${day} block">✕</button>
          </span>`).join('') : '<span class="small">No class</span>'}</span>
        <button type="button" class="ghost mini" data-addday="${d}">+ Add block</button>
      </div>`;
    }).join('');
    const mins = ptBlocks.reduce((sum, b) => {
      const [sh, sm] = b.start_time.split(':').map(Number);
      const [eh, em] = b.end_time.split(':').map(Number);
      return sum + Math.max(0, (eh * 60 + em) - (sh * 60 + sm));
    }, 0);
    const totalEl = $('#ptTotal');
    if (totalEl) totalEl.textContent = ptBlocks.length
      ? `Total: ${Math.round(mins / 60 * 100) / 100}h/week` : '';
    wrap.querySelectorAll('input[data-block]').forEach(input => {
      input.onchange = () => { ptBlocks[Number(input.dataset.block)][input.dataset.field] = input.value; renderPt(); };
    });
    wrap.querySelectorAll('[data-remove]').forEach(btn => {
      btn.onclick = () => { ptBlocks.splice(Number(btn.dataset.remove), 1); renderPt(); };
    });
    wrap.querySelectorAll('[data-addday]').forEach(btn => {
      btn.onclick = () => {
        ptBlocks.push({ weekday: Number(btn.dataset.addday), start_time: '09:00', end_time: '12:00' });
        ptBlocks.sort((a, b) => a.weekday - b.weekday || a.start_time.localeCompare(b.start_time));
        renderPt();
      };
    });
  };
  renderPt();
  $('#ptCopyMon').onclick = () => {
    const mon = ptBlocks.filter(b => b.weekday === 1);
    if (!mon.length) return showErr('Add Monday class blocks first, then copy them.');
    ptBlocks = ptBlocks.filter(b => b.weekday === 0 || b.weekday === 1);
    for (let d = 2; d <= 6; d++) {
      for (const b of mon) ptBlocks.push({ weekday: d, start_time: b.start_time, end_time: b.end_time });
    }
    ptBlocks.sort((a, b) => a.weekday - b.weekday || a.start_time.localeCompare(b.start_time));
    renderPt();
    toast('Monday schedule copied to Tuesday–Saturday.');
  };
  $('#ptSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      const out = await api(`/api/employees/${id}/class-schedule`,
        { method: 'PUT', body: { class_blocks: ptBlocks } });
      if (empById[id]) empById[id].class_blocks = out.class_blocks;
      hideModal();
      toast(`Class schedule saved for ${emp.name}.`);
      refreshEmployeesInPlace();
    } catch (err) { showErr(err.message); }
  }, 'Saving…');
}
function downloadParttimeScheduleTemplate() {
  const csv = 'employee_no,day,start,end\n' +
    'EXAMPLE-002,Mon,09:00,12:00\nEXAMPLE-002,Mon,14:00,15:00\n' +
    'EXAMPLE-002,Mon,16:00,17:00\nEXAMPLE-002,Mon,18:00,19:00\n' +
    'EXAMPLE-002,Wed,09:00,12:00\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'parttime-schedules-template.csv'; a.click();
  URL.revokeObjectURL(a.href);
}
// Upload part-time schedules CSV (fix #23): browse/drag-drop, preview
// counts, confirm replaces declared schedule per employee in file.
function parttimeScheduleCsvModal() {
  showModal(`
    <h3>Upload Part-time Schedules (CSV)</h3>
    <p class="sub">One row per class block: <b>employee_no,day,start,end</b> — e.g. 6869,Mon,09:00,12:00 and 6869,Mon,14:00,15:00. Uploading <b>replaces</b> the declared schedule of each part-time employee in the file.</p>
    <div class="err" id="ptCsvErr"></div>
    <div class="csv-drop" id="ptCsvDrop">
      <b>Drag &amp; drop your CSV here</b>
      <span>or browse your files to find it</span>
      <button type="button" class="btn csv-browse" id="ptCsvBrowse">Browse CSV File</button>
      <input type="file" id="ptCsvFile" accept=".csv,text/csv" hidden>
    </div>
    <div id="ptCsvPreview"></div>
    <div class="csv-template-row"><span>Need the format?</span>
      <button type="button" class="ghost mini" onclick="downloadParttimeScheduleTemplate()">Download CSV Template</button></div>
    <div class="row" style="margin-top:8px"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="ptCsvBtn" disabled>Replace Schedules</button></div>`, true);
  let csvText = '', csvName = '';
  const drop = $('#ptCsvDrop'), input = $('#ptCsvFile');
  const showErr = msg => { const b = $('#ptCsvErr'); b.textContent = msg; b.style.display = msg ? 'block' : 'none'; };
  const renderPreview = () => {
    $('#ptCsvBtn').disabled = !csvText;
    if (!csvText) { $('#ptCsvPreview').innerHTML = ''; return; }
    const lines = csvText.split(/\r?\n/).filter(l => l.trim());
    const rows = lines.slice(1);
    const emps = new Set(rows.map(l => (l.split(',')[0] || '').trim()).filter(Boolean));
    $('#ptCsvPreview').innerHTML = `<div class="csv-file">
      <div><b>${esc(csvName)}</b><span>${rows.length} class block row(s) for ${emps.size} employee(s) — their declared schedules will be replaced</span></div>
      <div class="csv-file-actions">
        <button type="button" class="ghost mini" id="ptCsvChange">Change file</button>
        <button type="button" class="ghost mini" id="ptCsvRemove">Remove</button>
      </div></div>
      <pre class="csv-preview">${esc(lines.slice(0, 5).join('\n'))}</pre>`;
    $('#ptCsvChange').onclick = () => input.click();
    $('#ptCsvRemove').onclick = () => { csvText = ''; csvName = ''; input.value = ''; showErr(''); renderPreview(); };
  };
  const acceptFile = file => {
    if (!file) return;
    if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') {
      showErr('Please choose a .csv file.'); toast('Please choose a .csv file.'); return;
    }
    const reader = new FileReader();
    reader.onload = () => { csvText = String(reader.result || ''); csvName = file.name; showErr(''); renderPreview(); };
    reader.onerror = () => showErr('Could not read that file.');
    reader.readAsText(file);
  };
  $('#ptCsvBrowse').onclick = () => input.click();
  input.onchange = () => acceptFile(input.files[0]);
  ['dragenter', 'dragover'].forEach(evName => drop.addEventListener(evName, ev => {
    ev.preventDefault(); drop.classList.add('dragover');
  }));
  ['dragleave', 'drop'].forEach(evName => drop.addEventListener(evName, ev => {
    ev.preventDefault(); drop.classList.remove('dragover');
  }));
  drop.addEventListener('drop', ev => acceptFile(ev.dataTransfer.files && ev.dataTransfer.files[0]));
  $('#ptCsvBtn').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      if (!csvText.trim()) return showErr('Choose a CSV file first.');
      const out = await api('/api/employees/class-schedules/import',
        { method: 'POST', body: { csv: csvText } });
      refreshEmployeesInPlace();
      showModal(`
        <h3>Part-time Schedules Result</h3>
        <p class="sub">Applied to <b>${out.applied.length}</b> employee(s)${out.skipped.length ? `, skipped <b>${out.skipped.length}</b>` : ''}.</p>
        ${out.applied.length ? `<div class="feed" style="max-height:200px;overflow:auto">${out.applied.map(x =>
          `<div class="item"><div><b>${esc(x.name)} (${esc(x.employee_no)})</b><span>${x.blocks} class block(s) declared</span></div></div>`).join('')}</div>` : ''}
        ${out.skipped.length ? `<div class="feed" style="max-height:200px;overflow:auto;margin-top:8px">${out.skipped.map(x =>
          `<div class="item"><div><b>${esc(x.employee_no)}</b><span>${esc(x.reason)}</span></div></div>`).join('')}</div>` : ''}
        <div class="row" style="margin-top:16px"><button class="btn" onclick="hideModal()">Done</button></div>`);
    } catch (err) { showErr(err.message); }
  }, 'Uploading…');
}
function downloadCsvTemplate() {
  const csv = 'employee_no,name,department,type,schedule,position,class_schedule\n' +
    'EXAMPLE-001,EXAMPLE Dela Cruz Juan,College,regular,College,Instructor,\n' +
    'EXAMPLE-002,EXAMPLE Part Timer,College,parttime,,Instructor,"Mon 09:00-12:00,14:00-15:00; Wed 09:00-12:00"\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'employees-template.csv'; a.click();
  URL.revokeObjectURL(a.href);
}
// Bulk tab wiring: Browse CSV File (native file picker) or drag-and-drop, preview.
function wireBulkCsv() {
  let csvFileText = '', csvFileName = '';
  const drop = $('#csvDrop'), input = $('#impFile');
  const showImpError = msg => { const b = $('#impErr'); b.textContent = msg; b.style.display = msg ? 'block' : 'none'; };
  const renderPreview = () => {
    $('#impBtn').disabled = !csvFileText;
    if (!csvFileText) { $('#csvPreview').innerHTML = ''; return; }
    const lines = csvFileText.split(/\r?\n/).filter(l => l.trim());
    const rows = Math.max(0, lines.length - 1);
    $('#csvPreview').innerHTML = `<div class="csv-file">
      <div><b>${esc(csvFileName)}</b><span>${rows} employee row(s) ready to import</span></div>
      <div class="csv-file-actions">
        <button type="button" class="ghost mini" id="csvChange">Change file</button>
        <button type="button" class="ghost mini" id="csvRemove">Remove</button>
      </div></div>
      <pre class="csv-preview">${esc(lines.slice(0, 4).join('\n'))}</pre>`;
    $('#csvChange').onclick = () => input.click();
    $('#csvRemove').onclick = () => {
      csvFileText = ''; csvFileName = ''; input.value = ''; showImpError(''); renderPreview();
    };
  };
  const acceptFile = file => {
    if (!file) return;
    if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') {
      showImpError('Please choose a .csv file.'); toast('Please choose a .csv file.'); return;
    }
    const reader = new FileReader();
    reader.onload = () => { csvFileText = String(reader.result || ''); csvFileName = file.name; showImpError(''); renderPreview(); };
    reader.onerror = () => showImpError('Could not read that file.');
    reader.readAsText(file);
  };
  $('#csvBrowse').onclick = () => input.click();
  input.onchange = () => acceptFile(input.files[0]);
  ['dragenter', 'dragover'].forEach(evName => drop.addEventListener(evName, ev => {
    ev.preventDefault(); drop.classList.add('dragover');
  }));
  ['dragleave', 'drop'].forEach(evName => drop.addEventListener(evName, ev => {
    ev.preventDefault(); drop.classList.remove('dragover');
  }));
  drop.addEventListener('drop', ev => acceptFile(ev.dataTransfer.files && ev.dataTransfer.files[0]));
  $('#impBtn').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      const csv = csvFileText;
      if (!csv.trim()) return showImpError('Choose a CSV file first.');
      const out = await api('/api/employees/import', { method: 'POST', body: { csv } });
      refreshEmployeesInPlace(); // refresh the list behind the result modal
      showModal(`
        <h3>Import Result</h3>
        <p class="sub">Created <b>${out.created}</b> employee(s)${out.skipped.length ? `, skipped <b>${out.skipped.length}</b>` : ''}.</p>
        ${out.skipped.length ? `<div class="feed" style="max-height:260px;overflow:auto">${out.skipped.map(x =>
          `<div class="item"><div><b>${esc(x.employee_no)}</b><span>${esc(x.reason)}</span></div></div>`).join('')}</div>`
          : '<div class="empty">No rows skipped. 🎉</div>'}
        <div class="row" style="margin-top:16px"><button class="btn" onclick="hideModal()">Done</button></div>`);
    } catch (err) { showImpError(err.message); }
  }, 'Importing…');
}
// QR card: just the QR + employee data in small professional type.
// No logo, no school header, no photo. Styles: batch-1 CSS (fix #2 section).
function qrCardHtml(c) {
  const e = c.employee;
  const meta = [e.department, typeLabel(e.type)].filter(Boolean).join(' · ');
  return `<div class="qrcard">
    <img class="qr-img" src="${c.qrDataUrl}" alt="QR code">
    <div class="qr-name">${esc(e.name)}</div>
    <div class="qr-meta qr-no">${esc(e.employee_no)}</div>
    <div class="qr-meta">${esc(meta)}</div>
    ${e.position ? `<div class="qr-meta">${esc(e.position)}</div>` : ''}
  </div>`;
}
async function qrModal(id, btn) {
  const emp = empById[id];
  const ok = await confirmDialog({ title: emp && emp.has_qr ? 'Generate new QR?' : 'Generate QR?',
    message: emp && emp.has_qr
      ? 'Generate a new QR for this employee? Any previously printed card will stop working for attendance and QR log in.'
      : 'Generate a QR card for this employee?',
    confirmText: 'Generate QR' });
  if (!ok) return;
  generateQr(id, btn);
}
async function generateQr(id, btn) {
  try {
    const out = await withBusy(btn, () => api(`/api/employees/${id}/qr`, { method: 'POST' }), 'Generating…');
    if (empById[id]) { empById[id].has_qr = true; empById[id].qr_viewable = true; }
    showModal(`
      <h3 style="text-align:center">QR Card</h3><p class="sub" style="text-align:center">This is the current QR. View or print it again anytime from the ⋮ menu — viewing does not change it.<br><b>Treat this QR card like a password — anyone holding it can log in as the linked account. Keep it private; regenerate it if it is lost or shared.</b></p>
      <div id="qrSingleCard">${qrCardHtml(out)}</div>
      <div class="row" style="margin-top:14px"><button class="ghost" onclick="hideModal()">Close</button>
      <button class="btn" onclick="printSingleQr()">Print</button></div>`);
  } catch (e) { toast(e.message); }
}
// View the EXISTING QR (fix #5) — never regenerates, card stays valid.
async function viewQrModal(id, btn) {
  try {
    const out = await withBusy(btn, () => api(`/api/employees/${id}/qr`), 'Loading…');
    showModal(`
      <h3 style="text-align:center">QR Card</h3><p class="sub" style="text-align:center">This is the current QR — viewing/printing it does not change it.<br><b>Treat this QR card like a password — anyone holding it can log in as the linked account. Keep it private; regenerate it if it is lost or shared.</b></p>
      <div id="qrSingleCard">${qrCardHtml(out)}</div>
      <div class="row" style="margin-top:14px"><button class="ghost" onclick="hideModal()">Close</button>
      <button class="btn" onclick="printSingleQr()">Print</button></div>`);
  } catch (e) {
    // 'Not found.' is the generic API 404: the View QR endpoint does not
    // exist on the running backend (old src\ / server not restarted).
    // Legacy QR (issued before View QR) or encryption key changed keep
    // their own messages. Either way, offer regenerate right here.
    const msg = e.message === 'Not found.'
      ? 'The backend is outdated (View QR endpoint missing). Replace the src folder from the latest zip and restart the server, then generate the QR once more.'
      : e.message;
    showModal(`
      <h3>QR cannot be shown yet</h3><p class="sub">${esc(msg)}</p>
      <div class="row" style="margin-top:14px"><button class="ghost" onclick="hideModal()">Cancel</button>
      <button class="btn" id="viewQrRegen">Generate New QR</button></div>`);
    $('#viewQrRegen').onclick = ev => generateQr(id, ev.currentTarget);
  }
}
// Print ONLY the single QR card: clone it into #printArea and let print CSS
// hide everything else while body.printing-qr is set.
function printSingleQr() {
  const card = $('#qrSingleCard');
  if (!card) return;
  $('#printArea').innerHTML = card.innerHTML;
  document.body.classList.add('printing-qr');
  const cleanup = () => {
    document.body.classList.remove('printing-qr');
    $('#printArea').innerHTML = '';
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  window.print();
  setTimeout(cleanup, 60000);
}
// Bulk Create QR (fix #46): many employees at once, but ONLY those
// with no QR yet — existing QRs are never regenerated (printed cards
// keep working). Scope: all active without QR, or the ticked rows.
// Sent in chunks of 50 with a progress bar; result offers printing
// just the newly created cards.
async function bulkCreateQrModal(btn) {
  const selectedIds = [...document.querySelectorAll('.empCheck:checked')]
    .map(c => Number(c.value));
  let actives;
  try {
    actives = await withBusy(btn,
      () => api('/api/employees?lite=1&status=active'), 'Checking…');
  } catch (e) { return toast(e.message); }
  const missing = actives.filter(e => !e.has_qr);
  const selectedMissing = actives.filter(e => selectedIds.includes(e.id) && !e.has_qr);
  const selectedExisting = selectedIds.length - selectedMissing.length;
  if (!missing.length) {
    return toast('All active employees already have a QR. Nothing to create.');
  }
  showModal(`
    <h3>Bulk Create QR</h3>
    <p class="sub">Creates QR cards only for active employees who have <b>none yet</b>.
      Existing QRs are never regenerated — cards already handed out keep working. Treat each QR card like a password: anyone holding it can log in as the linked account.</p>
    <label class="check-row"><input type="radio" name="bulkQrScope" value="all" checked>
      All active employees without QR <b>(${missing.length})</b></label>
    <label class="check-row"><input type="radio" name="bulkQrScope" value="selected"
      ${selectedIds.length ? '' : 'disabled'}>
      Selected employees only <b>(${selectedMissing.length} without QR${selectedExisting ? `, ${selectedExisting} already have one` : ''})</b>${selectedIds.length ? '' : ' — tick rows first'}</label>
    <div class="row" style="margin-top:16px">
      <button class="ghost" onclick="hideModal()">Cancel</button>
      <button class="btn" id="bulkQrCreate">Create QR Cards</button>
    </div>`);
  $('#bulkQrCreate').onclick = () => {
    const scope = document.querySelector('input[name="bulkQrScope"]:checked').value;
    const ids = scope === 'selected' ? selectedIds : missing.map(e => e.id);
    if (!ids.length) return toast('No selected employee needs a QR.');
    runBulkCreateQr(ids);
  };
}
async function runBulkCreateQr(ids) {
  const cards = [];
  let skippedExisting = 0, skippedInactive = 0, skippedNotFound = 0, doneCount = 0;
  const paint = () => {
    const pct = ids.length ? Math.round(doneCount / ids.length * 100) : 100;
    showModal(`
      <h3>Creating QR Cards…</h3>
      <p class="sub">${doneCount} of ${ids.length} employee(s) checked · ${cards.length} created so far</p>
      <div class="bulk-qr-progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
        <div style="width:${pct}%"></div></div>
      <p class="small" style="margin-top:10px">Existing QRs are skipped, never changed. Please wait…</p>`);
  };
  paint();
  try {
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      const out = await api('/api/employees/qr/bulk-create',
        { method: 'POST', body: { ids: chunk } });
      cards.push(...(out.cards || []));
      skippedExisting += out.skipped_existing || 0;
      skippedInactive += out.skipped_inactive || 0;
      skippedNotFound += out.skipped_not_found || 0;
      doneCount += chunk.length;
      paint();
    }
  } catch (e) {
    // Partial progress is real: created QRs stay created. Show what
    // finished so the new cards can still be printed.
    showModal(`
      <h3>Bulk Create QR stopped</h3>
      <p class="sub">${esc(e.message)}</p>
      <p class="sub">Created <b>${cards.length}</b> QR card(s) before the error — those stay valid.
        Run Bulk Create QR again to continue with the rest.</p>
      <div class="row" style="margin-top:16px">
        <button class="ghost" onclick="hideModal()">Close</button>
        ${cards.length ? '<button class="btn" id="bulkQrPrint">Print New QR Cards</button>' : ''}
      </div>`);
    if (cards.length) $('#bulkQrPrint').onclick = () => { hideModal(); showQrPrintPage({ cards }); };
    refreshEmployeesInPlace();
    return;
  }
  toast(`Bulk Create QR done: ${cards.length} created.`);
  showModal(`
    <h3>Bulk Create QR Result</h3>
    <p class="sub">Created <b>${cards.length}</b> new QR card(s)${skippedExisting ? ` · skipped <b>${skippedExisting}</b> who already have a QR (unchanged)` : ''}${skippedInactive ? ` · skipped <b>${skippedInactive}</b> inactive` : ''}${skippedNotFound ? ` · <b>${skippedNotFound}</b> not found` : ''}.</p>
    <div class="row" style="margin-top:16px">
      <button class="ghost" onclick="hideModal()">Close</button>
      ${cards.length ? '<button class="btn" id="bulkQrPrint">Print New QR Cards</button>' : ''}
    </div>`);
  if (cards.length) $('#bulkQrPrint').onclick = () => { hideModal(); showQrPrintPage({ cards }); };
  refreshEmployeesInPlace();
}
async function printQrSelected(btn) {
  const ids = [...document.querySelectorAll('.empCheck:checked')].map(c => Number(c.value));
  if (!ids.length) return toast('Select employees first (checkboxes).');
  const viewable = ids.filter(id => empById[id] && empById[id].qr_viewable).length;
  const fresh = ids.length - viewable;
  const ok = await confirmDialog({ title: 'Print QR cards?',
    message: fresh === 0
      ? `Print the existing QR card(s) for ${ids.length} employee(s) as-is? Nothing changes — cards already handed out keep working.`
      : `${viewable} existing QR(s) will be printed as-is; ${fresh} new QR(s) will be generated — previously printed cards for those ${fresh} will stop working.`,
    confirmText: 'Print Cards' });
  if (!ok) return;
  let out;
  try { out = await withBusy(btn, () => api('/api/employees/qr/print', { method: 'POST', body: { ids } }), 'Preparing…'); }
  catch (e) { return toast(e.message); }
  showQrPrintPage(out);
}
async function printQrAllActive(btn) {
  let all;
  try { all = await withBusy(btn, () => api('/api/employees'), 'Checking…'); }
  catch (e) { return toast(e.message); }
  const actives = all.filter(e => e.active);
  if (!actives.length) return toast('No active employees to print.');
  const viewable = actives.filter(e => e.qr_viewable).length;
  const fresh = actives.length - viewable;
  const ok = await confirmDialog({ title: 'Print all active QR cards?',
    message: fresh === 0
      ? `Print the existing QR cards for all ${actives.length} active employee(s) as-is? Nothing changes — cards already handed out keep working.`
      : `${viewable} existing QR(s) will be printed as-is; ${fresh} new QR(s) will be generated — previously printed cards for those ${fresh} will stop working.`,
    confirmText: 'Print Cards' });
  if (!ok) return;
  let out;
  try { out = await withBusy(btn, () => api('/api/employees/qr/print', { method: 'POST', body: { all_active: true } }), 'Preparing…'); }
  catch (e) { return toast(e.message); }
  showQrPrintPage(out);
}
function showQrPrintPage(out) {
  $('#main').innerHTML = `
    <div class="topbar"><div><div class="date">A4 · cut along cards</div><h2>Print QR Cards</h2></div>
      <div><label style="display:inline;text-transform:none;letter-spacing:0">Cards per page
      <input id="perPage" type="number" value="10" min="1" max="30" style="width:70px;display:inline-block"></label>
      <button class="ghost" onclick="go('employees')">Back</button> <button class="btn" onclick="window.print()">Print</button></div></div>
    <div id="qrPages"></div>`;
  const renderPages = () => {
    const n = Math.min(30, Math.max(1, Number($('#perPage').value) || 10));
    const cols = n <= 2 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : n <= 16 ? 4 : 5;
    const rows = Math.ceil(n / cols);
    let html = '';
    for (let i = 0; i < out.cards.length; i += n) {
      const chunk = out.cards.slice(i, i + n);
      // Scale the QR image so a full page of cards fits A4 height.
      // Card = QR + small text only (no logo/photo rows): overhead covers
      // card padding + name/employee-no/department/position lines + grid gap.
      // Width caps keep the QR inside its column at each column count.
      const overhead = 100;
      const imgPx = Math.max(56, Math.min([280, 240, 190, 135, 100][cols - 1], Math.floor(900 / rows) - overhead));
      html += `<div class="qr-page" style="--qr-cols:${cols};--qr-img:${imgPx}px">` +
        chunk.map(qrCardHtml).join('') + '</div>';
    }
    $('#qrPages').innerHTML = html || '<div class="card empty">No active employees selected.</div>';
  };
  $('#perPage').oninput = renderPages; renderPages();
}

