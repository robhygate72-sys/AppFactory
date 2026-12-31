// Tells the operator, by email and WhatsApp, when the server is nearly full, before new
// accounts and apps are turned away (see capacity in limits.js).
//
// Email goes to ALERT_EMAILS (empty: ADMIN_EMAILS) through the mailer. WhatsApp goes to
// the operator's own number through CallMeBot (CALLMEBOT_PHONE, CALLMEBOT_APIKEY), a free
// service for messaging yourself; only the server's numbers are sent to it.
import fs from 'node:fs/promises';
import path from 'node:path';

const AGAIN_MS = 3 * 24 * 3600 * 1000; // a reminder while nothing has changed

export function createAlerts({ cfg, limits, mailer, fetchImpl = fetch, log = console, now = () => Date.now() }) {
  const file = path.join(cfg.dataDir, 'alerts.json');
  const emails = () => (cfg.alertEmails.length ? cfg.alertEmails : cfg.adminEmails);
  const channels = () => ({
    email: mailer.enabled() && emails().length ? emails() : [],
    whatsapp: !!(cfg.callmebotPhone && cfg.callmebotApiKey),
  });
  let lowMemoryChecks = 0;
  let busy = false;

  const read = async () => {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return { level: 0, sentAt: 0 }; }
  };
  const write = async (state) => {
    await fs.mkdir(cfg.dataDir, { recursive: true });
    await fs.writeFile(file, JSON.stringify(state));
  };

  async function whatsapp(text) {
    const q = new URLSearchParams({ phone: cfg.callmebotPhone, text, apikey: cfg.callmebotApiKey });
    const res = await fetchImpl(`https://api.callmebot.com/whatsapp.php?${q}`, { signal: AbortSignal.timeout(30000) });
    const body = await res.text();
    if (!res.ok || /invalid|error|not activated/i.test(body)) throw new Error(`CallMeBot answered ${res.status}: ${body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)}`);
  }

  // Sends on every channel that is set up. { sent: [...], failed: [...] }
  async function send(subject, lines) {
    const c = channels();
    const out = { sent: [], failed: [] };
    const attempt = async (name, fn) => {
      try { await fn(); out.sent.push(name); } catch (e) {
        log.error?.(`[alerts] ${name}: ${e.message}`);
        out.failed.push(`${name}: ${e.message}`);
      }
    };
    for (const to of c.email) await attempt(`email to ${to}`, () => mailer.alert({ to, subject, lines }));
    if (c.whatsapp) await attempt('WhatsApp', () => whatsapp([subject, ...lines].join('\n')));
    return out;
  }

  // 0: room to spare. 1: nearly full. 2: full, so new accounts are being turned away.
  async function look() {
    const c = await limits.capacity();
    const percent = c.budgetMb ? Math.round((c.committedMb / c.budgetMb) * 100) : 100;
    lowMemoryChecks = c.host.availableMb < cfg.buildMinFreeMb ? lowMemoryChecks + 1 : 0;
    const why = [];
    const full = c.diskLow || c.committedMb + limits.ofPlan('trial').memoryMb > c.budgetMb;
    if (full || percent >= cfg.capacityAlertPercent) why.push(`Memory promised to apps: ${c.committedMb} of ${c.budgetMb} MB (${percent}%).`);
    if (c.diskLow || (c.host.diskFreeGb != null && c.host.diskFreeGb < cfg.diskMinFreeGb * 2)) why.push(`Disk free: ${c.host.diskFreeGb} GB.`);
    // Twice running, so that one build doesn't set it off.
    if (lowMemoryChecks >= 2) why.push(`Memory free right now: ${c.host.availableMb} MB.`);
    // Stays armed until clearly below the line, so hovering on it doesn't repeat.
    const clear = !why.length && percent < cfg.capacityAlertPercent - 5;
    return { level: full ? 2 : why.length ? 1 : 0, clear, why };
  }

  async function check() {
    if (busy) return null;
    busy = true;
    try {
      const { level, clear, why } = await look();
      const state = await read();
      if (!level) {
        if (clear && state.level) await write({ level: 0, sentAt: 0 });
        return null;
      }
      if (level <= state.level && now() - state.sentAt < AGAIN_MS) return null;
      const out = await send(level === 2 ? `${cfg.orgName} is full: new accounts are being turned away` : `${cfg.orgName} is nearly full`,
        [...why, `See ${cfg.publicUrl}/admin/limits`]);
      // Nothing got through: try again at the next check.
      if (out.sent.length) await write({ level, sentAt: now() });
      return out;
    } finally {
      busy = false;
    }
  }

  return {
    channels,
    check,
    test: () => send(`${cfg.orgName} test alert`, ['This is how you will hear that the server is nearly full.', `See ${cfg.publicUrl}/admin/limits`]),
  };
}
