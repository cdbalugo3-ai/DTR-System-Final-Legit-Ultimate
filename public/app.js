'use strict';
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let token = localStorage.getItem('dtr_token') || null;
let me = JSON.parse(localStorage.getItem('dtr_user') || 'null');
let needsSetup = false;
let departments = [];
let camStream = null, camTimer = null, scanBusy = false;

async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch (e) {
    throw new Error('Cannot reach the server. Check your connection and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // A 401 with a token means the session is gone — back to login.
    // keepSession is for password re-verification, where 401 = wrong password.
    if (res.status === 401 && token && !opts.keepSession) expireSession();
    throw new Error(data.error || 'Request failed (' + res.status + ')');
  }
  return data;
}
function expireSession() {
  if (!token) return;
  stopDashboardRefresh();
  token = null; me = null;
  localStorage.removeItem('dtr_token'); localStorage.removeItem('dtr_user');
  hideModal(); closeDialog(); closeTerminal();
  $('#app').style.display = 'none';
  needsSetup = false;
  $('#confirmField').style.display = 'none';
  $('#loginTitle').textContent = 'Welcome back';
  $('#loginSub').textContent = 'Sign in with your Admin or Guard account.';
  $('#loginBtn').textContent = 'Sign In';
  const errBox = $('#loginErr');
  errBox.textContent = 'Session expired. Please sign in again.';
  errBox.style.display = 'block';
  $('#login').style.display = 'flex';
}
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.style.display = 'block';
  clearTimeout(t._h); t._h = setTimeout(() => t.style.display = 'none', 3400);
}
function initials(name) { return name.split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase(); }
function todayStr() { return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' }); }
function typeLabel(t) { return { regular: 'Regular', parttime: 'Part-time', guard: 'Guard' }[t] || t; }
function schedLabel(e) { return e.schedule === 'hs' ? '7–12 / 1–5' : e.schedule === 'college' ? '8–12 / 1–5' : 'Flexible'; }
function statusTag(s) {
  const map = { present: ['Present', 't-grn'], absent: ['Absent', 't-red'], late: ['Late', 't-amb'],
    incomplete: ['Incomplete', 't-gry'], weekend: ['Weekend', 't-gry'], holiday: ['Holiday', 't-gry'],
    no_log: ['No log', 't-gry'], not_yet: ['Not yet', 't-gry'], scheduled: ['—', 't-gry'] };
  const [label, cls] = map[s] || [s, 't-gry'];
  return `<span class="tag ${cls}">${label}</span>`;
}
function avatarHtml(e) {
  return e.photo
    ? `<img class="avatar avatar-img" src="${esc(e.photo)}" alt="">`
    : `<div class="avatar">${initials(e.name)}</div>`;
}
function pagerHtml(page, total, perPage) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  return `<div class="pager"><button class="ghost mini" id="pgPrev" ${page <= 1 ? 'disabled' : ''}>← Prev</button>
    <span>Page ${page} of ${pages} · ${total} total</span>
    <button class="ghost mini" id="pgNext" ${page >= pages ? 'disabled' : ''}>Next →</button></div>`;
}
function restoreSearchFocus(id) {
  const el = $(id);
  if (!el) return;
  el.focus();
  try { el.setSelectionRange(el.value.length, el.value.length); } catch (e) { /* not a text input */ }
}
// Disable a save/submit button while its action runs, restore it after.
// Guards double-clicks; safe if the button is re-rendered away meanwhile.
async function withBusy(btn, fn, busyLabel = 'Please wait…') {
  if (!btn) return fn();
  if (btn.disabled) return;
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = busyLabel;
  try { return await fn(); }
  finally { btn.disabled = false; btn.textContent = label; }
}
function modalOpen() {
  return Boolean(($('#modal') && $('#modal').innerHTML) || ($('#dialog') && $('#dialog').innerHTML));
}

// ---------- styled dialogs (replace native browser dialogs) ----------
function showDialog(html) {
  $('#dialog').innerHTML = `<div class="dialog-overlay"><div class="modal-card dialog-card">${html}</div></div>`;
}
function closeDialog() { $('#dialog').innerHTML = ''; }
function confirmDialog({ title, message, confirmText = 'Confirm', danger = false }) {
  return new Promise(resolve => {
    showDialog(`<h3>${esc(title)}</h3><p class="sub" style="margin-bottom:22px">${esc(message)}</p>
      <div class="row"><button class="ghost" id="dlgCancel">Cancel</button>
      <button class="btn" id="dlgOk" ${danger ? 'style="background:var(--red)"' : ''}>${esc(confirmText)}</button></div>`);
    const done = v => { closeDialog(); resolve(v); };
    $('#dlgCancel').onclick = () => done(false);
    $('#dlgOk').onclick = () => done(true);
    $('.dialog-overlay').onclick = e => { if (e.target.classList.contains('dialog-overlay')) done(false); };
    (danger ? $('#dlgCancel') : $('#dlgOk')).focus();
  });
}
function inputDialog({ title, label, value = '', confirmText = 'Save' }) {
  return new Promise(resolve => {
    showDialog(`<h3>${esc(title)}</h3><div class="err" id="dlgErr"></div>
      <div class="field"><label>${esc(label)}</label><input id="dlgInput" value="${esc(value)}"></div>
      <div class="row"><button class="ghost" id="dlgCancel">Cancel</button>
      <button class="btn" id="dlgOk">${esc(confirmText)}</button></div>`);
    const input = $('#dlgInput');
    const done = v => { closeDialog(); resolve(v); };
    const submit = () => {
      const v = input.value.trim();
      if (!v) { const b = $('#dlgErr'); b.textContent = label + ' is required.'; b.style.display = 'block'; input.focus(); return; }
      done(v);
    };
    $('#dlgCancel').onclick = () => done(null);
    $('#dlgOk').onclick = submit;
    input.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
    $('.dialog-overlay').onclick = e => { if (e.target.classList.contains('dialog-overlay')) done(null); };
    input.focus(); input.select();
  });
}

// ---------- login / setup ----------
async function init() {
  const st = await api('/api/auth/status').catch(() => ({ needsSetup: false }));
  needsSetup = st.needsSetup;
  if (needsSetup) {
    $('#loginTitle').textContent = 'Create Admin account';
    $('#loginSub').textContent = 'First open — create the administrator account. No default password.';
    $('#loginBtn').textContent = 'Create Admin & Sign In';
    $('#confirmField').style.display = 'block';
    $('#loginPass').autocomplete = 'new-password';
  }
  if (token && me && !needsSetup) enterApp();
  else { $('#login').style.display = 'flex'; }
}
let loginBusy = false;
$('#loginBtn').onclick = async () => {
  if (loginBusy) return;
  const username = $('#loginUser').value.trim(), password = $('#loginPass').value;
  const errBox = $('#loginErr'); errBox.style.display = 'none';
  if (needsSetup && password !== $('#loginConfirm').value) {
    errBox.textContent = 'Passwords do not match.'; errBox.style.display = 'block';
    $('#loginConfirm').focus(); return;
  }
  loginBusy = true;
  const btn = $('#loginBtn'); let label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Please wait…';
  try {
    const body = needsSetup ? { username, password, confirm_password: $('#loginConfirm').value } : { username, password };
    const out = await api(needsSetup ? '/api/auth/setup' : '/api/auth/login', { method: 'POST', body });
    token = out.token; me = out.user;
    localStorage.setItem('dtr_token', token); localStorage.setItem('dtr_user', JSON.stringify(me));
    if (needsSetup) {
      needsSetup = false;
      $('#confirmField').style.display = 'none';
      $('#loginTitle').textContent = 'Welcome back';
      $('#loginSub').textContent = 'Sign in with your Admin or Guard account.';
      label = 'Sign In';
    }
    enterApp();
  } catch (e) { errBox.textContent = e.message; errBox.style.display = 'block'; }
  finally { loginBusy = false; btn.disabled = false; btn.textContent = label; }
};
['loginUser', 'loginPass', 'loginConfirm'].forEach(id =>
  $('#' + id).addEventListener('keydown', e => { if (e.key === 'Enter') $('#loginBtn').click(); }));
