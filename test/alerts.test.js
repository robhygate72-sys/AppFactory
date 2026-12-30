import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAlerts } from '../src/alerts.js';
import { loadConfig } from '../src/config.js';

test('warns once when nearly full and again when full, on both channels', async () => {
  const cfg = loadConfig({
    PUBLIC_URL: 'https://factory.example.com', SESSION_SECRET: 'a'.repeat(40), DATA_DIR: await fs.mkdtemp(path.join(os.tmpdir(), 'af-al-')),
    ADMIN_EMAILS: 'boss@example.com', CALLMEBOT_PHONE: '+44 1234 567890', CALLMEBOT_APIKEY: 'k1',
  });
  const c = { budgetMb: 1000, committedMb: 500, diskLow: false, host: { availableMb: 2000, diskFreeGb: 100 } };
  const mails = [];
  const whatsapps = [];
  let now = 1e12;
  let down = false;
  const alerts = createAlerts({
    cfg, now: () => now, log: {},
    limits: { capacity: async () => c, ofPlan: () => ({ memoryMb: 192 }) },
    mailer: { enabled: () => true, alert: async (m) => { if (down) throw new Error('down'); mails.push(m); } },
    fetchImpl: async (url) => { whatsapps.push(new URL(url)); return down ? { ok: true, text: async () => '<p>APIKey is invalid</p>' } : { ok: true, text: async () => 'Message queued.' }; },
  });

  await alerts.check();
  assert.equal(mails.length, 0);

  // Nothing gets through: tried again next time.
  c.committedMb = 800;
  down = true;
  assert.equal((await alerts.check()).failed.length, 2);
  down = false;
  await alerts.check();
  await alerts.check();
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'boss@example.com');
  assert.match(mails[0].subject, /nearly full/);
  assert.equal(whatsapps.at(-1).searchParams.get('phone'), '+441234567890');
  assert.match(whatsapps.at(-1).searchParams.get('text'), /800 of 1000 MB \(80%\)/);

  c.committedMb = 900;
  await alerts.check();
  assert.equal(mails.length, 2);
  assert.match(mails[1].subject, /is full/);
  now += 4 * 24 * 3600 * 1000;
  await alerts.check();
  assert.equal(mails.length, 3);

  // Hovering on the line doesn't repeat; clearly below it re-arms.
  c.committedMb = 780;
  await alerts.check();
  c.committedMb = 500;
  await alerts.check();
  c.committedMb = 800;
  await alerts.check();
  assert.equal(mails.length, 4);

  // Free memory has to be low twice running.
  c.committedMb = 100;
  await alerts.check();
  c.host.availableMb = 100;
  await alerts.check();
  assert.equal(mails.length, 4);
  await alerts.check();
  assert.equal(mails.length, 5);
});
