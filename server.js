'use strict';
const path = require('path');
try { process.loadEnvFile(path.join(__dirname, '.env')); }
catch (e) { /* no .env file — use environment variables as-is */ }
// Fix #40: never fail open in production — a missing DATABASE_URL would
// silently use the in-memory demo DB (data lost, first visitor claims
// Superuser) and a missing JWT_SECRET resets sessions/QR viewing.
if (process.env.NODE_ENV === 'production') {
  const missing = ['DATABASE_URL', 'JWT_SECRET'].filter(k => !process.env[k]);
  if (missing.length) {
    console.error(`Refusing to start in production: ${missing.join(' and ')} not set.`);
    process.exit(1);
  }
}
const { start } = require('./src/app');
const port = process.env.PORT || 3000;
start(port).catch(e => { console.error('Failed to start:', e); process.exit(1); });