document.querySelectorAll('.pw-toggle').forEach(b => b.onclick = () => {
  const input = $('#' + b.dataset.target);
  input.type = input.type === 'password' ? 'text' : 'password';
  b.textContent = input.type === 'password' ? 'Show' : 'Hide';
  input.focus();
});
$('#logoutBtn').onclick = () => {
  stopDashboardRefresh();
  token = null; me = null;
  localStorage.removeItem('dtr_token'); localStorage.removeItem('dtr_user');
  closeTerminal(); $('#app').style.display = 'none'; $('#login').style.display = 'flex';
};
function enterApp() {
  $('#login').style.display = 'none';
  $('#whoName').textContent = me.username;
  $('#whoRole').textContent = me.role === 'admin' ? 'Administrator' : 'Guard';
  $('#whoAvatar').textContent = initials(me.username);
  if (me.role === 'guard') { openTerminal(true); return; }
  $('#app').style.display = 'grid';
  go('dashboard');
  refreshSideGuard();
}
async function refreshSideGuard() {
  try {
    const s = await api('/api/scan/status');
    $('#sideGuard').textContent = 'Guard on duty: ' + (s.guardOnDuty ? s.guardOnDuty.name : '—');
  } catch (e) { /* ignore */ }
}

// ---------- router ----------
let currentPage = 'dashboard';
let dashboardTimer = null;
function stopDashboardRefresh() {
  if (dashboardTimer) { clearInterval(dashboardTimer); dashboardTimer = null; }
}
document.querySelectorAll('.nav[data-p]').forEach(n => n.onclick = () => go(n.dataset.p));
function go(page) {
  currentPage = page;
  stopDashboardRefresh(); // renderDashboard re-arms it; other pages stay stopped
  document.querySelectorAll('.nav').forEach(n => n.classList.toggle('on', n.dataset.p === page));
  renderPage({ dashboard: renderDashboard, employees: renderEmployees, attendance: renderAttendance,
     dtr: renderDtr, settings: renderSettings }[page] || renderDashboard);
}
// Every page render goes through here: a failed load shows an error card
// with Retry instead of getting stuck on Loading… or rejecting unhandled.
async function renderPage(fn) {
  try { await fn(); }
  catch (e) {
    if (!token) return; // session expired — login screen already shown
    $('#main').innerHTML = `<div class="card empty error-card">
      <h3>Something went wrong</h3><p class="sub">${esc(e.message)}</p>
      <button class="btn" id="retryBtn">Retry</button></div>`;
    $('#retryBtn').onclick = () => renderPage(fn);
  }
}
function loading() { $('#main').innerHTML = '<div class="card empty">Loading…</div>'; }

