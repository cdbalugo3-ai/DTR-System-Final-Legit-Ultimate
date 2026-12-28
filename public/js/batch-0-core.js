// Batch 0 batch-0-core.js — owns: shared foundation: state/helpers/API, dialogs, login/setup/auth, router.
// Classic script; load order in index.html matters. Edit only this batch for changes here.
'use strict';
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let token = localStorage.getItem('dtr_token') || null;
let me = JSON.parse(localStorage.getItem('dtr_user') || 'null');
let needsSetup = false;
let departments = [];
let camStream = null, camTimer = null, scanBusy = false;
// Fix #47 public terminal token (issued by guard QR check-in, bound to
// the duty session). Sent only to /api/scan* — never as account auth.
let terminalToken = localStorage.getItem('dtr_terminal_token') || null;
function setTerminalToken(t) {
  terminalToken = t || null;
  if (t) localStorage.setItem('dtr_terminal_token', t);
  else localStorage.removeItem('dtr_terminal_token');
}

// Build id this frontend expects from the backend (GET /api/health).
// Must match BUILD_ID in src/batch-0-core.js — bump BOTH on every backend
// change. If the running backend is older (only public\ was replaced, or
// the server was not restarted), a persistent banner says so instead of
// features silently failing (e.g. Status filter ignored, View QR 404).
const EXPECTED_BUILD = '2026-12-21-fix50';

function showOutdatedBanner() {
  if (document.getElementById('buildBanner')) return;
  const bar = document.createElement('div');
  bar.id = 'buildBanner';
  bar.className = 'build-banner';
  bar.setAttribute('role', 'alert');
  bar.textContent = 'Backend is outdated — replace the src folder from the latest zip and restart the server (Ctrl+C, npm start). Some features (Status filter, View QR) will not work until then.';
  document.body.insertBefore(bar, document.body.firstChild);
}
async function checkBackendBuild() {
  try {
    const res = await fetch('/api/health');
    if (!res.ok) return; // server trouble is handled elsewhere
    const data = await res.json().catch(() => ({}));
    if (data.build !== EXPECTED_BUILD) showOutdatedBanner();
  } catch (e) { /* unreachable — no outdated banner */ }
}

