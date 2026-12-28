'use strict';
// ============================================================
// SMC DTR System — backend assembler ONLY.
// All routes live in the batch files; edit the batch that owns
// the feature, not this file:
//   Batch 0  batch-0-core.js                core/auth/shared
//   Batch 1  batch-1-dashboard-employees.js dashboard/employees/QR
//   Batch 2  batch-2-attendance-dtr.js      attendance/DTR/CSV
//   Batch 3  batch-3-settings-terminal.js   settings/scan terminal
// Shared Batch 0 modules: db.js, compute.js, time.js.
// ============================================================
const express = require('express');
const path = require('path');
const { initDb } = require('./db');
const { router: batch0, err } = require('./batch-0-core');
const batch1 = require('./batch-1-dashboard-employees');
const batch2 = require('./batch-2-attendance-dtr');
const batch3 = require('./batch-3-settings-terminal');

const app = express();
app.disable('x-powered-by');
// Behind Render's proxy req.ip must be the real client for the login
// rate limit; only trust X-Forwarded-For there, never on a LAN install
// where a client could spoof it to dodge the limit.
if (process.env.RENDER) app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
  });
  next();
});
app.use(express.json({ limit: '4mb' }));
// Static caching (fix #40): HTML/JS/CSS revalidate every load (ETag 304s
// keep it cheap and updates never go stale — no more hard-refresh need
// for code), while the logo and vendored jsQR cache for a day.
app.use(express.static(path.join(__dirname, '..', 'public'), {
  setHeaders(res, filePath) {
    if (/logo\.png$/.test(filePath) || filePath.includes(`${path.sep}vendor${path.sep}`)) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else {
      res.setHeader('Cache-Control', 'no-cache');
    }
  },
}));

app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
app.use(batch0);
app.use(batch1);
app.use(batch2);
app.use(batch3);

app.all('/api/*', (req, res) => err(res, 404, 'Not found.'));
app.get('*', (req, res) => {
  // fix49: index must never be heuristically cached — a stale index
  // hid new login options while fresh JS loaded underneath it.
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});
// JSON errors only (malformed body etc.) — never Express HTML/stack.
// eslint-disable-next-line no-unused-vars
app.use((e, req, res, next) => {
  if (e && e.type === 'entity.parse.failed') return err(res, 400, 'Invalid request body.');
  if (e && e.type === 'entity.too.large') return err(res, 413, 'Request too large.');
  console.error(e);
  return err(res, 500, 'Server error. Please try again.');
});

async function start(port) {
  await initDb();
  return app.listen(port, () => console.log(`SMC DTR System running at http://localhost:${port}`));
}

module.exports = { app, start };
