// Batch 2 batch-2-attendance-dtr.js — owns: Attendance + Generate DTR incl. quincena summary and CSV export.
// Classic script; load order in index.html matters. Edit only this batch for changes here.
'use strict';
// ---------- attendance ----------
let attFilter = { date: '', search: '', status: '', department_id: '', type: '' };
let attPage = 1;
// Attendance owns its page size (fix #9): fix #8 renamed the old shared
// page-size global in Batch 1 and broke this page — each page now keeps
// its own state so a rename in one batch cannot crash another.
let attPerPage = 25;
let attLogNames = {};
let attSort = { key: 'name', dir: 'asc' };
let attTimer = null;
let attUpdatedAt = null;
let attRowsById = {};
let attRenderSeq = 0;
function stopAttRefresh() {
  if (attTimer) { clearInterval(attTimer); attTimer = null; }
}
function attShiftDate(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const pad = n => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}
function attSortTh(key, label) {
  const on = attSort.key === key;
  const arrow = on ? (attSort.dir === 'asc' ? ' ↑' : ' ↓') : '';
  return `<th ${on ? `aria-sort="${attSort.dir === 'asc' ? 'ascending' : 'descending'}"` : ''}>` +
    `<button type="button" class="sort-btn${on ? ' on' : ''}" onclick="toggleAttSort('${key}')" ` +
    `title="Sort by ${label}">${label}${arrow}</button></th>`;
}
function toggleAttSort(key) {
  if (attSort.key === key) attSort.dir = attSort.dir === 'asc' ? 'desc' : 'asc';
  else attSort = { key, dir: key === 'hours' ? 'desc' : 'asc' };
  attPage = 1;
  renderPage(() => renderAttendance({ partial: true }));
}
// Employee name -> attendance history (Batch 1 global attendanceHistoryModal,
// verified defined there; it reads empById for the header name, so seed it
// from the attendance row first — Batch 1 stays untouched).
function attHistory(id) {
  if (typeof empById !== 'undefined' && attRowsById[id]) empById[id] = attRowsById[id];
  attendanceHistoryModal(id);
}
// Click a missing dash -> Add Log prefilled with employee + slot + date.
function addLogFor(employeeId, slot) {
  addLogModal({ employee: attRowsById[employeeId], slot, date: attFilter.date });
}
// Pagination footer attached to the attendance table card, same refined
// language as Employees (fix #8): "Showing X–Y of Z employees", rows per
// page, Prev / page numbers with ellipsis / Next.
function attPagerHtml(page, total, perPage) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  const from = total === 0 ? 0 : (page - 1) * perPage + 1;
  const to = Math.min(total, page * perPage);
  const nums = [];
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - page) <= 1) nums.push(p);
    else if (nums[nums.length - 1] !== '…') nums.push('…');
  }
  return `<div class="att-pager">
    <span class="att-pager-info">Showing ${from}–${to} of ${total} ${total === 1 ? 'employee' : 'employees'}</span>
    <span class="att-pager-spacer"></span>
    <label class="att-pager-rows">Rows per page
      <select id="attPerPage">${[10, 25, 50, 100].map(n =>
        `<option value="${n}" ${perPage === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <div class="att-pager-pages">
      <button type="button" class="ghost mini att-page-btn" id="attPgPrev" ${page <= 1 ? 'disabled' : ''}>← Prev</button>
      ${nums.map(p => p === '…'
        ? '<span class="att-page-ellipsis">…</span>'
        : `<button type="button" class="ghost mini att-page-btn${p === page ? ' on' : ''}" data-page="${p}" ${p === page ? 'aria-current="page"' : ''}>${p}</button>`).join('')}
      <button type="button" class="ghost mini att-page-btn" id="attPgNext" ${page >= pages ? 'disabled' : ''}>Next →</button>
    </div>
  </div>`;
}
async function renderAttendance(opts) {
  // opts: true = silent auto-refresh (legacy), { partial: true } =
  // search/filter/pagination swap of the results area only (fix #12):
  // toolbar, search focus and scroll stay put, no Loading blank.
  const silent = opts === true || Boolean(opts && opts.partial);
  const partial = Boolean((opts === true || (opts && opts.partial)) && $('#attResults'));
  const force = Boolean(opts && opts.force); // fix #46 post-mutation
  const seq = ++attRenderSeq;
  if (!attFilter.date) attFilter.date = todayStr();
  const scrollY = silent ? window.scrollY : 0;
  departments = await api('/api/departments');
  const qs = new URLSearchParams({ ...Object.fromEntries(Object.entries(attFilter).filter(([, v]) => v)),
    page: attPage, per_page: attPerPage, sort: attSort.key, dir: attSort.dir });
  const out = await api('/api/attendance?' + qs);
  if (seq !== attRenderSeq) return; // a newer render superseded this one
  // A silent refresh must not clobber a page/modal moved to mid-fetch;
  // force (right after a log change) updates the table behind the modal.
  if (silent && (currentPage !== 'attendance' || (!force && modalOpen()))) return;
  attUpdatedAt = new Date();
  attRowsById = {};
  out.rows.forEach(r => attRowsById[r.employee.id] = r.employee);
  const sum = out.summary || { present: 0, absent: 0, incomplete: 0 };
  attPage = out.page;
  attLogNames = {};
  out.rows.forEach(r => r.logs.forEach(l => attLogNames[l.id] = r.employee.name));
  const filtersActive = Boolean(attFilter.search || attFilter.department_id || attFilter.status || attFilter.type);
  const byLine = log => log && log.recorded_by
    ? `<span class="att-byline">${log.recorded_by === 'manual' ? 'manual entry' : 'by ' + esc(log.recorded_by)}</span>` : '';
  const fixBtn = log => can('attendance.edit')
    ? `<button class="ghost att-fix" title="Fix this log" data-log-id="${log.id}" data-label="${esc(log.label)}" data-at="${esc(log.at)}" onclick="fixLogModal(Number(this.dataset.logId),this.dataset.label,this.dataset.at)">✎ Fix</button>` : '';
  const slotLabel = { am_in: 'AM Time In', am_out: 'AM Time Out', pm_in: 'PM Time In', pm_out: 'PM Time Out', in: 'Time In', out: 'Time Out' };
  const addBtn = (row, slot) => can('attendance.edit')
    ? `<button type="button" class="att-addlog" title="Add ${slotLabel[slot]} log for ${esc(row.employee.name)}"
      onclick="addLogFor(${row.employee.id},'${slot}')">— <span>+ Add</span></button>`
    : `<span class="att-dash" title="View only">—</span>`;
  const cell = (row, slot) => {
    const log = row.logs.find(l => l.slot === slot);
    const val = { am_in: row.day.amIn, am_out: row.day.amOut, pm_in: row.day.pmIn, pm_out: row.day.pmOut }[slot];
    return val ? `<span class="att-time">${val}</span>${log ? `<br>${fixBtn(log)}${byLine(log)}` : ''}`
      : addBtn(row, slot);
  };
  const statusCell = row => `${row.day.status==='leave'?`<span class="tag t-grn">Leave ${esc(row.day.leave_type||'')}</span>`:statusTag(row.day.status)}` +
    (row.day.late_minutes > 0 ? ` <span class="tag t-amb" title="Minutes beyond schedule start + grace">Late ${row.day.late_minutes}m</span>` : '') +
    (row.day.missing && row.day.missing.length
      ? `<span class="att-missing">Missing ${row.day.missing.join(' + ')}</span>` : '') +
    (row.day.remark && !/^Late \d+m$/.test(row.day.remark) ? `<span class="att-missing">${esc(row.day.remark)}</span>` : '');
  const info = out.day_info || {};
  const dayLabel = new Date(attFilter.date + 'T12:00:00').toLocaleDateString('en-PH',
    { month: 'long', day: 'numeric', year: 'numeric' }) + (info.weekday ? ` · ${info.weekday}` : '');
  const dayBadges =
    (info.holiday ? ` <span class="att-daybadge holiday">${esc(info.holiday)}</span>` : '') +
    (info.is_weekend ? ' <span class="att-daybadge">Sunday</span>' : '') +
    (info.is_future ? ' <span class="att-daybadge future">Future date</span>' : '');
  const updatedLabel = attUpdatedAt
    ? 'Updated ' + attUpdatedAt.toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' })
    : '';
  // Identity hierarchy like Employees: bolder name, muted number, smaller
  // department · type. Photo is stripped from the attendance API row, so
  // avatarHtml falls back to initials.
  const identity = e => `<div class="att-emp">${avatarHtml(e)}<div class="att-id">
    ${!can('employees.view') ? `<span class="att-name">${esc(e.name)}</span>`
      : `<button type="button" class="att-name att-name-btn" title="View attendance history — ${esc(e.name)}"
      onclick="attHistory(${e.id})">${esc(e.name)}</button>`}
    <span class="att-no">${esc(e.employee_no)}</span>
    <span class="att-meta">${esc([e.department, typeLabel(e.type), e.schedule_name].filter(Boolean).join(' · '))}</span>
  </div></div>`;
  // Fix #42: status filter is one clean dropdown with counts in the
  // options (was a row of chips duplicating this select).
  const attStatusOptions = s => [
    ['', 'Total', s.total ?? out.total], ['present_all', 'Present', s.present],
    ['absent', 'Absent', s.absent], ['incomplete', 'Incomplete', s.incomplete],
    ['late', 'Late', s.late || 0], ['leave', 'Leave', s.leave || 0],
    ['no_log', 'No log', s.no_log || 0], ['not_yet', 'Not yet', s.not_yet || 0],
    ['no_class', 'No class', s.no_class || 0],
  ].map(([v, l, n]) => `<option value="${v}" ${attFilter.status === v ? 'selected' : ''}>${l} (${n})</option>`).join('');
  const toolbarHtml = `
  <div class="topbar"><div><div class="date" id="attDayLabel">${dayLabel}${dayBadges}</div><h2>Attendance</h2></div>
    <div class="att-top-actions">
      <span class="att-updated" id="attUpdated">${updatedLabel}</span>
      <button type="button" class="ghost att-refresh" id="attRefresh" title="Refresh attendance">↻ Refresh</button>
      ${can('attendance.export') ? '<button type="button" class="ghost" id="attExport">Export CSV</button><button type="button" class="ghost" id="attPrint">Print</button>' : '<span class="tag t-gry">View only</span>'}
      ${can('attendance.edit') ? '<button class="btn" onclick="addLogModal()">+ Add Log</button>' : ''}
    </div></div>
  <div class="toolbar att-toolbar">
    <button type="button" class="ghost att-daynav" id="attPrevDay" title="Previous day" aria-label="Previous day">‹</button>
    <button type="button" class="cal-btn" id="attDateBtn" title="Pick a date" aria-haspopup="dialog"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg><span id="attDateLabel">${calFmtLong(attFilter.date)}</span></button>
    <button type="button" class="ghost att-daynav" id="attNextDay" title="Next day" aria-label="Next day">›</button>
    <button type="button" class="ghost" id="attToday">Today</button>
    <span class="search-wrap"><input id="attSearch" placeholder="Search employee" value="${esc(attFilter.search)}"></span>
    <select id="attDept" class="filter-select"><option value="">All Departments</option>
      ${departments.map(d => `<option value="${d.id}" ${String(attFilter.department_id) === String(d.id) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
    <select id="attStatus" class="filter-select" aria-label="Filter by status" title="Filter by status">${attStatusOptions(sum)}</select>
    <select id="attType" class="filter-select"><option value="">All Types</option>
      ${[['regular', 'Regular'], ['parttime', 'Part-time'], ['guard', 'Guard']].map(([v, l]) =>
        `<option value="${v}" ${attFilter.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <button type="button" class="ghost" id="attClearFilters" ${filtersActive ? '' : 'style="display:none"'}>Clear</button>
  </div>`;
  const resultsHtml = `
  <div class="att-tablecard"><div class="tablewrap att-tablewrap"><table class="att-table">
    <colgroup><col style="width:30%"><col style="width:11%"><col style="width:11%"><col style="width:11%"><col style="width:11%"><col style="width:8%"><col style="width:18%"></colgroup>
    <tr>${attSortTh('name', 'Employee')}<th>AM In</th><th>AM Out</th><th>PM In</th><th>PM Out</th>${attSortTh('hours', 'Hours')}${attSortTh('status', 'Status')}</tr>
  ${out.rows.length ? out.rows.map(r => !isFlexibleEmp(r.employee) ? `<tr>
      <td>${identity(r.employee)}</td>
      <td>${cell(r, 'am_in')}</td>
      <td>${cell(r, 'am_out')}</td><td>${cell(r, 'pm_in')}</td><td>${cell(r, 'pm_out')}</td>
      <td><b class="att-hours">${Number(r.day.hours).toFixed(2).replace(/\.?0+$/, '')}</b></td><td>${statusCell(r)}</td></tr>`
    : `<tr><td>${identity(r.employee)}</td>
      <td colspan="4">${r.employee.type === 'parttime'
        ? `<span class="att-declared">Declared: ${r.day.declared_blocks && r.day.declared_blocks.length
            ? esc(r.day.declared_blocks.map(b => b.label).join(' · ')) : 'No class'}</span><br>`
        : r.day.declared_shift
        ? `<span class="att-declared">Shift: ${esc(r.day.declared_shift.name)} · ${esc(r.day.declared_shift.label)}</span><br>` : ''}${r.day.pairs.length
        ? `<span class="att-pairs">${r.day.pairs.map(p =>
            `<span class="att-pair${p.out ? '' : ' open'}"${p.out ? '' : ' title="No Time Out yet"'}>${p.in} → ${p.out || '…'}</span>`).join('')}</span>` +
          (r.day.pairs.some(p => !p.out) ? ` ${addBtn(r, 'out')}` : '')
        : addBtn(r, 'in')}
      ${r.logs.map(l => `<br><span class="att-logline">${l.label} ${l.time}</span> ${fixBtn(l)}${byLine(l)}`).join('')}</td>
      <td><b class="att-hours">${Number(r.day.hours).toFixed(2).replace(/\.?0+$/, '')}</b></td><td>${statusCell(r)}</td></tr>`).join('')
    : `<tr><td colspan="7" class="empty">${sum.total === 0
        ? 'No active employees yet — add employees first.'
        : filtersActive ? 'No employees match these filters.' : 'No employees found.'}</td></tr>`}
  </table></div>
  ${attPagerHtml(out.page, out.total, out.per_page)}</div>`;
  // Handlers inside the results area (pager/refresh — rebound per swap).
  const bindResults = () => {
    const refreshBtn = $('#attRefresh');
    if (refreshBtn) refreshBtn.onclick = () => renderAttendance(true).catch(e => toast(e.message));
    const prev = $('#attPgPrev'), next = $('#attPgNext');
    if (prev) prev.onclick = () => { attPage--; renderPage(() => renderAttendance({ partial: true })); };
    if (next) next.onclick = () => { attPage++; renderPage(() => renderAttendance({ partial: true })); };
    document.querySelectorAll('.att-page-btn[data-page]').forEach(b => b.onclick = () => {
      attPage = Number(b.dataset.page);
      renderPage(() => renderAttendance({ partial: true }));
    });
    const perPageSel = $('#attPerPage');
    if (perPageSel) perPageSel.onchange = () => {
      attPerPage = Number(perPageSel.value) || 25;
      attPage = 1;
      renderPage(() => renderAttendance({ partial: true }));
    };
  };
  if (partial) {
    $('#attResults').innerHTML = resultsHtml;
    const label = $('#attDayLabel');
    if (label) label.innerHTML = `${dayLabel}${dayBadges}`;
    const dateLabel = $('#attDateLabel');
    if (dateLabel) dateLabel.textContent = calFmtLong(attFilter.date);
    const statusSel = $('#attStatus');
    // Refresh option counts + selection in place (dashboard late/stat
    // buttons land here with attFilter.status preset — fix #42).
    if (statusSel) { statusSel.innerHTML = attStatusOptions(sum); statusSel.value = attFilter.status; }
    const upd = $('#attUpdated');
    if (upd) upd.textContent = updatedLabel;
    const clearBtn = $('#attClearFilters');
    if (clearBtn) clearBtn.style.display = filtersActive ? '' : 'none';
    bindResults();
  } else {
    $('#main').innerHTML = toolbarHtml + `<div id="attResults">${resultsHtml}</div>`;
    const refilter = () => {
      attFilter = { ...attFilter, search: $('#attSearch').value, status: $('#attStatus').value,
        department_id: $('#attDept').value, type: $('#attType').value };
      attPage = 1;
      renderPage(() => renderAttendance({ partial: true }));
    };
    // Custom calendar (fix #24) replaces the native date input.
    $('#attDateBtn').onclick = ev => openCalendarPicker(ev.currentTarget, {
      mode: 'single', value: attFilter.date,
      onApply: ds => {
        attFilter = { ...attFilter, date: ds };
        attPage = 1;
        renderPage(() => renderAttendance({ partial: true }));
      },
      onClear: () => {
        attFilter = { ...attFilter, date: todayStr() };
        attPage = 1;
        renderPage(() => renderAttendance({ partial: true }));
      },
    });
    $('#attStatus').onchange = refilter; $('#attDept').onchange = refilter; $('#attType').onchange = refilter;
    let deb; $('#attSearch').oninput = () => { clearTimeout(deb); deb = setTimeout(refilter, 300); };
    if (can('employees.view')) attachSearchSuggestions($('#attSearch'), {
      params: () => ({ status: 'active' }),
      onPick: emp => { $('#attSearch').value = emp.employee_no; refilter(); },
      onEnter: () => { clearTimeout(deb); refilter(); },
    });
    const shiftDay = days => {
      attFilter = { ...attFilter, date: attShiftDate(attFilter.date, days) };
      attPage = 1;
      renderPage(() => renderAttendance({ partial: true }));
    };
    $('#attPrevDay').onclick = () => shiftDay(-1);
    $('#attNextDay').onclick = () => shiftDay(1);
    if ($('#attExport')) $('#attExport').onclick = ev => exportAttendanceCsv(ev.currentTarget);
    if ($('#attPrint')) $('#attPrint').onclick = ev => printAttendance(ev.currentTarget);
    $('#attToday').onclick = () => {
      attFilter = { ...attFilter, date: todayStr() };
      attPage = 1;
      renderPage(() => renderAttendance({ partial: true }));
    };
    $('#attClearFilters').onclick = () => {
      attFilter = { ...attFilter, search: '', status: '', department_id: '', type: '' }; // date stays
      attPage = 1;
      $('#attSearch').value = ''; $('#attStatus').value = ''; $('#attDept').value = ''; $('#attType').value = '';
      renderPage(() => renderAttendance({ partial: true }));
    };
    bindResults();
  }
  if (silent) window.scrollTo(0, scrollY);
  // Auto-refresh every 30s only while viewing today. Re-armed each render
  // (old interval cleared first, no stacking); tick self-stops off-page and
  // pauses while a modal is open or the search box is focused/typing.
  stopAttRefresh();
  if (attFilter.date === todayStr()) {
    attTimer = setInterval(() => {
      if (currentPage !== 'attendance') { stopAttRefresh(); return; }
      if (modalOpen() || calPop || document.activeElement === $('#attSearch') || document.querySelector('.search-suggest:not([hidden])')) return;
      renderAttendance(true).catch(() => { /* keep showing last good data */ });
    }, 30000);
  }
}

// ---------- daily export / print (fix #11) ----------
// Same filters + sort as the table; backend returns ALL filtered rows.
function attExportQs(extra) {
  const qs = new URLSearchParams({ ...Object.fromEntries(Object.entries(attFilter).filter(([, v]) => v)),
    sort: attSort.key, dir: attSort.dir });
  if (extra) for (const [k, v] of Object.entries(extra)) qs.set(k, v);
  return qs;
}
async function exportAttendanceCsv(btn) {
  await withBusy(btn, async () => {
    try {
      const res = await fetch('/api/attendance/export?' + attExportQs(),
        { headers: { Authorization: 'Bearer ' + token } });
      if (res.status === 401 && token) { expireSession(); return; }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        return toast(data.error || 'CSV export failed.');
      }
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `attendance-${attFilter.date}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { toast('CSV export failed. Check your connection and try again.'); }
  }, 'Exporting…');
}
const ATT_STATUS_LABEL = { present: 'Present', absent: 'Absent',
  incomplete: 'Incomplete', weekend: 'Sunday', holiday: 'Holiday',
  no_log: 'No log', not_yet: 'Not yet', scheduled: 'Scheduled', no_class: 'No class', late: 'Late' };
function attPrintHtml(out) {
  const info = out.day_info || {};
  const sum = out.summary || {};
  const dateLabel = new Date(out.date + 'T12:00:00').toLocaleDateString('en-PH',
    { month: 'long', day: 'numeric', year: 'numeric' });
  const generated = new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila',
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const dept = departments.find(d => String(d.id) === String(attFilter.department_id));
  const filterBits = [
    dept ? 'Department: ' + dept.name : '',
    attFilter.type ? 'Type: ' + typeLabel(attFilter.type) : '',
    attFilter.status ? 'Status: ' + (ATT_STATUS_LABEL[attFilter.status] ||
      (attFilter.status === 'present_all' ? 'Present' : attFilter.status)) : '',
    attFilter.search ? 'Search: "' + attFilter.search + '"' : '',
  ].filter(Boolean);
  const rows = out.rows.map(r => {
    const e = r.employee, d = r.day;
    const logs = isFlexibleEmp(e) ? d.pairs.map(x => `${x.in} → ${x.out || '…'}`).join('; ') : '';
    return `<tr>
      <td class="l"><b>${esc(e.name)}</b><br><span class="mut">${esc(e.employee_no)}</span></td>
      <td class="l">${esc(e.department || '—')}</td>
      <td>${esc(typeLabel(e.type))}</td>
      <td>${d.amIn || ''}</td><td>${d.amOut || ''}</td><td>${d.pmIn || ''}</td><td>${d.pmOut || ''}</td>
      <td class="l">${d.declared_shift
        ? 'Shift: ' + esc(d.declared_shift.name) + ' · ' + esc(d.declared_shift.label) + '<br>'
        : d.declared_blocks && d.declared_blocks.length
        ? 'Declared: ' + esc(d.declared_blocks.map(b => b.label).join('; ')) + '<br>' : ''}${esc(logs)}</td>
      <td><b>${d.hours}</b></td>
      <td>${esc(ATT_STATUS_LABEL[d.status] || d.status)}${d.late_minutes > 0 ? `<br>Late ${d.late_minutes}m` : ''}</td>
      <td class="l">${esc((d.missing || []).join(' + '))}</td></tr>`;
  }).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<title>Daily Attendance — ${esc(dateLabel)}</title>
<style>
@page{size:A4 landscape;margin:10mm;@bottom-center{content:"Page " counter(page) " of " counter(pages);font-size:10px;color:#888}}
body{font-family:Arial,Helvetica,sans-serif;color:#222;margin:0}
.sch{font-weight:800;letter-spacing:.4px;text-align:center}
.addr{text-align:center;color:#666;font-size:12px}
.ttl{text-align:center;letter-spacing:2px;font-size:14px;font-weight:700;margin:12px 0 2px}
.sub{text-align:center;color:#555;font-size:12.5px;margin-bottom:4px}
.sum{text-align:center;font-size:12.5px;margin:8px 0 12px}
.sum b{color:#761111}
table{width:100%;border-collapse:collapse;font-size:11px}
thead{display:table-header-group}
th{background:#faf5ee;border:1px solid #ddd2c4;padding:6px 7px;text-align:center}
td{border:1px solid #e7ded2;padding:5px 7px;text-align:center;vertical-align:middle}
td.l{text-align:left}
tr{page-break-inside:avoid}
.mut{color:#888;font-size:10.5px}
.foot{margin-top:12px;font-size:11px;color:#777;display:flex;justify-content:space-between}
</style></head><body>
<div class="sch">SAINT MICHAEL COLLEGE OF HINDANG, LEYTE, INC.</div>
<div class="addr">Poblacion II, Hindang, Leyte</div>
<div class="ttl">DAILY ATTENDANCE</div>
<div class="sub">${esc(dateLabel)}${info.weekday ? ' (' + esc(info.weekday) + ')' : ''}${info.holiday ? ' · ' + esc(info.holiday) : ''}${info.is_weekend ? ' · Sunday' : ''}</div>
${filterBits.length ? `<div class="sub">${esc(filterBits.join(' · '))}</div>` : ''}
<div class="sum">Total <b>${sum.total ?? out.total}</b> · Present <b>${sum.present || 0}</b> ·
  Absent <b>${sum.absent || 0}</b> ·
  Incomplete <b>${sum.incomplete || 0}</b> · Late <b>${sum.late || 0}</b> · No log <b>${sum.no_log || 0}</b></div>
<table><thead><tr><th>Employee</th><th>Department</th><th>Type</th>
<th>AM In</th><th>AM Out</th><th>PM In</th><th>PM Out</th><th>Logs</th>
<th>Hours</th><th>Status</th><th>Missing</th></tr></thead>
<tbody>${rows || '<tr><td colspan="11">No employees found.</td></tr>'}</tbody></table>
<div class="foot"><span>Showing ${out.total} employee${out.total === 1 ? '' : 's'} (all filtered rows)</span>
<span>Generated ${esc(generated)} (Philippine time)</span></div>
<script>window.onload=function(){setTimeout(function(){window.print()},60)}<\/script>
</body></html>`;
}
async function printAttendance(btn) {
  // Open the window synchronously on click so popup blockers allow it,
  // then fill it once the export data arrives.
  const w = window.open('', '_blank');
  if (!w) return toast('Print window was blocked. Allow popups for this site and try again.');
  w.document.write('<p style="font-family:Arial,sans-serif;color:#555">Preparing daily attendance…</p>');
  await withBusy(btn, async () => {
    try {
      const out = await api('/api/attendance/export?' + attExportQs({ format: 'json' }));
      w.document.open();
      w.document.write(attPrintHtml(out));
      w.document.close();
      w.focus();
    } catch (e) { w.close(); toast(e.message || 'Print failed.'); }
  }, 'Preparing…');
}

async function addLogModal(prefill) {
  const pre = prefill || {};
  // Searchable employee picker (fix #11): type to search active employees
  // server-side — no 100-employee limit. Prefill (missing-dash click)
  // preselects the employee without searching.
  let selected = pre.employee ? { ...pre.employee } : null;
  // Default times come from the employee's own schedule (fix #19).
  const defaultTime = (emp, slot) => {
    const t = (emp && emp.schedule_times) || {};
    return { am_in: t.amIn || '08:00', am_out: t.amOut || '12:00',
      pm_in: t.pmIn || '13:00', pm_out: t.pmOut || '17:00',
      in: t.amIn || '08:00', out: t.pmOut || '17:00' }[slot] || '08:00';
  };
  showModal(`
    <h3>Add Log</h3><p class="sub">Manual entry — reason is required and recorded.</p>
    <div class="err" id="logErr"></div>
    <div class="field"><label>Employee</label>
      <div id="lEmpSelected" class="emp-selected" hidden>
        <div class="emp-selected-main"><b id="lEmpName"></b>
          <span class="small" id="lEmpMeta"></span></div>
        <button type="button" class="ghost mini" id="lEmpChange">Change</button>
      </div>
      <div class="emp-picker" id="lEmpPicker">
        <input id="lEmpSearch" placeholder="Search name or employee number" autocomplete="off"
          role="combobox" aria-expanded="false" aria-controls="lEmpResults">
        <div id="lEmpResults" class="emp-results" role="listbox" hidden></div>
      </div>
    </div>
    <div class="field"><label>Log</label><select id="lSlot"></select></div>
    <div class="field"><label>Date & Time (Philippine)</label><input type="datetime-local" id="lAt" value="${pre.date || attFilter.date}T${defaultTime(selected, pre.slot)}"></div>
    <div class="field"><label>Reason</label><input id="lReason" placeholder="e.g. Forgot QR card"></div>
    <div class="row"><button class="ghost" onclick="hideModal()">Cancel</button><button class="btn" id="lSave">Add Log</button></div>`);
  const syncSlots = preferred => {
    $('#lSlot').innerHTML = !isFlexibleEmp(selected)
      ? [['am_in', 'AM Time In'], ['am_out', 'AM Time Out'], ['pm_in', 'PM Time In'], ['pm_out', 'PM Time Out']]
          .map(([v, l]) => `<option value="${v}">${l}</option>`).join('')
      : [['in', 'Time In'], ['out', 'Time Out']].map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
    if (preferred && [...$('#lSlot').options].some(o => o.value === preferred)) $('#lSlot').value = preferred;
  };
  const showSelected = () => {
    const has = Boolean(selected);
    $('#lEmpSelected').hidden = !has;
    $('#lEmpPicker').hidden = has;
    if (has) {
      $('#lEmpName').textContent = selected.name;
      $('#lEmpMeta').textContent = [selected.employee_no, selected.department,
        typeLabel(selected.type), selected.schedule_name].filter(Boolean).join(' · ');
    }
  };
  const applyDefaultTime = () => {
    const at = $('#lAt');
    if (at && at.value) at.value = at.value.slice(0, 11) + defaultTime(selected, $('#lSlot').value);
  };
  const pick = emp => {
    selected = emp;
    hideResults();
    showSelected();
    syncSlots($('#lSlot').value);
    applyDefaultTime();
    $('#lReason').focus();
  };
  $('#lSlot').onchange = applyDefaultTime;
  let results = [], activeIdx = -1, searchSeq = 0;
  const hideResults = () => {
    const box = $('#lEmpResults');
    if (box) box.hidden = true;
    const input = $('#lEmpSearch');
    if (input) input.setAttribute('aria-expanded', 'false');
    activeIdx = -1;
  };
  const renderResults = () => {
    const box = $('#lEmpResults');
    if (!box) return;
    box.innerHTML = results.length
      ? results.map((e, i) => `<button type="button" role="option" aria-selected="${i === activeIdx}"
          class="emp-result${i === activeIdx ? ' on' : ''}" data-idx="${i}">
          <b>${esc(e.name)}</b>
          <span>${esc([e.employee_no, e.department, typeLabel(e.type), e.schedule_name].filter(Boolean).join(' · '))}</span>
        </button>`).join('')
      : '<div class="emp-noresults">No active employees match.</div>';
    box.hidden = false;
    $('#lEmpSearch').setAttribute('aria-expanded', 'true');
    box.querySelectorAll('.emp-result').forEach(b => {
      b.onmousedown = ev => { ev.preventDefault(); pick(results[Number(b.dataset.idx)]); };
    });
  };
  const search = async () => {
    const input = $('#lEmpSearch');
    if (!input) return;
    const seq = ++searchSeq;
    const qs = new URLSearchParams({ search: input.value.trim(), status: 'active', page: 1, per_page: 20 });
    try {
      const out = await api('/api/employees?' + qs);
      if (seq !== searchSeq || !$('#lEmpSearch')) return; // stale response / modal closed
      results = (out.rows || out).filter(e => e.type !== 'guard'); // fix #37
      activeIdx = results.length ? 0 : -1;
      renderResults();
    } catch (e) { if (seq === searchSeq) toast(e.message); }
  };
  let deb;
  $('#lEmpSearch').oninput = () => { clearTimeout(deb); deb = setTimeout(search, 250); };
  $('#lEmpSearch').onfocus = () => { if (!results.length) search(); else renderResults(); };
  $('#lEmpSearch').onblur = () => setTimeout(hideResults, 150);
  $('#lEmpSearch').onkeydown = ev => {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (!results.length) return;
      activeIdx = (activeIdx + (ev.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      renderResults();
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      if (activeIdx >= 0 && results[activeIdx]) pick(results[activeIdx]);
    } else if (ev.key === 'Escape') {
      ev.preventDefault(); ev.stopPropagation(); hideResults();
    }
  };
  $('#lEmpChange').onclick = () => {
    selected = null;
    results = [];
    showSelected();
    const input = $('#lEmpSearch');
    input.value = '';
    input.focus();
    search();
  };
  showSelected();
  syncSlots(pre.slot);
  if (!selected) $('#lEmpSearch').focus();
  $('#lSave').onclick = ev => withBusy(ev.currentTarget, async () => {
    const fail = msg => { const b = $('#logErr'); b.textContent = msg; b.style.display = 'block'; };
    if (!selected) return fail('Select an employee first — search by name or employee number.');
    try {
      const slot = $('#lSlot').value;
      await api('/api/attendance/logs', { method: 'POST', body: {
        employee_id: Number(selected.id), at: $('#lAt').value,
        slot: slot.includes('_') ? slot : null, kind: slot.includes('_') ? null : slot,
        reason: $('#lReason').value } });
      hideModal(); toast('Log added.'); renderPage(() => renderAttendance({ partial: true }));
    } catch (err) { fail(err.message); }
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
      hideModal(); toast('Log fixed.'); renderPage(() => renderAttendance({ partial: true }));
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
      hideModal(); toast('Log deleted.'); renderPage(() => renderAttendance({ partial: true }));
    } catch (err) { fail(err); }
  };
}

// ---------- generate DTR (fix #14: chooser first, no sheets by default) ----------
// Landing = four clear cards (Individual / Bulk Create / All Employees /
// Summary). Sheets load only after Generate in a sub-view, so
// nobody lands on a wall of DTR sheets or wonders which control is for
// one employee vs everyone. Mode + period + selections persist for the
// session; changing controls after Generate marks the result stale and
// disables Print/CSV until regenerated, so print/CSV always match.
let dtrState = {
  mode: null, // null = chooser | official | time | logbook (fix #30)
  timeMode: 'individual', // Time DTR dropdown: individual | bulk
  officialSearch: '', logbookSearch: '', guardSearch: '', logbookView: 'logbook', // logbook | hours (fix #36)
  from: '', to: '', department_id: '', // HR-picked date range (fix #24)
  employee: null, bulkIds: [], bulkSearch: '',
  generated: null, stale: false, preview: 10, seq: 0,
};
let dtrEmployees = null; // cached employee list for pickers/counts
const DTR_MODES = [
  { key: 'official', perm: 'dtr.official', title: 'Official DTR', who: 'Primary · for HR / payroll', primary: true,
    desc: 'Official summary: Employee ID, Name, Department, each date in the range, Total Days Present, Official Leave, and LWP.',
    icon: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 4v17M16 4v17M3 15h18"/>' },
  { key: 'time', perm: 'dtr.time', title: 'Time DTR', who: 'Optional · one or selected employees',
    desc: 'Time In/Out sheet per employee. Pick Individual or Bulk inside.',
    icon: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/>' },
  { key: 'logbook', perm: 'dtr.logbook', title: 'Logbook DTR', who: 'Optional · everyone, logbook style',
    desc: 'Employee No. and Name, then AM In / AM Out / PM In / PM Out for each date in the range.',
    icon: '<path d="M5 4h14a1 1 0 0 1 1 1v15H6a2 2 0 0 1-2-2V5a1 1 0 0 1 1-1z"/><path d="M4 18a2 2 0 0 1 2-2h14M9 8h7"/>' },
  { key: 'guard', perm: 'dtr.guard', title: 'Guard DTR', who: 'Separate · guards only',
    desc: 'Guards have their own DTR: shift, AM/PM In-Out per date, and total hours. Guards are not in the regular DTRs.',
    icon: '<path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"/>' },
];
function dtrClearGenerated() { // fix #36: leave changes drop cached DTR
  dtrState.generated = null; dtrState.stale = false; dtrState.preview = 10;
}
function dtrInvalidate() {
  if (dtrState.generated) dtrState.stale = true;
  const bar = $('#dtrActionBar');
  if (bar) bar.outerHTML = dtrActionBarHtml();
  bindDtrActions();
  const res = $('#dtrResult');
  if (res && dtrState.stale) res.classList.add('dtr-stale');
}
function dtrReadyCount() {
  const g = dtrState.generated;
  if (!g || dtrState.stale) return 0;
  return g.count;
}
function dtrActionBarHtml() {
  const g = dtrState.generated;
  const ready = dtrReadyCount();
  const unit = ['official','logbook','guard'].includes(dtrState.mode) ? (ready === 1 ? 'employee' : 'employees') : (ready === 1 ? 'sheet' : 'sheets');
  const label = !g ? 'Nothing generated yet'
    : dtrState.stale ? 'Settings changed — Generate again'
    : `${ready} ${unit} ready`;
  return `<div class="dtr-actions dtr-no-print" id="dtrActionBar">
    <span class="dtr-ready${ready ? ' on' : ''}">${label}</span>
    <span class="dtr-actions-spacer"></span>
    <button class="ghost" id="dtrCsv" ${ready ? '' : 'disabled'}>Export CSV</button>
    <button class="btn" id="dtrPrint" ${ready ? '' : 'disabled'}>Print / Save PDF (A4)</button>
  </div>`;
}
function dtrQs(forCsv) {
  const g = dtrState.generated;
  const qs = new URLSearchParams({ from: g.from, to: g.to });
  if (g.mode === 'time' && g.timeMode === 'individual') qs.set('employee_id', g.employeeId);
  if (g.mode === 'time' && g.timeMode === 'bulk') qs.set('ids', g.ids.join(','));
  if (['official','logbook','guard'].includes(g.mode) && g.department_id) qs.set('department_id', g.department_id);
  if (['official','logbook','guard'].includes(g.mode) && g.search) qs.set('search', g.search);
  qs.set('view', g.mode === 'official' ? 'official' : g.mode === 'guard' ? 'guard' : g.mode === 'logbook' ? (g.logbookView === 'hours' ? 'hours' : 'logbook') : 'sheets');
  return qs;
}
function bindDtrActions() {
  const printBtn = $('#dtrPrint'), csvBtn = $('#dtrCsv');
  if (printBtn) printBtn.onclick = () => { if (dtrReadyCount()) window.print(); };
  if (csvBtn) csvBtn.onclick = ev => withBusy(ev.currentTarget, async () => {
    if (!dtrReadyCount()) return;
    try {
      const res = await fetch('/api/dtr.csv?' + dtrQs(true),
        { headers: { Authorization: 'Bearer ' + token } });
      if (res.status === 401 && token) { expireSession(); return; }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        return toast(data.error || 'CSV export failed.');
      }
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      const g = dtrState.generated;
      const who = g.mode === 'time' && g.timeMode === 'individual' && dtrState.employee
        ? '-' + String(dtrState.employee.employee_no).replace(/[^\w-]+/g, '')
        : g.mode === 'time' ? '-bulk' : '';
      a.download = g.mode === 'guard' ? `SMC-GUARD-DTR-${g.from}_to_${g.to}.csv`
        : g.mode === 'official' ? `SMC-OFFICIAL-DTR-${g.from}_to_${g.to}.csv`
        : g.mode === 'logbook' && g.logbookView === 'hours' ? `SMC-TOTAL-HOURS-${g.from}_to_${g.to}.csv`
        : g.mode === 'logbook' ? `SMC-LOGBOOK-DTR-${g.from}_to_${g.to}.csv`
        : `SMC-DTR-${g.from}_to_${g.to}${who}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { toast('CSV export failed. Check your connection and try again.'); }
  }, 'Exporting…');
}
function dtrPeriodHtml() {
  const future = dtrState.from > todayStr();
  return `<div class="field dtr-range-field"><label>Date Range</label>
      <button type="button" class="cal-btn dtr-range-btn" id="dtrRangeBtn" title="Pick start and end dates" aria-haspopup="dialog"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg><span id="dtrRangeLabel">${calRangeLabel(dtrState.from, dtrState.to)}</span></button></div>
    ${future ? '<span class="att-daybadge future dtr-future">Future range — mostly blank</span>' : ''}`;
}
function bindDtrPeriod() {
  $('#dtrRangeBtn').onclick = ev => openCalendarPicker(ev.currentTarget, {
    mode: 'range', from: dtrState.from, to: dtrState.to, maxDays: 62,
    onApply: (from, to) => {
      dtrState.from = from;
      dtrState.to = to;
      const label = $('#dtrRangeLabel');
      if (label) label.textContent = calRangeLabel(from, to);
      dtrInvalidate();
      const warn = $('.dtr-future');
      const future = from > todayStr();
      if (future && !warn) {
        const row = $('.dtr-controls-row');
        if (row) row.insertAdjacentHTML('beforeend',
          '<span class="att-daybadge future dtr-future">Future range — mostly blank</span>');
      }
      if (!future && warn) warn.remove();
    },
  });
}
async function dtrLoadEmployees() {
  // Always fresh (fix #17): a session-long cache went stale when an
  // employee was added/deactivated/deleted or a department changed, so
  // Bulk list + All count lied. lite=1 skips photo data URLs.
  const [emps, depts] = await Promise.all([api('/api/employees?lite=1'), api('/api/departments')]);
  dtrEmployees = emps;
  departments = depts;
  // Prune selections that no longer exist; refresh the picked employee.
  const alive = new Set(emps.map(e => e.id));
  const nonGuard = new Set(emps.filter(e => e.type !== 'guard').map(e => e.id));
  dtrState.bulkIds = dtrState.bulkIds.filter(id => nonGuard.has(id)); // fix #37
  if (dtrState.employee) {
    const found = emps.find(e => e.id === dtrState.employee.id);
    dtrState.employee = found && found.type !== 'guard' ? found : null;
  }
  return dtrEmployees;
}
// Generate stays disabled until the mode has something to generate
// (fix #17) — no employee / 0 ticked / 0 active used to toast instead.
function dtrUpdateGenerateBtn() {
  const btn = $('#dtrGen');
  if (!btn) return;
  let ok = true, title = '';
  if (dtrState.mode === 'time' && dtrState.timeMode === 'individual' && !dtrState.employee) { ok = false; title = 'Select an employee first'; }
  if (dtrState.mode === 'time' && dtrState.timeMode === 'bulk' && !dtrState.bulkIds.length) { ok = false; title = 'Tick at least one employee first'; }
  if (['official','logbook','guard'].includes(dtrState.mode) && dtrEmployees) {
    const n = dtrEmployees.filter(e => e.active &&
      (dtrState.mode === 'guard' ? e.type === 'guard' : e.type !== 'guard') &&
      (!dtrState.department_id || String(e.department_id) === String(dtrState.department_id))).length;
    if (!n) { ok = false; title = 'No active employees for this selection'; }
    if (n > 1000) { ok = false; title = 'Over 1000 employees — use a department filter'; }
  }
  btn.disabled = !ok;
  btn.title = title;
}
function dtrSheetHtml(s, i) {
  const e = s.employee;
  const monthName = s.period_label || calRangeLabel(s.from, s.to);
  const body = !isFlexibleEmp(e)
    ? `<table><thead><tr><th>Day</th><th>AM In</th><th>AM Out</th><th>PM In</th><th>PM Out</th><th>Hours</th><th>Remarks</th></tr></thead><tbody>
      ${s.days.map(d => {
        const dayCell = s.from && s.from.slice(0, 7) !== s.to.slice(0, 7)
          ? `${CAL_MONTHS_SHORT[Number(d.date.slice(5, 7)) - 1]} ${Number(d.date.slice(8))}`
          : Number(d.date.slice(8));
        const hasLogs = d.amIn || d.amOut || d.pmIn || d.pmOut;
        // Sunday/holiday with actual logs (worked that day) must show the
        // times — the label row used to hide them while totals counted
        // the hours (fix #17).
        if ((d.weekend || d.holiday) && !hasLogs) {
          return `<tr><td>${dayCell}</td><td colspan="4">${d.holiday ? esc(d.holiday) : 'Sunday'}</td><td></td><td></td></tr>`;
        }
        const remark = [d.holiday ? esc(d.holiday) : d.weekend ? 'Sunday'
          : d.status === 'leave' ? 'Leave ' + esc(d.leave_type || '') : d.status === 'absent' ? 'Absent' : d.incomplete ? 'Incomplete' : '',
          d.late_minutes > 0 ? `Late ${d.late_minutes}m` : ''].filter(Boolean).join(' · ');
        return `<tr><td>${dayCell}</td>
          <td>${d.amIn || ''}</td><td>${d.amOut || ''}</td><td>${d.pmIn || ''}</td><td>${d.pmOut || ''}</td>
          <td>${d.hours || ''}</td><td>${remark}</td></tr>`;
      }).join('')}
      </tbody></table>`
    : `<table><thead><tr><th>Date</th><th>${e.type === 'guard' ? 'Declared Shift' : 'Declared Class'}</th><th>Time In</th><th>Time Out</th><th>Hours</th><th>Remarks</th></tr></thead><tbody>
      ${s.days.flatMap(d => {
        const declared = d.declared_shift
          ? esc(d.declared_shift.name) + '<br>' + esc(d.declared_shift.label)
          : d.declared_blocks && d.declared_blocks.length
          ? d.declared_blocks.map(b => b.label).join('<br>') : (e.type === 'parttime' ? 'No class' : '');
        const remark = d.holiday ? esc(d.holiday)
          : d.status === 'absent' ? 'Absent'
          : d.incomplete ? 'Incomplete'
          : d.remark ? esc(d.remark)
          : d.status === 'no_class' ? 'No class' : '';
        if (!d.pairs.length) {
          return (e.type === 'parttime' && (d.declared_blocks.length || d.status === 'absent'))
            || (d.declared_shift && ['absent', 'incomplete', 'not_yet'].includes(d.status))
            ? [`<tr><td>${d.date}</td><td>${declared}</td><td></td><td></td><td></td><td>${remark}</td></tr>`] : [];
        }
        return d.pairs.map((p, pi) => `<tr><td>${d.date}</td><td>${pi === 0 ? declared : ''}</td><td>${p.in}</td><td>${p.out || ''}</td><td>${p.hours || ''}</td><td>${pi === 0 ? remark : ''}</td></tr>`);
      }).join('') || '<tr><td colspan="6">No logs this period.</td></tr>'}
      </tbody></table>`;
  return `<div class="sheet${s.days.length > 31 ? ' sheet-long' : ''}${i >= dtrState.preview ? ' sheet-overflow' : ''}">
    <img class="sheet-logo" src="/logo.png" alt=""><div class="sch">SAINT MICHAEL COLLEGE OF HINDANG, LEYTE, INC.</div>
    <div class="addr">Poblacion II, Hindang, Leyte</div>
    <div class="ttl">DAILY TIME RECORD</div>
    <div class="per">${esc(e.name)} · ${esc(e.employee_no)}${e.department ? ' · ' + esc(e.department) : ''}${e.position ? ' · ' + esc(e.position) : ''} · ${typeLabel(e.type)}${e.schedule_name ? ' · ' + esc(e.schedule_name) : ''}${e.active ? '' : ' · Inactive'}<br>${monthName}</div>
    ${body}
    <p class="sig"><b>Total hours: ${s.totals.hours}</b>${s.totals.late_minutes ? ` · <b>Total late: ${Math.floor(s.totals.late_minutes / 60)}:${String(s.totals.late_minutes % 60).padStart(2, '0')} (${s.totals.late_minutes} min)</b>` : ''} · Days present: ${s.totals.present}
      ${!isFlexibleEmp(e) || e.type === 'parttime' || e.schedule_mode === 'guard' ? `· Absent: ${s.totals.absent} · ` : '· '}Leave: ${s.totals.leave || 0} · Incomplete: ${s.totals.incomplete}<br><br>
      I certify that the above is true and correct.<br><br>
      ___________________________&nbsp;&nbsp; Signature over printed name</p></div>`;
}
function dtrOfficialHtml(g) {
  const periodLabel = g.period_label || calRangeLabel(g.from, g.to);
  const dates = g.dates || [];
  const dayHead = dates.map(d => {
    const dt = new Date(d + 'T12:00:00');
    return `<th class="off-day" title="${d}">${CAL_MONTHS_SHORT[dt.getMonth()]}<br>${dt.getDate()}<br><span>${'SMTWTFS'[dt.getDay()]}</span></th>`;
  }).join('');
  const rows = (g.official || []).map(r => `<tr>
    <td class="off-id">${esc(r.employee.employee_no)}</td>
    <td class="off-name"><b>${esc(r.employee.name)}</b></td>
    <td class="off-dept">${esc(r.employee.department || '—')}</td>
    ${r.cells.map(c => `<td class="off-cell off-${c.code === '–' || c.code === '' ? 'dash' : ['P','A','I','H'].includes(c.code) ? c.code : 'L'}" title="${esc(c.date)} · ${esc(c.status)}${c.leave_type ? ' ' + esc(c.leave_type) : ''}">${esc(c.code)}</td>`).join('')}
    <td class="off-total"><b>${r.totals.present}</b></td>
    <td class="off-total">${r.totals.official_leave || 0}</td>
    <td class="off-total">${r.totals.lwp || 0}</td></tr>`).join('');
  return `<div class="official-dtr">
    <img class="sheet-logo" src="/logo.png" alt=""><div class="sch">SAINT MICHAEL COLLEGE OF HINDANG, LEYTE, INC.</div>
    <div class="addr">Poblacion II, Hindang, Leyte</div>
    <div class="ttl">OFFICIAL DAILY TIME RECORD</div>
    <div class="per">${esc(periodLabel)}</div>
    <div class="tablewrap official-wrap"><table class="official-table">
      <thead><tr><th>EMPLOYEE ID</th><th>EMPLOYEE NAME</th><th>DEPARTMENT</th>${dayHead}
      <th>TOTAL DAYS PRESENT</th><th>OFFICIAL LEAVE</th><th>LWP</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="${dates.length + 6}" class="empty">No active employees for this selection.</td></tr>`}</tbody>
    </table></div>
    <p class="off-legend"><b>Legend:</b> P Present · A Absent · I Incomplete · VL/SL/EL… Leave type (Official or LWP — LWP counted in the LWP column, HR defines which) · H Holiday · Sunday blank · – No log / Not yet / No class</p>
    <div class="off-sigs"><span>Prepared by:<br><br>___________________________</span>
      <span>Checked by:<br><br>___________________________</span></div>
  </div>`;
}

// Logbook DTR (fix #30): EMPLOYEE NO. | NAME | per date AM IN/AM OUT/
// PM IN/PM OUT. Screen = one wide table, sticky employee columns.
// Print = A4 landscape chunked by dates: printable width 273mm
// (297 - 2x12mm margins); employee cols ~56mm + 3 date groups at
// ~58mm = ~230mm, a 4th group would overflow (~288mm), so 3 dates
// per printed page, remaining dates on following pages with the
// employee columns + header repeated. Page x of y on each chunk.
const LOGBOOK_DATES_PER_CHUNK = 3;
function logbookTableHtml(g, dates, pageInfo, opts) {
  opts = opts || {}; const rowsSrc = opts.rows || g.logbook || [];
  const dayHead = dates.map(d => {
    const dt = new Date(d + 'T12:00:00');
    return `<th colspan="4" class="lb-day">${CAL_MONTHS_SHORT[dt.getMonth()]} ${dt.getDate()}<span> ${'Sun Mon Tue Wed Thu Fri Sat'.split(' ')[dt.getDay()]}</span></th>`;
  }).join('');
  const slotHead = dates.map(() => '<th>AM IN</th><th>AM OUT</th><th>PM IN</th><th>PM OUT</th>').join('');
  const rows = rowsSrc.map(r => {
    const byDate = new Map(r.days.map(d => [d.date, d]));
    return `<tr><td class="lb-no">${esc(r.employee.employee_no)}</td>
      <td class="lb-name"><b>${esc(r.employee.name)}</b>${r.employee.department ? `<span>${esc(r.employee.department)}</span>` : ''}${r.shift ? `<span>${esc(r.shift)}</span>` : ''}</td>
      ${dates.map(date => {
        const d = byDate.get(date) || {};
        if (d.label) return `<td colspan="4" class="lb-label">${esc(d.label)}</td>`;
        const extra = (d.extra || []).map(x => `<span class="lb-extra">+${esc(x.in)}–${esc(x.out || '…')}</span>`).join('');
        const title = (d.extra || []).length ? ` title="Extra pairs: ${esc(d.extra.map(x => x.in + '–' + (x.out || '…')).join(', '))}"` : '';
        return `<td>${esc(d.amIn || '')}</td><td>${esc(d.amOut || '')}</td><td>${esc(d.pmIn || '')}</td><td${title}>${esc(d.pmOut || '')}${extra}</td>`;
      }).join('')}${opts.total ? `<td class="lb-total"><b>${esc(r.total_hours_hm || '')}</b><span>${r.total_hours ?? ''} hrs</span></td>` : ''}</tr>`;
  }).join('');
  return `${pageInfo ? `<div class="lb-pagehead">
      <img class="sheet-logo" src="/logo.png" alt=""><div class="sch">SAINT MICHAEL COLLEGE OF HINDANG, LEYTE, INC.</div>
      <div class="addr">Poblacion II, Hindang, Leyte</div>
      <div class="ttl">${opts.title || 'LOGBOOK DAILY TIME RECORD'}</div>
      <div class="per">${esc(g.period_label || calRangeLabel(g.from, g.to))} · Page ${pageInfo.page} of ${pageInfo.pages}</div></div>` : ''}
    <div class="tablewrap lb-wrap"><table class="logbook-table">
      <thead><tr><th rowspan="2" class="lb-no">EMPLOYEE NO.</th><th rowspan="2" class="lb-name">EMPLOYEE NAME</th>${dayHead}${opts.total ? '<th rowspan="2">TOTAL HOURS</th>' : ''}</tr>
      <tr>${slotHead}</tr></thead>
      <tbody>${rows || `<tr><td colspan="${dates.length * 4 + 2 + (opts.total ? 1 : 0)}" class="empty">No active ${opts.total ? 'guards' : 'employees'} for this selection.</td></tr>`}</tbody>
    </table></div>`;
}
function dtrLogbookHtml(g) {
  const dates = g.dates || [];
  const chunks = [];
  for (let i = 0; i < dates.length; i += LOGBOOK_DATES_PER_CHUNK) {
    chunks.push(dates.slice(i, i + LOGBOOK_DATES_PER_CHUNK));
  }
  if (!chunks.length) chunks.push([]);
  return `<div class="logbook-dtr">
    <div class="lb-screen">
      <img class="sheet-logo" src="/logo.png" alt=""><div class="sch">SAINT MICHAEL COLLEGE OF HINDANG, LEYTE, INC.</div>
      <div class="addr">Poblacion II, Hindang, Leyte</div>
      <div class="ttl">LOGBOOK DAILY TIME RECORD</div>
      <div class="per">${esc(g.period_label || calRangeLabel(g.from, g.to))} · Print fits A4 landscape, ${LOGBOOK_DATES_PER_CHUNK} dates per page (${chunks.length} page${chunks.length === 1 ? '' : 's'} of dates)</div>
      ${logbookTableHtml(g, dates, null)}
      <p class="off-legend">Part-time / Guard: first In/Out pair under AM, second under PM, extra pairs stacked under PM OUT.</p>
    </div>
    <div class="lb-print">${chunks.map((chunk, i) =>
      `<div class="lb-print-page">${logbookTableHtml(g, chunk, { page: i + 1, pages: chunks.length })}</div>`).join('')}</div>
  </div>`;
}
function dtrGuardHtml(g) {
  const dates = g.dates || [];
  const chunks = [];
  for (let i = 0; i < dates.length; i += LOGBOOK_DATES_PER_CHUNK) chunks.push(dates.slice(i, i + LOGBOOK_DATES_PER_CHUNK));
  if (!chunks.length) chunks.push([]);
  const opts = { rows: g.guard || [], title: 'GUARD DAILY TIME RECORD', total: true };
  return `<div class="logbook-dtr guard-dtr">
    <div class="lb-screen">
      <img class="sheet-logo" src="/logo.png" alt=""><div class="sch">SAINT MICHAEL COLLEGE OF HINDANG, LEYTE, INC.</div>
      <div class="addr">Poblacion II, Hindang, Leyte</div>
      <div class="ttl">GUARD DAILY TIME RECORD</div>
      <div class="per">${esc(g.period_label || calRangeLabel(g.from, g.to))} · Guards only · Print fits A4 landscape, ${LOGBOOK_DATES_PER_CHUNK} dates per page</div>
      ${logbookTableHtml(g, dates, null, opts)}
      <p class="off-legend">Shift shown under each guard's name. First In/Out pair under AM, second under PM, extra pairs stacked under PM OUT.</p>
    </div>
    <div class="lb-print">${chunks.map((chunk, i) =>
      `<div class="lb-print-page">${logbookTableHtml(g, chunk, { page: i + 1, pages: chunks.length }, opts)}</div>`).join('')}</div>
  </div>`;
}
function dtrHoursHtml(g) {
  const rows = (g.hours || []).map(r => `<tr>
    <td>${esc(r.employee.employee_no)}</td><td class="hours-name"><b>${esc(r.employee.name)}</b></td>
    <td>${esc(r.employee.department || '—')}</td><td>${r.days_present}</td>
    <td><b>${r.total_hours}</b></td><td>${esc(r.total_hours_hm)}</td>
    <td><b>${esc(r.total_late_hm || '0:00')}</b></td><td>${r.total_late_minutes || 0}</td></tr>`).join('');
  return `<div class="hours-dtr">
    <img class="sheet-logo" src="/logo.png" alt=""><div class="sch">SAINT MICHAEL COLLEGE OF HINDANG, LEYTE, INC.</div>
    <div class="addr">Poblacion II, Hindang, Leyte</div>
    <div class="ttl">TOTAL HOURS</div>
    <div class="per">${esc(g.period_label || calRangeLabel(g.from, g.to))}</div>
    <div class="tablewrap"><table class="hours-table">
      <thead><tr><th>EMPLOYEE NO.</th><th>EMPLOYEE NAME</th><th>DEPARTMENT</th>
      <th>DAYS PRESENT</th><th>TOTAL HOURS</th><th>TOTAL HOURS (HH:MM)</th>
      <th>TOTAL LATE (HH:MM)</th><th>TOTAL LATE (MIN)</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="8" class="empty">No active employees for this selection.</td></tr>'}</tbody>
    </table></div>
    <div class="off-sigs"><span>Prepared by:<br><br>___________________________</span>
      <span>Checked by:<br><br>___________________________</span></div>
  </div>`;
}
function dtrResultHtml() {
  const g = dtrState.generated;
  if (!g) {
    return `<div class="card empty dtr-no-print" id="dtrResult">Set the date range above, then click <b>Generate</b> to preview here.</div>`;
  }
  if (g.mode === 'official') {
    return `<div id="dtrResult" class="${dtrState.stale ? 'dtr-stale' : ''}">${dtrOfficialHtml(g)}</div>`;
  }
  if (g.mode === 'logbook') {
    return `<div id="dtrResult" class="${dtrState.stale ? 'dtr-stale' : ''}">${g.logbookView === 'hours' ? dtrHoursHtml(g) : dtrLogbookHtml(g)}</div>`;
  }
  if (g.mode === 'guard') {
    return `<div id="dtrResult" class="${dtrState.stale ? 'dtr-stale' : ''}">${dtrGuardHtml(g)}</div>`;
  }
  const sheets = g.sheets || [];
  if (!sheets.length) {
    return `<div class="card empty" id="dtrResult">No employees for this selection.</div>`;
  }
  return `<div id="dtrResult" class="${dtrState.stale ? 'dtr-stale' : ''}">
    ${sheets.length > 10 ? `<div class="toolbar dtr-no-print"><span class="small" id="dtrNotice">${sheets.length} sheets — previewing first ${Math.min(dtrState.preview, sheets.length)}; Print prints all ${sheets.length}</span>
      <button class="ghost mini" id="dtrMore" ${dtrState.preview >= sheets.length ? 'style="display:none"' : ''}>Show more</button></div>` : ''}
    <div id="sheets">${sheets.map(dtrSheetHtml).join('')}</div>
  </div>`;
}
function bindDtrResult() {
  const moreBtn = $('#dtrMore');
  if (!moreBtn) return;
  moreBtn.onclick = () => {
    const sheets = dtrState.generated.sheets;
    dtrState.preview += 10;
    document.querySelectorAll('#sheets .sheet').forEach((el, i) =>
      el.classList.toggle('sheet-overflow', i >= dtrState.preview));
    $('#dtrNotice').textContent = dtrState.preview >= sheets.length
      ? `${sheets.length} sheets — showing all; Print prints all`
      : `${sheets.length} sheets — previewing first ${dtrState.preview}; Print prints all ${sheets.length}`;
    if (dtrState.preview >= sheets.length) moreBtn.style.display = 'none';
  };
}
async function dtrGenerate(btn) {
  const mode = dtrState.mode;
  if (mode === 'time' && dtrState.timeMode === 'individual' && !dtrState.employee) return toast('Search and select an employee first.');
  if (mode === 'time' && dtrState.timeMode === 'bulk' && !dtrState.bulkIds.length) return toast('Tick at least one employee first.');
  if (mode === 'time' && dtrState.bulkIds.length > 200) return toast('Bulk DTR is capped at 200 employees per generate.');
  const snapshot = {
    mode, timeMode: dtrState.timeMode, from: dtrState.from, to: dtrState.to,
    department_id: dtrState.department_id,
    employeeId: dtrState.employee ? dtrState.employee.id : null,
    ids: [...dtrState.bulkIds],
    search: mode === 'logbook' ? (dtrState.logbookSearch || '') : mode === 'guard' ? (dtrState.guardSearch || '') : (dtrState.officialSearch || ''),
    logbookView: dtrState.logbookView,
  };
  const seq = ++dtrState.seq;
  await withBusy(btn, async () => {
    try {
      const qs = new URLSearchParams({ from: snapshot.from, to: snapshot.to });
      if (mode === 'time' && snapshot.timeMode === 'individual') qs.set('employee_id', snapshot.employeeId);
      if (mode === 'time' && snapshot.timeMode === 'bulk') qs.set('ids', snapshot.ids.join(','));
      if (['official','logbook','guard'].includes(mode) && snapshot.department_id) qs.set('department_id', snapshot.department_id);
      if (['official','logbook','guard'].includes(mode) && snapshot.search) qs.set('search', snapshot.search);
      qs.set('view', mode === 'official' ? 'official' : mode === 'guard' ? 'guard' : mode === 'logbook' ? (snapshot.logbookView === 'hours' ? 'hours' : 'logbook') : 'sheets');
      const out = await api('/api/dtr?' + qs);
      if (seq !== dtrState.seq || dtrState.mode !== mode) return; // stale / navigated away
      dtrState.generated = { ...snapshot, sheets: out.sheets || null,
        official: out.official || null, logbook: out.logbook || null, guard: out.guard || null, hours: out.hours || null, dates: out.dates || null, period_label: out.period_label || null,
        count: out.count ?? (out.sheets || out.official || out.logbook || out.guard || out.hours || []).length };
      // Controls changed while generating: the result no longer matches
      // what is on screen, so it lands stale instead of print-ready.
      dtrState.stale = snapshot.from !== dtrState.from
        || snapshot.to !== dtrState.to
        || String(snapshot.department_id || '') !== String(dtrState.department_id || '')
        || snapshot.employeeId !== (dtrState.employee ? dtrState.employee.id : null)
        || snapshot.ids.join(',') !== dtrState.bulkIds.join(',')
        || snapshot.timeMode !== dtrState.timeMode
        || snapshot.logbookView !== dtrState.logbookView
        || snapshot.search !== (mode === 'logbook' ? (dtrState.logbookSearch || '') : mode === 'guard' ? (dtrState.guardSearch || '') : (dtrState.officialSearch || ''));
      dtrState.preview = 10;
      const res = $('#dtrResult');
      if (res) res.outerHTML = dtrResultHtml();
      const bar = $('#dtrActionBar');
      if (bar) bar.outerHTML = dtrActionBarHtml();
      bindDtrActions(); bindDtrResult();
      if (!dtrState.generated.count) toast('No employees for this selection.');
    } catch (e) { if (seq === dtrState.seq) toast(e.message); }
  }, 'Generating…');
  dtrUpdateGenerateBtn(); // withBusy re-enables; restore the real state
}
function dtrModeShell(title, sub, controlsHtml) {
  return `<div class="topbar dtr-no-print"><div>
      <button class="ghost mini dtr-back" id="dtrBack">‹ Generate DTR</button>
      <h2>${title}</h2><div class="date">${sub}</div></div></div>
    <div class="card dtr-controls dtr-no-print">
      <div class="dtr-controls-row">${dtrPeriodHtml()}${controlsHtml}
        <button class="btn dtr-generate" id="dtrGen">Generate</button>
      </div>
      <div id="dtrModeExtra"></div>
    </div>
    ${dtrActionBarHtml()}
    ${dtrResultHtml()}`;
}
function bindDtrShell() {
  $('#dtrBack').onclick = () => { dtrState.mode = null; dtrState.seq++; renderPage(renderDtr); };
  bindDtrPeriod();
  bindDtrActions();
  bindDtrResult();
  $('#dtrGen').onclick = ev => dtrGenerate(ev.currentTarget);
  dtrUpdateGenerateBtn();
}
async function renderDtr() {
  if (!dtrState.from || !dtrState.to) {
    const preset = calPresets(todayStr()).find(pr => pr.key === 'month');
    dtrState.from = preset.from;
    dtrState.to = preset.to;
  }
  if (!can('dtr.bulk') && dtrState.timeMode === 'bulk') dtrState.timeMode = 'individual';
  if (dtrState.mode && !DTR_MODES.some(mo => mo.key === dtrState.mode && (can(mo.perm) || (mo.key === 'time' && can('dtr.bulk'))))) dtrState.mode = null;
  if (!dtrState.mode) {
    const modes = DTR_MODES.filter(mo => can(mo.perm) || (mo.key === 'time' && can('dtr.bulk')));
    $('#main').innerHTML = `
    <div class="topbar"><div><div class="date">Choose what to create</div><h2>Generate DTR</h2></div></div>
    <div class="dtr-chooser">
      ${modes.map(mo => `<button type="button" class="dtr-card${mo.primary ? ' dtr-card-primary' : ''}" data-mode="${mo.key}">
        <span class="dtr-card-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${mo.icon}</svg></span>
        <span class="dtr-card-who">${mo.who}</span>
        <b>${mo.title}</b>
        <span class="dtr-card-desc">${mo.desc}</span>
        <span class="dtr-card-go">Open ›</span>
      </button>`).join('')}
    </div>`;
    document.querySelectorAll('.dtr-card').forEach(c => c.onclick = () => {
      if (dtrState.mode !== c.dataset.mode) {
        dtrState.generated = null; dtrState.stale = false; dtrState.preview = 10;
      }
      dtrState.mode = c.dataset.mode;
      if (dtrState.mode === 'logbook') dtrState.logbookView = 'logbook';
      renderPage(renderDtr);
    });
    return;
  }
  const mode = dtrState.mode;
  const meta = DTR_MODES.find(mo => mo.key === mode);
  if (mode === 'time') {
    const timeDropdown = `<div class="field dtr-timemode-field"><label>Mode</label>
        <select id="dtrTimeMode" aria-label="Time DTR mode">
          <option value="individual" ${dtrState.timeMode === 'individual' ? 'selected' : ''} ${can('dtr.time') ? '' : 'disabled'}>Individual</option>
          <option value="bulk" ${dtrState.timeMode === 'bulk' ? 'selected' : ''} ${can('dtr.bulk') ? '' : 'disabled'}>Bulk</option>
        </select></div>`;
    if (dtrState.timeMode === 'bulk') {
      const emps = await dtrLoadEmployees();
      if (dtrState.mode !== mode || currentPage !== 'dtr') return;
      $('#main').innerHTML = dtrModeShell(meta.title, meta.desc, timeDropdown);
      bindDtrShell(); bindDtrTimeMode(); renderDtrBulkList(emps);
      return;
    }
    $('#main').innerHTML = dtrModeShell(meta.title, meta.desc, timeDropdown + `
      <div class="field dtr-picker-field"><label>Employee</label>
        <div id="dtrEmpSelected" class="emp-selected" hidden>
          <div class="emp-selected-main"><b id="dtrEmpName"></b><span class="small" id="dtrEmpMeta"></span></div>
          <button type="button" class="ghost mini" id="dtrEmpChange">Change</button>
        </div>
        <div class="emp-picker" id="dtrEmpPicker">
          <input id="dtrEmpSearch" placeholder="Search name or employee number" autocomplete="off"
            role="combobox" aria-expanded="false" aria-controls="dtrEmpResults">
          <div id="dtrEmpResults" class="emp-results" role="listbox" hidden></div>
        </div>
      </div>`);
    bindDtrShell(); bindDtrTimeMode();
    bindDtrIndividualPicker();
    return;
  }
  // official / logbook: department filter + employee search + count
  const emps = await dtrLoadEmployees();
  if (dtrState.mode !== mode || currentPage !== 'dtr') return;
  $('#main').innerHTML = dtrModeShell(meta.title, meta.desc, `
    <div class="field dtr-picker-field"><label>Department</label>
      <select id="dtrDept" class="filter-select"><option value="">All Departments</option>
        ${departments.map(d => `<option value="${d.id}" ${String(dtrState.department_id) === String(d.id) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
    </div>
    <div class="field dtr-picker-field"><label>Employee Search</label>
      <input id="dtrListSearch" placeholder="Search name or employee number (blank = all active)"
        value="${esc(mode === 'logbook' ? dtrState.logbookSearch : mode === 'guard' ? dtrState.guardSearch : dtrState.officialSearch)}" autocomplete="off">
    </div>
    ${mode === 'logbook' ? `<button type="button" class="ghost" id="dtrHoursBtn">${dtrState.logbookView === 'hours' ? '‹ Logbook DTR' : 'Total Hours'}</button>` : ''}`);
  bindDtrShell();
  const countText = () => {
    const n = emps.filter(e => e.active &&
      (mode === 'guard' ? e.type === 'guard' : e.type !== 'guard') &&
      (!dtrState.department_id || String(e.department_id) === String(dtrState.department_id))).length;
    $('#dtrModeExtra').innerHTML = `<span class="small">${n} active ${mode === 'guard' ? 'guard' : 'employee'}${n === 1 ? '' : 's'} in the ${mode === 'logbook' ? 'Logbook DTR' : mode === 'guard' ? 'Guard DTR' : 'Official DTR'}${mode !== 'guard' ? ' (guards excluded — see Guard DTR)' : ''}${n > 1000 ? ' — over the 1000 cap, use a department filter' : ''}</span>`;
  };
  countText();
  dtrUpdateGenerateBtn();
  $('#dtrDept').onchange = ev => { dtrState.department_id = ev.target.value; countText(); dtrInvalidate(); dtrUpdateGenerateBtn(); };
  const hoursBtn = $('#dtrHoursBtn');
  if (hoursBtn) hoursBtn.onclick = ev => {
    dtrState.logbookView = dtrState.logbookView === 'hours' ? 'logbook' : 'hours';
    hoursBtn.textContent = dtrState.logbookView === 'hours' ? '‹ Logbook DTR' : 'Total Hours';
    dtrGenerate(ev.currentTarget); // same range/dept/search, printable report
  };
  const listSearch = $('#dtrListSearch');
  if (listSearch) listSearch.oninput = ev => {
    if (mode === 'logbook') dtrState.logbookSearch = ev.target.value.trim();
    else if (mode === 'guard') dtrState.guardSearch = ev.target.value.trim();
    else dtrState.officialSearch = ev.target.value.trim();
    dtrInvalidate();
  };
}
function bindDtrTimeMode() {
  const sel = $('#dtrTimeMode');
  if (!sel) return;
  sel.onchange = () => {
    dtrState.timeMode = sel.value;
    dtrState.generated = null; dtrState.stale = false; dtrState.preview = 10;
    renderPage(renderDtr);
  };
}
function bindDtrIndividualPicker() {
  let results = [], activeIdx = -1, seq = 0, deb = null;
  const showSelected = () => {
    const e = dtrState.employee;
    $('#dtrEmpSelected').hidden = !e;
    $('#dtrEmpPicker').hidden = Boolean(e);
    if (e) {
      $('#dtrEmpName').textContent = e.name;
      $('#dtrEmpMeta').textContent = [e.employee_no, e.department, typeLabel(e.type),
        e.active ? '' : 'Inactive'].filter(Boolean).join(' · ');
    }
  };
  const hideResults = () => {
    const box = $('#dtrEmpResults');
    if (box) box.hidden = true;
    const input = $('#dtrEmpSearch');
    if (input) input.setAttribute('aria-expanded', 'false');
    activeIdx = -1;
  };
  const pick = emp => {
    dtrState.employee = emp;
    hideResults(); showSelected(); dtrInvalidate(); dtrUpdateGenerateBtn();
  };
  const renderResults = () => {
    const box = $('#dtrEmpResults');
    if (!box) return;
    box.innerHTML = results.length
      ? results.map((e, i) => `<button type="button" role="option" aria-selected="${i === activeIdx}"
          class="emp-result${i === activeIdx ? ' on' : ''}" data-idx="${i}">
          <b>${esc(e.name)}${e.active ? '' : ' <span class="dtr-inactive-tag">Inactive</span>'}</b>
          <span>${esc([e.employee_no, e.department, typeLabel(e.type), e.schedule_name].filter(Boolean).join(' · '))}</span>
        </button>`).join('')
      : '<div class="emp-noresults">No employees match.</div>';
    box.hidden = false;
    $('#dtrEmpSearch').setAttribute('aria-expanded', 'true');
    box.querySelectorAll('.emp-result').forEach(b => {
      b.onmousedown = ev => { ev.preventDefault(); pick(results[Number(b.dataset.idx)]); };
    });
  };
  const search = async () => {
    const input = $('#dtrEmpSearch');
    if (!input) return;
    const mySeq = ++seq;
    // No status filter: inactive employees included (marked) — a
    // separated employee may still need their DTR.
    const qs = new URLSearchParams({ search: input.value.trim(), page: 1, per_page: 20, lite: 1 });
    try {
      const out = await api('/api/employees?' + qs);
      if (mySeq !== seq || !$('#dtrEmpSearch')) return;
      results = out.rows || out;
      activeIdx = results.length ? 0 : -1;
      renderResults();
    } catch (e) { if (mySeq === seq) toast(e.message); }
  };
  const input = $('#dtrEmpSearch');
  input.oninput = () => { clearTimeout(deb); deb = setTimeout(search, 250); };
  input.onfocus = () => { if (!results.length) search(); else renderResults(); };
  input.onblur = () => setTimeout(hideResults, 150);
  input.onkeydown = ev => {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (!results.length) return;
      activeIdx = (activeIdx + (ev.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      renderResults();
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      if (activeIdx >= 0 && results[activeIdx]) pick(results[activeIdx]);
    } else if (ev.key === 'Escape') {
      ev.preventDefault(); ev.stopPropagation(); hideResults();
    }
  };
  $('#dtrEmpChange').onclick = () => {
    dtrState.employee = null;
    results = [];
    showSelected(); dtrInvalidate(); dtrUpdateGenerateBtn();
    const inp = $('#dtrEmpSearch');
    inp.value = ''; inp.focus(); search();
  };
  showSelected();
  if (!dtrState.employee) input.focus();
}
function renderDtrBulkList(emps) {
  const extra = $('#dtrModeExtra');
  extra.innerHTML = `
    <div class="dtr-bulk-tools">
      <input id="dtrBulkSearch" placeholder="Search name, number, or department" value="${esc(dtrState.bulkSearch)}" autocomplete="off">
      <button type="button" class="ghost mini" id="dtrBulkAll">Select all shown</button>
      <button type="button" class="ghost mini" id="dtrBulkClear">Clear</button>
      <span class="small" id="dtrBulkCount"></span>
    </div>
    <div class="dtr-bulk-list" id="dtrBulkList" role="group" aria-label="Employees"></div>`;
  const shown = () => {
    const q = dtrState.bulkSearch.trim().toLowerCase();
    return emps.filter(e => e.type !== 'guard' && (!q || e.name.toLowerCase().includes(q)
      || e.employee_no.toLowerCase().includes(q)
      || (e.department || '').toLowerCase().includes(q)));
  };
  const paint = () => {
    const list = shown();
    const sel = new Set(dtrState.bulkIds);
    $('#dtrBulkList').innerHTML = list.length ? list.map(e => `
      <label class="dtr-bulk-row">
        <input type="checkbox" data-id="${e.id}" ${sel.has(e.id) ? 'checked' : ''}>
        <span class="dtr-bulk-main"><b>${esc(e.name)}${e.active ? '' : ' <span class="dtr-inactive-tag">Inactive</span>'}</b>
        <span>${esc([e.employee_no, e.department, typeLabel(e.type), e.schedule_name].filter(Boolean).join(' · '))}</span></span>
      </label>`).join('')
      : '<div class="emp-noresults">No employees match.</div>';
    $('#dtrBulkCount').textContent = `${dtrState.bulkIds.length} selected (max 200)`;
    dtrUpdateGenerateBtn();
    document.querySelectorAll('#dtrBulkList input[type=checkbox]').forEach(cb => {
      cb.onchange = () => {
        const id = Number(cb.dataset.id);
        if (cb.checked) {
          if (dtrState.bulkIds.length >= 200) {
            cb.checked = false;
            return toast('Bulk DTR is capped at 200 employees per generate.');
          }
          if (!dtrState.bulkIds.includes(id)) dtrState.bulkIds.push(id);
        } else {
          dtrState.bulkIds = dtrState.bulkIds.filter(x => x !== id);
        }
        $('#dtrBulkCount').textContent = `${dtrState.bulkIds.length} selected (max 200)`;
        dtrInvalidate(); dtrUpdateGenerateBtn();
      };
    });
  };
  let deb;
  $('#dtrBulkSearch').oninput = ev => {
    clearTimeout(deb);
    deb = setTimeout(() => { dtrState.bulkSearch = ev.target.value; paint(); }, 200);
  };
  $('#dtrBulkAll').onclick = () => {
    const ids = shown().map(e => e.id);
    const merged = [...new Set([...dtrState.bulkIds, ...ids])];
    if (merged.length > 200) return toast('Bulk DTR is capped at 200 employees per generate. Narrow the search first.');
    dtrState.bulkIds = merged;
    paint(); dtrInvalidate();
  };
  $('#dtrBulkClear').onclick = () => { dtrState.bulkIds = []; paint(); dtrInvalidate(); };
  paint();
}
