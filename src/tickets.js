// Requests from customers: help, bug reports, feature requests and enterprise enquiries.
// They come from the "Get help" button on every page, or from a customer's own AI through
// the connector (send_feedback). Admins handle them from their own AI through the
// connector (list_requests, get_request, reply_request, update_request); replies are
// emailed to the customer and shown under "Your requests".
//
// Kept in DATA_DIR/tickets.json.
import fs from 'node:fs/promises';
import path from 'node:path';

export const KINDS = {
  help: 'Get help',
  bug: 'Report a bug',
  feature: 'Request a feature',
  enterprise: 'Custom factory (Enterprise)',
};
export const STATUSES = ['open', 'answered', 'closed'];
const MAX_TEXT = 5000;
const EMAIL_RE = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,253}\.[a-z]{2,24}$/i;

export function createTickets({ cfg, log = console, now = () => Date.now() }) {
  const file = path.join(cfg.dataDir, 'tickets.json');
  let data = { seq: 0, tickets: [] };
  let saving = Promise.resolve();
  const ready = (async () => {
    try {
      const j = JSON.parse(await fs.readFile(file, 'utf8'));
      data = { seq: Number(j.seq) || 0, tickets: Array.isArray(j.tickets) ? j.tickets : [] };
    } catch (e) {
      if (e.code !== 'ENOENT') log.error?.(`[tickets] ${e.message}`);
    }
  })();
  function save() {
    saving = saving.then(async () => {
      await fs.mkdir(cfg.dataDir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(data, null, 2));
      await fs.rename(tmp, file);
    }).catch((e) => log.error?.(`[tickets] ${e.message}`));
    return saving;
  }
  const iso = () => new Date(now()).toISOString();
  const clean = (s, max = MAX_TEXT) => String(s ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
  const norm = (e) => String(e || '').trim().toLowerCase();
  const find = (id) => data.tickets.find((t) => t.id === String(id || '').trim().toUpperCase()) || null;

  // How many each email or address has sent lately, to keep the button from being abused.
  const recent = new Map();
  function tooMany(key, max, windowMs) {
    if (!key) return false;
    const list = (recent.get(key) || []).filter((t) => now() - t < windowMs);
    if (list.length >= max) { recent.set(key, list); return true; }
    list.push(now());
    recent.set(key, list);
    return false;
  }

  return {
    ready,
    KINDS,

    // Files a new request. Returns { ticket } or { error }.
    async add({ kind, email, name, app, text, page, source = 'website', plan = null, ip = '' }) {
      await ready;
      const k = Object.hasOwn(KINDS, kind) ? kind : 'help';
      const e = norm(email);
      const body = clean(text);
      if (!EMAIL_RE.test(e)) return { error: 'Enter your email address, so we can reply.' };
      if (body.length < 5) return { error: 'Tell us a little more: what happened, or what you need.' };
      if (tooMany(`ip:${ip}`, source === 'website' && !name ? 5 : 30, 3600000) || tooMany(`e:${e}`, 20, 86400000)) {
        return { error: 'You have sent a lot of requests in a short time. Please wait a while and try again.' };
      }
      data.seq += 1;
      const ticket = {
        id: `R-${String(data.seq).padStart(4, '0')}`,
        kind: k,
        status: 'open',
        email: e,
        name: clean(name, 120) || null,
        app: /^[a-z0-9-]{1,63}$/.test(String(app || '')) ? String(app) : null,
        plan,
        subject: body.split('\n')[0].slice(0, 90),
        page: clean(page, 300) || null,
        source,
        created: iso(),
        updated: iso(),
        messages: [{ from: 'customer', text: body, at: iso() }],
      };
      data.tickets.push(ticket);
      await save();
      log.info?.(`[tickets] ${ticket.id} (${k}) from ${e}`);
      return { ticket };
    },

    // The customer adds to their own request (it opens again if it was answered or closed).
    async addFromCustomer(id, email, text) {
      await ready;
      const t = find(id);
      const body = clean(text);
      if (!t || t.email !== norm(email)) return { error: 'That request was not found.' };
      if (body.length < 2) return { error: 'Write a message first.' };
      if (tooMany(`e:${t.email}`, 20, 86400000)) return { error: 'You have sent a lot of messages in a short time. Please wait a while.' };
      t.messages.push({ from: 'customer', text: body, at: iso() });
      t.status = 'open';
      t.updated = iso();
      await save();
      return { ticket: t };
    },

    // An admin's reply (sent to the customer) or an internal note (never sent).
    async reply(id, { text, by, close = false, note = false }) {
      await ready;
      const t = find(id);
      const body = clean(text);
      if (!t) return { error: `There is no request ${id}.` };
      if (!body) return { error: 'The reply is empty.' };
      t.messages.push({ from: note ? 'note' : 'admin', text: body, at: iso(), by: by || null });
      if (!note) t.status = close ? 'closed' : 'answered';
      t.updated = iso();
      await save();
      return { ticket: t };
    },

    async setStatus(id, status) {
      await ready;
      const t = find(id);
      if (!t) return { error: `There is no request ${id}.` };
      if (!STATUSES.includes(status)) return { error: `Status must be one of: ${STATUSES.join(', ')}.` };
      t.status = status;
      t.updated = iso();
      await save();
      return { ticket: t };
    },

    get: (id) => find(id),
    // Newest first. status "all" for every one.
    list({ status = 'open', kind = null, email = null, limit = 50 } = {}) {
      return data.tickets
        .filter((t) => (status === 'all' || t.status === status) && (!kind || t.kind === kind) && (!email || t.email === norm(email)))
        .sort((a, b) => b.updated.localeCompare(a.updated))
        .slice(0, Math.max(1, Math.min(200, limit)));
    },
    counts() {
      const out = { open: 0, answered: 0, closed: 0 };
      for (const t of data.tickets) out[t.status] = (out[t.status] || 0) + 1;
      return out;
    },
  };
}