async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(terminalToken && path.startsWith('/api/scan')
          ? { 'X-Terminal-Token': terminalToken } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch (e) {
    throw new Error('Cannot reach the server. Check your connection and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // A 401 with a token means the session is gone — back to login.
    // keepSession is for password re-verification, where 401 = wrong password.
    if (res.status === 401 && token && !opts.keepSession &&
        !/^\/api\/auth\/(login|qr-login|setup)$/.test(path)) expireSession(); // fix49: login 401 = bad credential, not expired session
    throw new Error(data.error || 'Request failed (' + res.status + ')');
  }
  // Fix #43: any record change that feeds a generated DTR drops the
  // cached sheet, so Official/Logbook/Total Hours/Guard never show stale
  // data after log fixes, leave, holidays, schedules or employee edits
  // (previously only leave cleared it).
  const method = opts.method || 'GET';
  if (method !== 'GET' &&
      /^\/api\/(attendance\/logs|employees|holidays|schedules|departments|positions|leave|scan|users)(\/|\?|$)/.test(path) &&
      typeof dtrClearGenerated === 'function') {
    dtrClearGenerated();
    if (typeof dtrEmployees !== 'undefined') dtrEmployees = null;
  }
  // Fix #46 instant reflect: every successful change re-renders the
  // visible page + sidebar badges right away — no manual refresh.
  // Auth (login/setup/view-as/verify) re-renders through enterApp;
  // QR print only swaps to the print page, so refreshing Employees
  // there would clobber the cards about to be printed.
  if (method !== 'GET' && !path.startsWith('/api/auth/') &&
      path !== '/api/employees/qr/print') {
    scheduleMutationRefresh();
  }
  return data;
}
// Coalesced post-mutation refresh (fix #46). The short delay lets the
// caller finish first (hide modal / toast / open result modal /
// navigate), then the page behind it catches up. Filters, search,
// page and scroll are preserved by the partial renderers; Settings
// keeps its section + per-list search; DTR keeps its chooser state
// (only its cached sheet/picker were dropped above).
let mutationRefreshTimer = null;
function scheduleMutationRefresh() {
  if (!token || !me) return;
  clearTimeout(mutationRefreshTimer);
  mutationRefreshTimer = setTimeout(() => {
    mutationRefreshTimer = null;
    refreshAfterMutation().catch(() => { /* keep last good page */ });
  }, 60);
}
async function refreshAfterMutation() {
  if (!token || !me) return;
  // Sidebar badges + guard dot always catch up, even with a modal
  // open or the terminal up (the 30s tick pauses for both).
  if (typeof refreshSidebar === 'function') refreshSidebar(true);
  const term = $('#terminal');
  if (term && term.style.display === 'flex') return; // terminal refreshes itself
  if (!allowedPages().length) return;
  if (currentPage === 'dashboard' && typeof renderDashboard === 'function') {
    await renderDashboard(true, true);
  } else if (currentPage === 'employees' && $('#empResults') &&
      typeof renderEmployees === 'function') {
    // Partial: toolbar/search/filters/page stay; skipped on the QR
    // print page (no #empResults) so cards are never clobbered.
    await renderPage(() => renderEmployees({ partial: true }));
  } else if (currentPage === 'attendance' && $('#attResults') &&
      typeof renderAttendance === 'function') {
    await renderPage(() => renderAttendance({ partial: true, force: true }));
  } else if (currentPage === 'settings' && typeof renderSettings === 'function') {
    await renderPage(renderSettings);
  } else if (currentPage === 'activity' && typeof renderActivity === 'function') {
    await renderPage(renderActivity);
  }
  // Generate DTR: chooser selections stay; generated sheet + picker
  // cache were already invalidated in api().
}
function expireSession() {
  if (typeof dtrClearGenerated === 'function') dtrClearGenerated();
  if (!token) return; // already expired/logged out — never run twice
  stopDashboardRefresh(); stopSidebarRefresh();
  token = null; me = null;
  localStorage.removeItem('dtr_token'); localStorage.removeItem('dtr_user');
  hideModal(); closeDialog(); closeTerminal();
  if (typeof setLoginMode === 'function') setLoginMode('password');
  $('#app').style.display = 'none';
  needsSetup = false;
  $('#confirmField').style.display = 'none';
  $('#loginTitle').textContent = 'Welcome back';
  $('#loginSub').textContent = 'Log in to continue.';
  $('#loginBtn').textContent = 'Log In';
  const errBox = $('#loginErr');
  errBox.textContent = 'Session expired. Please log in again.';
  errBox.style.display = 'block';
  $('#login').style.display = 'flex';
}
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.style.display = 'block';
  clearTimeout(t._h); t._h = setTimeout(() => t.style.display = 'none', 3400);
}
function initials(name) { return String(name || '?').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase() || '?'; }
function todayStr() { return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' }); }
function typeLabel(t) { return { regular: 'Regular', parttime: 'Part-time', guard: 'Guard' }[t] || esc(t); }
function roleLabel(r) {
  return { superuser: 'Superuser', admin: 'Admin', secretary: 'BOT Secretary', guard: 'Guard', user: 'User', custom: 'Custom role' }[r] || esc(r);
}
// Fix #50: UI follows effective permissions from the server.
function can(perm) { return Boolean(me && (me.role === 'superuser' || (me.permissions || []).includes(perm))); }
function canAny(...perms) { return perms.some(can); }
function scanOnly() { return Boolean(me && me.role !== 'superuser' && (me.permissions || []).length === 1 && me.permissions[0] === 'scan.terminal'); }
function allowedPages() {
  const pages = [];
  if (can('dashboard.view')) pages.push('dashboard');
  if (can('employees.view')) pages.push('employees');
  if (can('attendance.view')) pages.push('attendance');
  if (canAny('dtr.official','dtr.time','dtr.bulk','dtr.logbook','dtr.guard')) pages.push('dtr');
  if (canAny('settings.schedules','settings.holidays','settings.departments','settings.positions','accounts.manage','leave.view','leave.manage')) pages.push('settings');
  if (can('activity.view')) pages.push('activity');
  return pages;
}
function landingPage() {
  if (me && me.landing && me.landing !== 'terminal') return me.landing;
  return allowedPages()[0] || 'dashboard';
}
// Role helpers (fix #22): me.role is the EFFECTIVE role (preview role
// during view-as); me.real_role stays 'superuser' for the switcher.
function isSuper() { return me && me.role === 'superuser'; }
function isAdminRole() { return me && me.role === 'admin'; }
function isSecretary() { return me && me.role === 'secretary'; }
function isPreview() { return Boolean(me && me.preview); }
// Fix #22: flexible = part-time automatically; behaviour follows type.
function isFlexibleEmp(e) {
  return Boolean(e) && e.type !== 'regular';
}
// Weekly class schedule summary for part-timers (table/profile).
function classBlocksSummary(e) {
  const blocks = (e && e.class_blocks) || [];
  if (!blocks.length) return 'No declared class schedule';
  const mins = blocks.reduce((sum, b) => {
    const [sh, sm] = b.start_time.split(':').map(Number);
    const [eh, em] = b.end_time.split(':').map(Number);
    return sum + (eh * 60 + em) - (sh * 60 + sm);
  }, 0);
  const days = [...new Set(blocks.map(b => Number(b.weekday)))]
    .sort().map(d => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join('/');
  const hrs = Math.round(mins / 60 * 100) / 100;
  return `${hrs}h/week · ${days}`;
}
function blockTimeLabel(hm) {
  const [h, m] = String(hm).split(':').map(Number);
  return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h >= 12 ? 'PM' : 'AM'}`;
}
// Fix #19/#21: schedules are admin-defined; show the assigned name.
function schedLabel(e) {
  return e.schedule_name || (isFlexibleEmp(e) ? 'Flexible'
    : e.schedule === 'hs' ? 'High School' : 'College');
}
// Guard Shift label (fix #28): schedule object or employee row.
function guardShiftLabel(x) {
  const start = x && (x.shiftStart || (x.schedule_shift && x.schedule_shift.start));
  const end = x && (x.shiftEnd || (x.schedule_shift && x.schedule_shift.end));
  if (!start || !end) return '';
  return `${blockTimeLabel(start)}–${blockTimeLabel(end)}${end < start ? ' (overnight)' : ''}`;
}
function schedTimesLabel(t) {
  if (t && t.mode === 'guard') return 'Guard Shift · ' + guardShiftLabel(t);
  if (!t || !t.amIn) return 'Flexible — multiple In/Out';
  const f = v => { const [h, m] = String(v).split(':').map(Number);
    return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''}`; };
  const grace = Number(t.grace_minutes ?? t.graceMinutes ?? 0);
  return `${f(t.amIn)}–${f(t.amOut)} / ${f(t.pmIn)}–${f(t.pmOut)}${grace > 0 ? ` · grace ${grace}m` : ''}`;
}
function statusTag(s) {
  const map = { present: ['Present', 't-grn'], absent: ['Absent', 't-red'],
    incomplete: ['Incomplete', 't-gry'], weekend: ['Sunday', 't-gry'], holiday: ['Holiday', 't-gry'],
    no_log: ['No log', 't-gry'], not_yet: ['Not yet', 't-gry'], scheduled: ['—', 't-gry'],
    no_class: ['No class', 't-gry'], leave: ['Leave', 't-grn'] };
  const [label, cls] = map[s] || [esc(s), 't-gry'];
  return `<span class="tag ${cls}">${label}</span>`;
}
function avatarHtml(e) {
  return e.photo && /^data:image\/(png|jpeg|webp);base64,/.test(e.photo)
    ? `<img class="avatar avatar-img" src="${esc(e.photo)}" alt="">`
    : `<div class="avatar">${esc(initials(e.name))}</div>`;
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
    showDialog(`<h3>${esc(title)}</h3><p class="sub" style="margin-bottom:22px;white-space:pre-line">${esc(message)}</p>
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
  checkBackendBuild(); // fire-and-forget; banner appears if backend is stale
  // Validate any stored token BEFORE entering the app. /api/auth/status
  // never 401s — it returns user:null for a stale/expired token — so a
  // dead session shows a clean login instead of firing dashboard/scan
  // calls that fail with console 401s.
  const st = await api('/api/auth/status').catch(() => null);
  needsSetup = Boolean(st && st.needsSetup);
  if (needsSetup) {
    $('#loginTitle').textContent = 'Create Superuser account';
    $('#loginSub').textContent = 'First open — create the Superuser account (full access). No default password.';
    $('#loginBtn').textContent = 'Create Superuser & Log In';
    $('#confirmField').style.display = 'block';
    $('#loginPass').autocomplete = 'new-password';
    const opts = $('#loginOptions'); if (opts) opts.style.display = 'none'; // fix48: setup is password-only
  }
  if (!needsSetup && st && st.user) {
    me = st.user;
    localStorage.setItem('dtr_user', JSON.stringify(me));
    enterApp(); // guard lands in terminal; superuser + #scan handled below
    if (location.hash === '#scan' && me.role === 'superuser' &&
        typeof openTerminal === 'function') openTerminal(false);
    return;
  }
  if (st && token) {
    // Stored token is stale/expired/deactivated — clear it silently.
    token = null; me = null;
    localStorage.removeItem('dtr_token'); localStorage.removeItem('dtr_user');
  }
  // Server unreachable (st === null): keep the stored session for a retry
  // after logging in / reloading, but still show the login screen.
  $('#login').style.display = 'flex';
  // Fix #47 direct link: /#scan opens the public terminal with no log
  // in (locked until the guard scans their own QR).
  if (location.hash === '#scan' && typeof openTerminal === 'function') {
    openTerminal(false, true);
  }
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
    if (typeof dtrClearGenerated === 'function') dtrClearGenerated();
    token = out.token; me = out.user;
    localStorage.setItem('dtr_token', token); localStorage.setItem('dtr_user', JSON.stringify(me));
    if (needsSetup) {
      needsSetup = false;
      $('#confirmField').style.display = 'none';
      const opts = $('#loginOptions'); if (opts) opts.style.display = '';
      $('#loginTitle').textContent = 'Welcome back';
      $('#loginSub').textContent = 'Log in to continue.';
      label = 'Log In';
    }
    enterApp();
  } catch (e) { errBox.textContent = e.message; errBox.style.display = 'block'; }
  finally { loginBusy = false; btn.disabled = false; btn.textContent = label; }
};
['loginUser', 'loginPass', 'loginConfirm'].forEach(id =>
  $('#' + id).addEventListener('keydown', e => { if (e.key === 'Enter') $('#loginBtn').click(); }));
// ---------- fix48: Log in with QR ----------
// Split log in options: Username & Password (bigger, primary) or QR
// card. QR panel scans via camera (BarcodeDetector, else bundled
// jsQR through Batch 3's loadJsQr), USB keyboard-wedge scanner, or
// manual code entry. Server (/api/auth/qr-login) checks the same QR
// hash as the terminal; success lands by role via enterApp (Guard =
// Scan Terminal, BOT Secretary = Attendance, others = Dashboard).
let qrLoginStream = null, qrLoginTimer = null, qrLoginBusy = false;
let qrLoginGen = 0, qrLoginLastPayload = '', qrLoginLastAt = 0;
function qrLoginPanelOpen() {
  const panel = $('#loginQrPanel');
  return Boolean(panel && panel.style.display !== 'none' &&
    $('#login').style.display !== 'none');
}
function setLoginMode(mode) {
  const qr = mode === 'qr' && !needsSetup;
  const pwBtn = $('#loginModePassword'), qrBtn = $('#loginModeQr');
  if (pwBtn) { pwBtn.classList.toggle('on', !qr); pwBtn.setAttribute('aria-selected', String(!qr)); }
  if (qrBtn) { qrBtn.classList.toggle('on', qr); qrBtn.setAttribute('aria-selected', String(qr)); }
  const pwPanel = $('#loginPasswordPanel'), qrPanel = $('#loginQrPanel');
  if (pwPanel) pwPanel.style.display = qr ? 'none' : '';
  if (qrPanel) qrPanel.style.display = qr ? '' : 'none';
  $('#loginErr').style.display = 'none';
  if (qr) startQrLoginCamera();
  else { stopQrLoginCamera(); const st = $('#loginQrStatus'); if (st) st.textContent = ''; }
}
const loginModePasswordEl = $('#loginModePassword');
if (loginModePasswordEl) loginModePasswordEl.onclick = () => setLoginMode('password');
const loginModeQrEl = $('#loginModeQr');
if (loginModeQrEl) loginModeQrEl.onclick = () => setLoginMode('qr');
function qrLoginError(msg) {
  const st = $('#loginQrStatus');
  if (st) { st.textContent = msg; st.style.color = 'var(--red)'; }
  const errBox = $('#loginErr');
  errBox.textContent = msg; errBox.style.display = 'block';
}
async function submitQrLogin(payload) {
  const code = typeof payload === 'string' ? payload.trim() : '';
  if (!code || qrLoginBusy) return;
  qrLoginBusy = true;
  const st = $('#loginQrStatus');
  if (st) { st.textContent = 'Checking QR…'; st.style.color = 'var(--m)'; }
  $('#loginErr').style.display = 'none';
  try {
    const out = await api('/api/auth/qr-login', { method: 'POST', body: { payload: code } });
    if (typeof dtrClearGenerated === 'function') dtrClearGenerated();
    token = out.token; me = out.user;
    localStorage.setItem('dtr_token', token);
    localStorage.setItem('dtr_user', JSON.stringify(me));
    stopQrLoginCamera();
    enterApp(); // guard -> terminal, secretary -> attendance, else dashboard
  } catch (e) {
    qrLoginError(e.message);
    // Same card held up to the camera: don't spam retries.
    qrLoginLastPayload = code; qrLoginLastAt = Date.now();
  } finally { qrLoginBusy = false; }
}
function qrLoginHit(payload) {
  if (!payload || qrLoginBusy || !qrLoginPanelOpen()) return;
  if (payload === qrLoginLastPayload && Date.now() - qrLoginLastAt < 4000) return;
  qrLoginLastPayload = payload; qrLoginLastAt = Date.now();
  submitQrLogin(payload);
}
function qrLoginCamError(msg) {
  const ph = $('#loginQrPlaceholder');
  if (ph) ph.style.display = 'flex';
  const note = $('#loginQrNote'); if (note) note.textContent = msg;
  const retry = $('#loginQrRetry'); if (retry) retry.style.display = 'inline-block';
}
async function startQrLoginCamera() {
  stopQrLoginCamera();
  const gen = ++qrLoginGen;
  const ph = $('#loginQrPlaceholder'), note = $('#loginQrNote'), retry = $('#loginQrRetry');
  if (ph) ph.style.display = 'flex';
  if (note) note.textContent = 'Starting camera…';
  if (retry) retry.style.display = 'none';
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    qrLoginCamError('Camera is not available here. Open the system on localhost or HTTPS, or use a USB scanner / type the code below.');
    return;
  }
  try {
    qrLoginStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' }, audio: false });
  } catch (e) {
    if (gen !== qrLoginGen) return;
    qrLoginCamError(e && e.name === 'NotAllowedError'
      ? 'Camera was not allowed. Click the camera icon in the address bar, choose Allow, then Try Again — or use a USB scanner.'
      : 'No camera found, or it is in use by another app. Use a USB scanner or type the code below, then Try Again.');
    return;
  }
  if (gen !== qrLoginGen || !qrLoginPanelOpen()) {
    qrLoginStream.getTracks().forEach(t => t.stop()); qrLoginStream = null; return;
  }
  const video = $('#loginQrCam');
  video.srcObject = qrLoginStream;
  try { await video.play(); } catch (e) { /* autoplay muted */ }
  if (ph) ph.style.display = 'none';
  let detector = null;
  try { if ('BarcodeDetector' in window) detector = new BarcodeDetector({ formats: ['qr_code'] }); }
  catch (e) { detector = null; } // fix49: unsupported format -> jsQR fallback
  if (detector) {
    let detecting = false;
    qrLoginTimer = setInterval(async () => {
      if (detecting || document.hidden || qrLoginBusy || video.readyState < 2) return;
      detecting = true;
      try {
        const codes = await detector.detect(video);
        if (codes.length) qrLoginHit(codes[0].rawValue);
      } catch (e) { /* frame not ready */ }
      detecting = false;
    }, 300);
  } else if (typeof loadJsQr === 'function' && await loadJsQr()) {
    if (gen !== qrLoginGen || !qrLoginPanelOpen()) return;
    const canvas = document.createElement('canvas');
    const ctx2d = canvas.getContext('2d', { willReadFrequently: true });
    qrLoginTimer = setInterval(() => {
      if (qrLoginBusy || video.readyState < 2) return;
      const w = Math.min(video.videoWidth, 640);
      if (!w) return;
      canvas.width = w; canvas.height = Math.round(video.videoHeight * w / video.videoWidth);
      ctx2d.drawImage(video, 0, 0, canvas.width, canvas.height);
      try {
        const img = ctx2d.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        if (code) qrLoginHit(code.data);
      } catch (e) { /* frame not ready */ }
    }, 250);
  } else {
    qrLoginCamError('QR reader is not available in this browser. Use Chrome/Edge, a USB scanner, or type the code below.');
  }
}
function stopQrLoginCamera() {
  qrLoginGen++;
  if (qrLoginTimer) clearInterval(qrLoginTimer);
  if (qrLoginStream) qrLoginStream.getTracks().forEach(t => t.stop());
  qrLoginStream = null; qrLoginTimer = null;
  const video = $('#loginQrCam');
  if (video) video.srcObject = null;
}
const loginQrRetryEl = $('#loginQrRetry');
if (loginQrRetryEl) loginQrRetryEl.onclick = startQrLoginCamera;
const loginQrManualBtnEl = $('#loginQrManualBtn');
if (loginQrManualBtnEl) loginQrManualBtnEl.onclick = () => submitQrLogin($('#loginQrManual').value);
const loginQrManualEl = $('#loginQrManual');
if (loginQrManualEl) loginQrManualEl.addEventListener('keydown', e => {
  if (e.key === 'Enter') submitQrLogin(loginQrManualEl.value);
});
// USB scanner (keyboard wedge) while the QR panel is open: fast burst
// ending in Enter. Ignored while typing in an input (manual entry).
let qrLoginWedgeBuf = '', qrLoginWedgeAt = 0;
document.addEventListener('keydown', e => {
  if (!qrLoginPanelOpen()) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  const now = Date.now();
  if (now - qrLoginWedgeAt > 120) qrLoginWedgeBuf = '';
  qrLoginWedgeAt = now;
  if (e.key === 'Enter') {
    const code = qrLoginWedgeBuf.trim(); qrLoginWedgeBuf = '';
    if (code.length >= 6) { e.preventDefault(); submitQrLogin(code); }
  } else if (e.key.length === 1) qrLoginWedgeBuf += e.key;
});
document.querySelectorAll('.pw-toggle').forEach(b => b.onclick = () => {
  const input = $('#' + b.dataset.target);
  input.type = input.type === 'password' ? 'text' : 'password';
  b.textContent = input.type === 'password' ? 'Show' : 'Hide';
  input.focus();
});
$('#logoutBtn').onclick = () => {
  if (typeof dtrClearGenerated === 'function') dtrClearGenerated();
  stopDashboardRefresh(); stopSidebarRefresh(); closeWhoMenu();
  if (typeof setLoginMode === 'function') setLoginMode('password');
  token = null; me = null;
  localStorage.removeItem('dtr_token'); localStorage.removeItem('dtr_user');
  closeTerminal(); $('#app').style.display = 'none'; $('#login').style.display = 'flex';
};
document.querySelectorAll('[data-preview]').forEach(b => {
  b.onclick = () => { closeWhoMenu(); switchViewAs(b.dataset.preview); };
});
const exitPreviewMenuEl = $('#exitPreviewMenuBtn');
if (exitPreviewMenuEl) exitPreviewMenuEl.onclick = () => { closeWhoMenu(); switchViewAs(''); };
function enterApp() {
  if (typeof stopQrLoginCamera === 'function') stopQrLoginCamera();
  $('#login').style.display = 'none';
  $('#whoName').textContent = me.employee_name || me.username;
  $('#whoSub').textContent = me.employee_name ? '@' + me.username : '';
  $('#whoSub').style.display = me.employee_name ? '' : 'none';
  $('#whoRole').textContent = (me.role_label || roleLabel(me.role)) + (isPreview() ? ' preview' : '');
  $('#whoAvatar').textContent = initials(me.employee_name || me.username);
  $('#sideVersion').textContent = 'SMC DTR · ' + EXPECTED_BUILD.replace('2026-12-21-', '');
  applySidebarCollapsed();
  const cpBtn = $('#changePwBtn');
  if (cpBtn) cpBtn.style.display = isPreview() ? 'none' : '';
  // Preview-as lives in the account menu, real Superuser only (fix #27).
  const previewWrap = $('#previewWrap'), banner = $('#viewAsBanner');
  if (previewWrap) {
    previewWrap.hidden = me.real_role !== 'superuser';
    if (me.real_role === 'superuser' && typeof loadCustomPreviewRoles === 'function') loadCustomPreviewRoles();
    document.querySelectorAll('[data-preview]').forEach(b => {
      const on = isPreview() && (me.preview_key || me.role) === b.dataset.preview;
      b.classList.toggle('on', on);
      b.setAttribute('aria-current', on ? 'true' : 'false');
    });
    const exitBtn = $('#exitPreviewMenuBtn');
    if (exitBtn) exitBtn.hidden = !isPreview();
  }
  if (banner) {
    if (isPreview()) {
      banner.style.display = '';
      banner.innerHTML = `Viewing as <b>${esc(me.role_label || roleLabel(me.role))}</b> — read-only preview.
        <button type="button" class="ghost mini" id="exitPreviewBtn">Exit preview</button>`;
      $('#exitPreviewBtn').onclick = () => switchViewAs('');
    } else banner.style.display = 'none';
  }
  if (scanOnly()) { stopSidebarRefresh(); openTerminal(true); return; }
  // Nav per role: Superuser everything; Admin records pages + Settings
  // (Departments view-only there, fix #25 audit — it was unreachable);
  // no scan terminal; User = no system access screen.
  const pages = allowedPages();
  document.querySelectorAll('.nav[data-p]').forEach(n => {
    n.style.display = pages.includes(n.dataset.p) ? '' : 'none';
  });
  const cta = document.querySelector('.scan-row');
  if (cta) cta.style.display = can('scan.terminal') ? '' : 'none';
  $('#app').style.display = 'grid';
  if (!pages.length) {
    $('#main').innerHTML = `<div class="card empty error-card">
      <h3>No system access</h3>
      <p class="sub">This account has no system access yet. It is for QR purposes only.</p>
      ${isPreview() ? '<button class="btn" onclick="switchViewAs(\'\')">Exit preview</button>' : ''}</div>`;
    return;
  }
  go(landingPage());
  startSidebarRefresh();
}
async function switchViewAs(role) {
  try {
    const out = await api(role ? '/api/auth/view-as' : '/api/auth/view-as/exit',
      { method: 'POST', body: role ? { role } : {}, keepSession: true });
    if (typeof dtrClearGenerated === 'function') dtrClearGenerated();
    token = out.token; me = out.user;
    localStorage.setItem('dtr_token', token);
    localStorage.setItem('dtr_user', JSON.stringify(me));
    closeTerminal();
    enterApp();
    toast(role ? `Previewing as ${me.role_label || roleLabel(me.role)} (read-only).` : 'Back to Superuser (full access).');
  } catch (e) { toast(e.message); }
}
function paintSideGuard(g) {
  const el = $('#sideGuard');
  if (!el) return;
  el.innerHTML = `<span class="guard-dot ${g ? 'green' : 'amber'}" aria-hidden="true"></span><span>${
    g ? esc(g.name) + (g.shift ? ' · ' + esc(g.shift.name) : '') : 'No guard'}</span>`;
  el.title = g ? `Guard on duty: ${g.name}${g.shift ? ' · ' + g.shift.name + ' ' + g.shift.label : ''}${g.since ? ' · since ' + g.since : ''}` : 'No guard on duty';
}
async function refreshSideGuard() {
  if (!token) return;
  try {
    const s = await api('/api/scan/status');
    paintSideGuard(s.guardOnDuty);
  } catch (e) { /* ignore */ }
}

// ---------- sidebar (fix #26, cleaned fix #27) ----------
// Small nav badges + guard dot only, from the existing dashboard
// endpoint (records roles only), refreshed every 30s and paused
// while the tab is hidden, a modal is open, or the terminal is.
let sidebarTimer = null;
let sidebarSeq = 0;
function stopSidebarRefresh() {
  sidebarSeq++;
  if (sidebarTimer) { clearInterval(sidebarTimer); sidebarTimer = null; }
}
function startSidebarRefresh() {
  stopSidebarRefresh();
  if (!me || !can('dashboard.view')) return;
  refreshSidebar();
  sidebarTimer = setInterval(refreshSidebar, 30000);
}
async function refreshSidebar(force) {
  if (!token || !me || !can('dashboard.view')) return;
  // force = right after a mutation (fix #46): update badges even
  // while a result modal is open or the terminal is up.
  if (!force && (document.hidden || modalOpen())) return;
  const term = $('#terminal');
  if (!force && term && term.style.display && term.style.display !== 'none') return;
  const seq = ++sidebarSeq;
  const forUser = me.id;
  try {
    const d = await api('/api/dashboard');
    if (seq !== sidebarSeq || !me || me.id !== forUser) return; // stale
    const empBadge = $('#sideEmpBadge');
    if (empBadge) { empBadge.textContent = d.totalEmployees; empBadge.hidden = !d.totalEmployees; }
    const attBadge = $('#sideAttBadge');
    if (attBadge) {
      attBadge.textContent = d.incomplete;
      attBadge.hidden = !d.incomplete;
      attBadge.title = d.incomplete + ' incomplete today';
    }
    paintSideGuard(d.guardOnDuty);
  } catch (e) { /* keep last good sidebar data */ }
}
// Collapse (desktop, remembered) — icons only.
function applySidebarCollapsed() {
  const collapsed = localStorage.getItem('dtr_sidebar_collapsed') === '1';
  $('#app').classList.toggle('sidebar-collapsed', collapsed);
  const btn = $('#sidebarToggle');
  if (btn) {
    btn.setAttribute('aria-expanded', String(!collapsed));
    btn.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    btn.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  }
}
const sidebarToggleEl = $('#sidebarToggle');
if (sidebarToggleEl) sidebarToggleEl.onclick = () => {
  const next = !$('#app').classList.contains('sidebar-collapsed');
  localStorage.setItem('dtr_sidebar_collapsed', next ? '1' : '0');
  applySidebarCollapsed();
};
// Account menu: Change My Password (Batch 3 modal) + labeled Log out.
function closeWhoMenu() {
  const m = $('#whoMenu'); if (m) m.hidden = true;
  const b = $('#whoMenuBtn'); if (b) b.setAttribute('aria-expanded', 'false');
}
const whoMenuBtnEl = $('#whoMenuBtn');
if (whoMenuBtnEl) whoMenuBtnEl.onclick = ev => {
  ev.stopPropagation();
  const m = $('#whoMenu');
  const open = m.hidden;
  m.hidden = !open;
  whoMenuBtnEl.setAttribute('aria-expanded', String(open));
};
document.addEventListener('pointerdown', ev => {
  const wrap = document.querySelector('.who-wrap');
  if (wrap && !wrap.contains(ev.target)) closeWhoMenu();
});
document.addEventListener('keydown', ev => { if (ev.key === 'Escape') closeWhoMenu(); });
const changePwBtnEl = $('#changePwBtn');
if (changePwBtnEl) changePwBtnEl.onclick = () => {
  closeWhoMenu();
  if (typeof changePwModal === 'function') changePwModal();
};

// ---------- router ----------
let currentPage = 'dashboard';
let dashboardTimer = null;
function stopDashboardRefresh() {
  if (dashboardTimer) { clearInterval(dashboardTimer); dashboardTimer = null; }
}
document.querySelectorAll('.nav[data-p]').forEach(n => n.onclick = () => go(n.dataset.p));
function go(page) {
  // Role page guard (fix #22): Guard/User never reach the app pages
  // (terminal / no-access screen instead). Admin Settings renders the
  // Departments view-only page (fix #25).
  if (me && !allowedPages().length) return;
  if (!allowedPages().includes(page)) page = landingPage();
  const navigation = page !== currentPage;
  currentPage = page;
  stopDashboardRefresh(); // renderDashboard re-arms it; other pages stay stopped
  document.querySelectorAll('.nav').forEach(n => {
    const on = n.dataset.p === page;
    n.classList.toggle('on', on);
    if (on) n.setAttribute('aria-current', 'page'); else n.removeAttribute('aria-current');
  });
  document.title = ({ dashboard: 'Dashboard', employees: 'Employees', attendance: 'Attendance',
    dtr: 'Generate DTR', settings: 'Settings', activity: 'Activity Log' }[page] || 'SMC DTR') + ' · SMC DTR System';
  renderPage({ dashboard: renderDashboard, employees: renderEmployees, attendance: renderAttendance,
     dtr: renderDtr, settings: renderSettings, activity: renderActivity }[page] || renderDashboard, { navigation });
}
// Thin top progress bar (fix #12): page renders keep the current content
// on screen and swap when ready — no full-page Loading blank on search,
// filter, pagination or button clicks.
let progressCount = 0;
function showProgress() {
  progressCount++;
  let bar = document.getElementById('pageProgress');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'pageProgress';
    bar.setAttribute('aria-hidden', 'true');
    document.body.appendChild(bar);
  }
  bar.classList.add('on');
}
function hideProgress() {
  progressCount = Math.max(0, progressCount - 1);
  if (!progressCount) {
    const bar = document.getElementById('pageProgress');
    if (bar) bar.classList.remove('on');
  }
}
// Every page render goes through here: content stays visible while the
// next render loads (progress bar only); a failed navigation shows an
// error card with Retry, a failed same-page refresh keeps the last good
// content and toasts instead of blanking the page.
async function renderPage(fn, opts = {}) {
  const scrollY = window.scrollY;
  showProgress();
  try {
    await fn();
    if (!opts.navigation) window.scrollTo(0, scrollY);
  } catch (e) {
    if (!token) return; // session expired — login screen already shown
    if (!opts.navigation && $('#main').innerHTML.trim()) { toast(e.message); return; }
    $('#main').innerHTML = `<div class="card empty error-card">
      <h3>Something went wrong</h3><p class="sub">${esc(e.message)}</p>
      <button class="btn" id="retryBtn">Retry</button></div>`;
    $('#retryBtn').onclick = () => renderPage(fn, { navigation: true });
  } finally { hideProgress(); }
}
// Only the very first load (empty #main) gets a Loading card; with
// content already on screen this is just the progress bar, and the
// render swaps in when ready.
function loading() {
  if (!$('#main').innerHTML.trim()) {
    $('#main').innerHTML = '<div class="card empty">Loading…</div>';
  }
  showProgress();
  setTimeout(hideProgress, 0);
}

// ---------- search suggestions (fix #12) ----------
// Autocomplete dropdown under a toolbar search input: as the user types,
// matching employees appear (name bold, no · department · type, matched
// text highlighted). Click / Enter picks, arrows navigate, Escape or an
// outside click closes. The page still live-filters its table silently;
// this only adds the suggestion list on top of the same input.
// opts: params() -> extra query params object, onPick(employee),
//       onEnter() -> immediate filter when Enter has no suggestion picked.
function highlightMatch(text, query) {
  const safe = esc(text);
  const q = String(query || '').trim();
  if (!q) return safe;
  const idx = safe.toLowerCase().indexOf(esc(q).toLowerCase());
  if (idx < 0) return safe;
  return safe.slice(0, idx) + '<mark>' + safe.slice(idx, idx + esc(q).length) + '</mark>' + safe.slice(idx + esc(q).length);
}
function attachSearchSuggestions(input, opts) {
  if (!input || input.dataset.suggestBound) return;
  input.dataset.suggestBound = '1';
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'false');
  const box = document.createElement('div');
  box.className = 'search-suggest';
  box.setAttribute('role', 'listbox');
  box.hidden = true;
  input.parentElement.appendChild(box);
  let rows = [], activeIdx = -1, seq = 0, deb = null;
  const close = () => {
    box.hidden = true; activeIdx = -1;
    input.setAttribute('aria-expanded', 'false');
  };
  const render = query => {
    box.innerHTML = rows.length
      ? rows.map((e, i) => `<button type="button" role="option" aria-selected="${i === activeIdx}"
          class="search-suggest-item${i === activeIdx ? ' on' : ''}" data-idx="${i}">
          <b>${highlightMatch(e.name, query)}</b>
          <span>${highlightMatch(e.employee_no, query)} · ${esc([e.department, typeLabel(e.type)].filter(Boolean).join(' · '))}</span>
        </button>`).join('')
      : '<div class="search-suggest-none">No matches</div>';
    box.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    box.querySelectorAll('.search-suggest-item').forEach(b => {
      b.onmousedown = ev => { ev.preventDefault(); pick(rows[Number(b.dataset.idx)]); };
    });
  };
  const pick = emp => { if (!emp) return; close(); opts.onPick(emp); };
  const fetchRows = async () => {
    const query = input.value.trim();
    if (!query) { close(); return; }
    const mySeq = ++seq;
    const qs = new URLSearchParams({ search: query, page: 1, per_page: 8, ...(opts.params ? opts.params() : {}) });
    try {
      const out = await api('/api/employees?' + qs);
      if (mySeq !== seq || !document.contains(input)) return; // stale / re-rendered away
      rows = out.rows || out;
      activeIdx = rows.length ? 0 : -1;
      render(query);
    } catch (e) { if (mySeq === seq) close(); }
  };
  input.addEventListener('input', () => {
    clearTimeout(deb);
    if (!input.value.trim()) { seq++; close(); return; }
    deb = setTimeout(fetchRows, 200);
  });
  input.addEventListener('focus', () => { if (input.value.trim() && box.hidden) fetchRows(); });
  input.addEventListener('keydown', ev => {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      if (box.hidden || !rows.length) return;
      ev.preventDefault();
      activeIdx = (activeIdx + (ev.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
      render(input.value.trim());
    } else if (ev.key === 'Enter') {
      if (!box.hidden && activeIdx >= 0 && rows[activeIdx]) { ev.preventDefault(); pick(rows[activeIdx]); }
      else { close(); if (opts.onEnter) opts.onEnter(); }
    } else if (ev.key === 'Escape') {
      if (!box.hidden) { ev.preventDefault(); ev.stopPropagation(); close(); }
    }
  });
  const outside = ev => {
    if (!document.contains(input)) { document.removeEventListener('pointerdown', outside); return; }
    if (!box.hidden && !input.parentElement.contains(ev.target)) close();
  };
  document.addEventListener('pointerdown', outside);
}


// ---------- custom calendar picker (fix #24) ----------
// Shared SMC calendar replacing the native date input (Attendance) and
// the Month/Year/Period dropdowns (Generate DTR date range). One
// component, two modes: single date, or range with presets.
// openCalendarPicker(anchorBtn, { mode, value, from, to, maxDays,
//   onApply(from, to), onClear() })
const CAL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const CAL_MONTHS_SHORT = CAL_MONTHS.map(m => m.slice(0, 3));
function calPad(n) { return String(n).padStart(2, '0'); }
function calStr(y, m, d) { return `${y}-${calPad(m)}-${calPad(d)}`; }
function calParse(ds) { const [y, m, d] = ds.split('-').map(Number); return { y, m, d }; }
function calAddDays(ds, n) {
  const { y, m, d } = calParse(ds);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return calStr(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}
function calDaysBetween(a, b) {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;
}
function calDaysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
// "Tue, Dec 22, 2026"
function calFmtLong(ds) {
  const { y, m, d } = calParse(ds);
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${wd}, ${CAL_MONTHS_SHORT[m - 1]} ${d}, ${y}`;
}
// "Dec 1 – Dec 31, 2026 · 31 days"
function calRangeLabel(from, to) {
  const a = calParse(from), b = calParse(to);
  const days = calDaysBetween(from, to);
  const left = `${CAL_MONTHS_SHORT[a.m - 1]} ${a.d}${a.y !== b.y ? ', ' + a.y : ''}`;
  const right = `${CAL_MONTHS_SHORT[b.m - 1]} ${b.d}, ${b.y}`;
  return `${left} – ${right} · ${days} day${days === 1 ? '' : 's'}`;
}
// Range presets relative to a reference date (today by default).
function calPresets(ref) {
  const today = ref || todayStr();
  const { y, m, d } = calParse(today);
  const month = `${y}-${calPad(m)}`;
  const last = calDaysInMonth(y, m);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const weekStart = calAddDays(today, -((wd + 6) % 7)); // Monday
  return [
    { key: 'month', label: 'Whole Month', from: `${month}-01`, to: `${month}-${calPad(last)}` },
    { key: 'first', label: 'Quincena 1–15', from: `${month}-01`, to: `${month}-15` },
    { key: 'second', label: 'Quincena 16–End', from: `${month}-16`, to: `${month}-${calPad(last)}` },
    { key: 'week', label: 'This Week', from: weekStart, to: calAddDays(weekStart, 6) },
    { key: 'last7', label: 'Last 7 Days', from: calAddDays(today, -6), to: today },
  ];
}
let calPop = null;
function closeCalendarPicker() {
  if (!calPop) return;
  calPop.remove();
  calPop = null;
  document.removeEventListener('pointerdown', calOutside, true);
}
function calOutside(ev) {
  if (calPop && !calPop.contains(ev.target) && !calPop._anchor.contains(ev.target)) {
    closeCalendarPicker();
  }
}
function openCalendarPicker(anchor, opts) {
  closeCalendarPicker();
  const mode = opts.mode === 'range' ? 'range' : 'single';
  const maxDays = opts.maxDays || 62;
  const today = todayStr();
  let selFrom = mode === 'range' ? (opts.from || today) : (opts.value || today);
  let selTo = mode === 'range' ? (opts.to || selFrom) : selFrom;
  let pickingEnd = false;
  let hoverDay = null;
  let focusDay = selFrom;
  let view = calParse(selFrom);
  const pop = document.createElement('div');
  pop.className = 'cal-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', mode === 'range' ? 'Choose date range' : 'Choose date');
  pop._anchor = anchor;
  document.body.appendChild(pop);
  calPop = pop;
  const position = () => {
    // Fix #36: never clipped — open upward when below lacks room
    // (Record Leave modal), clamp inside viewport, scroll internally
    // when taller than the available space.
    const r = anchor.getBoundingClientRect();
    const w = pop.offsetWidth;
    let left = Math.min(r.left, window.innerWidth - w - 8);
    left = Math.max(8, left);
    pop.style.maxHeight = '';
    const h = pop.offsetHeight;
    const below = window.innerHeight - r.bottom - 16;
    const above = r.top - 16;
    let top, avail;
    if (h <= below || below >= above) { top = r.bottom + 8; avail = below; }
    else { avail = above; top = Math.max(8, r.top - Math.min(h, avail) - 8); }
    pop.style.maxHeight = Math.max(220, avail) + 'px';
    pop.style.overflowY = 'auto';
    pop.style.left = left + 'px';
    pop.style.top = Math.max(8, Math.min(top, window.innerHeight - 8 - Math.min(h, avail))) + 'px';
  };
  const rangeEnd = () => (pickingEnd && hoverDay && hoverDay >= selFrom) ? hoverDay : selTo;
  const paint = () => {
    const { y, m } = view;
    const first = calStr(y, m, 1);
    const startWd = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    const gridStart = calAddDays(first, -startWd);
    const end = rangeEnd();
    const cells = [];
    for (let i = 0; i < 42; i++) {
      const ds = calAddDays(gridStart, i);
      const p = calParse(ds);
      const wd = i % 7;
      const cls = ['cal-day'];
      if (p.m !== m) cls.push('other');
      if (wd === 0) cls.push('sun');
      if (ds === today) cls.push('today');
      if (mode === 'single' && ds === selFrom) cls.push('sel');
      if (mode === 'range') {
        if (ds === selFrom || (ds === end && end !== selFrom)) cls.push('sel');
        else if (ds > selFrom && ds < end) cls.push('inrange');
        if (ds === selFrom && end > selFrom) cls.push('range-start');
        if (ds === end && end > selFrom) cls.push('range-end');
      }
      if (ds === focusDay) cls.push('focus');
      cells.push(`<button type="button" class="${cls.join(' ')}" data-date="${ds}"
        aria-label="${calFmtLong(ds)}" aria-pressed="${cls.includes('sel')}">${p.d}</button>`);
    }
    const years = [];
    for (let yy = view.y + 2; yy >= view.y - 6; yy--) years.push(yy);
    const span = mode === 'range' && selTo ? calDaysBetween(selFrom, selTo) : 1;
    const over = mode === 'range' && span > maxDays;
    pop.innerHTML = `
    <div class="cal-head">
      <button type="button" class="cal-nav" data-nav="-1" aria-label="Previous month">‹</button>
      <div class="cal-head-mid">
        <select class="cal-month" aria-label="Month">${CAL_MONTHS.map((name, i) =>
          `<option value="${i + 1}" ${m === i + 1 ? 'selected' : ''}>${name}</option>`).join('')}</select>
        <select class="cal-year" aria-label="Year">${years.map(yy =>
          `<option value="${yy}" ${y === yy ? 'selected' : ''}>${yy}</option>`).join('')}</select>
      </div>
      <button type="button" class="cal-nav" data-nav="1" aria-label="Next month">›</button>
    </div>
    ${mode === 'range' && opts.presets !== false ? `<div class="cal-presets">${calPresets(today).map(pr =>
      `<button type="button" class="cal-preset${selFrom === pr.from && selTo === pr.to && !pickingEnd ? ' on' : ''}"
        data-preset="${pr.key}">${pr.label}</button>`).join('')}</div>
    <div class="cal-range-label">${pickingEnd
      ? `Start: <b>${calFmtLong(selFrom)}</b> — now click the end date`
      : `<b>${calRangeLabel(selFrom, selTo)}</b>`}${over ? ` <span class="cal-over">max ${maxDays} days</span>` : ''}</div>` : ''}
    <div class="cal-week">${['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d, i) =>
      `<span class="${i === 0 ? 'sun' : ''}">${d}</span>`).join('')}</div>
    <div class="cal-grid" tabindex="0" role="grid" aria-label="Calendar">${cells.join('')}</div>
    <div class="cal-foot">
      <button type="button" class="ghost mini" data-act="today">Today</button>
      <button type="button" class="ghost mini" data-act="clear">Clear</button>
      <span class="cal-foot-spacer"></span>
      ${mode === 'range' ? `<button type="button" class="ghost mini" data-act="cancel">Cancel</button>
      <button type="button" class="btn mini cal-apply" data-act="apply" ${pickingEnd || over ? 'disabled' : ''}>Apply</button>` : ''}
    </div>`;
    position();
    pop.querySelectorAll('.cal-nav').forEach(b => b.onclick = () => {
      const dt = new Date(Date.UTC(view.y, view.m - 1 + Number(b.dataset.nav), 1));
      view = { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1 };
      paint();
    });
    pop.querySelector('.cal-month').onchange = ev => { view = { ...view, m: Number(ev.target.value) }; paint(); };
    pop.querySelector('.cal-year').onchange = ev => { view = { ...view, y: Number(ev.target.value) }; paint(); };
    pop.querySelectorAll('.cal-day').forEach(b => {
      b.onclick = () => pick(b.dataset.date);
      b.onmouseenter = () => {
        if (mode === 'range' && pickingEnd && hoverDay !== b.dataset.date) {
          hoverDay = b.dataset.date;
          paint();
        }
      };
    });
    pop.querySelectorAll('.cal-preset').forEach(b => b.onclick = () => {
      const pr = calPresets(today).find(x => x.key === b.dataset.preset);
      selFrom = pr.from; selTo = pr.to; pickingEnd = false; hoverDay = null;
      focusDay = selFrom; view = calParse(selFrom);
      paint();
    });
    pop.querySelectorAll('[data-act]').forEach(b => b.onclick = () => {
      const act = b.dataset.act;
      if (act === 'cancel') { closeCalendarPicker(); anchor.focus(); }
      else if (act === 'today') {
        if (mode === 'single') { closeCalendarPicker(); opts.onApply(today, today); }
        else { selFrom = today; selTo = today; pickingEnd = false; focusDay = today; view = calParse(today); paint(); }
      } else if (act === 'clear') {
        if (mode === 'single') { closeCalendarPicker(); if (opts.onClear) opts.onClear(); else opts.onApply(today, today); }
        else { pickingEnd = true; selTo = selFrom; hoverDay = null; paint(); }
      } else if (act === 'apply') {
        closeCalendarPicker();
        opts.onApply(selFrom, selTo);
      }
    });
    const grid = pop.querySelector('.cal-grid');
    grid.onkeydown = ev => {
      const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
      if (moves[ev.key] !== undefined) {
        ev.preventDefault();
        focusDay = calAddDays(focusDay, moves[ev.key]);
        view = calParse(focusDay);
        paint();
        pop.querySelector('.cal-grid').focus();
      } else if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        pick(focusDay);
      } else if (ev.key === 'PageUp' || ev.key === 'PageDown') {
        ev.preventDefault();
        const dt = new Date(Date.UTC(view.y, view.m - 1 + (ev.key === 'PageDown' ? 1 : -1), 1));
        view = { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1 };
        paint();
        pop.querySelector('.cal-grid').focus();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        closeCalendarPicker();
        anchor.focus();
      }
    };
  };
  const pick = ds => {
    focusDay = ds;
    if (mode === 'single') {
      closeCalendarPicker();
      opts.onApply(ds, ds);
      return;
    }
    if (!pickingEnd) {
      selFrom = ds; selTo = ds; pickingEnd = true; hoverDay = ds;
    } else {
      if (ds < selFrom) { selTo = selFrom; selFrom = ds; } // swap reversed
      else selTo = ds;
      pickingEnd = false; hoverDay = null;
    }
    view = calParse(ds);
    paint();
  };
  paint();
  document.addEventListener('pointerdown', calOutside, true);
  const grid = pop.querySelector('.cal-grid');
  if (grid) grid.focus();
}
