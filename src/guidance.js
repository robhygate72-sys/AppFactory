import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';

// Guidance an admin gives every AI that builds apps here. Two kinds:
//
// - Guardrails: .md files the admin writes or uploads. They are rules. An AI working
//   through the connector must read them before it can save code, and every new app
//   gets them as GUARDRAILS.md.
// - Templates: git repos the admin adds (for example eWATER's own templates repo).
//   App Factory keeps a copy of each and lets AIs list and read the files, as patterns
//   and examples to follow.
//
// Everything lives under DATA_DIR/guidance. A template repo's access token is stored
// there too (the folder and file are readable only by App Factory); it is never shown
// again in the admin pages and never given to an AI.

export const MAX_GUARDRAILS = 30;
export const MAX_GUARDRAIL_BYTES = 100 * 1024;
export const MAX_SOURCES = 10;
const MAX_REPO_BYTES = 50 * 1024 * 1024;
const MAX_LISTED_FILES = 3000;
export const MAX_TEMPLATE_READ = 256 * 1024;
const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', '__pycache__']);

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

// "Data rules.md" -> "data-rules.md". Returns null when nothing usable is left.
export function guardrailName(input) {
  const base = String(input || '').trim().toLowerCase().replace(/\.md$/, '').replace(/[\s_.]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  return base ? `${base}.md` : null;
}

// Takes a clone address as people paste it, including the "git clone https://user:token@host/x.git"
// form, and separates the address from any login inside it.
export function parseCloneUrl(input) {
  const raw = String(input || '').trim().replace(/^git\s+clone\s+/i, '').trim();
  let u;
  try {
    u = new URL(raw);
  } catch {
    return { error: 'That isn\'t a web address. It should look like https://example.org/group/templates.git' };
  }
  if (u.protocol !== 'https:') return { error: 'The address must start with https://' };
  const username = decodeURIComponent(u.username || '');
  const token = decodeURIComponent(u.password || '');
  u.username = '';
  u.password = '';
  u.hash = '';
  u.search = '';
  return { url: u.toString(), username, token };
}

// The real clone: git over https, the login sent as a header from the environment so it
// never appears in a command line or in git's own messages.
export async function gitClone({ url, username, token, dir, timeoutMs = 90000 }) {
  const env = { PATH: process.env.PATH, HOME: dir, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' };
  if (token) {
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'http.extraHeader';
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${Buffer.from(`${username || 'git'}:${token}`).toString('base64')}`;
  }
  const args = ['-c', 'protocol.file.allow=never', '-c', 'core.symlinks=false', 'clone', '--quiet', '--depth', '1', '--single-branch', '--no-tags', '--no-recurse-submodules', url, dir];
  await new Promise((resolve, reject) => {
    execFile('git', args, { env, timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, _out, stderr) => {
      if (!err) return resolve();
      if (err.code === 'ENOENT') return reject(new Error('git isn\'t installed in App Factory\'s container.'));
      if (err.killed) return reject(new Error('The repo took too long to answer.'));
      reject(new Error(String(stderr || err.message).trim().split('\n').slice(-2).join(' ')));
    });
  });
}

export function createGuidance({ cfg, dataDir = cfg.dataDir, clone = gitClone, log = console, now = () => Date.now() }) {
  const root = path.join(dataDir, 'guidance');
  const railsDir = path.join(root, 'guardrails');
  const reposDir = path.join(root, 'templates');
  const sourcesFile = path.join(root, 'sources.json');
  let sources = null;
  const syncing = new Set();

  async function loadSources() {
    if (sources) return sources;
    try {
      sources = JSON.parse(await fs.readFile(sourcesFile, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      sources = {};
    }
    return sources;
  }
  async function saveSources() {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const tmp = `${sourcesFile}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(sources, null, 2), { mode: 0o600 });
    await fs.rename(tmp, sourcesFile);
  }
  // What the pages and the AI may see of a source: everything but its token.
  const publicSource = (s) => ({ id: s.id, name: s.name, url: s.url, username: s.username || '', hasToken: !!s.token, addedBy: s.addedBy, addedAt: s.addedAt, syncedAt: s.syncedAt || null, error: s.error || null, files: s.files ?? null, syncing: syncing.has(s.id) });

  // ---- guardrails ----
  async function listGuardrails() {
    let names = [];
    try {
      names = (await fs.readdir(railsDir)).filter((n) => /^[a-z0-9-]{1,60}\.md$/.test(n)).sort();
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    const out = [];
    for (const name of names) {
      const text = await fs.readFile(path.join(railsDir, name), 'utf8');
      const st = await fs.stat(path.join(railsDir, name));
      const title = (text.match(/^#\s+(.+)$/m)?.[1] || name.replace(/\.md$/, '').replace(/-/g, ' ')).trim().slice(0, 100);
      out.push({ name, title, size: Buffer.byteLength(text), updatedAt: st.mtime.toISOString(), version: sha(text) });
    }
    return out;
  }
  async function readGuardrail(name) {
    if (!/^[a-z0-9-]{1,60}\.md$/.test(String(name))) return null;
    try {
      const text = await fs.readFile(path.join(railsDir, name), 'utf8');
      return { name, text, version: sha(text) };
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  }
  async function saveGuardrail(rawName, text) {
    const name = guardrailName(rawName);
    if (!name) return { error: 'Give the guardrail a name, using letters and numbers.' };
    const body = String(text ?? '').replace(/\r\n/g, '\n');
    if (!body.trim()) return { error: 'The guardrail is empty.' };
    if (Buffer.byteLength(body) > MAX_GUARDRAIL_BYTES) return { error: `A guardrail can be up to ${MAX_GUARDRAIL_BYTES / 1024} KB.` };
    if (body.includes('\0')) return { error: 'A guardrail is a text (.md) file.' };
    const have = await listGuardrails();
    if (!have.some((g) => g.name === name) && have.length >= MAX_GUARDRAILS) return { error: `There are already ${MAX_GUARDRAILS} guardrails. Remove one first.` };
    await fs.mkdir(railsDir, { recursive: true, mode: 0o700 });
    const tmp = path.join(railsDir, `.${name}.${process.pid}.tmp`);
    await fs.writeFile(tmp, body.endsWith('\n') ? body : `${body}\n`);
    await fs.rename(tmp, path.join(railsDir, name));
    return { name };
  }
  async function removeGuardrail(name) {
    if (!/^[a-z0-9-]{1,60}\.md$/.test(String(name))) return;
    await fs.rm(path.join(railsDir, name), { force: true });
  }
  // All guardrails as one document, for a new app's GUARDRAILS.md. Empty string if none.
  async function combined() {
    const list = await listGuardrails();
    if (!list.length) return '';
    const parts = ['# Guardrails', '', `These are ${cfg.orgName || 'eWATER'}'s rules for every App Factory app. They come from App Factory (${cfg.publicUrl}), where an admin keeps them up to date; this copy was made when the app was created. Follow them in every change.`, ''];
    for (const g of list) {
      const { text } = await readGuardrail(g.name);
      parts.push('---', '', `<!-- ${g.name} -->`, '', text.trim(), '');
    }
    return `${parts.join('\n')}\n`;
  }

  // ---- template repos ----
  async function walk(dir, base = '') {
    const out = [];
    let bytes = 0;
    const entries = await fs.readdir(path.join(dir, base), { withFileTypes: true });
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = base ? `${base}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue; // never follow a link out of the copy
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        const sub = await walk(dir, rel);
        out.push(...sub.files);
        bytes += sub.bytes;
      } else if (e.isFile()) {
        const st = await fs.stat(path.join(dir, rel));
        bytes += st.size;
        out.push({ path: rel, size: st.size });
      }
    }
    return { files: out, bytes };
  }

  async function sync(id) {
    const all = await loadSources();
    const s = all[id];
    if (!s) return { error: 'That template repo isn\'t in the list.' };
    if (syncing.has(id)) return { error: 'It is already being fetched.' };
    syncing.add(id);
    const tmp = path.join(reposDir, `.${id}.${process.pid}.tmp`);
    const scrub = (m) => (s.token ? String(m).split(s.token).join('***') : String(m));
    try {
      await fs.mkdir(reposDir, { recursive: true, mode: 0o700 });
      await fs.rm(tmp, { recursive: true, force: true });
      await clone({ url: s.url, username: s.username, token: s.token, dir: tmp });
      await fs.rm(path.join(tmp, '.git'), { recursive: true, force: true });
      const { files, bytes } = await walk(tmp);
      if (bytes > MAX_REPO_BYTES) throw new Error(`The repo is ${Math.round(bytes / 1024 / 1024)} MB; the limit is ${MAX_REPO_BYTES / 1024 / 1024} MB.`);
      const final = path.join(reposDir, id);
      await fs.rm(final, { recursive: true, force: true });
      await fs.rename(tmp, final);
      Object.assign(s, { syncedAt: new Date(now()).toISOString(), error: null, files: files.length });
    } catch (e) {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
      s.error = scrub(e.message).slice(0, 300);
      log.error?.(`[guidance] ${s.name}: ${s.error}`);
    } finally {
      syncing.delete(id);
    }
    await saveSources();
    return s.error ? { error: s.error } : { files: s.files };
  }

  async function addSource({ name, url, username, token }, by) {
    const all = await loadSources();
    if (Object.keys(all).length >= MAX_SOURCES) return { error: `There are already ${MAX_SOURCES} template repos. Remove one first.` };
    const parsed = parseCloneUrl(url);
    if (parsed.error) return { error: parsed.error };
    const label = String(name || '').trim().replace(/[^\x20-\x7e]/g, '').slice(0, 60) || new URL(parsed.url).pathname.replace(/^\/|\.git$/g, '');
    const id = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'templates';
    if (all[id]) return { error: `There is already a template repo called ${label}.` };
    all[id] = {
      id, name: label, url: parsed.url,
      username: String(username || '').trim() || parsed.username,
      token: String(token || '').trim() || parsed.token,
      addedBy: by, addedAt: new Date(now()).toISOString(),
    };
    await saveSources();
    return { id, ...(await sync(id)) };
  }
  async function removeSource(id) {
    const all = await loadSources();
    if (!all[id]) return;
    delete all[id];
    await saveSources();
    await fs.rm(path.join(reposDir, id), { recursive: true, force: true });
  }
  async function listSources() {
    return Object.values(await loadSources()).map(publicSource).sort((a, b) => a.name.localeCompare(b.name));
  }
  async function listFiles(id) {
    const all = await loadSources();
    if (!Object.hasOwn(all, id)) return null;
    try {
      const { files } = await walk(path.join(reposDir, id));
      return { files: files.slice(0, MAX_LISTED_FILES), more: files.length > MAX_LISTED_FILES };
    } catch (e) {
      if (e.code === 'ENOENT') return { files: [], more: false };
      throw e;
    }
  }
  // One file from a template repo's copy. The path must stay inside the copy.
  async function readTemplateFile(id, rel) {
    const all = await loadSources();
    if (!Object.hasOwn(all, id)) return null;
    const parts = String(rel || '').split('/');
    if (!rel || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0') || parts.some((x) => x === '' || x === '.' || x === '..' || x === '.git')) return null;
    const base = path.join(reposDir, id);
    const full = path.join(base, ...parts);
    try {
      const real = await fs.realpath(full);
      if (real !== path.join(await fs.realpath(base), ...parts)) return null; // a link somewhere in the path
      const st = await fs.stat(real);
      if (!st.isFile()) return null;
      if (st.size > MAX_TEMPLATE_READ) return { tooBig: st.size };
      return { bytes: await fs.readFile(real) };
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
      throw e;
    }
  }
  async function syncAll() {
    for (const s of Object.values(await loadSources())) await sync(s.id);
  }

  return { listGuardrails, readGuardrail, saveGuardrail, removeGuardrail, combined, listSources, addSource, removeSource, sync, syncAll, listFiles, readTemplateFile };
}