// ---------- dashboard ----------
function dashboardToAttendance(status, search) {
  attFilter = { date: todayStr(), search: search || '', status: status || '', department_id: '' };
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
    { done: setup.guardAccounts > 0, label: 'Create a guard account', hint: 'Links to a Guard-type employee', page: 'settings', btn: 'Open Settings' },
    { done: setup.holidays > 0, label: 'Set holidays & breaks', hint: 'So break days never count as absent', page: 'settings', btn: 'Open Settings' },
  ];
  if (steps.every(x => x.done)) return '';
  return `<div class="card setup-card"><h3>Getting started</h3><p class="sub">Finish setup — this card disappears when all steps are done.</p>
    ${steps.map((x, i) => `<div class="setup-step${x.done ? ' done' : ''}">
      <span class="mark">${x.done ? '✓' : i + 1}</span>
      <div><b>${x.label}</b><span>${esc(x.hint)}</span></div>
      ${x.done ? '' : `<button class="ghost mini" onclick="go('${x.page}')">${x.btn}</button>`}
    </div>`).join('')}</div>`;
}
async function renderDashboard(silent) {
  if (!silent) loading();
  const d = await api('/api/dashboard');
  // A silent refresh must not clobber a page/modal the user moved to mid-fetch.
  if (silent && (currentPage !== 'dashboard' || modalOpen())) return;
  const dateLabel = new Date().toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  $('#main').innerHTML = `
  <div class="topbar"><div><div class="date">${dateLabel}</div><h2>Good day, ${esc(me.username)}</h2></div>
    <button class="btn" onclick="go('dtr')">Generate DTR</button></div>
  <div class="hero"><div><h3>Attendance today</h3><p>${d.present} of ${d.totalEmployees} employees have timed in.</p></div>
    <div class="clockbox"><div class="clock" id="hclock">--:--</div>
    <div class="guard">● Guard on duty: ${d.guardOnDuty ? esc(d.guardOnDuty.name) + ' (since ' + d.guardOnDuty.since + ')' : 'none yet'}</div></div></div>
  ${setupChecklistHtml(d.setup)}
  <div class="stats">
    <button type="button" class="stat stat-btn" title="View present employees today" onclick="dashboardToAttendance('present_all')"><div class="chip" style="background:#e6f4ec">✓</div><div class="n">${d.present}</div><div class="t">Present</div></button>
    <button type="button" class="stat stat-btn" title="View absent employees today" onclick="dashboardToAttendance('absent')"><div class="chip" style="background:#fdecea">✕</div><div class="n">${d.absent}</div><div class="t">Absent</div></button>
    <button type="button" class="stat stat-btn" title="View late employees today" onclick="dashboardToAttendance('late')"><div class="chip" style="background:#fff4e5">◷</div><div class="n">${d.late}</div><div class="t">Late</div></button>
    <button type="button" class="stat stat-btn" title="View incomplete employees today" onclick="dashboardToAttendance('incomplete')"><div class="chip" style="background:#f1e9e9">!</div><div class="n">${d.incomplete}</div><div class="t">Incomplete</div></button>
  </div>
  <div class="cols">
    <div class="card"><h3>Recent Scans</h3><p class="sub">Latest QR attendance at the gate</p><div class="feed">
      ${d.recent.length ? d.recent.map(r => `<div class="item"><div class="avatar">${initials(r.name)}</div>
        <div><b>${esc(r.name)}</b><span>${esc(r.department)} · ${esc(r.action)}</span></div><div class="time">${r.time}</div></div>`).join('')
        : '<div class="empty">No scans yet today.</div>'}
    </div></div>
    <div class="card attn"><h3>Needs Attention</h3><p class="sub">Fix these before generating DTR</p>
      ${d.attention.length ? d.attention.map(a => `<button type="button" class="item attn-item" title="Open in Attendance"
          onclick="dashboardToAttendance('', '${esc(a.employee_no || a.name)}')"><span class="tag ${a.cls}">${a.tag}</span>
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
let empFilter = { search: '', department_id: '', type: '' };
let empPage = 1;
const PER_PAGE = 25;
let empById = {};
async function renderEmployees() {
  loading();
  departments = await api('/api/departments');
  const qs = new URLSearchParams({ ...Object.fromEntries(Object.entries(empFilter).filter(([, v]) => v)),
    page: empPage, per_page: PER_PAGE });
  const out = await api('/api/employees?' + qs);
  const emps = out.rows;
  empPage = out.page;
  empById = Object.fromEntries(emps.map(e => [e.id, e]));
  $('#main').innerHTML = `
  <div class="topbar"><div><div class="date">${out.total} employee(s)</div><h2>Employees</h2></div>
    <button class="btn" onclick="employeeModal()">+ Add Employee</button></div>
  <div class="toolbar">
    <input id="empSearch" placeholder="Search name or employee no." value="${esc(empFilter.search)}">
    <select id="empDept"><option value="">All Departments</option>
      ${departments.map(d => `<option value="${d.id}" ${String(empFilter.department_id) === String(d.id) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
    <select id="empType"><option value="">All Types</option>
      ${['regular', 'parttime', 'guard'].map(t => `<option value="${t}" ${empFilter.type === t ? 'selected' : ''}>${typeLabel(t)}</option>`).join('')}</select>
    <span class="grow"></span>
    <button class="ghost" onclick="downloadCsvTemplate()">CSV Template</button>
    <button class="ghost" onclick="importModal()">Import CSV</button>
    <button class="ghost" onclick="printQrSelected(this)">Print QR Cards</button>
  </div>
  <div class="tablewrap"><table><tr><th class="checkcol"><input type="checkbox" id="checkAll" style="width:auto"></th>
    <th>Employee</th><th>Department</th><th>Type</th><th>Schedule</th><th>QR</th><th>Status</th><th></th></tr>
  ${emps.length ? emps.map(e => `<tr>
    <td><input type="checkbox" class="empCheck" value="${e.id}" style="width:auto" ${e.active ? '' : 'disabled'}></td>
    <td><div class="emp">${avatarHtml(e)}<div><b>${esc(e.name)}</b><span>${esc(e.employee_no)}${e.position ? ' · ' + esc(e.position) : ''}</span></div></div></td>
    <td>${esc(e.department || '—')}</td><td>${typeLabel(e.type)}</td><td>${schedLabel(e)}</td>
    <td>${e.has_qr ? '<span class="tag t-grn">Issued</span>' : '<span class="tag t-gry">None</span>'}</td>
    <td>${e.active ? '<span class="tag t-grn">Active</span>' : '<span class="tag t-red">Inactive</span>'}</td>
    <td style="white-space:nowrap"><button class="ghost mini" onclick="qrModal(${e.id}, this)">QR</button>
      <button class="ghost mini" onclick="employeeModalById(${e.id})">Edit</button>
      <button class="ghost mini" onclick="toggleActive(${e.id}, ${!e.active})">${e.active ? 'Deactivate' : 'Reactivate'}</button></td></tr>`).join('')
    : '<tr><td colspan="8" class="empty">No employees found. Add one or import a CSV.</td></tr>'}
  </table></div>
  ${pagerHtml(out.page, out.total, out.per_page)}
  <p class="small" style="margin-top:12px">Note: generating or printing a QR issues a new code — the previously printed card stops working.</p>`;
  const refilter = async () => {
    const hadFocus = document.activeElement === $('#empSearch');
    empFilter = { search: $('#empSearch').value, department_id: $('#empDept').value, type: $('#empType').value };
    empPage = 1;
    await renderPage(renderEmployees);
    if (hadFocus) restoreSearchFocus('#empSearch');
  };
  let deb; $('#empSearch').oninput = () => { clearTimeout(deb); deb = setTimeout(refilter, 350); };
  $('#empDept').onchange = refilter; $('#empType').onchange = refilter;
  $('#checkAll').onchange = e => document.querySelectorAll('.empCheck:not(:disabled)').forEach(c => c.checked = e.target.checked);
  const prev = $('#pgPrev'), next = $('#pgNext');
  if (prev) prev.onclick = () => { empPage--; renderPage(renderEmployees); };
  if (next) next.onclick = () => { empPage++; renderPage(renderEmployees); };
}
function employeeModalById(id) { employeeModal(empById[id]); }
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
    go('employees');
  } catch (e) { toast(e.message); }
}
function showModal(html) {
  $('#modal').innerHTML = `<div class="confirm" style="display:flex" onclick="if(event.target===this)hideModal()">
    <div class="modal-card">${html}</div></div>`;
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
function employeeModal(e) {
  const isEdit = Boolean(e);
  e = e || { employee_no: '', name: '', department_id: '', type: 'regular', schedule: 'college', position: '', photo: null };
  let photo = e.photo || null;
  showModal(`
    <h3>${isEdit ? 'Edit' : 'Add'} Employee</h3><p class="sub">QR card is generated from the QR button after saving.</p>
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
    <div class="field"><label>Position</label><input id="fPosition" value="${esc(e.position || '')}" placeholder="e.g. Instructor, Registrar Staff, Guard"></div>
    <div class="row"><div class="field"><label>Department</label><select id="fDept"><option value="">— None —</option>
      ${departments.map(d => `<option value="${d.id}" ${String(e.department_id) === String(d.id) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></div>
    <div class="field"><label>Type</label><select id="fType">
      ${['regular', 'parttime', 'guard'].map(t => `<option value="${t}" ${e.type === t ? 'selected' : ''}>${typeLabel(t)}</option>`).join('')}</select></div></div>
    <div class="field" id="fSchedWrap"><label>Schedule</label><select id="fSched">
      <option value="college" ${e.schedule === 'college' ? 'selected' : ''}>College / Other 8–12 / 1–5</option>
      <option value="hs" ${e.schedule === 'hs' ? 'selected' : ''}>High School 7–12 / 1–5</option></select></div>
    <div class="row" style="margin-top:8px"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="empSave">${isEdit ? 'Save Changes' : 'Save Employee'}</button></div>`);
  const syncSched = () => $('#fSchedWrap').style.display = $('#fType').value === 'regular' ? 'block' : 'none';
  $('#fType').onchange = syncSched; syncSched();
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
    catch (err) { const b = $('#empErr'); b.textContent = err.message; b.style.display = 'block'; }
  };
  $('#fPhotoRemove').onclick = () => { photo = null; $('#fPhoto').value = ''; showPhoto(); };
  $('#empSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      const body = { employee_no: $('#fNo').value, name: $('#fName').value,
        department_id: $('#fDept').value || null, type: $('#fType').value, schedule: $('#fSched').value,
        position: $('#fPosition').value, photo };
      await api(isEdit ? `/api/employees/${e.id}` : '/api/employees', { method: isEdit ? 'PUT' : 'POST', body });
      hideModal(); toast('Employee saved.'); go('employees');
    } catch (err) { const b = $('#empErr'); b.textContent = err.message; b.style.display = 'block'; }
  }, 'Saving…');
}
function downloadCsvTemplate() {
  const csv = 'employee_no,name,department,type,schedule,position\n' +
    'EXAMPLE-001,EXAMPLE Dela Cruz Juan,College,regular,college,Instructor\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'employees-template.csv'; a.click();
  URL.revokeObjectURL(a.href);
}
function importModal() {
  showModal(`
    <h3>Import Employees (CSV)</h3>
    <p class="sub">Header: employee_no,name,department,type,schedule,position<br>
    type: regular / parttime / guard · schedule: hs / college (regular only) · position is optional.
    Departments are created if missing. Use the CSV Template button for a ready-made file.</p>
    <div class="err" id="impErr"></div>
    <div class="field"><label>CSV File</label><input type="file" id="impFile" accept=".csv,text/csv"></div>
    <div class="field"><label>…or paste CSV</label><textarea id="impText" rows="6" style="width:100%;padding:11px 14px;border:1px solid var(--line);border-radius:12px"
      placeholder="employee_no,name,department,type,schedule,position"></textarea></div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button><button class="btn" id="impBtn">Import</button></div>`);
  $('#impBtn').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      let csv = $('#impText').value;
      const file = $('#impFile').files[0];
      if (file) csv = await file.text();
      const out = await api('/api/employees/import', { method: 'POST', body: { csv } });
      go('employees'); // refresh the list behind the result modal
      showModal(`
        <h3>Import Result</h3>
        <p class="sub">Created <b>${out.created}</b> employee(s)${out.skipped.length ? `, skipped <b>${out.skipped.length}</b>` : ''}.</p>
        ${out.skipped.length ? `<div class="feed" style="max-height:260px;overflow:auto">${out.skipped.map(x =>
          `<div class="item"><div><b>${esc(x.employee_no)}</b><span>${esc(x.reason)}</span></div></div>`).join('')}</div>`
          : '<div class="empty">No rows skipped. 🎉</div>'}
        <div class="row" style="margin-top:16px"><button class="btn" onclick="hideModal();go('employees')">Done</button></div>`);
    } catch (err) { const b = $('#impErr'); b.textContent = err.message; b.style.display = 'block'; }
  }, 'Importing…');
}
function qrCardHtml(c) {
  const e = c.employee;
  return `<div class="qrcard"><img class="qr-logo" src="/logo.png" alt=""><div class="sch">SAINT MICHAEL COLLEGE OF HINDANG</div>
    ${e.photo ? `<img class="qr-photo" src="${esc(e.photo)}" alt="">` : ''}
    <img class="qr-img" src="${c.qrDataUrl}"><b>${esc(e.name)}</b>
    <span>${esc(e.employee_no)} · ${esc(e.department || '')} · ${typeLabel(e.type)}${e.position ? '<br>' + esc(e.position) : ''}</span></div>`;
}
async function qrModal(id, btn) {
  const ok = await confirmDialog({ title: 'Generate new QR?',
    message: 'Generate a new QR for this employee? Any previously printed card will stop working.',
    confirmText: 'Generate QR' });
  if (!ok) return;
  try {
    const out = await withBusy(btn, () => api(`/api/employees/${id}/qr`, { method: 'POST' }), 'Generating…');
    showModal(`
      <h3 style="text-align:center">QR Card</h3><p class="sub" style="text-align:center">Print this now — it cannot be shown again without regenerating.</p>
      <div id="qrSingleCard">${qrCardHtml(out)}</div>
      <div class="row" style="margin-top:14px"><button class="ghost" onclick="hideModal();go('employees')">Close</button>
      <button class="btn" onclick="printSingleQr()">Print</button></div>`);
  } catch (e) { toast(e.message); }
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
async function printQrSelected(btn) {
  const ids = [...document.querySelectorAll('.empCheck:checked')].map(c => Number(c.value));
  if (!ids.length) return toast('Select employees first (checkboxes).');
  const ok = await confirmDialog({ title: 'Generate QR cards?',
    message: `Generate new QR cards for ${ids.length} employee(s)? Previously printed cards will stop working.`,
    confirmText: 'Generate Cards' });
  if (!ok) return;
  let out;
  try { out = await withBusy(btn, () => api('/api/employees/qr/print', { method: 'POST', body: { ids } }), 'Generating…'); }
  catch (e) { return toast(e.message); }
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
      // Scale the QR image so a full page of cards fits A4 height
      // (extra allowance when cards carry a photo row).
      const overhead = chunk.some(c => c.employee.photo) ? 146 : 78;
      const imgPx = Math.max(60, Math.min([260, 220, 170, 140, 110][cols - 1], Math.floor(900 / rows) - overhead));
      html += `<div class="qr-page" style="--qr-cols:${cols};--qr-img:${imgPx}px">` +
        chunk.map(qrCardHtml).join('') + '</div>';
    }
    $('#qrPages').innerHTML = html || '<div class="card empty">No active employees selected.</div>';
  };
  $('#perPage').oninput = renderPages; renderPages();
}

