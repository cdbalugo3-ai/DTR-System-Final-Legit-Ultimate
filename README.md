# SMC DTR System

Daily Time Record and QR attendance for **Saint Michael College of Hindang, Leyte, Inc.**
Simple and direct: Superuser + Admin + Guard + User roles (fix #22),
5 pages (Dashboard, Employees, Attendance, Generate DTR, Settings),
full-screen QR Scan Terminal.

One Node.js app serves everything — no separate frontend build.

## Run locally (Windows)

Requirements: Node.js 20 or newer (https://nodejs.org).

1. Unzip this folder anywhere, e.g. `G:\Desktop\DTR-v2`.
2. Open a terminal (Git Bash / PowerShell) in that folder.
3. Install once:
   ```
   npm install
   ```
4. Create a `.env` file (copy `.env.example`) and fill in:
   - `DATABASE_URL` — your Neon PostgreSQL connection string
   - `JWT_SECRET` — any long random string
5. Start:
   ```
   npm start
   ```
6. Open http://localhost:3000 — first open asks you to create the Superuser account.

> No `DATABASE_URL`? The system still starts with an in-memory database for
> demo/testing, but **all data is lost on restart**. Always set `DATABASE_URL`
> for real use.

## Deploy online (Render + Neon, free)

1. Push this folder to a GitHub repo (`.gitignore` already excludes
   `node_modules/` and `.env` — never commit `.env`).
2. Create a free PostgreSQL database at https://neon.tech and copy its
   connection string.
3. At https://render.com: **New → Blueprint**, pick the repo. `render.yaml`
   creates one web service (Singapore, free plan) and generates `JWT_SECRET`.
4. When asked, paste the Neon connection string as `DATABASE_URL`.
5. Deploy. Open the Render URL, create the Superuser account, done.
   Health check: `https://<your-app>.onrender.com/api/health` should return `{"ok":true}`.

Note: Render's free plan sleeps when idle; the first open after a while takes
~30–60 seconds to wake.

## Daily use

1. **Employees** — add employees (Bulk Add CSV in the Add Employee modal),
   then Print QR Cards. The ⋮ menu has **View QR** (shows/prints the
   current card without changing it) and **Generate New QR** (issues a new
   code; the old card stops working). Bulk Print QR Cards reuses existing
   QRs as-is and only generates for employees with none yet. QRs issued
   before View QR existed must be regenerated once to become viewable.
2. **Accounts & roles** — Superuser = full access (Settings, Accounts,
   corrections, QR, Bulk/All/Quincena DTR, scan terminal, View-as
   preview). Admin = limited records (view Dashboard/Attendance/
   Employees/Departments, create + delete employees, Individual DTR
   only). Guard = scan terminal only (own-QR check-in, today's logbook
   read-only). User = account/QR only, **no system access** (login is
   rejected). Accounts are manual only — nobody gets one automatically.
   Settings → Accounts → **Create Account** creates an Admin/Guard/User
   account linked to an existing employee (e.g. after bulk upload);
   an existing unlinked account can be linked later (**Link Employee**
   on the account row, or **Link Existing Account** beside an employee
   without an account), changed, or unlinked (Admin/Superuser only;
   Guard/User must stay linked). The Superuser can change roles there.
3. **Scan Terminal** — light, elderly-friendly and fits one 100dvh screen (no page scroll; recent scans in a side panel, logbook as a popup): big AUTO / AM-PM Time In-Out buttons, centered camera (BarcodeDetector on Chrome/Edge, bundled jsQR fallback elsewhere; camera needs localhost or HTTPS), USB scanner captured automatically with no visible payload box (manual code behind a small link). Guard taps **Scan Terminal** on the login screen (or opens the direct
   `/#scan` link — **no guard log in needed**), scans their own QR first
   to check in on duty and unlock the terminal, then employees scan
   in/out. No guard on duty = terminal locked, employees cannot scan
   (server-enforced); the logbook only shows after guard check-in.
   **End Duty** records the guard's Time Out and locks the terminal
   again (public terminal returns to login). A Guard account log in
   still works but is no longer required. Superuser can also open the
   terminal from the sidebar (password needed to exit back).
   Light elderly-friendly screen: big AUTO / AM-PM Time In-Out buttons,
   centered camera (BarcodeDetector on Chrome/Edge, bundled jsQR fallback
   elsewhere; camera needs localhost or HTTPS), USB scanner captured
   automatically with no visible payload box (manual code behind a small link). **End Duty** records the guard's Time Out.
4. **Attendance** — view daily logs; fix a log with the ✎ button (reason
   required, recorded in the Activity Log (sidebar, above Scan Terminal)).
5. **Generate DTR** — **Official DTR** is primary (Employee ID, Name,
   Department, each date in the range as P/A/I/VL/SL/H/– (leave day = type code even when LWP; LWP only in totals) with
   Sunday blank, Total Days Present, Official Leave, LWP; A4
   landscape print + CSV). **Time DTR**
   (one card, Individual/Bulk dropdown inside) and **Logbook DTR**
   (Employee No./Name + AM/PM In/Out per date) are optional. Pick any
   date range in
   the calendar (presets: Whole Month, Quincena 1–15 / 16–End, This
   Week, Last 7 Days; max 62 days), click Generate, then Print/PDF
   (A4) or Export CSV.

## Fix #40 — audit, cleanup, optimization (no behavior redesign)

- **Performance:** Dashboard/Attendance logs are one batched query
  (was one per employee); department/position/schedule counts are SQL
  aggregates; employee payloads for dashboard/attendance/DTR/leave and
  `?lite=1` no longer pull photo data URLs from the database; QR bulk
  print batches employee/credential lookups; context queries run in
  parallel; database indexes added for logs/leave/audit/guard/class
  blocks (auto-created on start); jsQR (257 KB) lazy-loads only in the
  Scan Terminal; logo resized 602→320px (207→82 KB, still >3× display
  size); static files revalidate via ETag (`no-cache`) while logo/jsQR
  cache for a day, so updates apply without hard-refresh.
- **Security:** security headers (nosniff, frame, referrer, camera-only
  permissions), `X-Powered-By` removed, 500s no longer leak internal
  error text, QR hash compared in constant time, stored-XSS hole via
  employee name in a dashboard inline handler fixed, remaining
  unescaped interpolations escaped, login-fail map pruned, Render
  proxy IP trusted only on Render.
- **Cleanup:** dead JS (`pagerHtml`, `restoreSearchFocus`,
  `importModal`) and dead CSS (recent-scans/slotrow/qrgrid/scanwrap/
  crest/sample/etc.) removed; print now hides overlays, keeps DTR
  colors (`print-color-adjust`), and the Official table cannot clip.
- **Camera:** decode in-flight guard; a superseded/closed camera start
  can no longer leak a stream or turn on after exit.

## Attendance rules

- Regular: AM In/Out + PM In/Out on the employee's assigned schedule.
  Schedules are admin-defined in Settings → Working Hours / Schedules
  (add one for any department; seeded High School 7:15–12/1–5 and
  College 8–12/1–5, College is the default for new employees).
  Absent/Incomplete cut-offs follow each employee's own schedule
  (PM Out + 30 minutes). Credited hours capped at 8/day from actual
  in/out pairs. **Late (fix #39)** is a badge, never a status: a
  complete day is still Present. Regular fixed only — late minutes
  are counted **beyond start + grace** (College/non-teaching grace
  15m: 8:15 on time, 8:16 = Late 1m; HS faculty 7:15 no grace:
  7:16 = Late 1m; same grace on PM In). Grace is per schedule:
  Settings → schedule form **Apply grace period** checkbox + minutes
  (default 15). Part-time and Guard are never late. Total Hours
  report has **Total Late (HH:MM + minutes)**; Guard DTR has none.
- Flexible schedule = **Part-time automatically** (fix #22). Part-time
  employees declare a **weekly class schedule** (Sunday–Saturday, many
  blocks a day, e.g. Mon 9–12, 2–3, 4–5, 6–7) in Add/Edit Employee or
  the CSV `class_schedule` column. Declared day + no log = Absent after
  the last block + 30 minutes (Not yet before that); no declared class
  = **No class** (never absent/counted; a declared Sunday class
  counts). Credited hours = actual In/Out pairs capped at the declared
  total; logs with no declaration count actual hours (Present, remark
  "No declared schedule"). Regular employees use Fixed AM/PM
  schedules only; the default schedule must be Fixed.
- Guard Shift schedules (fix #28): Settings → Working Hours /
  Schedules → Add Schedule → **Guard Shift** (Shift Start/End, one
  pair, overnight allowed e.g. 22:00–06:00, max 16 hours), assignable
  to Guard-type employees only (employee form dropdown or CSV
  schedule name). The guard QR scan is checked against the assigned
  shift: expected every day incl. Sunday/holiday, no log 30 minutes
  after shift end = Absent, open pair then = Incomplete, credited
  hours capped at shift duration; overnight shifts belong to their
  start date. A guard on Flexible has no shift declared (duty pairs,
  never absent). Scan result, guard-on-duty card/sidebar/terminal,
  Attendance, and DTR all show the shift.
- Working days are Monday–Saturday; Sunday only is off. Working day with
  no log = Absent (fixed schedules). Sundays and holidays are never
  absent: one-time date ranges/suspensions, plus annual holidays that
  repeat every year on the same month-day (Add Annual Holidays button
  seeds the fixed-date Philippine holidays; movable holidays like
  Holy Week/Eid/National Heroes Day are added manually yearly).
  Missing Time Out = Incomplete (no auto-out).
- QR scan result shows the employee type + schedule (read from the
  employee record; QR payload unchanged, existing cards keep working).
- Duplicate scan within 2 minutes is rejected. Server Philippine time is
  authoritative.

## FRONTEND-BATCHES

The frontend is split into 4 grouped batches under `public/js/` and
`public/css/` — no build step, no framework. To change one part, edit only
its batch file; the other batches stay untouched. **Load order in
`index.html` matters** (later batches use earlier ones; CSS cascade depends
on it) — do not rename or reorder files. After replacing the `public/`
folder on a running install, restart `npm start` and hard-refresh the
browser (Ctrl+Shift+R) so old cached files are dropped. Keep your `.env` —
it is not part of `public/`.

| Batch file | Owns | Example change touching only this file |
|---|---|---|
| `public/js/batch-0-core.js` | shared foundation: state/helpers/API, dialogs, login/setup/auth, router | change login messages or API error handling |
| `public/js/batch-1-dashboard-employees.js` | Dashboard + Employees (Individual/Bulk CSV tabs, drag-and-drop CSV, position dropdown + inline add), photo, QR cards/print | add a dashboard stat or an employee form field |
| `public/js/batch-2-attendance-dtr.js` | Attendance + Generate DTR, quincena summary, CSV export | add an attendance filter or change DTR columns |
| `public/js/batch-3-settings-terminal.js` | Settings + Scan Terminal, camera/USB scan, beeps, boot | add a settings option or change scan confirmation text |
| `public/css/batch-0-base.css` | shared base: variables/colors, buttons/inputs, login, shell/sidebar | change maroon/gold theme colors |
| `public/css/batch-1-dashboard-employees.css` | dashboard hero/stats/tags, tables/toolbar/cards | restyle stat cards or table rows |
| `public/css/batch-2-attendance-dtr.css` | DTR sheet layout | adjust DTR sheet margins |
| `public/css/batch-3-settings-terminal.css` | terminal, modal/responsive, later component/print/logo rules | enlarge scan box or resize sheet logo |

CSS note: the original stylesheet appended later rules (toast, QR cards,
dialogs, photo, checklist, quincena, print, logo) after the terminal/modal
rules, interleaved across pages. Moving them into page batches would reorder
the cascade, so they stay together in `batch-3-settings-terminal.css` in
original order; attendance table styles likewise live in batch-1. Check
batch-3 first when a later-added style does not change as expected.

## BACKEND-BATCHES

The backend mirrors the frontend batches under `src/` — same grouping, so
a change touches one frontend batch + its matching backend batch, and the
other batches stay untouched. `src/app.js` is only the assembler (mounts
the batch routers, serves `public/`, SPA fallback); feature routes live in
the batch files. API paths/methods/responses are unchanged by the split.

| Batch file | Owns | Example change touching only this file |
|---|---|---|
| `src/batch-0-core.js` (+ `db.js`, `compute.js`, `time.js`) | shared core: Neon/DB connection, auth/login/setup, JWT, Superuser/Admin/Guard/User role guards, helpers, audit, shared queries, attendance computation rules, Philippine time | change login lockout or session length |
| `src/batch-1-dashboard-employees.js` | Dashboard stats, departments, positions list, employees CRUD/import/photo, QR generate/print | add an employee field to the API |
| `src/batch-2-attendance-dtr.js` | Attendance list/summary, admin log add/edit/delete, DTR data, quincena summary, CSV export | add a DTR CSV column |
| `src/batch-3-settings-terminal.js` | Settings (schedules/working hours, holidays), accounts/users, audit log, scan terminal (guard check-in, employee scan, end duty) | change a scan rule or holiday validation |

Combined map: Batch 0 core/login, Batch 1 Dashboard+Employees,
Batch 2 Attendance+Generate DTR, Batch 3 Settings+Scan Terminal — same
numbers front and back (`public/js/batch-N-*.js` ↔ `src/batch-N-*.js`).

Update on a running install: replace **both** `public/` and `src/` from
the latest zip (delete the old folders first), keep `.env`, restart
`npm start`, then hard-refresh the browser (Ctrl+Shift+R). Frontend-only
updates are NOT enough when the backend changed — the old backend will
silently lack new endpoints/filters. Guard: `GET /api/health` returns a
`build` id and the frontend checks it on page load; if they mismatch, a
red "Backend is outdated" banner stays at the top until `src/` is
replaced and the server restarted. When changing the backend, bump the
build id in BOTH `src/batch-0-core.js` (`BUILD_ID`) and
`public/js/batch-0-core.js` (`EXPECTED_BUILD`).

## Tests

```
npm test
```
Runs the automated API test suite against an in-memory database
(setup/login, QR issue/revoke, guard check-in, scan rules, computation,
DTR/CSV, role blocking, holidays).

## Changelog

- Batch 1 fix #1 (Employees): Add Employee is now a wide tabbed modal —
  **Individual** (position is a dropdown from the managed positions list,
  with inline "+ Add position") and **Bulk Add (CSV)** (drag-and-drop or
  file picker with preview, paste fallback, template download inside the
  tab). New `positions` table + `GET/POST /api/positions`; existing
  employee positions are backfilled into the list on startup, and new
  positions from employee create/edit or CSV import are auto-added.
- Batch 1 fix #2 (Employees): row actions (QR Card / Edit /
  Deactivate|Reactivate) are now a 3-dots (⋮) menu — one fixed-position
  dropdown that flips up near the bottom of the screen and closes on
  outside click, Escape, scroll, or resize. QR cards redesigned: no logo,
  no school header, no photo — just the QR code and employee data in small
  professional type (name, employee no., department · type, position).
  Applies to the single QR modal, single print, and bulk Print QR Cards;
  bulk cards-per-page sizing recalculated for the slimmer card. Previously
  printed cards keep working until regenerated, as before.
- Batch 1 fix #3 (Employees): Bulk Add tab cleaned up — the header/format
  explanation text and the paste-CSV textarea are removed. Bulk add is now
  browse-first: a "Browse CSV File" button opens the native file picker
  (drag-and-drop onto the zone still works), with filename/row-count
  preview and Change file / Remove actions; Import stays disabled until a
  file is chosen. Download CSV Template sits under the browse area inside
  the Bulk Add tab. Add Employee tabs redesigned as professional underline
  tabs (icons, maroon active text, maroon/gold indicator bar).
- Fix #4 (session 401s + Employees polish): page load now validates the
  stored token via `GET /api/auth/status`, which never returns 401 — it
  returns `user: null` for a missing/expired/invalid token or deactivated
  account, and the signed-in user otherwise. A stale token is cleared
  silently and a clean login is shown, so the console no longer shows
  `/api/dashboard` + `/api/scan/status` 401s on load. (A wrong-password
  login attempt still logs one 401 in the console — browsers log failed
  fetches; that one is harmless.) Employees page: All Status / Active /
  Inactive filter (`GET /api/employees?status=active|inactive`, invalid
  values ignored), Print QR Cards disabled until employees are selected
  and shows the selected count, selected rows highlighted, Clear button
  when filters are active, "1 employee / N employees" header, bottom QR
  note removed (the confirm dialog still warns), and the sidebar reads
  "Guard on duty: No guard on duty" instead of "—".
- Fix #5 (container-fluid + phone + View QR): the whole system is now
  container-fluid — `#app` has no max-width cap, content stretches
  edge-to-edge on wide monitors with fluid padding, and dashboard/toolbar/
  settings grids reflow (stats 4→2→1, columns stack). Phone view
  (≤900px/≤640px): sidebar becomes a compact top bar with a 5-pill nav row,
  Scan Terminal + logout stay reachable, filters stack in a grid, tables
  scroll internally (Schedule column hides ≤640px), modals and the scan
  terminal are fluid, touch targets ≥40px. DTR sheet is fluid on screen
  (print A4 unchanged). **View QR** in the employee ⋮ menu shows/prints the
  existing QR without regenerating: payloads are now stored
  AES-256-GCM-encrypted (`qr_credentials.payload_enc`, key derived from
  optional `QR_ENCRYPTION_KEY` else `JWT_SECRET`; never plaintext, raw
  payload never sent to the frontend). `GET /api/employees/:id/qr` returns
  404 (none issued) / 409 (issued before View QR, or encryption key
  changed — scans still work, regenerate once). Bulk Print QR Cards reuses
  viewable QRs and only generates for none/legacy, with accurate confirm
  text and `{reused, generated}` counts. Employees list adds `qr_viewable`.
- Fix #6 (outdated-backend guard): symptoms were View QR showing
  "QR cannot be shown yet / Not found." and the Employees Status filter
  (Inactive) still listing active employees — both caused by running an
  old backend (only `public/` replaced / server not restarted), since the
  generic API 404 is "Not found." and the old backend ignores the status
  parameter. `GET /api/health` now returns `build: '2026-12-18-fix6'`;
  the frontend compares it with `EXPECTED_BUILD` on page load and shows a
  persistent red banner if they differ. View QR maps the generic
  "Not found." to an outdated-backend explanation. QRs generated while
  the old backend ran have no encrypted payload, so after updating they
  need one final regenerate, then View QR is permanent.

- Fix #7 (Employees polish): balanced fixed-layout table columns with
  ellipsis (scoped to the employees table); sortable Employee /
  Department / Type / Status headers (`?sort=&dir=` whitelist on
  `GET /api/employees`, default name asc); inactive employees cannot
  generate a QR (menu item hidden, `POST /api/employees/:id/qr` returns
  409 until reactivated; View QR remains); **Print All Active** button
  (`POST /api/employees/qr/print` with `{all_active:true}`, reuses
  viewable QRs, generates only missing/legacy, max 500 active per print
  with a clear error above that). Build id bumped to
  `2026-12-19-fix7` in both Batch 0 files.
- Fix #8 (Employees refinement — refined, not redesigned; white/maroon
  minimalist kept): employee identity hierarchy (bolder name, muted
  employee number, smaller position, each on its own line), consistent
  66px vertically-centered rows, subtle row hover (selected highlight
  still distinct), lighter borders, warm-tinted table header; compact
  filter toolbar with Print QR Cards / Print All Active grouped right.
  ⋮ menu upgraded: View Employee Profile (read-only modal with photo,
  position/department/type/schedule/status/QR status/added date, Edit +
  View/Print QR actions), Edit Employee, View / Print QR Code,
  Regenerate QR Code (active only), View Attendance History
  (`GET /api/employees/:id/attendance`, admin only, latest 50 logs newest
  first with guard who recorded), Deactivate/Reactivate Employee, and
  Delete Employee (inactive only). Delete is safe: `DELETE
  /api/employees/:id` returns 409 while active, when attendance/guard
  history exists (history is preserved — keep deactivated), or when a
  user account is linked; clean deletes remove the QR too and are
  audited. Pagination is now a footer attached to the table card:
  "Showing X–Y of Z employees", page-number buttons with ellipsis
  (current highlighted maroon), Prev/Next, and Rows per page
  10/25/50/100 (default 25). Build id bumped to `2026-12-20-fix8` in
  both Batch 0 files.
- Fix #9 (Attendance bug fix + refinement): fixed "PER_PAGE is not
  defined" crash on Attendance — fix #8 renamed the shared page-size
  global in Batch 1 (Employees) and Batch 2 still referenced it; each
  page now owns its page-size state (`empPerPage` / `attPerPage`), with
  a regression test scanning all frontend batches for the removed name.
  Attendance refined in the same language as Employees: identity
  hierarchy (bolder name, muted employee number, smaller
  department · type, initials avatar), consistent 66px
  vertically-centered rows (flexible part-time/guard rows may grow),
  subtle hover, lighter borders, warm header, tabular-nums times,
  emphasized Hours, smaller ghost Fix buttons with muted byline, muted
  missing-time dash. Compact toolbar (date + Today button, wider
  search, department/status, Clear when filters active, date kept).
  Summary chips are clickable filters (Present/Absent/Late/Incomplete,
  active highlighted, click again to clear; counts unchanged).
  Pagination footer attached to the table card: "Showing X–Y of Z
  employees", page numbers with ellipsis, Prev/Next, Rows per page
  10/25/50/100 (default 25). Add Log employee picker now loads up to
  100 employees instead of the default first page (searchable picker
  still needed beyond 100). Build id bumped to `2026-12-20-fix9` in
  both Batch 0 files.
- Fix #10 (Attendance top 5): clicking a missing dash opens Add Log
  prefilled with employee + slot + date and a sensible default time
  (HS AM In 07:00, college 08:00, AM Out 12:00, PM In 13:00, PM Out
  17:00; part-time/guard Time In/Out likewise; prefilled employee is
  injected into the picker if outside the first 100). Date arrows
  (‹ ›) beside the date picker + Today; day label with weekday and
  Holiday/Sunday/Future-date badges (`day_info` on
  `GET /api/attendance`, holiday ranges included). Auto-refresh every
  30s while viewing today only — pauses with a modal open or search
  focused, self-stops off-page, no interval stacking, silent (no
  loading flash, scroll preserved) — with "Updated h:mm AM" and a
  manual Refresh button. Type filter (Regular/Part-time/Guard,
  `?type=` whitelist) and sortable Employee/Hours/Status headers
  (`?sort=name|hours|status&dir=`, computed rows sorted server-side
  before pagination, default name asc). Summary chips now follow the
  department+type scope only (search/status narrow rows, chip counts
  stay stable). Late badge shows minutes ("Late 12m",
  `day.late_minutes` mirrors the existing late flag) and incomplete
  rows name what's missing ("Missing PM Out" / "Missing Out",
  `day.missing`) — additive compute fields, no rule changes. Build id
  bumped to `2026-12-21-fix10` in both Batch 0 files.
- Fix #11 (Attendance 6–10): Add Log employee picker is now searchable
  (type name/employee number, server-side search of active employees,
  20 results, arrow keys/Enter/Escape, selected employee shown with
  Change; missing-dash prefill still preselects — no more 100 limit).
  Export CSV + Print buttons beside Add Log export ALL filtered rows
  for the day (`GET /api/attendance/export`, same filters/sort and
  shared computation path as the list; CSV columns Employee No, Name,
  Department, Type, AM/PM In-Out, Logs for part-time/guard pairs,
  Hours, Status, Late (min), Missing; capped at 2000 rows with a
  clear error; `?format=json` feeds the print sheet — A4 landscape
  Daily Attendance with school header, day/holiday label, summary
  counts, repeating table header, generated time). Attendance table
  columns balanced (fixed layout 30/11/11/11/11/8/18) and employee
  name is clickable → attendance history modal. Summary chips gained
  Total (clears status filter) and No log (zero logs that day;
  `summary.no_log` count matches the `status=no_log` filter exactly,
  regular absent/not-yet/weekend/holiday included). Part-time/Guard
  pairs render as pills, open pair amber "8:00 AM → …". Build id
  bumped to `2026-12-21-fix11` in both Batch 0 files.
- Fix #12 (A4 prints + audio warning + no-blank search): every print
  path requests A4 automatically — named `@page` rules in Batch 3 CSS
  (default + `a4-portrait` for DTR sheets/QR cards/single QR at 12mm,
  matching the QR cards-per-page math; `a4-landscape` for the Quincena
  Summary) and the Daily Attendance print window keeps its own
  `@page size:A4 landscape` (10mm). DTR sheet/quincena tables gained
  `<thead>` repeating headers and print-fit sizing (full width, tighter
  padding) so sheets fit one A4 page without a trailing blank page.
  Note: `@page` sets the requested paper — the browser print dialog can
  still override it. Scan-terminal beep AudioContext is now created
  only inside a real user gesture (pointerdown/keydown; USB scan
  keystrokes and the guard check-in click count) — never on page load
  or terminal open — so Chrome logs no autoplay warning; beeps are a
  silent no-op until the first click/keypress. Search/filter/sort/
  pagination/chips/date clicks no longer blank the page with Loading:
  Employees and Attendance re-render only their results area (toolbar,
  search focus/cursor and scroll stay put), navigation keeps current
  content until the next page is ready, and a thin maroon progress bar
  shows activity. Employees + Attendance search inputs gained
  autocomplete suggestions as you type (max 8 employees, name +
  number/department/type, matched text highlighted, arrows/Enter/
  Escape/outside-click; Employees respects the Status filter,
  Attendance suggests active employees; picking filters by employee
  number). Build id bumped to `2026-12-21-fix12` in both Batch 0 files.
- Fix #13 (Attendance finalization audit): invalid calendar dates fall
  back to today, invalid status ignored, page/per_page floored+clamped;
  inactive employees appear only on days they have logs (never count
  absent/total after leaving; historical manual corrections still
  allowed, new logs today blocked). Manual Add/Edit/Delete log
  validation: real datetime, no future logs, duplicate slot, Out needs
  earlier In, In before its Out, part-time/guard sequence checked,
  deleting an In with its Out blocked, non-string reason safe. Orphan
  Out now flags Incomplete/Missing In; late/incomplete suppressed on
  weekend/holiday/future; today counts Absent only after 5:30 PM.
  Daily CSV: formula-injection neutralized, BOM + CRLF for Excel.
  Frontend: confusing "Present only" status option removed (Present =
  incl. late/incomplete), contextual empty states, Add/Fix/Delete
  refresh in place (no full navigation), auto-refresh pauses while
  search suggestions are open, tidy hours display. Build id
  `2026-12-21-fix13` in both Batch 0 files.
- Fix #14 (Generate DTR chooser + finalization): Generate DTR now opens
  on a chooser — four cards (Individual DTR / Bulk Create DTR / All
  Employees DTR / Quincena Summary), no sheets loaded by default. Each
  sub-view has a back link, Month + Year selects (current PH month;
  quincena adds Half 1–15 / 16–end), and sheets appear only after
  Generate; Print / Save PDF (A4 portrait sheets, A4 landscape
  quincena) and Export CSV stay disabled until generated ("N sheets
  ready"), and changing any control afterwards marks the result stale
  until regenerated so print/CSV always match. Individual uses a
  searchable picker including inactive employees (marked Inactive);
  Bulk is a searchable checkbox list (Select all shown / Clear, max
  200); All/Quincena show an active-employee count before generating
  and cover active employees only (department filter optional).
  Backend: `GET /api/dtr` + `/api/dtr.csv` share one validated
  selection (`employee_id`, `ids=1,2,3` deduped/capped 200,
  `department_id`, `period`); invalid month (incl. month 13) / period /
  ids → 400, nonexistent employee/department → 404; DTR CSV gained
  formula-injection neutralization + BOM + CRLF like the daily export.
  Fixed a crash in the quincena empty state (undefined variables).
  Preview shows first 10 sheets; Print prints all generated sheets.
  Build id `2026-12-21-fix14` in both Batch 0 files.
- Fix #15 (A4 sheet fit + period choice + Saturday works): DTR sheet
  print is compact (10.5px, 2.5px cell padding, 38px logo, dedicated
  `@page dtr-a4` A4 portrait 10mm margins) so a 31-day whole-month sheet
  fits one A4 page; screen preview is A4-proportioned (794px). Estimate:
  32 rows x ~4.9mm = ~156mm + header ~42mm + totals/signature ~34mm =
  ~232mm of 277mm printable height. Individual/Bulk/All gained a Period
  select (Whole Month default / Quincena 1–15 / Quincena 16–End);
  backend `GET /api/dtr` + `/api/dtr.csv` accept
  `view=sheets&period=month|first|second` (days, totals, header label
  and CSV cover only the period; filename gets -first/-second), while
  the Quincena Summary stays `view=summary&period=first|second` (legacy
  period-only summary calls still work). Saturday is now a working day
  everywhere (compute, Attendance badge, Dashboard, DTR, quincena);
  Sunday only is off, displayed as "Sunday" (internal status value
  `weekend` kept). NOTE: the Christmas Break holiday entry should start
  Sat Dec 19, 2026 through Jan 1, 2027, or Dec 19 counts Absent.
  Build id `2026-12-21-fix15` in both Batch 0 files.
- Fix #16 (no late): late status removed everywhere — computeDay has no
  late/late_minutes fields and never returns status 'late' (complete day
  = Present, hours unchanged from actual pairs, 8h cap); Dashboard Late
  card replaced by No log (zero logs today, click filters Attendance
  no_log) and Needs Attention has no late entries; Attendance Late
  chip/filter option/badge removed (`status=late` ignored), daily print
  and CSV have no Late column; DTR sheet remarks/totals, Quincena
  Summary and DTR CSV have no Late. Build id `2026-12-21-fix16` in both
  Batch 0 files.
- Fix #17 (Generate DTR finalization): employee list for Bulk/All/
  Quincena is fetched fresh on entry (was session-cached and went stale
  after add/deactivate/delete) with `?lite=1` so photo data URLs are not
  downloaded for pickers; selections are pruned to existing employees.
  Generate is disabled until the mode has something to generate (no
  employee / 0 ticked / 0 active / over the 1000 All cap). Changing
  controls while a generate is in flight lands the result stale instead
  of print-ready. Future-month badge toggles in place (no full
  re-render losing bulk scroll/focus), and a slow employee-list load no
  longer overwrites another page after navigation. Sunday/holiday rows
  with actual logs now show the times on the sheet (totals already
  counted them); part-time/guard sheets gained a Remarks column and
  Incomplete in totals. Backend: quincena summary with period=month is
  a 400 (was silently second-half), conflicting selection params
  (employee_id+ids, department with explicit selection) are 400s, and
  DTR log loading is one batched query instead of one per employee.
  CSV filename carries the mode (individual employee no / -bulk / -all).
  Build id `2026-12-21-fix17` in both Batch 0 files.
- Fix #18 (Settings finalization): "Holidays & Breaks" renamed
  **Holidays & Suspensions** (school usually has suspensions/holidays,
  not breaks). Working-hours save validates real times in order
  (AM In < AM Out <= PM In < PM Out), Save lights up only when changed,
  Reset-to-defaults button. Holiday/suspension, department, position
  and account inputs are type/length/date validated with clear
  400/404/409s (department rename duplicate was a 500; invalid calendar
  dates and non-string names crashed). Departments list no longer 500s
  on the in-memory fallback (correlated-alias count moved to JS, same
  for positions). New **Positions** card in Settings: list with
  employee counts, rename (employee records follow), delete unused.
  Accounts: username rules, guard link must be active + unlinked,
  confirm + show password fields, **Change My Password**, and session
  invalidation — deactivating an account or resetting its password
  kills its live sessions immediately (token_version), last active
  Admin cannot be deactivated. Activity Log: search, readable action
  labels, readable working-hours details. Sticky section mini-nav,
  capped scrolling lists, in-place refreshes. Build id
  `2026-12-21-fix18` in both Batch 0 files.
- Fix #19 (custom schedules): Working Hours is no longer a fixed
  High School / College pair — the admin adds schedules for any
  department in Settings → Working Hours / Schedules (name + AM In/Out,
  PM In/Out), assigns one per employee (Add/Edit Employee dropdown),
  sets the default for new employees, and deletes unused schedules
  (assigned/default delete blocked). Migration on startup seeds
  High School + College (default) from the previously saved hours and
  maps existing employees by their old hs/college value, so nobody's
  times change on update; the legacy `employees.schedule` column is
  kept synced for rollback. Absent/Incomplete cut-offs, terminal
  auto-slot windows, and Add Log default times follow each employee's
  schedule. CSV import schedule cell takes a schedule name
  (case-insensitive), the legacy hs/college aliases, or blank for the
  default; unknown names skip the row with a clear reason.
  `PUT /api/settings/hours` removed; `/api/schedules` CRUD +
  `/:id/default` instead (Admin only). Build id
  `2026-12-21-fix19` in both Batch 0 files.
- Fix #20 (Settings tab navigation): the section mini-nav chips became
  official navigation — six large tab buttons (Working Hours /
  Schedules, Holidays & Suspensions, Accounts, Departments, Positions,
  Activity Log) with icons, active tab maroon with a gold accent, and
  only the clicked section shows (others hidden, no scroll-to).
  Switching is instant with no re-fetch; the last section is remembered
  for the session and kept across in-place refreshes after CRUD.
  Keyboard arrows/Home/End move between tabs; phone wraps the bar
  3-per-row then 2-per-row. Build id `2026-12-21-fix20` in both
  Batch 0 files.
- Fix #21 (annual holidays + flexible schedules + employee accounts):
  Holidays & Suspensions gained annual entries (single day, repeats
  every year; Feb 29 lands only in leap years; deleting removes all
  years) and an **Add Annual Holidays** button seeding the nine
  fixed-date Philippine holidays, skipping duplicates/overlaps with a
  report; movable holidays stay manual. Schedules gained a type —
  Fixed AM/PM or Flexible (multiple In/Out, no times stored); a
  Flexible / Part-time schedule is seeded, part-time/guard employees
  are migrated onto it once (marker-guarded), any type may be assigned
  flexible (irregular regular = pairs + log-list DTR, never absent),
  and the default must stay fixed. Every employee now has an account:
  auto-created on migration/create/CSV import with username = employee
  number (unique-ified), role Guard for guard-type else Employee,
  password NULL = login disabled until an admin sets one (initial
  password optional in Add Employee). Employee login is read-only own
  attendance + own DTR print/CSV (My Attendance); admin APIs and the
  scan terminal return 403, and deactivating the employee blocks login
  and kills the session. Scan result/recent scans show type + schedule
  name/mode with pair numbers (Time In #2); QR payload unchanged.
  Build id `2026-12-21-fix21` in both Batch 0 files.
- Fix #22 (part-time class schedule + account link + old roles):
  Flexible schedule now means PART-TIME automatically — assigning one
  to a regular employee makes them part-time (existing irregular
  regulars migrate to part-time), part-time/guard cannot sit on a
  fixed schedule, and changing type back to Regular falls back to the
  default fixed schedule. Part-timers declare a weekly class schedule
  (Sun–Sat blocks, overlap-validated, Copy Monday helper, weekly
  hours shown; CSV `class_schedule` like
  `"Mon 09:00-12:00,14:00-15:00; Wed 09:00-12:00"`). Compute: declared
  + no log = Not yet, then Absent 30m after the last block; no
  declaration = No class (excluded from absent/no-log counts, Sunday
  class counts when declared); hours capped at the declared total;
  open pair after last block + 30m = Incomplete; holiday overrides
  absent. Attendance/DTR/CSV/scan result show declared blocks.
  Settings → Accounts gained **Create Account** with a searchable
  link-to-existing-employee picker (employees without an account
  first + quick-link buttons; one account per employee, duplicate
  link 409s with the existing username) and Superuser-only role
  change. Roles restored to the old system: **Superuser** full access
  + View-as preview (Admin/Guard/User, read-only, banner + exit;
  guard preview views the terminal but cannot scan), **Admin**
  limited records (view Dashboard/Attendance/Employees/Departments,
  create + delete employees, Individual DTR view/print/CSV; no edit,
  corrections, import, bulk DTR, QR, Settings/Accounts/Audit, or scan
  terminal — UI hidden, API 403), **Guard** scan terminal only with
  today's read-only logbook (logbook time editing intentionally not
  restored — corrections stay Superuser-only), **User** account/QR
  only with login rejected ("This account has no system access yet.
  It is for QR purposes only.") and My Attendance removed. Migration:
  the first existing Admin becomes Superuser (cbalugo — not locked
  out), later Admins stay Admin, Employee accounts become User.
  Build id `2026-12-21-fix22` in both Batch 0 files.
- Fix #23 (no auto accounts + declare part-time schedule): "Login
  disabled/enabled" badges removed everywhere — Employees/Accounts
  show the account username or "No account" only. Accounts are
  MANUAL only: employee create, CSV import, and migration no longer
  create accounts, and the Add Employee auto-username/initial-password
  fields are gone; create accounts in Settings → Accounts → Create
  Account + link. One-time cleanup migration (marker
  `fix23_auto_account_cleanup`) deletes the fix #21/#22 gap-filled
  accounts (role User/Guard, password NULL, linked employee — never
  usable), keeping every account with a password plus Admin/Superuser,
  and audits the count; employees left without an account (e.g.
  Hackerman) appear in the without-account list. Part-time class
  schedule declaration is Admin + Superuser only, with a dedicated
  **Declare Class Schedule** modal (Employees ⋮ menu / profile,
  Sun–Sat editor, Copy Monday, weekly total; Add/Edit editor kept)
  and an **Upload Part-time Schedules (CSV)** toolbar button +
  template (`employee_no,day,start,end`, browse/drag-drop, preview
  counts, confirm replaces each listed employee's declaration;
  unknown/non-part-time/overlap/invalid-day employees skipped whole
  with reasons). Build id `2026-12-21-fix23` in both Batch 0 files.
- Fix #24 (custom calendar + DTR date range): one shared SMC calendar
  component (Batch 0, maroon header/gold accents, Sunday tinted,
  today gold-ringed, month/year quick select, keyboard arrows/Enter/
  Esc, outside-click close, phone-sized) replaces the native date
  input on Attendance (single date, button shows "Tue, Dec 22, 2026")
  and the Month/Year/Period dropdowns in Generate DTR. HR now picks
  any start–end date range (click start, click end; reversed clicks
  swap; presets Whole Month / Quincena 1–15 / Quincena 16–End / This
  Week / Last 7 Days; Apply/Cancel; default = current whole month;
  max 62 days). All modes (Individual/Bulk/All/Summary — Quincena
  Summary card renamed Summary) use the range; backend
  `/api/dtr` + `/api/dtr.csv` accept `from`/`to` (real dates,
  from <= to, <= 62 days), sheets/totals/absent cover only the range
  incl. cross-month, header label like "December 28, 2026 – January
  3, 2027", CSV filename carries the range. Legacy `month`/`period`
  params still work. Print: <= 31 days keeps the one-A4-page fit;
  longer ranges compact further and may flow to a second page.
  Build id `2026-12-21-fix24` in both Batch 0 files.
- Fix #25 (link existing account + Settings audit): existing accounts
  can be linked to a current employee after creation
  (`PUT /api/users/:id/link`, Superuser only, one-to-one 409 naming the
  holder; Guard/User role syncs by employee type, Admin/Superuser role
  unchanged; Guard/User unlink blocked with a clear message,
  Admin/Superuser unlink ok incl. your own Superuser account without
  logging yourself out; affected sessions die on link/role change).
  Accounts tab: Link Employee / Change Link / Unlink buttons, and
  Link Existing Account beside employees without an account. Audit
  fixes: Admin Departments view-only is now reachable (Settings nav
  shows it read-only; it was hidden/redirected before), search boxes
  on Schedules/Holidays/Accounts/Departments/Positions lists (filter
  in place, kept across refresh), Delete buttons disabled with the
  reason when blocked (default/assigned schedule, department/position
  still in use), employee counts show active breakdown, annual
  holidays sort by month-day first, Enter key submits Add
  department/position/holiday, schedule-to-flexible conversion warns
  it converts employees to part-time (and the audit entry says how
  many), own password reset blocked (use Change My Password, button
  hidden for yourself), Activity Log word search matches action codes
  ("user link" finds Account linked) with link/unlink labels.
  Build id `2026-12-21-fix25` in both Batch 0 files.
- Fix #26 (sidebar): consistent SVG nav icons with gold active accent
  and aria-current, Today mini-summary (Present/Absent/No log/
  Incomplete, click to filter Attendance) + setup-incomplete warning,
  Employees/Incomplete badges, guard card green/amber dot with name and
  since-time, View-as role descriptions, account card shows linked
  employee name + username + role badge with a labeled menu (Change My
  Password / Logout), collapsible desktop sidebar (remembered), phone
  top-bar layout kept, build version footer. Sidebar data reuses
  /api/dashboard, refreshed every 30s (paused when hidden/modal).
  Build id `2026-12-21-fix26` in both Batch 0 files.
- Fix #27 (sidebar cleanup): fixed blank active nav item (CSS
  specificity — `#sidebar .nav` transparent background outranked
  `.nav.on` maroon, leaving white text on white); Today summary and
  setup warning removed from the sidebar (small nav badges kept);
  Preview-as moved into the account menu (real Superuser only, Exit
  preview in the banner/menu); Scan Terminal is now one compact row
  with guard dot/status instead of the big card. Collapse and phone
  top-bar kept. Build id `2026-12-21-fix27` in both Batch 0 files.
- Fix #28 (guard shift schedules): third schedule type **Guard
  Shift** beside Fixed AM/PM and Flexible Part-time — Shift
  Start/End stored in new `shift_start`/`shift_end` columns
  (auto-migrated), overnight allowed, max 16h, never the default.
  Assignable to Guard-type employees only (form dropdown shows
  guard shifts + Flexible for guards; CSV schedule name works;
  regular/part-time assignment is a clear 400; mode conversions
  that would strand assigned employees are blocked). Compute:
  shift guard expected daily incl. Sunday/holiday, Absent 30m
  after shift end with no log, Incomplete open pair then, hours
  capped at shift duration, overnight pair attributed to start
  date; guard without a shift keeps flexible never-absent duty.
  Migration no longer forces guards back to flexible on restart.
  Part-time QR recognition unchanged (type + declared class today
  on the scan result). Build id `2026-12-21-fix28` in both
  Batch 0 files.

- Fix #29 (Official DTR + Leave): Generate DTR chooser reordered —
  **Official DTR** first/primary (`view=official`): columns EMPLOYEE
  ID | EMPLOYEE NAME | DEPARTMENT | every date in the HR-picked range
  (P Present, A Absent, I Incomplete, VL/SL Leave, H Holiday, S Sunday,
  – no log/not yet/no class) | TOTAL DAYS PRESENT (present+incomplete)
  | DAYS ABSENT | LEAVE; department filter + employee search, all
  active by default; official header/logo/period, legend, Prepared/
  Checked signatures, A4 landscape print, CSV with the same columns.
  Time In/Out sheets renamed Individual/Bulk/All **Time DTR**
  (optional). Admin may generate Official + Individual Time; Bulk/All
  stay Superuser. New Settings → **Leave** tab (7th): table Name |
  Department | Vacation Leave | Sick Leave balances (default 0, Set
  Credits per employee), Record Leave (employee, VL/SL, date-range
  calendar, half-day 0.5, reason; working days Mon–Sat excl.
  Sunday/holiday; deducts balance, insufficient blocked unless
  Superuser override confirms, overlap blocked), records list with
  Delete restoring balance; all audited. Admin views Leave read-only.
  Leave overrides absent/no-log in Attendance/Dashboard/Official/
  Individual DTR (actual logs that day still count Present, leave not
  counted). Tables `leave_balances`/`leave_records` auto-migrate.
  Build id `2026-12-21-fix29` in both Batch 0 files.

- Fix #30 (Time DTR merge + Logbook DTR): Individual/Bulk Time DTR
  merged into one **Time DTR** card with a Mode dropdown inside
  (Individual | Bulk; Bulk disabled for Admin, API 403). All Time DTR
  replaced by **Logbook DTR** (`view=logbook`): EMPLOYEE NO. |
  EMPLOYEE NAME (department under name) | per date grouped header over
  AM IN | AM OUT | PM IN | PM OUT; date-range calendar, department
  filter, employee search. Regular = fixed slots; part-time/guard
  Pair 1 under AM, Pair 2 under PM, extra pairs stacked under PM OUT;
  leave/holiday/Sunday/no-class merged label. Screen: wide table,
  sticky employee columns. Print A4 landscape chunked 3 dates/page
  (printable 273mm; employee cols ~56mm + 3x~58mm date groups fits,
  4 would overflow), remaining dates on next pages with employee
  columns/header repeated, Page x of y. CSV flattened
  `YYYY-MM-DD AM IN` etc. Admin: Official + Logbook + Individual
  Time; Bulk Superuser. Build id `2026-12-21-fix30` in both Batch 0.

- Fix #31 (Settings cleanup + custom leave types): Leave types are
  admin-defined (`leave_types`, seeded Vacation VL / Sick SL;
  Add Leave Type name + 2–4-letter code top-right of the Leave card,
  rename/edit code, delete blocked with records/non-zero balances).
  Balances are per employee per type (`leave_type_balances`, old
  VL/SL columns migrated + kept synced); Leave table columns, Set
  Credits, and Record Leave dropdown are dynamic; Official DTR /
  Attendance / Logbook show the type code (VL/SL/EL…). Admin
  read-only. Settings lists are grouped/collapsible and compact:
  Holidays split Annual | Holidays & Suspensions with date badges,
  Accounts grouped Superuser/Admin/Guard/User with ⋮ action menus,
  Departments/Positions Add buttons top-right of the title card
  opening a name modal (no inline add row; same title-left /
  actions-far-right pattern on every tab). Activity Log has
  category chips (All/Employees/Attendance/DTR/Settings/Accounts/
  Leave, API `category=`), Today/Yesterday/date group headers,
  icons, search, Load More with total. Build id
  `2026-12-21-fix32` in both Batch 0 files.

- Fix #36 (menus/calendar, Activity sidebar, Official vs LWP, Total
  Hours): ⋮ menus flip up/clamp inside the viewport (fixed, escapes
  table clipping) and close on outside/item click, Escape, scroll,
  or opening another; calendar opens upward/clamps with internal
  scroll and Record Leave has no Whole Month presets. Activity Log
  moved from Settings tabs (6 left) to a small sidebar item above
  Scan Terminal, Superuser only, own page reusing the same list.
  Record Leave classification: **Official Leave** deducts credits
  (shows VL/SL/…), **LWP (Leave Without Pay)** deducts nothing
  (shows LWP; `leave_records.paid` auto-migrates, default true);
  delete restores only Official. Official DTR totals are exactly
  TOTAL DAYS PRESENT | OFFICIAL LEAVE | LWP, Sunday cells blank.
  Recording/deleting leave clears any generated DTR so it never
  shows pre-leave data. Set Credits is a leave-type dropdown +
  days input with current balance. Logbook DTR has a **Total
  Hours** button: printable A4 portrait report + CSV (Employee
  No./Name/Department/Days Present/Total Hours decimal + HH:MM)
  for the same calendar range/department/search. Build id
  `2026-12-21-fix36` in both Batch 0 files.

- Fix #37 (leave code cells, scan sketch, Guard DTR): Official DTR/
  Attendance/Logbook day shows the leave type code (SL/VL/custom)
  even for LWP — LWP appears only in the totals column (HR defines
  which leave is LWP). Scan result follows the user's sketch: big
  photo left (initials fallback), right side Emp ID, NAME, large
  time, then "Time In / Morning" style action. Guards are excluded
  from Official/Logbook/Total Hours/Time DTR (picker + bulk + server)
  and have a separate **Guard DTR** card: guards only, shift under
  name, AM/PM In-Out per date, total hours, A4 landscape print
  (3 dates/page) + CSV, calendar range; Admin + Superuser.
  Build id `2026-12-21-fix37` in both Batch 0 files.

- Fix #38 (scan modal): 20px padding, square corners on modal/photo/
  Scan Next, Scan Next margin-top 20px. Build id
  `2026-12-21-fix38` in both Batch 0 files.

- Fix #39 (late + grace): `schedules.grace_minutes` auto-migrates;
  one-time seed College grace 15, High School grace 0 and untouched
  seeded HS start 07:00 → 07:15 (customized starts left alone).
  Schedule form checkbox + minutes (0–120); flexible/guard forced 0.
  Compute `late_minutes`/`late_am_minutes`/`late_pm_minutes` for
  Regular fixed only, beyond start+grace, AM+PM, no late on
  Sunday/holiday/future; status stays Present/Incomplete. Attendance
  Late badge + chip + filter + print/CSV column, Dashboard small
  "N late today", DTR sheet remarks + Total late, Total Hours
  **Total Late (HH:MM)** + minutes + late days in print and CSV.
  Guard DTR unchanged (no late). Build id `2026-12-21-fix39` in
  both Batch 0 files.

- Fix #40 (full audit + cleanup + optimize): stored-XSS hardening,
  production fail-fast without DATABASE_URL/JWT_SECRET, guard re-scan
  state machine, QR employee-number reissue, delete safety, security
  headers, validation caps, print overlay fixes, camera stream guards;
  N+1 queries batched, DB indexes, lite payloads (no photo data URLs),
  jsQR lazy-loaded in the terminal only, logo 207→82 KB, dead code/CSS
  removed. Zip 502→384 KB. Build id `2026-12-21-fix40`.
- Fix #41 (BOT Secretary + dashboard strip + mobile): new `secretary`
  role labeled **BOT Secretary** — Attendance page only, view-only
  (server `attendanceRead`: GET attendance/departments/schedules;
  export/print endpoint, mutations, and every other page/API 403;
  no Add/Edit/Delete log, no history modal, no search suggestions
  calling Employees). Create Account + role change + Preview as
  Secretary; employee link optional, unlink allowed, deleting a
  linked employee only unlinks the account. Login lands on
  Attendance; nav shows Attendance only. Dashboard hero no longer
  carries "x of y timed in / N late today" — both moved to a small
  strip below the hero. Mobile (≤900/≤600/≤380): smaller fonts and
  icons, 2-column stat cards, tables scroll inside their wrap,
  modals near full-width, terminal scaled to fit. Build id
  `2026-12-21-fix41` in both Batch 0 files.
- Fix #42 (filter dropdowns): Attendance status chips and Activity
  Log category chips replaced by clean dropdown selects — Attendance
  status options carry live counts (Total/Present/Absent/Incomplete/
  Late/Leave/No log/Not yet/No class), refreshed in place on partial
  renders; dashboard late/stat buttons preset the dropdown. Employees
  and DTR filter selects share the same `filter-select` styling.
  Build id `2026-12-21-fix42` in both Batch 0 files.
- Fix #43 (attendance toolbar + full scan/cleanup/optimize):
  Updated + Refresh moved into the Attendance top actions (no stranded
  second row / empty gap; label refreshes in place on partial renders).
  Any record mutation (logs/employees/holidays/schedules/departments/
  positions/leave/scan) now centrally drops the cached generated DTR
  and picker list, so Official/Logbook/Total Hours/Guard never show
  stale sheets. Dashboard/Attendance No-log definitions agree
  (zero logs; Sunday/holiday/future/leave/no-class excluded);
  Official Sunday cells blank for every type. Attendance payload no
  longer carries account metadata. Login rate-limit key trimmed;
  CSV import validates employee number/type, strips BOM, caps 1000
  rows; restart no longer forces part-timers onto the first flexible
  schedule; API responses `Cache-Control: no-store`. `ctx(from,to)`
  scopes leave/one-time-holiday loads to the viewed period (annual
  holidays always load). Dead CSS/code removed. Build id
  `2026-12-21-fix43` in both Batch 0 files.
- Fix #44 (Superuser option + Log in wording): Create Account role
  options include **Superuser (full access)** with a confirm warning;
  only a Superuser can create one (endpoint already Superuser-only),
  employee link optional, creation/role-grant audited as FULL ACCESS.
  Role change can grant/remove Superuser for other accounts; own-role
  change and own deactivation blocked (self lockout), demoting or
  deactivating the last active Superuser blocked. No account-delete
  endpoint exists. UI wording is **Log in / Log out** everywhere
  (button, headings, errors); first-open setup stays Create
  Superuser account. Build id `2026-12-21-fix44` in both Batch 0.
- Fix #45 (easy delete + Accounts privacy + position delete): Delete
  Employee works active or inactive with history — confirm lists the
  counts (attendance logs, guard sessions, leave records/balances,
  class blocks, QR) from `GET /api/employees/:id/delete-preview`, then
  cascades all of them. Logs a guard recorded for other employees are
  kept with the guard reference cleared. Linked Guard/User account is
  deleted with the employee; linked Admin/BOT Secretary/Superuser is
  unlinked and kept. Own linked employee and the last active
  Superuser's linked employee cannot be deleted. Delete roles are
  unchanged (Superuser + Admin). The Employees Account column (and
  profile/modal account line) is Superuser-only, and employee API
  payloads omit account fields entirely for non-Superusers. Settings
  Positions: Superuser can delete any position (Admin 403, no button
  in Admin's view-only Settings); assigned employees' position text
  is cleared to blank, with the count in the confirm + audit.
  Build id `2026-12-21-fix45` in both Batch 0 files.
- Fix #46 (bulk QR + instant reflect + dashboard mini lists):
  Employees toolbar **Bulk Create QR** (Superuser only) creates QR
  cards only for active employees who have none yet — scope: all
  active without QR, or ticked rows only; sent in chunks of 50 with
  a progress bar, result shows created/skipped counts and can print
  just the new cards. Existing QRs (viewable or legacy) are never
  regenerated, so printed cards keep working; inactive employees
  are skipped. Every successful change now re-renders the visible
  page and sidebar badges immediately (no manual refresh), keeping
  search/filters/page/scroll and Settings section; generated DTR
  cache is still dropped. The four dashboard cards (Present /
  Absent / No log / Incomplete) open a mini list on the dashboard
  itself (name, department, times/status, search when long) with an
  optional View in Attendance button — no more redirect on click.
  Build id `2026-12-21-fix46` in both Batch 0 files.
- Fix #47 (public scan terminal + leave edit modal + HR shortcuts):
  The login screen no longer lists the roles/access (no clue who has
  full access). It has a big **Scan Terminal** button (plus a copyable
  direct `/#scan` link): guards open the terminal **without logging
  in**. The terminal is locked — no slot buttons, no logbook, no
  guard name/data — until a guard scans their own QR, which checks
  them in on duty and issues a terminal token bound to that duty
  session; employee scans and the logbook require that token (or a
  Superuser/Guard account), enforced server-side, so no guard on
  duty means no employee scan. Guard rescanning their QR re-unlocks
  a reopened terminal without a duplicate log; **End Duty** records
  the guard Time Out, locks the terminal, and returns the public
  terminal to login. Invalid-QR scans are rate-limited per IP.
  Superuser-opened terminal still needs the Superuser password to
  exit; Guard account log in still works but is optional. Settings
  → Leave: leave-type chips are labels only; **Edit Leave Type**
  (beside Add Leave Type / Record Leave) opens a modal to pick a
  type and rename / edit code / delete it. Dashboard has small HR
  shortcuts (role-aware): Record Leave + Leave Balances, Official
  DTR, Employees, Bulk Create QR, Attendance, Holidays &
  Suspensions, Accounts (Superuser); Admin gets Leave Balances
  (view), Official DTR, Employees, Attendance. Build id
  `2026-12-21-fix47` in both Batch 0 files.
- Fix #48 (QR log in + split login + full-width shortcuts): the
  employee QR card is also a log in credential for the account linked
  to that employee (`POST /api/auth/qr-login`, same QR hash check as
  the terminal, rate-limited, audited as `qr_login`). Superuser/Admin
  land on the Dashboard, BOT Secretary on Attendance, Guard on the
  Scan Terminal. A valid User QR is recognized with a clear
  no-dashboard-access message; invalid / revoked / unlinked /
  inactive QRs all get one generic failure message. Regenerating a
  QR invalidates the old card for attendance and log in — treat the
  QR card like a password (warning in the QR modal). The login screen
  is split into two options: **Username & Password** (bigger,
  primary) and **Log in with QR** (camera, USB scanner, or manual
  code); the guard Scan Terminal button stays below. Dashboard HR
  shortcuts now stretch across the whole width in equal shares and
  wrap on mobile. Build id `2026-12-21-fix48` in both Batch 0 files.

- Fix #49 (fix48 redo — changes not showing/working): login 401s no
  longer trigger session-expiry (a stale stored token was switching
  the QR panel back to password), index.html is served `no-cache`
  and CSS/JS URLs are versioned (`?v=2026-12-21-fix49`) so a cached
  old login screen cannot hide the split options, QR payload token
  check is case-insensitive (uppercase scan/type still logs in and
  scans), BarcodeDetector failure falls back to jsQR on login and
  terminal, HR shortcuts are a full-width auto-fit grid. Build id
  `2026-12-21-fix49` in both Batch 0 files.

- Fix #50 (Superuser permission system): Settings → Accounts has a
  **Roles & Access** checkbox form (grouped Dashboard, Employees,
  QR, Attendance, Generate DTR, Leave, Settings, Accounts, Activity
  Log, Scan Terminal). Admin / BOT Secretary / Guard / User defaults
  are exactly their previous access; Superuser is always full and
  locked. **+ Add Role** creates a custom role (name + checkboxes);
  custom roles can be edited/renamed, assigned in Create Account or
  an account's Role menu, previewed via Preview as, and deleted only
  when no account uses them (reassign first). Each non-Superuser
  account also has an **Access** form: use the role default, or set
  custom checkboxes for that account only (save/reset). Permissions
  are enforced server-side on the API and reflected in nav/buttons;
  saving a role/access logs affected accounts out so access refreshes
  on next log in. Existing accounts keep their access unchanged.
  Build id `2026-12-21-fix50` in both Batch 0 files.
