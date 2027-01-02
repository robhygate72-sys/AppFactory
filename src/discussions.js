// Messages between the people who work on an app: its owner, its editors and admins.
// One board per app; a message can also belong to a waiting change (its branch), which
// makes that change's comment thread. Turning a change down puts the reason here too, so
// the person who made it sees why.
//
// Kept in DATA_DIR/discussions/<app>.json and read from disk each time, so the old and
// new App Factory never work from different copies during a deploy.
import fs from 'node:fs/promises';
import path from 'node:path';

export const MAX_MESSAGE = 2000;
const KEEP = 500; // newest messages kept for each app
const PER_HOUR = 60; // messages one person can send an hour
const DAY = 24 * 3600 * 1000;
const CLOSES = new Set(['published', 'rejected']);

const norm = (e) => String(e || '').trim().toLowerCase();
const clean = (s) => String(s ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();

// The comments on the change now waiting on a branch. A person's branch is used again
// after each change, so this starts after the last time it was published or turned down.
export function openThread(messages, branch) {
  const all = messages.filter((m) => m.branch === branch);
  return all.slice(all.findLastIndex((m) => CLOSES.has(m.event)) + 1);
}

export function createDiscussions({ cfg, now = () => Date.now() }) {
  const dir = path.join(cfg.dataDir, 'discussions');
  const fileOf = (slug) => {
    if (!/^[a-z0-9-]{1,63}$/.test(String(slug))) throw new Error('Not an app name.');
    return path.join(dir, `${slug}.json`);
  };
  let queue = Promise.resolve();
  const inTurn = (fn) => {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  };

  async function load(slug) {
    try {
      const d = JSON.parse(await fs.readFile(fileOf(slug), 'utf8'));
      return { seq: d.seq || 0, messages: d.messages || [], people: d.people || {} };
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      return { seq: 0, messages: [], people: {} };
    }
  }
  const change = (slug, fn) => inTurn(async () => {
    const d = await load(slug);
    const out = await fn(d);
    await fs.mkdir(dir, { recursive: true });
    const tmp = `${fileOf(slug)}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(d));
    await fs.rename(tmp, fileOf(slug));
    return out;
  });
  function push(d, m) {
    d.seq += 1;
    const msg = { id: d.seq, at: new Date(now()).toISOString(), ...m };
    d.messages = [...d.messages, msg].slice(-KEEP);
    return msg;
  }

  const recent = new Map(); // email -> times of their last messages
  const unreadOf = (d, email) => d.messages.filter((m) => m.id > (d.people[norm(email)]?.seen || 0) && m.by !== norm(email) && (!m.event || m.event === 'rejected')).length;

  return {
    // Someone writes a message. Returns { message } or { error }.
    async post(app, user, { text, branch = null, via = null }) {
      const body = clean(text);
      if (!body) return { error: 'Write a message first.' };
      if (body.length > MAX_MESSAGE) return { error: `That message is too long: keep it under ${MAX_MESSAGE.toLocaleString('en-GB')} characters.` };
      const by = norm(user.email);
      const times = (recent.get(by) || []).filter((t) => now() - t < 3600000);
      if (times.length >= PER_HOUR) return { error: 'You have sent a lot of messages in the last hour. Please wait a while.' };
      recent.set(by, [...times, now()]);
      const message = await change(app.slug, (d) => push(d, { by, name: user.name || by, via, branch, text: body }));
      return { message };
    },

    async rejected(app, user, branch, reason) {
      return change(app.slug, (d) => push(d, { by: norm(user.email), name: user.name || user.email, branch, event: 'rejected', text: clean(reason).slice(0, MAX_MESSAGE) }));
    },

    // One change was merged into another: remembered, so that publishing closes both threads.
    async combined(app, user, branch, into) {
      await change(app.slug, (d) => push(d, { by: norm(user.email), name: user.name || user.email, branch, event: 'combined', into, text: '' }));
    },

    // A change went live: its comments, and those of changes merged into it, are finished.
    async published(app, user, branch) {
      const before = (await load(app.slug)).messages;
      const done = new Set([branch]);
      for (const b of done) { // grows as it goes: a change merged into a merged change counts
        for (const o of new Set(before.map((m) => m.branch).filter(Boolean))) {
          if (openThread(before, o).findLast((m) => m.event === 'combined')?.into === b) done.add(o);
        }
      }
      const close = [...done].filter((b) => openThread(before, b).length);
      if (!close.length) return;
      await change(app.slug, (d) => { for (const b of close) push(d, { by: norm(user.email), name: user.name || user.email, branch: b, event: 'published', text: '' }); });
    },

    // What someone reads. Reading the whole board marks it as read for them.
    async read(app, email, { branch = null, mark = false } = {}) {
      const d = await load(app.slug);
      const unread = unreadOf(d, email);
      if (mark && !branch && d.seq && (d.people[norm(email)]?.seen || 0) < d.seq) {
        await change(app.slug, (x) => { x.people[norm(email)] = { ...x.people[norm(email)], seen: d.seq }; });
      }
      return { unread, messages: branch ? d.messages.filter((m) => m.branch === branch) : d.messages };
    },

    async thread(app, branch) {
      return openThread((await load(app.slug)).messages, branch);
    },

    // Counts for the app's card: { total, unread, on(branch) }.
    async counts(app, email) {
      const d = await load(app.slug);
      return { total: d.messages.length, unread: unreadOf(d, email), on: (branch) => openThread(d.messages, branch).filter((m) => !m.event).length };
    },

    // Who of these people to email about a new message: not its writer, and not someone
    // already emailed since they last looked (at most one a day until they do).
    async toEmail(app, message, emails) {
      return change(app.slug, (d) => [...new Set(emails.map(norm))].filter((e) => {
        if (!e || e === message.by) return false;
        const p = d.people[e] || {};
        if ((p.emailed || 0) > (p.seen || 0) && now() - (p.emailedAt || 0) < DAY) return false;
        d.people[e] = { ...p, emailed: message.id, emailedAt: now() };
        return true;
      }));
    },

    // The app is gone: so are its messages, so a later app of the same name starts empty.
    remove: (slug) => inTurn(() => fs.rm(fileOf(slug), { force: true })),
  };
}