// ---------- attendance ----------
let attFilter = { date: '', search: '', status: '', department_id: '' };
let attPage = 1;
let attLogNames = {};
async function renderAttendance() {
  loading();
  if (!attFilter.date) attFilter.date = todayStr();
  departments = await api('/api/departments');
  const qs = new URLSearchParams({ ...Object.fromEntries(Object.entries(attFilter).filter(([, v]) => v)),
    page: attPage, per_page: PER_PAGE });
  const out = await api('/api/attendance?' + qs);
  const sum = out.summary || { present: 0, absent: 0, late: 0, incomplete: 0 };
  attPage = out.page;
  attLogNames = {};
  out.rows.forEach(r => r.logs.forEach(l => attLogNames[l.id] = r.employee.name));
  const byLine = log => log && log.recorded_by
    ? `<span class="byline">${log.recorded_by === 'manual' ? 'manual entry' : 'by ' + esc(log.recorded_by)}</span>` : '';
  const fixBtn = log => `<button class="ghost fix-btn" title="Fix this log" onclick="fixLogModal(${log.id},'${log.label}','${log.at}')">✎ Fix</button>`;
  const cell = (row, slot) => {
    const log = row.logs.find(l => l.slot === slot);
    const val = { am_in: row.day.amIn, am_out: row.day.amOut, pm_in: row.day.pmIn, pm_out: row.day.pmOut }[slot];
    return val ? `${val}${log ? `<br>${fixBtn(log)}${byLine(log)}` : ''}` : '—';
  };
  $('#main').innerHTML = `
  <div class="topbar"><div><div class="date">Admin can fix a log with reason</div><h2>Attendance</h2></div>
    <button class="btn" onclick="addLogModal()">+ Add Log</button></div>
  <div class="toolbar">
    <input type="date" id="attDate" value="${attFilter.date}">
    <input id="attSearch" placeholder="Search employee" value="${esc(attFilter.search)}">
    <select id="attDept"><option value="">All Departments</option>
      ${departments.map(d => `<option value="${d.id}" ${String(attFilter.department_id) === String(d.id) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
    <select id="attStatus"><option value="">All Statuses</option>
      ${[['present_all', 'Present (incl. late/incomplete)'], ['present', 'Present only'], ['absent', 'Absent'],
         ['late', 'Late'], ['incomplete', 'Incomplete'], ['no_log', 'No log'], ['not_yet', 'Not yet']].map(([v, l]) =>
        `<option value="${v}" ${attFilter.status === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
  </div>
  <div class="summary-row">
    <span class="summary-chip">Present <b>${sum.present}</b></span>
    <span class="summary-chip">Absent <b>${sum.absent}</b></span>
    <span class="summary-chip">Late <b>${sum.late}</b></span>
    <span class="summary-chip">Incomplete <b>${sum.incomplete}</b></span>
  </div>
  <div class="tablewrap"><table><tr><th>Employee</th><th>AM In</th><th>AM Out</th><th>PM In</th><th>PM Out</th><th>Hours</th><th>Status</th></tr>
  ${out.rows.length ? out.rows.map(r => r.employee.type === 'regular' ? `<tr>
      <td><b>${esc(r.employee.name)}</b><br><span class="small">${esc(r.employee.employee_no)} · ${esc(r.employee.department || '')}</span></td>
      <td>${cell(r, 'am_in')}${r.day.late ? ' <span title="Late" style="color:var(--red)">●</span>' : ''}</td>
      <td>${cell(r, 'am_out')}</td><td>${cell(r, 'pm_in')}</td><td>${cell(r, 'pm_out')}</td>
      <td><b>${r.day.hours}</b></td><td>${statusTag(r.day.status)}</td></tr>`
    : `<tr><td><b>${esc(r.employee.name)}</b><br><span class="small">${esc(r.employee.employee_no)} · ${typeLabel(r.employee.type)}</span></td>
      <td colspan="4">${r.day.pairs.length ? r.day.pairs.map(p => `${p.in} → ${p.out || '…'}`).join(' &nbsp;·&nbsp; ') : '—'}
      ${r.logs.map(l => `<br><span class="small">${l.label} ${l.time}</span> ${fixBtn(l)}${byLine(l)}`).join('')}</td>
      <td><b>${r.day.hours}</b></td><td>${statusTag(r.day.status)}</td></tr>`).join('')
    : '<tr><td colspan="7" class="empty">No employees found.</td></tr>'}
  </table></div>
  ${pagerHtml(out.page, out.total, out.per_page)}`;
  const refilter = async () => {
    const hadFocus = document.activeElement === $('#attSearch');
    attFilter = { date: $('#attDate').value, search: $('#attSearch').value, status: $('#attStatus').value,
      department_id: $('#attDept').value };
    attPage = 1;
    await renderPage(renderAttendance);
    if (hadFocus) restoreSearchFocus('#attSearch');
  };
  $('#attDate').onchange = refilter; $('#attStatus').onchange = refilter; $('#attDept').onchange = refilter;
  let deb; $('#attSearch').oninput = () => { clearTimeout(deb); deb = setTimeout(refilter, 350); };
  const prev = $('#pgPrev'), next = $('#pgNext');
  if (prev) prev.onclick = () => { attPage--; renderPage(renderAttendance); };
  if (next) next.onclick = () => { attPage++; renderPage(renderAttendance); };
}
async function addLogModal() {
  let emps;
  try { emps = await api('/api/employees'); } catch (e) { return toast(e.message); }
  showModal(`
    <h3>Add Log</h3><p class="sub">Manual entry — reason is required and recorded.</p>
    <div class="err" id="logErr"></div>
    <div class="field"><label>Employee</label><select id="lEmp">
      ${emps.map(e => `<option value="${e.id}" data-type="${e.type}">${esc(e.name)} (${esc(e.employee_no)} · ${typeLabel(e.type)})</option>`).join('')}</select></div>
    <div class="field"><label>Log</label><select id="lSlot"></select></div>
    <div class="field"><label>Date & Time (Philippine)</label><input type="datetime-local" id="lAt" value="${attFilter.date}T08:00"></div>
    <div class="field"><label>Reason</label><input id="lReason" placeholder="e.g. Forgot QR card"></div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button><button class="btn" id="lSave">Add Log</button></div>`);
  const syncSlots = () => {
    const type = $('#lEmp').selectedOptions[0].dataset.type;
    $('#lSlot').innerHTML = type === 'regular'
      ? [['am_in', 'AM Time In'], ['am_out', 'AM Time Out'], ['pm_in', 'PM Time In'], ['pm_out', 'PM Time Out']]
          .map(([v, l]) => `<option value="${v}">${l}</option>`).join('')
      : [['in', 'Time In'], ['out', 'Time Out']].map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  };
  $('#lEmp').onchange = syncSlots; syncSlots();
  $('#lSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      const slot = $('#lSlot').value;
      await api('/api/attendance/logs', { method: 'POST', body: {
        employee_id: Number($('#lEmp').value), at: $('#lAt').value,
        slot: slot.includes('_') ? slot : null, kind: slot.includes('_') ? null : slot,
        reason: $('#lReason').value } });
      hideModal(); toast('Log added.'); go('attendance');
    } catch (err) { const b = $('#logErr'); b.textContent = err.message; b.style.display = 'block'; }
  }, 'Saving…');
}
function fixLogModal(id, label, atIso) {
  const name = attLogNames[id] || '';
  const local = new Date(atIso).toLocaleString('sv-SE', { timeZone: 'Asia/Manila' }).replace(' ', 'T').slice(0, 16);
  showModal(`
    <h3>Fix Log</h3><p class="sub">${esc(name)} · ${esc(label)}</p>
    <div class="err" id="fixErr"></div>
    <div class="field"><label>Correct Date & Time (Philippine)</label><input type="datetime-local" id="fAt" value="${local}"></div>
    <div class="field"><label>Reason (required)</label><input id="fReason" placeholder="Why is this being changed?"></div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
      <button class="ghost" id="fDelete" style="color:var(--red)">Delete Log</button>
      <button class="btn" id="fSave">Save Fix</button></div>`);
  const fail = err => { const b = $('#fixErr'); b.textContent = err.message; b.style.display = 'block'; };
  $('#fSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      await api(`/api/attendance/logs/${id}`, { method: 'PUT', body: { at: $('#fAt').value, reason: $('#fReason').value } });
      hideModal(); toast('Log fixed.'); go('attendance');
    } catch (err) { fail(err); }
  }, 'Saving…');
  $('#fDelete').onclick = async () => {
    const reason = $('#fReason').value.trim();
    if (!reason) return fail(new Error('A reason is required to delete a log.'));
    const ok = await confirmDialog({ title: 'Delete this log?',
      message: `${name} · ${label} will be permanently deleted. Reason: ${reason}`,
      confirmText: 'Delete Log', danger: true });
    if (!ok) return;
    try {
      await withBusy($('#fDelete'), () => api(`/api/attendance/logs/${id}`, { method: 'DELETE', body: { reason } }), 'Deleting…');
      hideModal(); toast('Log deleted.'); go('attendance');
    } catch (err) { fail(err); }
  };
}

// ---------- generate DTR ----------
let dtrState = { month: '', employee_id: '', department_id: '', view: 'sheets', period: 'first' };
let dtrPreview = 10;
async function renderDtr() {
  loading();
  if (!dtrState.month) dtrState.month = todayStr().slice(0, 7);
  const [emps, depts] = await Promise.all([api('/api/employees'), api('/api/departments')]);
  departments = depts;
  const isQuincena = dtrState.view === 'quincena';
  const qs = new URLSearchParams({ month: dtrState.month });
  if (dtrState.employee_id) qs.set('employee_id', dtrState.employee_id);
  if (dtrState.department_id) qs.set('department_id', dtrState.department_id);
  if (isQuincena) qs.set('period', dtrState.period);
  const out = await api('/api/dtr?' + qs);
  const monthName = new Date(dtrState.month + '-02').toLocaleDateString('en-PH', { month: 'long', year: 'numeric' });
  const periodLabel = dtrState.period === 'first' ? '1–15' : '16–end of month';
  const sheetHtml = (s, i) => {
    const e = s.employee;
    const body = e.type === 'regular'
      ? `<table><tr><th>Day</th><th>AM In</th><th>AM Out</th><th>PM In</th><th>PM Out</th><th>Hours</th><th>Remarks</th></tr>
        ${s.days.map(d => `<tr><td>${Number(d.date.slice(8))}</td>
          ${d.weekend || d.holiday ? `<td colspan="4">${d.holiday ? esc(d.holiday) : 'Weekend'}</td><td></td><td></td>`
            : `<td>${d.amIn || ''}${d.late ? ' ●' : ''}</td><td>${d.amOut || ''}</td><td>${d.pmIn || ''}</td><td>${d.pmOut || ''}</td>
               <td>${d.hours || ''}</td><td>${d.status === 'absent' ? 'Absent' : d.incomplete ? 'Incomplete' : ''}</td>`}</tr>`).join('')}
        </table>`
      : `<table><tr><th>Date</th><th>Time In</th><th>Time Out</th><th>Hours</th></tr>
        ${s.days.flatMap(d => d.pairs.map(p => `<tr><td>${d.date}</td><td>${p.in}</td><td>${p.out || ''}</td><td>${p.hours || ''}</td></tr>`)).join('')
          || '<tr><td colspan="4">No logs this month.</td></tr>'}
        </table>`;
    return `<div class="sheet${i >= dtrPreview ? ' sheet-overflow' : ''}" style="margin-bottom:22px">
      <img class="sheet-logo" src="/logo.png" alt=""><div class="sch">SAINT MICHAEL COLLEGE OF HINDANG, LEYTE, INC.</div>
      <div class="addr">Poblacion II, Hindang, Leyte</div>
      <div class="ttl">DAILY TIME RECORD</div>
      <div class="per">${esc(e.name)} · ${esc(e.employee_no)} · ${esc(e.department || '')}${e.position ? ' · ' + esc(e.position) : ''} · ${typeLabel(e.type)}<br>${monthName}</div>
      ${body}
      <p class="sig"><b>Total hours: ${s.totals.hours}</b> · Days present: ${s.totals.present}
        ${e.type === 'regular' ? `· Absent: ${s.totals.absent} · Late: ${s.totals.late} · Incomplete: ${s.totals.incomplete}` : ''}<br><br>
        I certify that the above is true and correct.<br><br>
        ___________________________&nbsp;&nbsp; Signature over printed name</p></div>`;
  };
  const quincenaHtml = () => `
    <div class="quincena">
      <img class="sheet-logo" src="/logo.png" alt=""><div class="sch">SAINT MICHAEL COLLEGE OF HINDANG, LEYTE, INC.</div>
      <div class="addr">Poblacion II, Hindang, Leyte</div>
      <div class="ttl">QUINCENA SUMMARY · ${monthName} · ${periodLabel}</div>
      <div class="tablewrap" style="box-shadow:none;border:0"><table>
        <tr><th>Employee</th><th>Department</th><th>Days Present</th><th>Absent</th><th>Late</th><th>Incomplete</th><th>Total Hours</th></tr>
        ${out.summary.length ? out.summary.map(r => `<tr>
          <td><b>${esc(r.employee.name)}</b><br><span class="small">${esc(r.employee.employee_no)}${r.employee.position ? ' · ' + esc(r.employee.position) : ''}</span></td>
          <td>${esc(r.employee.department || '—')}</td>
          <td>${r.totals.present}</td><td>${r.totals.absent}</td><td>${r.totals.late}</td>
          <td>${r.totals.incomplete}</td><td><b>${r.totals.hours}</b></td></tr>`).join('')
          : '<tr><td colspan="7" class="empty">No employees found.</td></tr>'}
      </table></div>
    </div>`;
  const sheets = out.sheets || [];
  $('#main').innerHTML = `
  <div class="topbar"><div><div class="date">${isQuincena ? 'Quincena summary' : 'Monthly sheets'} · A4 print</div><h2>Generate DTR</h2></div>
    <div><button class="ghost" id="csvBtn">Export CSV</button> <button class="btn" onclick="window.print()">Print / PDF</button></div></div>
  <div class="toolbar">
    <input type="month" id="dtrMonth" value="${dtrState.month}">
    <select id="dtrDept"><option value="">All Departments</option>
      ${depts.map(d => `<option value="${d.id}" ${String(dtrState.department_id) === String(d.id) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
    <select id="dtrEmp"><option value="">All Employees</option>
      ${emps.map(e => `<option value="${e.id}" ${String(dtrState.employee_id) === String(e.id) ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select>
    <select id="dtrView">
      <option value="sheets" ${!isQuincena ? 'selected' : ''}>Monthly Sheets</option>
      <option value="quincena" ${isQuincena ? 'selected' : ''}>Quincena Summary</option>
    </select>
    <select id="dtrPeriod" ${isQuincena ? '' : 'style="display:none"'}>
      <option value="first" ${dtrState.period === 'first' ? 'selected' : ''}>1–15</option>
      <option value="second" ${dtrState.period === 'second' ? 'selected' : ''}>16–end</option>
    </select>
    <button class="btn" id="dtrGen">Generate</button>
  </div>
  ${!isQuincena && sheets.length > 10 ? `<div class="toolbar"><span class="small" id="dtrNotice">${sheets.length} employees — previewing first ${Math.min(dtrPreview, sheets.length)} sheets; Print prints all</span>
    <button class="ghost mini" id="dtrMore" ${dtrPreview >= sheets.length ? 'style="display:none"' : ''}>Show more</button></div>` : ''}
  ${isQuincena ? quincenaHtml()
    : `<div id="sheets">${sheets.length ? sheets.map(sheetHtml).join('') : '<div class="card empty">No employees yet.</div>'}</div>`}`;
  const regenerate = () => {
    dtrState = { month: $('#dtrMonth').value, employee_id: $('#dtrEmp').value,
      department_id: $('#dtrDept').value, view: $('#dtrView').value, period: $('#dtrPeriod').value };
    dtrPreview = 10;
    renderPage(renderDtr);
  };
  $('#dtrGen').onclick = regenerate;
  $('#dtrView').onchange = regenerate;
  $('#dtrPeriod').onchange = regenerate;
  const moreBtn = $('#dtrMore');
  if (moreBtn) moreBtn.onclick = () => {
    dtrPreview += 10;
    document.querySelectorAll('.sheet').forEach((el, i) => el.classList.toggle('sheet-overflow', i >= dtrPreview));
    $('#dtrNotice').textContent = dtrPreview >= sheets.length
      ? `${sheets.length} employees — showing all sheets; Print prints all`
      : `${sheets.length} employees — previewing first ${dtrPreview} sheets; Print prints all`;
    if (dtrPreview >= sheets.length) moreBtn.style.display = 'none';
  };
  $('#csvBtn').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      const csvQs = new URLSearchParams({ month: dtrState.month });
      if (dtrState.employee_id) csvQs.set('employee_id', dtrState.employee_id);
      if (dtrState.department_id) csvQs.set('department_id', dtrState.department_id);
      if (isQuincena) csvQs.set('period', dtrState.period);
      const res = await fetch('/api/dtr.csv?' + csvQs,
        { headers: { Authorization: 'Bearer ' + token } });
      if (res.status === 401 && token) { expireSession(); return; }
      if (!res.ok) return toast('CSV export failed.');
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `SMC-DTR-${dtrState.month}${isQuincena ? '-' + dtrState.period : ''}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { toast('CSV export failed. Check your connection and try again.'); }
  }, 'Exporting…');
}

// ---------- settings ----------
let auditOffset = 0, auditTotal = 0;
let holidayById = {}, deptById = {}, userById = {};
function auditItemHtml(a) {
  return `<div class="item"><div><b>${esc(a.action)}</b><span>${esc(a.details || '')} · by ${esc(a.username || 'system')}</span></div>
    <div class="time">${a.date} ${a.at}</div></div>`;
}
async function renderSettings() {
  loading();
  const [settings, users, depts, audit, emps] = await Promise.all([
    api('/api/settings'), api('/api/users'), api('/api/departments'),
    api('/api/audit?limit=20&offset=0'), api('/api/employees')]);
  departments = depts;
  holidayById = Object.fromEntries(settings.holidays.map(x => [x.id, x]));
  deptById = Object.fromEntries(depts.map(d => [d.id, d]));
  userById = Object.fromEntries(users.map(u => [u.id, u]));
  auditOffset = audit.rows.length; auditTotal = audit.total;
  const h = settings.hours;
  const timeInputs = key => ['amIn', 'amOut', 'pmIn', 'pmOut']
    .map(f => `<input type="time" id="h_${key}_${f}" value="${h[key][f]}">`).join('');
  $('#main').innerHTML = `
  <div class="topbar"><div><div class="date">Hours, holidays, accounts</div><h2>Settings</h2></div></div>
  <div class="grid2">
    <div class="card"><h3>Working Hours</h3><p class="sub">AM In · AM Out · PM In · PM Out</p>
      <label>High School</label><div class="row">${timeInputs('hs')}</div>
      <label style="margin-top:16px">College / Other</label><div class="row">${timeInputs('college')}</div>
      <button class="btn" style="margin-top:20px" id="saveHours">Save Hours</button></div>
    <div class="card"><h3>Holidays & Breaks</h3><p class="sub">These days never count as absent</p>
      <div class="feed">${settings.holidays.length ? settings.holidays.map(x => `
        <div class="item"><div><b>${esc(x.name)}</b><span>${x.start_date} – ${x.end_date}</span></div>
        <div class="time"><button class="ghost mini" onclick="editHolidayModal(${x.id})">Edit</button>
        <button class="ghost mini" onclick="deleteHoliday(${x.id})">Delete</button></div></div>`).join('')
        : '<div class="empty">No holidays set.</div>'}</div>
      <div class="row" style="margin-top:14px"><input id="holName" placeholder="Name"><input type="date" id="holStart"><input type="date" id="holEnd"></div>
      <button class="btn" style="margin-top:14px" id="addHoliday">Add Holiday</button></div>
    <div class="card"><h3>Accounts</h3><p class="sub">Admin and Guard only</p>
      <div class="feed">${users.map(u => `
        <div class="item"><div class="avatar">${initials(u.username)}</div>
          <div><b>${esc(u.username)}</b><span>${u.role === 'admin' ? 'Admin' : 'Guard · ' + esc(u.employee_name || '')}${u.active ? '' : ' · Deactivated'}</span></div>
          <div class="time"><button class="ghost mini" onclick="resetPwModal(${u.id})">Reset Password</button>
          <button class="ghost mini" onclick="toggleUser(${u.id},${!u.active})">${u.active ? 'Deactivate' : 'Activate'}</button></div></div>`).join('')}
      </div><button class="btn" style="margin-top:16px" onclick="addUserModal()">+ Add Account</button></div>
    <div class="card"><h3>Departments</h3><p class="sub">Used in employee records and filters</p>
      <div class="feed">${depts.length ? depts.map(d => `
        <div class="item"><div><b>${esc(d.name)}</b><span>${d.employee_count} employee(s)</span></div>
        <div class="time"><button class="ghost mini" onclick="renameDept(${d.id})">Rename</button>
        <button class="ghost mini" onclick="deleteDept(${d.id})">Delete</button></div></div>`).join('')
        : '<div class="empty">No departments yet.</div>'}</div>
      <div class="row" style="margin-top:16px"><input id="deptName" placeholder="New department">
      <button class="btn" id="addDept" style="flex:0 0 auto">Add</button></div></div>
    <div class="card" style="grid-column:1/-1"><h3>Activity Log</h3><p class="sub">Manual log fixes, QR issues, account and settings changes</p>
      <div class="feed" id="auditList">${audit.rows.length ? audit.rows.map(auditItemHtml).join('')
        : '<div class="empty">No activity yet.</div>'}</div>
      <button class="ghost" id="auditMore" style="margin-top:14px;${auditOffset >= auditTotal ? 'display:none' : ''}">Load More</button></div>
  </div>`;
  window._guardEmps = emps.filter(e => e.type === 'guard' && e.active);
  $('#auditMore').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      const more = await api(`/api/audit?limit=20&offset=${auditOffset}`);
      auditOffset += more.rows.length; auditTotal = more.total;
      $('#auditList').insertAdjacentHTML('beforeend', more.rows.map(auditItemHtml).join(''));
      if (auditOffset >= auditTotal) $('#auditMore').style.display = 'none';
    } catch (e) { toast(e.message); }
  }, 'Loading…');
  $('#saveHours').onclick = async ev => {
    const hours = {};
    for (const key of ['hs', 'college']) { hours[key] = {}; for (const f of ['amIn', 'amOut', 'pmIn', 'pmOut']) hours[key][f] = $(`#h_${key}_${f}`).value; }
    const ok = await confirmDialog({ title: 'Save working hours?',
      message: 'Changing working hours recomputes past DTRs — late flags and credited hours for previous days will be recalculated with the new schedule.',
      confirmText: 'Save Hours' });
    if (!ok) return;
    await withBusy(ev.currentTarget, async () => {
      try {
        await api('/api/settings/hours', { method: 'PUT', body: { hours } });
        toast('Working hours saved.');
      } catch (e) { toast(e.message); }
    }, 'Saving…');
  };
  $('#addHoliday').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      await api('/api/holidays', { method: 'POST', body: { name: $('#holName').value, start_date: $('#holStart').value, end_date: $('#holEnd').value } });
      toast('Holiday added.'); go('settings');
    } catch (e) { toast(e.message); }
  }, 'Saving…');
  $('#addDept').onclick = ev => withBusy(ev.currentTarget, async () => {
    try { await api('/api/departments', { method: 'POST', body: { name: $('#deptName').value } }); go('settings'); }
    catch (e) { toast(e.message); }
  }, 'Saving…');
}
function editHolidayModal(id) {
  const x = holidayById[id];
  if (!x) return;
  showModal(`
    <h3>Edit Holiday</h3><p class="sub">These days never count as absent. Dates cannot overlap another holiday.</p>
    <div class="err" id="holErr"></div>
    <div class="field"><label>Name</label><input id="ehName" value="${esc(x.name)}"></div>
    <div class="row"><div class="field"><label>Start Date</label><input type="date" id="ehStart" value="${x.start_date}"></div>
    <div class="field"><label>End Date</label><input type="date" id="ehEnd" value="${x.end_date}"></div></div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="ehSave">Save Holiday</button></div>`);
  $('#ehSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      await api(`/api/holidays/${id}`, { method: 'PUT', body: {
        name: $('#ehName').value, start_date: $('#ehStart').value, end_date: $('#ehEnd').value } });
      hideModal(); toast('Holiday saved.'); go('settings');
    } catch (err) { const b = $('#holErr'); b.textContent = err.message; b.style.display = 'block'; }
  }, 'Saving…');
}
async function deleteHoliday(id) {
  const x = holidayById[id];
  const ok = await confirmDialog({ title: 'Delete holiday?',
    message: x ? `${x.name} (${x.start_date} – ${x.end_date}) will be removed. Those days may count as absent again.`
      : 'This holiday will be removed.',
    confirmText: 'Delete Holiday', danger: true });
  if (!ok) return;
  try { await api(`/api/holidays/${id}`, { method: 'DELETE' }); toast('Holiday deleted.'); go('settings'); }
  catch (e) { toast(e.message); }
}
async function deleteDept(id) {
  const d = deptById[id];
  const ok = await confirmDialog({ title: 'Delete department?',
    message: `Delete the ${d ? d.name : ''} department? This only works if it has no employees.`,
    confirmText: 'Delete Department', danger: true });
  if (!ok) return;
  try { await api(`/api/departments/${id}`, { method: 'DELETE' }); toast('Department deleted.'); go('settings'); }
  catch (e) { toast(e.message); }
}
async function renameDept(id) {
  const d = deptById[id];
  const name = await inputDialog({ title: 'Rename Department', label: 'Department Name',
    value: d ? d.name : '', confirmText: 'Rename' });
  if (!name || (d && name === d.name)) return;
  try { await api(`/api/departments/${id}`, { method: 'PUT', body: { name } }); toast('Department renamed.'); go('settings'); }
  catch (e) { toast(e.message); }
}
async function toggleUser(id, active) {
  const u = userById[id];
  const ok = await confirmDialog({
    title: active ? 'Activate account?' : 'Deactivate account?',
    message: active ? `${u ? u.username : 'This account'} will be able to sign in again.`
      : `${u ? u.username : 'This account'} will no longer be able to sign in.`,
    confirmText: active ? 'Activate' : 'Deactivate', danger: !active });
  if (!ok) return;
  try { await api(`/api/users/${id}/active`, { method: 'POST', body: { active } }); go('settings'); }
  catch (e) { toast(e.message); }
}
function resetPwModal(id) {
  const username = userById[id] ? userById[id].username : '';
  showModal(`<h3>Reset Password</h3><p class="sub">Account: ${esc(username)}</p>
    <div class="field"><label>New Password</label><input type="password" id="newPw"></div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="pwSave">Reset Password</button></div>`);
  $('#pwSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      await api(`/api/users/${id}/reset-password`, { method: 'POST', body: { password: $('#newPw').value } });
      hideModal(); toast('Password reset.');
    } catch (e) { toast(e.message); }
  }, 'Saving…');
}
function addUserModal() {
  showModal(`<h3>Add Account</h3><p class="sub">Guard accounts link to a Guard-type employee.</p>
    <div class="err" id="userErr"></div>
    <div class="field"><label>Username</label><input id="uName"></div>
    <div class="field"><label>Password</label><input type="password" id="uPass"></div>
    <div class="field"><label>Role</label><select id="uRole"><option value="guard">Guard</option><option value="admin">Admin</option></select></div>
    <div class="field" id="uEmpWrap"><label>Guard Employee</label><select id="uEmp">
      ${(window._guardEmps || []).map(e => `<option value="${e.id}">${esc(e.name)} (${esc(e.employee_no)})</option>`).join('')
        || '<option value="">No guard employees yet — add one in Employees first</option>'}</select></div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button>
    <button class="btn" id="uSave">Create Account</button></div>`);
  const sync = () => $('#uEmpWrap').style.display = $('#uRole').value === 'guard' ? 'block' : 'none';
  $('#uRole').onchange = sync; sync();
  $('#uSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    try {
      await api('/api/users', { method: 'POST', body: { username: $('#uName').value, password: $('#uPass').value,
        role: $('#uRole').value, employee_id: $('#uRole').value === 'guard' ? Number($('#uEmp').value) : null } });
      hideModal(); toast('Account created.'); go('settings');
    } catch (err) { const b = $('#userErr'); b.textContent = err.message; b.style.display = 'block'; }
  }, 'Creating…');
}

// ---------- scan terminal ----------
// Success/error beep via WebAudio. Context is created/resumed on the first
// user gesture so browser autoplay policies allow it.
let audioCtx = null;
function initAudio() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch (e) { /* sound is optional */ }
}
document.addEventListener('pointerdown', initAudio);
document.addEventListener('keydown', initAudio);
function beep(ok) {
  try {
    if (!audioCtx) return;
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
// Admin must re-enter their password to leave the terminal (it may be
// unattended at the gate). Guard exit still signs the guard out.
function verifyAdminPassword() {
  return new Promise(resolve => {
    showDialog(`<h3>Exit Scan Terminal</h3><p class="sub">Enter your Admin password to return to the dashboard.</p>
      <div class="err" id="exitErr"></div>
      <div class="field"><label>Admin Password</label><input type="password" id="exitPass" autocomplete="current-password"></div>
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
  if (me && me.role === 'guard') { closeTerminal(); $('#logoutBtn').click(); return; }
  if (await verifyAdminPassword()) { closeTerminal(); go('dashboard'); }
};
$('#endDutyBtn').onclick = async () => {
  const ok = await confirmDialog({ title: 'End guard duty?',
    message: 'This records the on-duty guard Time Out and closes the duty session. Employees cannot scan until a guard checks in again.',
    confirmText: 'End Duty', danger: true });
  if (!ok) return;
  try {
    const out = await withBusy($('#endDutyBtn'), () => api('/api/scan/end-duty', { method: 'POST' }), 'Ending…');
    beep(true);
    showConfirm(out, true); refreshTerminal();
  } catch (e) { beep(false); toast(e.message); }
};
function openTerminal(fromGuardLogin) {
  stopDashboardRefresh();
  initAudio();
  $('#app').style.display = 'none';
  $('#terminal').style.display = 'block';
  tickTerminal(); refreshTerminal(); startCamera();
  setTimeout(() => $('#wedgeInput').focus(), 300);
}
function closeTerminal() {
  $('#terminal').style.display = 'none';
  stopCamera();
  if (me && me.role === 'admin') $('#app').style.display = 'grid';
}
function tickTerminal() {
  if ($('#terminal').style.display !== 'block') return;
  const d = new Date();
  $('#clock').textContent = d.toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' });
  $('#tdate').textContent = d.toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
}
setInterval(tickTerminal, 1000);
async function refreshTerminal() {
  try {
    const s = await api('/api/scan/status');
    $('#guardPill').textContent = s.guardOnDuty
      ? `● Guard on duty: ${s.guardOnDuty.name} (since ${s.guardOnDuty.since})`
      : '● No guard on duty — guard, scan your QR first';
    $('#endDutyBtn').style.display = s.guardOnDuty ? 'inline-block' : 'none';
    if (s.recent.length) {
      const r = s.recent[0];
      $('#lastScan').innerHTML = `<span class="ok">✓ Last scan</span> — ${esc(r.name)} · ${esc(r.action)} · ${r.time}`;
    }
    $('#recentScans').innerHTML = s.recent.length
      ? `<h4>Recent scans</h4>` + s.recent.slice(0, 5).map(r =>
          `<div class="rscan"><b>${esc(r.name)}</b><span>${esc(r.action)}</span><span>${r.time}</span></div>`).join('')
      : '';
    refreshSideGuard();
  } catch (e) { /* ignore */ }
}
async function submitScan(payload) {
  if (!payload || scanBusy) return;
  scanBusy = true;
  const slotOverride = $('#slotOverride').value;
  try {
    const out = await withBusy($('#wedgeBtn'),
      () => api('/api/scan', { method: 'POST', body: { payload, slot_override: slotOverride } }),
      'Recording…');
    beep(true);
    showConfirm(out, true);
  } catch (e) {
    beep(false);
    showConfirm({ employee: { name: 'Scan rejected' }, action: e.message, time: '' }, false);
  } finally {
    scanBusy = false;
    $('#wedgeInput').value = '';
    $('#slotOverride').value = 'auto'; // override applies to one scan only
    refreshTerminal();
    setTimeout(() => $('#wedgeInput').focus(), 100);
  }
}
function showConfirm(out, ok) {
  const photo = ok && out.employee.photo;
  $('#confirmPhoto').src = photo || '';
  $('#confirmPhoto').style.display = photo ? 'block' : 'none';
  $('#confirmIcon').style.display = photo ? 'none' : 'flex';
  $('#confirmIcon').textContent = ok ? '✓' : '✕';
  $('#confirmIcon').style.background = ok ? '#e6f4ec' : '#fdecea';
  $('#confirmIcon').style.color = ok ? 'var(--grn)' : 'var(--red)';
  $('#confirmName').textContent = out.employee.name;
  $('#confirmSub').textContent = [out.employee.employee_no, out.employee.department].filter(Boolean).join(' · ');
  $('#confirmAction').textContent = out.action;
  $('#confirmTime').textContent = out.time || '';
  $('#confirm').style.display = 'flex';
  clearTimeout(showConfirm._h);
  showConfirm._h = setTimeout(hideConfirm, ok ? 3000 : 4500);
}
function hideConfirm() { $('#confirm').style.display = 'none'; $('#wedgeInput').focus(); }
$('#confirmBtn').onclick = hideConfirm;
$('#wedgeBtn').onclick = () => submitScan($('#wedgeInput').value.trim());
$('#wedgeInput').addEventListener('keydown', e => { if (e.key === 'Enter') submitScan(e.target.value.trim()); });

// Camera QR via the browser's built-in BarcodeDetector (Chrome/Edge).
// No external library needed; USB scanner + manual entry always work.
async function startCamera() {
  const note = $('#camNote');
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices) {
    note.textContent = 'Camera QR not supported in this browser — use the USB scanner or type the payload below.';
    return;
  }
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    const video = $('#cam');
    video.srcObject = camStream; video.style.display = 'block';
    $('#scanPlaceholder').style.display = 'none';
    const detector = new BarcodeDetector({ formats: ['qr_code'] });
    let lastPayload = '', lastAt = 0;
    camTimer = setInterval(async () => {
      if (scanBusy || $('#confirm').style.display === 'flex') return;
      try {
        const codes = await detector.detect(video);
        if (codes.length) {
          const payload = codes[0].rawValue;
          if (payload === lastPayload && Date.now() - lastAt < 4000) return;
          lastPayload = payload; lastAt = Date.now();
          submitScan(payload);
        }
      } catch (e) { /* frame not ready */ }
    }, 350);
  } catch (e) {
    note.textContent = 'Camera unavailable — use the USB scanner or type the payload below.';
  }
}
function stopCamera() {
  if (camTimer) clearInterval(camTimer);
  if (camStream) camStream.getTracks().forEach(t => t.stop());
  camStream = null; camTimer = null;
  $('#cam').style.display = 'none';
  $('#scanPlaceholder').style.display = 'block';
}

init();
