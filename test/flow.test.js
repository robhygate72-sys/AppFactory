// End-to-end test: fake Google, GitHub and Coolify servers, real App Factory.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/server.js';
import { toSlug } from '../src/provision.js';

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)));
const body = async (req) => { let s = ''; for await (const c of req) s += c; return s ? JSON.parse(s) : null; };

let servers = [];
let factoryUrl, cfg, dataDir, traefikDir;
const templateClones = [];
const runningApps = new Map();
const fqdns = new Map(); // Coolify public addresses per app (should always be empty)
const orgState = { members: new Map(), forbidden: false, base: 'read' };
const calls = { github: [], coolify: [] };
const repos = new Map([['robhygate72-sys/ewater-app-template', { is_template: true, description: 'template' }]]);
let nextIdToken = null;
let failCoolifyCreate = false;
let refuseRepoDelete = false;
// Tiny git model for the fake GitHub: each branch is its list of commits (oldest first).
const git = new Map(); // repo -> Map(branch -> [sha])
const commitHist = new Map(); // sha -> [sha] (its history)
let shaN = 0;
const newSha = (prefix = 'sha') => `${prefix}${String(++shaN).padStart(4, '0')}`;
const repoGit = (repo) => { if (!git.has(repo)) { const c = newSha(); commitHist.set(c, [c]); git.set(repo, new Map([['main', [c]]])); } return git.get(repo); };
const histOf = (repo, ref) => repoGit(repo).get(ref) || commitHist.get(ref) || null;
function push(repo, branch, prefix = 'sha') {
  const b = repoGit(repo);
  const c = newSha(prefix);
  const h = [...(b.get(branch) || b.get('main')), c];
  commitHist.set(c, h);
  b.set(branch, h);
  return c;
}
// Files for the connector tests: every repo starts with the starter files.
const STARTER = { 'APP.md': Buffer.from('# App\nRead me first.\n'), 'src/server.js': Buffer.from('console.log("hi")\n'), 'Dockerfile': Buffer.from('FROM node:22\n') };
const blobs = new Map(); const trees = new Map(); const snapshots = new Map(); const commitInfo = new Map();
const filesAt = (repo, ref) => snapshots.get((repoGit(repo).get(ref) || [ref]).at(-1)) || STARTER;
const { createHash: hashOf } = await import('node:crypto');
const blobSha = (buf) => { const sha = 'b' + hashOf('sha1').update(buf).digest('hex').slice(0, 12); blobs.set(sha, buf); return sha; };
// What changed between two sets of files, in the shape GitHub's compare gives.
const fileDiff = (from, to) => [
  ...Object.keys(to).filter((p) => !from[p] || !from[p].equals(to[p])).map((p) => ({ filename: p, status: from[p] ? 'modified' : 'added', sha: blobSha(to[p]), additions: 1, deletions: from[p] ? 1 : 0, patch: `@@\n${from[p] ? `-${from[p].toString().trim()}\n` : ''}+${to[p].toString().trim()}` })),
  ...Object.keys(from).filter((p) => !to[p]).map((p) => ({ filename: p, status: 'removed', sha: 'gone', additions: 0, deletions: 1 })),
];
const pinned = new Map(); // coolify app uuid -> pinned commit
const autoDeploy = new Map();
// Fake Coolify builds: each app has a list of deployments, newest first.
const deployments = new Map();
let buildPlan = ['finished']; // statuses the next build reports on successive polls
// App Factory's own application in Coolify, and its builds (newest first), for get_factory_status.
let factorySelf = null;
let factorySelfBuilds = [];
const appEnvs = new Map(); // coolify app uuid -> { KEY: value }
// A stand-in for the Postgres server: remembers logins and databases, records every statement.
const fakePg = { roles: new Set(), dbs: new Set(), sql: [], down: false };
const fakePgConnect = async (url) => {
  if (fakePg.down) throw new Error('connect ECONNREFUSED');
  assert.equal(url, 'postgres://postgres:adminpw@db-server:5432/postgres');
  return {
    async query(text, params = []) {
      fakePg.sql.push(text);
      let m;
      if (text.includes('FROM pg_roles')) return { rowCount: fakePg.roles.has(params[0]) ? 1 : 0, rows: [] };
      if (text.includes('FROM pg_database WHERE datname = $1')) return { rowCount: fakePg.dbs.has(params[0]) ? 1 : 0, rows: [] };
      if ((m = text.match(/^CREATE ROLE "([^"]+)"/))) fakePg.roles.add(m[1]);
      if ((m = text.match(/^CREATE DATABASE "([^"]+)"/))) fakePg.dbs.add(m[1]);
      if (text.includes('pg_database_size')) return { rows: [...fakePg.dbs].sort().map((name) => ({ name, bytes: '7654321' })) };
      return { rowCount: 0, rows: [] };
    },
    async end() {},
  };
};
const openAnswers = new Map(); // open path -> status the app gives a caller with no credentials (default 401)
const healthy = new Map(); // app url -> number of failed health checks before it answers 200
const addDeployment = (appUuid) => {
  const d = { deployment_uuid: `dep-${appUuid}-${(deployments.get(appUuid) || []).length + 1}`, created_at: new Date().toISOString(), plan: [...buildPlan] };
  deployments.set(appUuid, [d, ...(deployments.get(appUuid) || [])]);
  return d;
};
let keys;

before(async () => {
  keys = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };

  const google = http.createServer(async (req, res) => {
    if (req.url.startsWith('/jwks')) return res.end(JSON.stringify({ keys: [jwk] }));
    if (req.url.startsWith('/token')) { await body(req).catch(() => {}); return res.end(JSON.stringify({ id_token: nextIdToken })); }
    res.writeHead(404).end();
  });

  const github = http.createServer(async (req, res) => {
    const b = req.method === 'GET' ? null : await body(req);
    calls.github.push({ method: req.method, url: req.url, body: b });
    const json = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    let m;
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/generate$/))) {
      repos.set(`${b.owner}/${b.name}`, { description: b.description, is_template: false });
      return json(201, { full_name: `${b.owner}/${b.name}` });
    }
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)$/)) && req.method === 'DELETE') {
      if (refuseRepoDelete) return json(403, { message: 'Must have admin rights to Repository.' });
      return repos.delete(`${m[1]}/${m[2]}`) ? (res.writeHead(204), res.end()) : json(404, { message: 'Not Found' });
    }
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/branches\?/))) return json(200, [...repoGit(m[2])].map(([name, h]) => ({ name, commit: { sha: h.at(-1) } })));
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/branches\/(.+)$/))) {
      const h = repoGit(m[2]).get(decodeURIComponent(m[3]));
      return h ? json(200, { name: m[3], commit: { sha: h.at(-1) } }) : json(404, { message: 'Branch not found' });
    }
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/refs$/)) && req.method === 'POST') {
      const name = b.ref.replace('refs/heads/', '');
      if (repoGit(m[2]).has(name)) return json(422, { message: 'Reference already exists' });
      repoGit(m[2]).set(name, commitHist.get(b.sha));
      return json(201, {});
    }
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/refs\/heads\/(.+)$/)) && req.method === 'DELETE') { repoGit(m[2]).delete(m[3]); return (res.writeHead(204), res.end()); }
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/refs\/heads\/(.+)$/)) && req.method === 'PATCH') {
      if (b.force === false && !commitHist.get(b.sha).slice(0, -1).includes(repoGit(m[2]).get(m[3])?.at(-1))) return json(422, { message: 'Update is not a fast forward' });
      repoGit(m[2]).set(m[3], commitHist.get(b.sha));
      return json(200, {});
    }
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/compare\/([^.]+)\.\.\.(.+)$/))) {
      const base = histOf(m[2], m[3]); const head = histOf(m[2], decodeURIComponent(m[4]));
      const ahead = head.filter((x) => !base.includes(x)); const behind = base.filter((x) => !head.includes(x));
      const common = [...head].reverse().find((x) => base.includes(x));
      // Files that differ between the point both sides share and the head (when the commits carry files).
      const changed = fileDiff(snapshots.get(common) || STARTER, snapshots.get(head.at(-1)) || STARTER);
      const files = changed.length ? changed : ahead.map((x) => ({ filename: x }));
      return json(200, { ahead_by: ahead.length, behind_by: behind.length, merge_base_commit: { sha: common }, html_url: `https://github.com/compare/${m[3]}...${m[4]}`, files, commits: ahead.map((x) => ({ sha: x, commit: { message: commitInfo.get(x)?.message.split('\n')[0] || `change ${x}`, author: { name: commitInfo.get(x)?.author?.name || 'someone' } } })) });
    }
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/merges$/))) {
      const base = repoGit(m[2]).get(b.base); const head = histOf(m[2], b.head);
      const extra = head.filter((x) => !base.includes(x));
      if (!extra.length) return (res.writeHead(204), res.end());
      // Like git: refuse when both sides changed the same file in different ways.
      const common = [...head].reverse().find((x) => base.includes(x));
      const at = (sha) => snapshots.get(sha) || STARTER;
      const theirs = fileDiff(at(common), at(head.at(-1))); const mine = new Map(fileDiff(at(common), at(base.at(-1))).map((f) => [f.filename, f]));
      if (theirs.some((f) => mine.has(f.filename) && mine.get(f.filename).sha !== f.sha)) return json(409, { message: 'Merge conflict' });
      const snap = { ...at(base.at(-1)) };
      for (const f of theirs) { if (f.status === 'removed') delete snap[f.filename]; else snap[f.filename] = at(head.at(-1))[f.filename]; }
      const c = newSha('merge'); const h = [...base, ...extra, c];
      commitHist.set(c, h); repoGit(m[2]).set(b.base, h); snapshots.set(c, snap); commitInfo.set(c, { message: b.commit_message || 'merge' });
      return json(201, { sha: c });
    }
    // Files, for the connector: a tiny model of blobs, trees and commits.
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/trees\/([^?]+)\?recursive=1$/))) {
      const files = filesAt(m[2], decodeURIComponent(m[3]));
      return json(200, { tree: [{ path: 'src', type: 'tree' }, ...Object.entries(files).map(([path, buf]) => ({ path, type: 'blob', size: buf.length, sha: blobSha(buf) }))], truncated: false });
    }
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/contents\/([^?]+)\?ref=(.+)$/)) && req.method === 'GET') {
      const buf = filesAt(m[2], decodeURIComponent(m[4]))[decodeURIComponent(m[3])];
      return buf ? json(200, { type: 'file', encoding: 'base64', content: buf.toString('base64'), size: buf.length, sha: blobSha(buf) }) : json(404, { message: 'Not Found' });
    }
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/ref\/heads\/(.+)$/))) {
      const h = repoGit(m[2]).get(decodeURIComponent(m[3]));
      return h ? json(200, { object: { sha: h.at(-1) } }) : json(404, { message: 'Not Found' });
    }
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/commits\/(.+)$/))) return json(200, { tree: { sha: `tree:${m[3]}` } });
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/blobs$/))) return json(201, { sha: blobSha(Buffer.from(b.content, 'base64')) });
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/trees$/))) {
      const base = { ...(snapshots.get(b.base_tree.replace('tree:', '')) || STARTER) };
      const next = { ...base };
      for (const e of b.tree) {
        if (e.sha === null) { if (!(e.path in next)) return json(422, { message: 'path does not exist' }); delete next[e.path]; } else next[e.path] = blobs.get(e.sha);
      }
      const same = Object.keys(next).length === Object.keys(base).length && Object.entries(next).every(([k, v]) => base[k]?.equals(v));
      if (same) return json(201, { sha: b.base_tree });
      const sha = newSha('tree'); trees.set(sha, next);
      return json(201, { sha });
    }
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/commits$/))) {
      const c = newSha('conn'); const h0 = commitHist.get(b.parents[0]); commitHist.set(c, [...h0, ...(b.parents[1] ? commitHist.get(b.parents[1]).filter((x) => !h0.includes(x)) : []), c]); snapshots.set(c, trees.get(b.tree) || snapshots.get(b.tree.replace('tree:', '')) || STARTER); commitInfo.set(c, b);
      return json(201, { sha: c });
    }
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/))) return req.method === 'GET' ? json(404, { message: 'Not Found' }) : json(201, {});
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/collaborators\/(.+)$/))) return req.method === 'DELETE' ? (res.writeHead(204), res.end()) : json(201, {});
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/invitations(\?.*)?$/))) return json(200, [{ id: 77, invitee: { login: 'bob-gh' } }]);
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)\/invitations\/(\d+)$/))) return (res.writeHead(204), res.end());
    if ((m = req.url.match(/^\/repos\/([^/]+)\/([^/]+)$/))) {
      const r = repos.get(`${m[1]}/${m[2]}`);
      return r ? json(200, r) : json(404, { message: 'Not Found' });
    }
    // Organisation membership: GET says who is in, PUT invites.
    if ((m = req.url.match(/^\/orgs\/([^/]+)\/memberships\/(.+)$/))) {
      if (orgState.forbidden) return json(403, { message: 'Resource not accessible by personal access token' });
      const who = decodeURIComponent(m[2]).toLowerCase();
      if (req.method === 'PUT') { if (!orgState.members.has(who)) orgState.members.set(who, { state: 'pending', role: b.role }); else orgState.members.get(who).role = b.role; }
      const have = orgState.members.get(who);
      return have ? json(200, have) : json(404, { message: 'Not Found' });
    }
    if ((m = req.url.match(/^\/orgs\/([^/?]+)$/))) return json(200, { login: m[1], default_repository_permission: orgState.base });
    if ((m = req.url.match(/^\/users\/(.+)$/))) return m[1] === 'nobody-here' ? json(404, { message: 'Not Found' }) : json(200, { login: m[1] });
    // GitHub sign-in ("Connect GitHub"): the code is the login of whoever signed in.
    if (req.url === '/login/oauth/access_token') return b?.client_secret === 'gh-secret' ? json(200, { access_token: `tok-${b.code}` }) : json(200, { error: 'bad_verification_code' });
    if (req.url === '/user') {
      const tok = String(req.headers.authorization || '').replace('Bearer ', '');
      if (tok.startsWith('tok-')) { const login = tok.slice(4); return json(200, { login, id: [...login].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) }); }
      return json(200, { login: 'robhygate72-sys', id: 1 });
    }
    json(404, { message: 'unhandled ' + req.url });
  });

  const coolify = http.createServer(async (req, res) => {
    const b = req.method === 'POST' || req.method === 'PATCH' ? await body(req).catch(() => null) : null;
    calls.coolify.push({ method: req.method, url: req.url, body: b });
    const json = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers.authorization !== 'Bearer test-coolify') return json(401, { message: 'Unauthenticated.' });
    if (req.url === '/api/v1/version') return res.end('4.0.0-test');
    if (req.url === '/api/v1/projects') return json(200, [{ uuid: 'proj1', name: 'Apps' }]);
    if (req.url === '/api/v1/servers') return json(200, [{ uuid: 'srv1', name: 'localhost' }]);
    if (req.url === '/api/v1/github-apps') return json(200, [{ uuid: 'gha1', name: 'coolify-rob' }]);
    if (req.url === '/api/v1/applications/private-github-app') {
      if (failCoolifyCreate) return json(422, { message: 'Validation failed.', errors: { domains: ['bad'] } });
      addDeployment('app-' + b.name);
      return json(201, { uuid: 'app-' + b.name });
    }
    if (req.url === '/api/v1/applications' && req.method === 'GET') return json(200, factorySelf ? [{ uuid: 'other', fqdn: 'https://someone-else.example' }, factorySelf] : []);
    if (req.url.startsWith('/api/v1/deployments/applications/af-self')) return json(200, factorySelfBuilds);
    let mm;
    if ((mm = req.url.match(/^\/api\/v1\/applications\/([^/]+)\/logs\?lines=(\d+)$/))) return json(200, { logs: `listening on 3000\nconnected to postgres://app_x:s3cretpw@db-server:5432/app_x\n(${mm[2]} lines asked)` });
    if ((mm = req.url.match(/^\/api\/v1\/deployments\/(dep-[^/?]+)$/))) return json(200, { deployment_uuid: mm[1], logs: JSON.stringify([{ output: 'Step 1/4 : FROM node:22' }, { output: 'secret step', hidden: true }, { output: 'npm ERR! missing script: build' }]) });
    if ((mm = req.url.match(/^\/api\/v1\/applications\/([^/]+)\/envs$/)) && req.method === 'GET') return json(200, Object.keys(appEnvs.get(mm[1]) || {}).map((key) => ({ key, uuid: `env-${key}`, value: 'hidden', is_preview: false })));
    if ((mm = req.url.match(/^\/api\/v1\/applications\/([^/]+)\/envs\/env-([A-Z0-9_]+)$/)) && req.method === 'DELETE') {
      const envs = { ...(appEnvs.get(mm[1]) || {}) }; delete envs[mm[2]]; appEnvs.set(mm[1], envs);
      return json(200, { message: 'Environment variable deleted.' });
    }
    if ((mm = req.url.match(/^\/api\/v1\/applications\/([^/]+)\/envs$/))) {
      const envs = appEnvs.get(mm[1]) || {};
      if (req.method === 'PATCH' && !(b.key in envs)) return json(404, { message: 'Environment variable not found.' });
      appEnvs.set(mm[1], { ...envs, [b.key]: b.value });
      return json(req.method === 'POST' ? 201 : 200, { uuid: 'env1' });
    }
    if ((mm = req.url.match(/^\/api\/v1\/databases\/([^/]+)\/backups$/))) {
      return json(200, [{ uuid: 'bk1', frequency: '0 2 * * *', save_s3: true, executions: [{ status: 'success', finished_at: '2026-12-09T02:00:41Z' }, { status: 'success', finished_at: '2026-12-10T02:00:39Z' }] }]);
    }
    if ((mm = req.url.match(/^\/api\/v1\/applications\/([^/]+)\/start/))) {
      const d = addDeployment(mm[1]);
      return json(200, { message: 'queued', deployment_uuid: d.deployment_uuid });
    }
    if ((mm = req.url.match(/^\/api\/v1\/deployments\/applications\/([^/?]+)/))) {
      const list = (deployments.get(mm[1]) || []).map((d) => {
        const status = d.plan.length > 1 ? d.plan.shift() : d.plan[0];
        return { deployment_uuid: d.deployment_uuid, created_at: d.created_at, status };
      });
      return json(200, list);
    }
    if (req.method === 'DELETE') return json(200, { message: 'deleted' });
    if ((mm = req.url.match(/^\/api\/v1\/applications\/([^/?]+)$/))) {
      if (req.method === 'PATCH') {
        if (b && 'domains' in b) fqdns.set(mm[1], b.domains || '');
        if (b && 'git_commit_sha' in b) pinned.set(mm[1], b.git_commit_sha);
        if (b && 'is_auto_deploy_enabled' in b) autoDeploy.set(mm[1], b.is_auto_deploy_enabled);
        return json(200, { uuid: mm[1] });
      }
      return json(200, { status: 'running:healthy', fqdn: fqdns.get(mm[1]) || null });
    }
    json(404, { message: 'unhandled' });
  });

  servers = [google, github, coolify];
  const [gUrl, ghUrl, cUrl] = await Promise.all(servers.map(listen));
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'af-'));
  traefikDir = await fs.mkdtemp(path.join(os.tmpdir(), 'af-traefik-'));
  await fs.writeFile(path.join(traefikDir, 'coolify.yaml'), '# stands in for Coolify\'s own route file\n');

  cfg = loadConfig({
    PUBLIC_URL: 'http://placeholder',
    SESSION_SECRET: 'x'.repeat(40),
    DATA_DIR: dataDir,
    GOOGLE_CLIENT_ID: 'cid',
    GOOGLE_CLIENT_SECRET: 'csecret',
    GOOGLE_AUTH_URL: `${gUrl}/auth`,
    GOOGLE_TOKEN_URL: `${gUrl}/token`,
    GOOGLE_JWKS_URL: `${gUrl}/jwks`,
    GOOGLE_ISSUERS: 'https://accounts.google.com',
    ALLOWED_GOOGLE_DOMAINS: 'ewater.services',
    ADMIN_EMAILS: 'rob@ewater.services',
    APPS_DOMAIN: 'apps.ewater.services',
    GITHUB_TOKEN: 'ghp_test',
    GITHUB_OWNER: 'robhygate72-sys',
    GITHUB_TEMPLATE_REPO: 'robhygate72-sys/ewater-app-template',
    GITHUB_API_URL: ghUrl,
    GITHUB_WEB_URL: ghUrl,
    GITHUB_OAUTH_CLIENT_ID: 'gh-client',
    GITHUB_OAUTH_CLIENT_SECRET: 'gh-secret',
    COOLIFY_URL: cUrl,
    COOLIFY_TOKEN: 'test-coolify',
    TRAEFIK_DYNAMIC_DIR: traefikDir,
    DATABASE_ADMIN_URL: 'postgres://postgres:adminpw@db-server:5432/postgres',
    COOLIFY_DATABASE_UUID: 'db-uuid',
  });
  const quiet = { info() {}, error() {} };
  const factory = createApp(cfg, {
    log: quiet,
    // Where a running app answers inside the server; tests point one app at a local stand-in.
    appAddress: (app) => runningApps.get(app.slug) || `http://127.0.0.1:1`,
    appFetchTimeoutMs: 600,
    // Stands in for `git clone` of an admin's template repo.
    guidanceClone: async ({ url, username, token, dir }) => {
      templateClones.push({ url, username, token });
      if (url.includes('broken')) throw new Error(`fatal: could not read from https://${username}:${token}@git.example.org/broken.git`);
      await fs.mkdir(path.join(dir, 'patterns'), { recursive: true });
      await fs.writeFile(path.join(dir, 'README.md'), '# eWATER templates\n');
      await fs.writeFile(path.join(dir, 'patterns', 'form.md'), '# A form with a database\n');
    },
    databaseConnect: fakePgConnect,
    provisionerOptions: {
      pollMs: 10,
      buildTimeoutMs: 3000,
      healthTimeoutMs: 400,
      checkGate: async () => ({ ok: true }),
      checkOpen: async (app) => {
        const results = app.open.paths.map((p) => {
          const status = openAnswers.get(p) ?? 401;
          return { path: p, status, ok: p.startsWith('/.well-known') || status >= 300 };
        });
        const bad = results.find((r) => !r.ok);
        return bad ? { ok: false, exposed: true, results, reason: `${bad.path} answered ${bad.status} to a request with no credentials` } : { ok: true, results };
      },
      checkInternal: async (app) => {
        if (String(pinned.get(app.coolifyUuid) || '').startsWith('bad')) return { ok: false, reason: 'the app\'s /health answered 500 instead of 200' };
        const url = app.url;
        const left = healthy.get(url) ?? 0;
        if (left > 0) { healthy.set(url, left - 1); return { ok: false, reason: 'the HTTPS certificate is not issued yet' }; }
        if (left < 0) return { ok: false, reason: 'the server answered 503 (the app isn\'t up behind it yet)' };
        return { ok: true };
      },
    },
  });
  servers.push(factory);
  factoryUrl = await listen(factory);
  cfg.publicUrl = factoryUrl; // redirect_uri now points at the test server
});

after(async () => {
  await new Promise((r) => setTimeout(r, 1500)); // let background setup runs finish saving
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
  await fs.rm(traefikDir, { recursive: true, force: true });
});

const idToken = (claims) =>
  new SignJWT({ email_verified: true, name: 'Test Person', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer('https://accounts.google.com')
    .setAudience('cid')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(keys.privateKey);

async function signIn(claims) {
  const r1 = await fetch(`${factoryUrl}/auth/login`, { redirect: 'manual' });
  assert.equal(r1.status, 303);
  const loc = new URL(r1.headers.get('location'));
  assert.equal(loc.searchParams.get('hd'), 'ewater.services');
  const loginCookie = r1.headers.get('set-cookie').split(';')[0];
  nextIdToken = await idToken({ nonce: loc.searchParams.get('nonce'), ...claims });
  const r2 = await fetch(`${factoryUrl}/auth/callback?code=abc&state=${loc.searchParams.get('state')}`, {
    redirect: 'manual',
    headers: { cookie: loginCookie },
  });
  const sc = r2.headers.getSetCookie().find((c) => c.startsWith('af_session=') && !c.startsWith('af_session=;'));
  return { status: r2.status, cookie: sc ? sc.split(';')[0] : null, html: await r2.text() };
}

// Connect GitHub as `login` (the fake GitHub signs that account in).
async function linkGh(cookie, login) {
  const r1 = await fetch(`${factoryUrl}/github/connect`, { redirect: 'manual', headers: { cookie } });
  assert.equal(r1.status, 303);
  const auth = new URL(r1.headers.get('location'));
  assert.equal(auth.pathname, '/login/oauth/authorize');
  assert.equal(auth.searchParams.get('client_id'), 'gh-client');
  const ghCookie = r1.headers.get('set-cookie').split(';')[0];
  const r2 = await fetch(`${factoryUrl}/github/callback?code=${login}&state=${auth.searchParams.get('state')}`, { redirect: 'manual', headers: { cookie: `${cookie}; ${ghCookie}` } });
  return r2;
}
const csrfFrom = (html) => html.match(/name="csrf" value="([^"]+)"/)[1];
const waitFor = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return false;
};

test('slugs turn names into valid hostnames', () => {
  assert.equal(toSlug('tap_placement'), 'tap-placement');
  assert.equal(toSlug('  Tap Placement!! '), 'tap-placement');
  assert.equal(toSlug('a__b..c'), 'a-b-c');
});

test('the version is the number from package.json with the running commit on the end', async () => {
  const { appVersion } = await import('../src/version.js');
  const number = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
  const none = { checkout: () => '' };
  assert.equal(appVersion({ SOURCE_COMMIT: '8BC460CA906CFBEB256E1AC5BF0627941536567D' }, none), `${number}+8bc460c`);
  // Coolify sometimes has no commit to give ("HEAD", "unknown"): then the checkout, or the bare number.
  assert.equal(appVersion({ SOURCE_COMMIT: 'HEAD' }, { checkout: () => 'abcdef1234567' }), `${number}+abcdef1`);
  assert.equal(appVersion({ SOURCE_COMMIT: 'unknown' }, none), number);
  assert.equal(appVersion({}, { number: '9.9.9', checkout: () => '' }), '9.9.9');
  // Every page shows it.
  const html = await (await fetch(factoryUrl)).text();
  assert.match(html, new RegExp(`<footer>App Factory ${number.replace(/\./g, '\\.')}\\+[0-9a-f]{7}</footer>`));
});

test('names that would point an sslip.io address at another server are refused', async () => {
  const { validateSlug } = await import('../src/provision.js');
  const on = (appsDomain) => ({ appsDomain, reservedNames: new Set() });
  // test-2.164.90.200.203.sslip.io resolves to 2.164.90.200, not this server.
  assert.match(validateSlug('test-2', on('164.90.200.203.sslip.io')), /can't end in a hyphen and a number \("-2"\).*Try "test2"/);
  assert.match(validateSlug('zone-10-20', on('164-90-200-203.nip.io')), /Try "zone-1020"/);
  assert.equal(validateSlug('test2', on('164.90.200.203.sslip.io')), null);
  assert.equal(validateSlug('bwt-planning', on('164.90.200.203.sslip.io')), null);
  assert.equal(validateSlug('2-be-or-not', on('164.90.200.203.sslip.io')), 'The name must start with a letter.');
  // A real domain has no such problem.
  assert.equal(validateSlug('test-2', on('apps.ewater.services')), null);
});

test('signed-out visitors see the sign-in page', async () => {
  const r = await fetch(factoryUrl);
  assert.match(await r.text(), /Sign in with Google/);
});

test('personal Gmail and other domains are refused', async () => {
  const gmail = await signIn({ email: 'someone@gmail.com' });
  assert.equal(gmail.status, 403);
  assert.equal(gmail.cookie, null);
  const other = await signIn({ email: 'x@other.org', hd: 'other.org' });
  assert.equal(other.status, 403);
  const spoof = await signIn({ email: 'x@other.org', hd: 'ewater.services' });
  assert.equal(spoof.status, 403);
});

test('a bad state is rejected', async () => {
  const r = await fetch(`${factoryUrl}/auth/callback?code=abc&state=nope`, { redirect: 'manual' });
  assert.equal(r.status, 400);
});

test('an eWATER user creates tap_placement end to end', async () => {
  const { status, cookie } = await signIn({ email: 'Amina@ewater.services', hd: 'ewater.services' });
  assert.equal(status, 303);
  assert.ok(cookie);
  assert.match(await (await fetch(factoryUrl, { headers: { cookie } })).text(), /Step 1: connect your GitHub account/);
  assert.equal((await linkGh(cookie, 'amina-ew')).status, 303);
  const home = await (await fetch(factoryUrl, { headers: { cookie } })).text();
  assert.match(home, /Hi Test/);
  const csrf = csrfFrom(home);

  // Without CSRF token: refused
  const noCsrf = await fetch(`${factoryUrl}/apps`, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=x', redirect: 'manual' });
  assert.equal(noCsrf.status, 403);

  buildPlan = ['queued', 'in_progress', 'in_progress', 'in_progress', 'finished'];
  healthy.set('https://tap-placement.apps.ewater.services', 15);
  const r = await fetch(`${factoryUrl}/apps`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrf, name: 'tap_placement', githubUser: 'amina-ew', description: 'Map of proposed tap sites' }),
  });
  assert.equal(r.status, 303);

  const seen = new Set();
  const ok = await waitFor(async () => {
    const f = JSON.parse(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8'));
    const st = f.apps['tap-placement']?.status;
    if (st) seen.add(st);
    return st === 'ready';
  }, 5000);
  assert.ok(ok, 'app reached ready');
  assert.ok(seen.has('building'), 'was shown as building first');
  assert.ok(seen.has('checking'), 'was checked before going live');
  buildPlan = ['finished'];

  const gen = calls.github.find((c) => c.url.endsWith('/generate'));
  assert.equal(gen.url, '/repos/robhygate72-sys/ewater-app-template/generate');
  assert.deepEqual({ owner: gen.body.owner, name: gen.body.name, private: gen.body.private }, { owner: 'robhygate72-sys', name: 'tap-placement', private: true });
  assert.ok(calls.github.some((c) => c.method === 'PUT' && c.url === '/repos/robhygate72-sys/tap-placement/contents/APP.md'));
  const collab = calls.github.find((c) => c.url.includes('/collaborators/'));
  assert.equal(collab.url, '/repos/robhygate72-sys/tap-placement/collaborators/amina-ew');
  assert.equal(collab.body.permission, 'push');

  const create = calls.coolify.find((c) => c.url === '/api/v1/applications/private-github-app');
  assert.equal(create.body.project_uuid, 'proj1');
  assert.equal(create.body.server_uuid, 'srv1');
  assert.equal(create.body.github_app_uuid, 'gha1');
  assert.equal(create.body.git_repository, 'robhygate72-sys/tap-placement');
  assert.equal(create.body.domains, undefined, 'no public Coolify address');
  assert.equal(create.body.autogenerate_domain, false);
  assert.equal(create.body.is_preview_deployments_enabled, false);
  assert.equal(create.body.is_consistent_container_name_enabled, true);
  const route = await fs.readFile(path.join(traefikDir, 'af-tap-placement.yml'), 'utf8');
  assert.match(route, /Host\(`tap-placement\.apps\.ewater\.services`\)/);
  assert.match(route, /- af-gate/);
  assert.match(route, /http:\/\/app-tap-placement:3000/);
  const gateYml = await fs.readFile(path.join(traefikDir, 'af-gate.yml'), 'utf8');
  assert.match(gateYml, /address: "http:\/\/[\d.]+:3000\/_gate\/verify"/, 'proxy asks App Factory directly, not via its public address');
  assert.ok(!gateYml.includes(factoryUrl), "not the public address");
  assert.equal(create.body.build_pack, 'dockerfile');
  // Created without building, its identity secret set, then built once.
  assert.equal(create.body.instant_deploy, false);
  assert.match(appEnvs.get('app-tap-placement')?.AF_IDENTITY_SECRET || '', /^[0-9a-f]{64}$/);
  assert.match(gateYml, /- X-Auth-Signature/);

  const page = await (await fetch(factoryUrl, { headers: { cookie } })).text();
  assert.match(page, /tap-placement\.apps\.ewater\.services/);
  assert.match(page, /pill ok">Live/);
  assert.match(page, /Build with Claude/);
  // The list: a row per app that opens for details, a tab for other people's apps, and a search box.
  assert.match(page, /<details class="card app" id="app-tap-placement" data-search="tap_placement tap-placement amina@ewater\.services map of proposed tap sites">/);
  assert.match(page, /class="tab on" data-tab="mine">Your apps <span class="n">1<\/span>/);
  assert.match(page, /data-tab="others"( hidden)?>Others' apps/);
  assert.match(page, /<input type="search" id="q" placeholder="Search apps"/);
  // Not an admin: no Remove button
  assert.doesNotMatch(page, /button class="danger"/);

  // Same name again is refused
  const dup = await fetch(`${factoryUrl}/apps`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrf, name: 'Tap Placement', githubUser: 'amina-ew' }),
  });
  assert.equal(dup.status, 400);
  assert.match(await dup.text(), /already an app called tap-placement/);

  // Redeploy works for the owner
  const rd = await fetch(`${factoryUrl}/apps/tap-placement/redeploy`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf }) });
  assert.equal(rd.status, 303);
  assert.ok(await waitFor(async () => calls.coolify.some((c) => c.method === 'POST' && c.url.startsWith('/api/v1/applications/app-tap-placement/start'))));
  assert.ok(await waitFor(async () => JSON.parse(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8')).apps['tap-placement'].status === 'ready'));

  // Non-admin cannot delete
  const del = await fetch(`${factoryUrl}/apps/tap-placement/delete`, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf }) });
  assert.equal(del.status, 403);
});

test('validation: GitHub must be connected; reserved and invalid names', async () => {
  const { cookie } = await signIn({ email: 'b@ewater.services', hd: 'ewater.services' });
  const csrf = csrfFrom(await (await fetch(factoryUrl, { headers: { cookie } })).text());
  const post = (fields) => fetch(`${factoryUrl}/apps`, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf, ...fields }) });
  let r = await post({ name: 'no-github' });
  assert.equal(r.status, 400);
  assert.match(await r.text(), /Connect your GitHub account first/);
  await linkGh(cookie, 'b-ewater');
  r = await post({ name: 'admin', githubUser: 'x-y' });
  assert.match(await r.text(), /reserved/);
  r = await post({ name: '9lives', githubUser: 'x-y' });
  assert.match(await r.text(), /start with a letter/);
});

test('admin sees setup check and can remove an app', async () => {
  const { cookie } = await signIn({ email: 'rob@ewater.services', hd: 'ewater.services' });
  const admin = await (await fetch(`${factoryUrl}/admin`, { headers: { cookie } })).text();
  assert.match(admin, /version 4\.0\.0-test/);
  assert.match(admin, /proj1/);
  assert.match(admin, /found and marked as a template/);
  const home = await (await fetch(factoryUrl, { headers: { cookie } })).text();
  const csrf = csrfFrom(home);
  // Removing needs the app's name typed exactly.
  assert.match(home, /Type its name to confirm: <b>tap_placement<\/b>/);
  const remove = (fields) => fetch(`${factoryUrl}/apps/tap-placement/delete`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf, ...fields }) });
  for (const wrong of [{}, { confirm: '' }, { confirm: 'tap-placement' }, { confirm: 'Tap_Placement' }, { confirm: 'tap_placemen' }]) {
    const refused = await remove(wrong);
    assert.equal(refused.status, 400);
    assert.match(await refused.text(), /tap_placement was not removed\. To remove it, type its name exactly: tap_placement/);
  }
  assert.ok(JSON.parse(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8')).apps['tap-placement'], 'still there');
  assert.ok(!calls.coolify.some((c) => c.method === 'DELETE'));
  const del = await remove({ confirm: ' tap_placement ' });
  assert.equal(del.status, 303);
  assert.ok(calls.coolify.some((c) => c.method === 'DELETE' && c.url.startsWith('/api/v1/applications/app-tap-placement')));
  const f = JSON.parse(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8'));
  assert.equal(f.apps['tap-placement'], undefined);
});

test('non-admins cannot open the admin page', async () => {
  const { cookie } = await signIn({ email: 'c@ewater.services', hd: 'ewater.services' });
  const r = await fetch(`${factoryUrl}/admin`, { headers: { cookie } });
  assert.equal(r.status, 403);
});

test('a failed setup shows the error and Retry finishes it without a second repo', async () => {
  const { cookie } = await signIn({ email: 'd@ewater.services', hd: 'ewater.services' });
  await linkGh(cookie, 'd-ewater');
  const csrf = csrfFrom(await (await fetch(factoryUrl, { headers: { cookie } })).text());
  const form = { 'content-type': 'application/x-www-form-urlencoded' };
  failCoolifyCreate = true;
  await fetch(`${factoryUrl}/apps`, { method: 'POST', redirect: 'manual', headers: { cookie, ...form }, body: new URLSearchParams({ csrf, name: 'meter-reader', githubUser: 'staff-member' }) });
  const read = async () => JSON.parse(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8')).apps['meter-reader'];
  assert.ok(await waitFor(async () => (await read())?.status === 'failed'));
  const page = await (await fetch(factoryUrl, { headers: { cookie } })).text();
  assert.match(page, /Setup failed/);
  assert.match(page, /Validation failed/);
  failCoolifyCreate = false;
  const gens = () => calls.github.filter((c) => c.url.endsWith('/generate') && c.body.name === 'meter-reader').length;
  assert.equal(gens(), 1);
  await fetch(`${factoryUrl}/apps/meter-reader/retry`, { method: 'POST', redirect: 'manual', headers: { cookie, ...form }, body: new URLSearchParams({ csrf }) });
  assert.ok(await waitFor(async () => (await read())?.status === 'ready'));
  assert.equal(gens(), 1, 'repo not created twice');
  assert.equal((await read()).coolifyUuid, 'app-meter-reader');
});

test('a failed build is shown, and Retry rebuilds once the code is fixed', async () => {
  const { cookie } = await signIn({ email: 'e@ewater.services', hd: 'ewater.services' });
  await linkGh(cookie, 'e-ewater');
  const csrf = csrfFrom(await (await fetch(factoryUrl, { headers: { cookie } })).text());
  const form = { 'content-type': 'application/x-www-form-urlencoded' };
  const read = async () => JSON.parse(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8')).apps['broken-app'];
  buildPlan = ['in_progress', 'failed'];
  await fetch(`${factoryUrl}/apps`, { method: 'POST', redirect: 'manual', headers: { cookie, ...form }, body: new URLSearchParams({ csrf, name: 'broken app', githubUser: 'staff-member' }) });
  assert.ok(await waitFor(async () => (await read())?.status === 'failed'));
  const a = await read();
  assert.match(a.error, /build failed/);
  assert.equal(a.steps.built, false);
  const page = await (await fetch(factoryUrl, { headers: { cookie } })).text();
  assert.match(page, /Not live/);
  const card = page.split('class="card app"').find((c) => c.includes('broken-app.apps'));
  assert.doesNotMatch(card, /Open app/);

  buildPlan = ['in_progress', 'finished'];
  const starts = () => calls.coolify.filter((c) => c.method === 'POST' && c.url.startsWith('/api/v1/applications/app-broken-app/start')).length;
  const before = starts(); // the first build
  await fetch(`${factoryUrl}/apps/broken-app/retry`, { method: 'POST', redirect: 'manual', headers: { cookie, ...form }, body: new URLSearchParams({ csrf }) });
  assert.ok(await waitFor(async () => (await read())?.status === 'ready'));
  assert.equal(starts(), before + 1, 'retry started a new build');
  buildPlan = ['finished'];
});

test('an app that builds but never answers is not marked live', async () => {
  const { cookie } = await signIn({ email: 'f@ewater.services', hd: 'ewater.services' });
  await linkGh(cookie, 'f-ewater');
  const csrf = csrfFrom(await (await fetch(factoryUrl, { headers: { cookie } })).text());
  const form = { 'content-type': 'application/x-www-form-urlencoded' };
  const read = async () => JSON.parse(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8')).apps['silent-app'];
  buildPlan = ['finished'];
  healthy.set('https://silent-app.apps.ewater.services', -1);
  await fetch(`${factoryUrl}/apps`, { method: 'POST', redirect: 'manual', headers: { cookie, ...form }, body: new URLSearchParams({ csrf, name: 'silent-app', githubUser: 'staff-member' }) });
  assert.ok(await waitFor(async () => (await read())?.status === 'failed'));
  const a = await read();
  assert.equal(a.steps.built, true);
  assert.match(a.error, /health isn't answering.*503/);

  // Once it answers, Retry just re-checks; no rebuild.
  healthy.set('https://silent-app.apps.ewater.services', 0);
  const startsBefore = calls.coolify.filter((c) => c.url.startsWith('/api/v1/applications/app-silent-app/start')).length;
  await fetch(`${factoryUrl}/apps/silent-app/retry`, { method: 'POST', redirect: 'manual', headers: { cookie, ...form }, body: new URLSearchParams({ csrf }) });
  assert.ok(await waitFor(async () => (await read())?.status === 'ready'));
  assert.equal(calls.coolify.filter((c) => c.url.startsWith('/api/v1/applications/app-silent-app/start')).length, startsBefore);
});

// ---- The eWATER sign-in gate in front of every app ----
const verify = (host, uri, headers = {}) =>
  fetch(`${factoryUrl}/_gate/verify`, { redirect: 'manual', headers: { 'x-forwarded-host': host, 'x-forwarded-uri': uri, 'x-forwarded-method': 'GET', ...headers } });

test('gate: visitors must sign in with eWATER Google before reaching any app', async () => {
  const host = 'silent-app.apps.ewater.services';
  // 1. No cookie: sent to App Factory's login, remembering the page.
  let r = await verify(host, '/reports?x=1');
  assert.equal(r.status, 302);
  const loginUrl = new URL(r.headers.get('location'));
  assert.equal(loginUrl.origin + loginUrl.pathname, `${factoryUrl}/gate/login`);
  // 2. Not signed in to App Factory: Google sign-in first, then back to /gate/login.
  r = await fetch(loginUrl, { redirect: 'manual' });
  assert.equal(r.status, 303);
  assert.match(r.headers.get('location'), /^\/auth\/login\?next=%2Fgate%2Flogin/);
  // 3. Signed in: handed to the app's callback with a short-lived token.
  const { cookie } = await signIn({ email: 'g@ewater.services', hd: 'ewater.services' });
  r = await fetch(loginUrl, { redirect: 'manual', headers: { cookie } });
  assert.equal(r.status, 302);
  const cb = new URL(r.headers.get('location'));
  assert.equal(cb.host, host);
  assert.equal(cb.pathname, '/_af/callback');
  assert.equal(cb.searchParams.get('rd'), '/reports?x=1');
  // 4. Traefik asks about the callback: cookie for this app only, back to the page.
  r = await verify(host, cb.pathname + cb.search);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), `https://${host}/reports?x=1`, 'full app URL, never relative');
  const appCookie = r.headers.get('set-cookie').split(';')[0];
  assert.match(r.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);
  assert.doesNotMatch(r.headers.get('set-cookie'), /Domain=/i, 'cookie is for this app host only');
  // 5. With the cookie: allowed, and the app learns who it is.
  r = await verify(host, '/reports', { cookie: appCookie });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-auth-email'), 'g@ewater.services');
  // The same cookie does not open a different app.
  r = await verify('broken-app.apps.ewater.services', '/', { cookie: appCookie });
  assert.equal(r.status, 302);
  // An app cookie can't be used as an App Factory session (a malicious app sees its own cookie).
  const asSession = appCookie.replace(/^af_app=/, 'af_session=');
  const home = await (await fetch(factoryUrl, { headers: { cookie: asSession } })).text();
  assert.match(home, /Sign in with Google/);
});

test('gate: forged, reused-elsewhere and unknown requests are refused', async () => {
  const host = 'silent-app.apps.ewater.services';
  // Made-up cookie and token.
  let r = await verify(host, '/', { cookie: 'af_app=eyJ2Ijp7fX0.forged' });
  assert.equal(r.status, 302);
  r = await verify(host, '/_af/callback?t=eyJ2Ijp7fX0.forged&rd=/');
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /\/gate\/login/);
  // A real token for one app can't be spent on another.
  const { cookie } = await signIn({ email: 'h@ewater.services', hd: 'ewater.services' });
  r = await fetch(`${factoryUrl}/gate/login?host=${host}&rd=/`, { redirect: 'manual', headers: { cookie } });
  const cb = new URL(r.headers.get('location'));
  r = await verify('broken-app.apps.ewater.services', cb.pathname + cb.search);
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /\/gate\/login/);
  // Unknown hosts get nothing, and login won't redirect to sites that aren't apps.
  r = await verify('evil.example.com', '/');
  assert.equal(r.status, 403);
  r = await fetch(`${factoryUrl}/gate/login?host=evil.example.com&rd=/`, { redirect: 'manual', headers: { cookie } });
  assert.equal(r.status, 404);
  // Redirects after sign-in stay on the app.
  r = await fetch(`${factoryUrl}/gate/login?host=${host}&rd=//evil.example.com`, { redirect: 'manual', headers: { cookie } });
  assert.equal(new URL(r.headers.get('location')).searchParams.get('rd'), '/');
  // Every redirect the gate gives the proxy is a full https URL.
  for (const uri of ['/', '/_af/logout']) {
    const loc = (await verify(host, uri)).headers.get('location');
    assert.match(loc, /^https?:\/\//, `${uri} redirects to a full URL`);
  }
  // Non-GET requests without sign-in get 401, not a redirect.
  r = await verify(host, '/api', { 'x-forwarded-method': 'POST' });
  assert.equal(r.status, 401);
});

test('open paths: an admin opens /mcp for callers that can\'t sign in; the rest stays gated', async () => {
  const form = { 'content-type': 'application/x-www-form-urlencoded' };
  const host = 'meter-reader.apps.ewater.services';
  const read = async () => JSON.parse(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8')).apps['meter-reader'];
  const page = async (c, at = '') => (await fetch(`${factoryUrl}${at}`, { headers: { cookie: c } })).text();
  const post = (c, url, fields) => fetch(`${factoryUrl}${url}`, { method: 'POST', redirect: 'manual', headers: { cookie: c, ...form }, body: new URLSearchParams(fields) });
  const asMachine = { 'x-forwarded-method': 'POST', authorization: 'Bearer some-token', 'x-auth-email': 'boss@ewater.services' };
  const owner = (await signIn({ email: 'd@ewater.services', hd: 'ewater.services' })).cookie;
  const admin = (await signIn({ email: 'rob@ewater.services', hd: 'ewater.services' })).cookie;
  const csrfO = csrfFrom(await page(owner));
  const csrfA = csrfFrom(await page(admin));

  // Before: a connector call with no eWATER sign-in is refused.
  assert.equal((await verify(host, '/mcp/xero', asMachine)).status, 401);

  // Only an admin can open paths, and only plain ones.
  let r = await post(owner, '/apps/meter-reader/open-paths', { csrf: csrfO, paths: '/mcp' });
  assert.equal(r.status, 403);
  for (const bad of ['/', '/*', '/_af', '/_af/callback', '/mcp/../admin', 'mcp', '/a`b', '/a%2fb', '/1 /2 /3 /4 /5 /6 /7 /8 /9']) {
    r = await post(admin, '/apps/meter-reader/open-paths', { csrf: csrfA, paths: bad });
    assert.equal(r.status, 400, `${bad} is refused`);
  }
  assert.equal((await read()).open, undefined);

  r = await post(admin, '/apps/meter-reader/open-paths', { csrf: csrfA, paths: '/mcp, /.well-known/*  /mcp/' });
  assert.equal(r.status, 303);
  // Nothing opens until the app has been checked.
  assert.ok(await waitFor(async () => { const a = await read(); return a.status === 'ready' && a.open?.closed === null; }), 'checked, then opened');
  assert.deepEqual((await read()).open.paths, ['/mcp', '/.well-known']);

  // Open paths: let through with no sign-in, and with no identity, whatever the caller claims.
  for (const uri of ['/mcp', '/mcp/xero?session=1', '/.well-known/oauth-protected-resource/mcp/xero']) {
    r = await verify(host, uri, asMachine);
    assert.equal(r.status, 200, `${uri} is open`);
    assert.equal(r.headers.get('x-auth-email'), '', 'identity headers are blanked');
    assert.equal(r.headers.get('x-auth-name'), '');
  }
  // Everything else still needs eWATER sign-in, including look-alike and sneaky paths.
  for (const uri of ['/', '/mcpx', '/admin', '/api/mcp', '/mcp/../admin', '/mcp/%2e%2e/admin', '/mcp/%2E%2e%2Fadmin', '/mcp//admin', '/mcp/..', '/mcp/a%5c..%5cadmin', '/.well-knownx', '/authorize?next=/mcp']) {
    assert.equal((await verify(host, uri)).status, 302, `${uri} still asks for sign-in`);
    assert.equal((await verify(host, uri, asMachine)).status, 401);
  }
  // Open for this app only.
  assert.equal((await verify('broken-app.apps.ewater.services', '/mcp')).status, 302);
  // People who are signed in still get their identity on the rest of the app.
  assert.match(await page(owner), /Open to anyone on the internet, with no eWATER sign-in: <code>\/mcp<\/code> <code>\/\.well-known<\/code>/);
  assert.match(await page(admin, '/admin'), /Open, no sign-in<\/span> <code>\/mcp<\/code> <code>\/\.well-known<\/code>: the app turns away callers with no credentials \(\/mcp answers 401/);

  // A version of the app that answers /mcp without credentials: the paths are closed again.
  openAnswers.set('/mcp', 200);
  assert.match(await page(admin, '/admin'), /Open, not guarded/);
  await post(owner, '/apps/meter-reader/redeploy', { csrf: csrfO });
  assert.ok(await waitFor(async () => (await read()).status === 'failed'), 'not marked live');
  assert.match((await read()).open.closed, /\/mcp answered 200 to a request with no credentials/);
  assert.equal((await verify(host, '/mcp/xero', asMachine)).status, 401, 'closed');
  assert.equal((await verify(host, '/.well-known/oauth-protected-resource')).status, 302, 'all of the app\'s open paths are closed');
  assert.match(await page(owner), /App Factory has closed this app&#39;s open paths/);
  // Fixed: Retry checks again and reopens them.
  openAnswers.delete('/mcp');
  await post(owner, '/apps/meter-reader/retry', { csrf: csrfO });
  assert.ok(await waitFor(async () => { const a = await read(); return a.status === 'ready' && a.open.closed === null; }), 'reopened');
  assert.equal((await verify(host, '/mcp/xero', asMachine)).status, 200);

  // The owner can't change the list, but can close it.
  r = await post(owner, '/apps/meter-reader/open-paths', { csrf: csrfO, paths: '/mcp /api' });
  assert.equal(r.status, 403);
  r = await post(owner, '/apps/meter-reader/open-paths', { csrf: csrfO, paths: '' });
  assert.equal(r.status, 303);
  assert.equal((await read()).open, null);
  assert.equal((await verify(host, '/mcp/xero', asMachine)).status, 401);
  // Someone who doesn't own the app can't.
  const other = (await signIn({ email: 'zed@ewater.services', hd: 'ewater.services' })).cookie;
  r = await post(other, '/apps/meter-reader/open-paths', { csrf: csrfFrom(await page(other)), paths: '' });
  assert.equal(r.status, 403);
});

test('access: the owner limits an app to themselves or to chosen people', async () => {
  const form = { 'content-type': 'application/x-www-form-urlencoded' };
  const host = 'meter-reader.apps.ewater.services';
  const read = async () => JSON.parse(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8')).apps['meter-reader'];
  const page = async (c) => (await fetch(factoryUrl, { headers: { cookie: c } })).text();
  const post = (c, fields) => fetch(`${factoryUrl}/apps/meter-reader/access`, { method: 'POST', redirect: 'manual', headers: { cookie: c, ...form }, body: new URLSearchParams(fields) });
  // Sign in to App Factory, then through the gate to get this app's own cookie.
  const enter = async (email) => {
    const { cookie } = await signIn({ email, hd: 'ewater.services' });
    const r = await fetch(`${factoryUrl}/gate/login?host=${host}&rd=/`, { redirect: 'manual', headers: { cookie } });
    const cb = new URL(r.headers.get('location'));
    const appCookie = (await verify(host, cb.pathname + cb.search)).headers.get('set-cookie').split(';')[0];
    return { cookie, appCookie };
  };
  const owner = await enter('d@ewater.services');
  const pat = await enter('pat@ewater.services');
  const sam = await enter('sam@ewater.services');
  const admin = await enter('rob@ewater.services');
  const csrfO = csrfFrom(await page(owner.cookie));
  const open = async (who) => (await verify(host, '/', { cookie: who.appCookie })).status;

  // To start with, everyone at eWATER can open it.
  assert.deepEqual([await open(owner), await open(pat), await open(sam)], [200, 200, 200]);
  assert.match(await page(owner.cookie), /Who can open it<\/span><span class="val">all eWATER/);

  // Only the owner or an admin can change it.
  assert.equal((await post(pat.cookie, { csrf: csrfFrom(await page(pat.cookie)), mode: 'owner' })).status, 403);
  assert.equal((await post(owner.cookie, { csrf: csrfO, mode: 'everyone' })).status, 400);

  // Only me: applies at once, to people who were already in.
  assert.equal((await post(owner.cookie, { csrf: csrfO, mode: 'owner' })).status, 303);
  assert.deepEqual([await open(owner), await open(pat), await open(sam), await open(admin)], [200, 403, 403, 200]);
  let r = await verify(host, '/reports', { cookie: pat.appCookie });
  assert.equal(r.headers.get('x-auth-email'), null, 'no identity is passed on');
  const denied = await r.text();
  assert.match(denied, /You don't have access to meter-reader/);
  assert.match(denied, /signed in as <b>pat@ewater\.services<\/b>/);
  assert.match(denied, /Ask <b>d@ewater\.services<\/b> to add you/);
  assert.equal((await verify(host, '/api', { cookie: pat.appCookie, 'x-forwarded-method': 'POST' })).status, 403);
  // Signed-out visitors are still sent to sign-in first.
  assert.equal((await verify(host, '/')).status, 302);
  // The list shows it, and offers "Open app" only to people who can open it.
  assert.match(await page(owner.cookie), /Who can open it<\/span><span class="val">only me/);
  const card = (html) => html.slice(html.indexOf('id="app-meter-reader"')).split('class="card app"')[0];
  assert.match(card(await page(owner.cookie)), /Limited<\/span>[\s\S]*Open app/);
  // People who can't open it don't see it in the list at all, and can't act on it.
  for (const c of [pat.cookie, sam.cookie]) assert.doesNotMatch(await page(c), /meter-reader/);
  const hidden = await fetch(`${factoryUrl}/apps/meter-reader/redeploy`, { method: 'POST', redirect: 'manual', headers: { cookie: pat.cookie, ...form }, body: new URLSearchParams({ csrf: csrfFrom(await page(pat.cookie)) }) });
  assert.equal(hidden.status, 404);
  assert.match(await hidden.text(), /No app by that name/);
  // An admin sees and can open every app, to support it, and the app learns who they are.
  assert.match(card(await page(admin.cookie)), /Limited<\/span>[\s\S]*Open app/);
  assert.equal((await verify(host, '/', { cookie: admin.appCookie })).headers.get('x-auth-email'), 'rob@ewater.services');
  // But while access is limited, only the owner decides what goes live.
  assert.doesNotMatch(card(await page(admin.cookie)), /Turn on review/);
  assert.match(card(await page(owner.cookie)), /Turn on review/);
  for (const action of ['on', 'off', 'approve']) {
    const no = await fetch(`${factoryUrl}/apps/meter-reader/review/${action}`, { method: 'POST', redirect: 'manual', headers: { cookie: admin.cookie, ...form }, body: new URLSearchParams({ csrf: csrfFrom(await page(admin.cookie)), branch: 'edit/x' }) });
    assert.equal(no.status, 403, `admin can't ${action}`);
    assert.match(await no.text(), /only its owner \(d@ewater\.services\) can decide what goes live/);
  }
  assert.equal((await read()).review, undefined);
  assert.match(card(await page(admin.cookie)), /Who can open it<\/span><span class="val">only the owner/);

  // Selected people: eWATER addresses only.
  r = await post(owner.cookie, { csrf: csrfO, mode: 'selected', emails: 'pat@ewater.services, someone@gmail.com' });
  assert.equal(r.status, 400);
  assert.match(await r.text(), /someone@gmail\.com&quot; isn&#39;t an eWATER email address/);
  assert.equal((await post(owner.cookie, { csrf: csrfO, mode: 'selected', emails: '' })).status, 400);
  assert.equal((await read()).access.mode, 'owner', 'a refused change changes nothing');
  r = await post(owner.cookie, { csrf: csrfO, mode: 'selected', emails: 'Pat@ewater.services\n d@ewater.services; pat@ewater.services' });
  assert.equal(r.status, 200, 'the page says who was emailed');
  assert.match(await r.text(), /pat@ewater\.services has been added, but emails aren&#39;t switched on yet/);
  assert.deepEqual((await read()).access.emails, ['pat@ewater.services']);
  assert.deepEqual([await open(owner), await open(pat), await open(sam), await open(admin)], [200, 200, 403, 200]);
  r = await verify(host, '/', { cookie: pat.appCookie });
  assert.equal(r.headers.get('x-auth-email'), 'pat@ewater.services');
  assert.match(await page(owner.cookie), /Who can open it<\/span><span class="val">1 selected person/);
  assert.match(card(await page(pat.cookie)), /Limited<\/span>[\s\S]*Open app/, 'selected people see it');
  assert.doesNotMatch(await page(sam.cookie), /meter-reader/);

  // An admin can change it too. All eWATER: everyone is back in.
  assert.equal((await post(admin.cookie, { csrf: csrfFrom(await page(admin.cookie)), mode: 'all' })).status, 303);
  assert.deepEqual([await open(owner), await open(pat), await open(sam), await open(admin)], [200, 200, 200, 200]);
  assert.doesNotMatch(card(await page(pat.cookie)), /Limited<\/span>/);
  assert.match(card(await page(admin.cookie)), /Turn on review/, 'with access open to all, an admin can manage review again');
  assert.match(await page(sam.cookie), /id="app-meter-reader"/, 'everyone sees it again');
});

test('shared storage: the owner gives an app its own database', async () => {
  const form = { 'content-type': 'application/x-www-form-urlencoded' };
  const read = async () => JSON.parse(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8')).apps['meter-reader'];
  const page = async (c, at = '') => (await fetch(`${factoryUrl}${at}`, { headers: { cookie: c } })).text();
  const post = (c, csrf) => fetch(`${factoryUrl}/apps/meter-reader/storage`, { method: 'POST', redirect: 'manual', headers: { cookie: c, ...form }, body: new URLSearchParams({ csrf }) });
  const owner = (await signIn({ email: 'd@ewater.services', hd: 'ewater.services' })).cookie;
  const other = (await signIn({ email: 'pat@ewater.services', hd: 'ewater.services' })).cookie;
  const admin = (await signIn({ email: 'rob@ewater.services', hd: 'ewater.services' })).cookie;
  const csrfO = csrfFrom(await page(owner));
  const starts = () => calls.coolify.filter((c) => c.method === 'POST' && c.url.startsWith('/api/v1/applications/app-meter-reader/start')).length;

  assert.match(await page(owner), /Shared storage<\/span><span class="val">off[\s\S]*Turn on shared storage/);
  assert.equal((await post(other, csrfFrom(await page(other)))).status, 403, 'only the owner or an admin');

  // If the database server can't be reached, nothing changes and the owner is told.
  fakePg.down = true;
  let r = await post(owner, csrfO);
  assert.equal(r.status, 400);
  assert.match(await r.text(), /couldn&#39;t reach the database server/);
  assert.equal((await read()).database, undefined);
  fakePg.down = false;

  const before = starts();
  r = await post(owner, csrfO);
  assert.equal(r.status, 303);
  // A database and a login of its own, closed to every other login.
  assert.ok(fakePg.sql.some((q) => /^CREATE ROLE "app_meter_reader" LOGIN PASSWORD '[a-f0-9]{48}' NOSUPERUSER NOCREATEDB NOCREATEROLE/.test(q)));
  assert.ok(fakePg.sql.includes('CREATE DATABASE "app_meter_reader" OWNER "app_meter_reader"'));
  assert.ok(fakePg.sql.includes('REVOKE ALL ON DATABASE "app_meter_reader" FROM PUBLIC'));
  assert.ok(fakePg.sql.includes('REVOKE CONNECT ON DATABASE postgres FROM PUBLIC'));
  // The app gets its address as a setting, and restarts to pick it up.
  const url1 = appEnvs.get('app-meter-reader').DATABASE_URL;
  assert.match(url1, /^postgres:\/\/app_meter_reader:[a-f0-9]{48}@db-server:5432\/app_meter_reader$/);
  assert.ok(await waitFor(async () => starts() === before + 1 && (await read()).status === 'ready'), 'restarted and checked');
  assert.deepEqual({ name: (await read()).database.name, by: (await read()).database.by }, { name: 'app_meter_reader', by: 'd@ewater.services' });
  // The password is in the app's setting only.
  assert.doesNotMatch(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8'), new RegExp(new URL(url1).password));
  const html = await page(owner);
  assert.match(html, /Shared storage<\/span><span class="val">on/);
  assert.doesNotMatch(html, new RegExp(new URL(url1).password));

  // Repair: a new password, the same database.
  r = await post(owner, csrfO);
  assert.equal(r.status, 303);
  assert.ok(fakePg.sql.some((q) => q.startsWith('ALTER ROLE "app_meter_reader" LOGIN PASSWORD')));
  assert.equal(fakePg.sql.filter((q) => q.startsWith('CREATE DATABASE')).length, 1);
  assert.notEqual(appEnvs.get('app-meter-reader').DATABASE_URL, url1);
  assert.ok(await waitFor(async () => (await read()).status === 'ready'));

  // The Admin page shows the server, each app's database and the last backup.
  const adminHtml = await page(admin, '/admin');
  assert.match(adminHtml, /Connected to the database server/);
  assert.match(adminHtml, /<code>app_meter_reader<\/code> 7 MB <span class="meta">· meter-reader<\/span>/);
  assert.match(adminHtml, /pill ok">Last backup success<\/span> <span class="meta">2026-12-10 02:00/);
});

test('shared storage: off until an admin connects a database server', async () => {
  const { createDatabases, databaseName } = await import('../src/databases.js');
  assert.equal(databaseName('tap-placement'), 'app_tap_placement');
  const none = createDatabases({ cfg: { databaseAdminUrl: '' }, coolify: {} });
  assert.equal(none.configured(), false);
  assert.deepEqual(await none.status(), { configured: false });
  await assert.rejects(none.enable({ slug: 'x-app', coolifyUuid: 'u' }), /isn't set up in App Factory yet/);
  assert.equal(await none.lastBackup(), null);
});

test('open paths: the check asks the app itself, with no credentials', async () => {
  const { makeOpenCheck } = await import('../src/provision.js');
  const seen = [];
  const appSrv = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization, cookie: req.headers.cookie });
    if (req.url === '/mcp') { res.writeHead(401, { 'www-authenticate': 'Bearer resource_metadata="https://x/.well-known/oauth-protected-resource"' }); return res.end(); }
    if (req.url === '/.well-known') { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: hello\n\n'); // a stream that never ends must not hang the check
  });
  const url = new URL(await listen(appSrv));
  const check = makeOpenCheck({ appPort: url.port });
  const app = { coolifyUuid: url.hostname, open: { paths: ['/mcp', '/.well-known'] } };
  let r = await check(app);
  assert.equal(r.ok, true);
  assert.deepEqual(r.results.map((x) => x.status), [401, 404]);
  assert.ok(seen.every((q) => !q.auth && !q.cookie));
  app.open.paths = ['/mcp', '/hooks'];
  r = await check(app);
  assert.equal(r.ok, false);
  assert.equal(r.exposed, true);
  assert.match(r.reason, /\/hooks answered 200 to a request with no credentials/);
  // Public metadata under /.well-known may answer 200.
  app.open.paths = ['/.well-known/oauth-authorization-server'];
  assert.equal((await check(app)).ok, true);
  // An app that isn't answering is "can't tell yet", not "exposed".
  appSrv.closeAllConnections();
  await new Promise((done) => appSrv.close(done));
  r = await check(app);
  assert.equal(r.ok, false);
  assert.equal(r.exposed, undefined);
});

test('gate: a public Coolify address added behind App Factory\'s back is removed on Redeploy', async () => {
  const { cookie } = await signIn({ email: 'f@ewater.services', hd: 'ewater.services' });
  const csrf = csrfFrom(await (await fetch(factoryUrl, { headers: { cookie } })).text());
  fqdns.set('app-silent-app', 'https://silent-app.example.com');
  const admin = await signIn({ email: 'rob@ewater.services', hd: 'ewater.services' });
  let page = await (await fetch(`${factoryUrl}/admin`, { headers: { cookie: admin.cookie } })).text();
  assert.match(page, /Not protected<\/span> <b>silent-app<\/b>/);
  const patchesBefore = calls.coolify.filter((c) => c.method === 'PATCH' && c.url.endsWith('/app-silent-app')).length;
  await fetch(`${factoryUrl}/apps/silent-app/redeploy`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf }) });
  assert.ok(await waitFor(async () => fqdns.get('app-silent-app') === ''), 'public address removed');
  assert.ok(calls.coolify.filter((c) => c.method === 'PATCH' && c.url.endsWith('/app-silent-app')).length > patchesBefore);
  assert.ok(await waitFor(async () => JSON.parse(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8')).apps['silent-app'].status === 'ready'));
  page = await (await fetch(`${factoryUrl}/admin`, { headers: { cookie: admin.cookie } })).text();
  assert.match(page, /Protected<\/span> <b>silent-app<\/b>/);
});

test('removing an app deletes its public route', async () => {
  const admin = await signIn({ email: 'rob@ewater.services', hd: 'ewater.services' });
  const csrf = csrfFrom(await (await fetch(factoryUrl, { headers: { cookie: admin.cookie } })).text());
  await fs.access(path.join(traefikDir, 'af-silent-app.yml'));
  await fetch(`${factoryUrl}/apps/silent-app/delete`, { method: 'POST', redirect: 'manual', headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf, confirm: 'silent-app' }) });
  await assert.rejects(fs.access(path.join(traefikDir, 'af-silent-app.yml')));
});

test('removing an app deletes its repo; if GitHub refuses, the app stays listed', async () => {
  const admin = await signIn({ email: 'rob@ewater.services', hd: 'ewater.services' });
  const owner = cfg.githubOwner;
  assert.equal(repos.has(`${owner}/silent-app`), false, 'the repo of the app removed above is gone');
  assert.equal([...repos.keys()].some((k) => k.includes('silent-app')), false, 'and nothing was kept under another name');

  const { createGitHub } = await import('../src/github.js');
  const gh = createGitHub({ githubApiUrl: cfg.githubApiUrl, githubToken: 't' });
  assert.equal(await gh.deleteRepo(owner, 'never-existed'), false, 'a repo already gone is not an error');
  repos.set(`${owner}/locked`, {});
  refuseRepoDelete = true;
  await assert.rejects(gh.deleteRepo(owner, 'locked'), /Administration: read and write/);
  refuseRepoDelete = false;
  assert.equal(await gh.deleteRepo(owner, 'locked'), true);
  assert.equal(repos.has(`${owner}/locked`), false);
});

test('nothing is changed while the proxy folder is not connected', async () => {
  const empty = await fs.mkdtemp(path.join(os.tmpdir(), 'af-empty-'));
  const { createGate } = await import('../src/gate.js');
  const g = createGate({ cfg: { ...cfg, traefikDir: empty }, registry: { get: async () => null, all: async () => [] } });
  assert.match(await g.proxyFolderReady(), /is not mounted from the server/);
  await fs.rm(empty, { recursive: true, force: true });
});

test('changing APPS_DOMAIN moves existing apps to the new address', async () => {
  const { createProvisioner } = await import('../src/provision.js');
  const store = { apps: { demo: { slug: 'demo', url: 'https://demo.164.90.200.203.sslip.io', status: 'ready', coolifyUuid: 'u1', steps: { gated: true, built: true, healthy: true } } } };
  const registry = { all: async () => Object.values(store.apps), get: async (k) => store.apps[k], put: async (a) => { store.apps[a.slug] = a; } };
  const ran = [];
  const p = createProvisioner({ cfg: { ...cfg, appsDomain: 'factory.ewater.services' }, registry, gate: {}, github: {}, coolify: {}, log: { info() {}, error() {} } });
  p.run = (a) => ran.push(a.slug); // the real run is covered above
  await p.resume.call({ run: p.run });
  assert.equal(store.apps.demo.url, 'https://demo.factory.ewater.services');
  assert.equal(store.apps.demo.steps.gated, false);
});

test('editors: owners invite colleagues by eWATER email; access follows once they link GitHub', async () => {
  const form = { 'content-type': 'application/x-www-form-urlencoded' };
  const read = async () => JSON.parse(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8'));
  const page = async (c) => (await fetch(factoryUrl, { headers: { cookie: c } })).text();
  const post = (c, url, fields) => fetch(`${factoryUrl}${url}`, { method: 'POST', redirect: 'manual', headers: { cookie: c, ...form }, body: new URLSearchParams(fields) });

  // Owner creates an app; their GitHub username is remembered.
  const owner = (await signIn({ email: 'owner1@ewater.services', hd: 'ewater.services', name: 'Owner One' })).cookie;
  await linkGh(owner, 'owner-gh');
  let csrfO = csrfFrom(await page(owner));
  await post(owner, '/apps', { csrf: csrfO, name: 'shared-tool', githubUser: 'owner-gh' });
  assert.ok(await waitFor(async () => (await read()).apps['shared-tool']?.status === 'ready'));
  assert.equal((await read()).users['owner1@ewater.services'].githubUser, 'owner-gh');
  assert.equal((await read()).users['owner1@ewater.services'].verified, true);
  assert.match(await page(owner), /GitHub: <b>owner-gh<\/b>/);

  // Only eWATER addresses; Bob hasn't linked GitHub yet, so his invite waits.
  let r = await post(owner, '/apps/shared-tool/editors/add', { csrf: csrfO, email: 'someone@gmail.com' });
  assert.equal(r.status, 400);
  r = await post(owner, '/apps/shared-tool/editors/add', { csrf: csrfO, email: 'Bob@ewater.services' });
  assert.equal(r.status, 200, 'the page says whether Bob was emailed');
  let entry = (await read()).apps['shared-tool'].editors[0];
  assert.equal(entry.email, 'bob@ewater.services');
  assert.equal(entry.status, 'needs-github');
  assert.ok(!calls.github.some((c) => c.url.endsWith('/shared-tool/collaborators/bob-gh')));
  assert.match(await page(owner), /Waiting/);
  assert.match(await page(owner), /mailto:bob%40ewater\.services/);

  // Bob signs in: told he was added, links GitHub, gets repo access.
  const bob = (await signIn({ email: 'bob@ewater.services', hd: 'ewater.services', name: 'Bob B' })).cookie;
  let bobPage = await page(bob);
  assert.match(bobPage, /added as an editor of shared-tool/);
  const csrfB = csrfFrom(bobPage);
  r = await linkGh(bob, 'bob-gh');
  assert.equal(r.status, 303);
  const grant = calls.github.find((c) => c.method === 'PUT' && c.url === '/repos/robhygate72-sys/shared-tool/collaborators/bob-gh');
  assert.ok(grant, 'invited to the repo');
  assert.equal(grant.body.permission, 'push');
  entry = (await read()).apps['shared-tool'].editors[0];
  assert.equal(entry.status, 'invited');
  bobPage = await page(bob);
  assert.doesNotMatch(bobPage, /added as an editor of/);
  assert.match(bobPage, /Apps you can edit/);
  const bobCard = bobPage.split('class="card app"').find((c) => c.includes('shared-tool.apps'));
  assert.match(bobCard, /Build with Claude/);
  assert.doesNotMatch(bobCard, /Add editor/, 'editors cannot manage people');

  // Editors can redeploy but not add people.
  r = await post(bob, '/apps/shared-tool/redeploy', { csrf: csrfB });
  assert.equal(r.status, 303);
  r = await post(bob, '/apps/shared-tool/editors/add', { csrf: csrfB, email: 'eve@ewater.services' });
  assert.equal(r.status, 403);
  assert.ok(await waitFor(async () => (await read()).apps['shared-tool'].status === 'ready'));

  // Other staff can open the app but not change it.
  const carol = (await signIn({ email: 'carol@ewater.services', hd: 'ewater.services' })).cookie;
  const carolPage = await page(carol);
  const carolCard = carolPage.split('class="card app"').find((c) => c.includes('shared-tool.apps'));
  assert.doesNotMatch(carolCard, /Build with Claude/);
  assert.match(carolCard, /ask owner1@ewater\.services to add you as an editor/);
  r = await post(carol, '/apps/shared-tool/redeploy', { csrf: csrfFrom(carolPage) });
  assert.equal(r.status, 403);

  // Owner removes Bob: his GitHub access and any pending invite are taken away.
  csrfO = csrfFrom(await page(owner));
  r = await post(owner, '/apps/shared-tool/editors/remove', { csrf: csrfO, email: 'bob@ewater.services' });
  assert.equal(r.status, 303);
  assert.ok(calls.github.some((c) => c.method === 'DELETE' && c.url === '/repos/robhygate72-sys/shared-tool/collaborators/bob-gh'));
  assert.ok(calls.github.some((c) => c.method === 'DELETE' && c.url === '/repos/robhygate72-sys/shared-tool/invitations/77'));
  assert.equal((await read()).apps['shared-tool'].editors.length, 0);
});

test('Connect GitHub: the link only comes from signing in to GitHub, and one account per person', async () => {
  const mallory = (await signIn({ email: 'mallory@ewater.services', hd: 'ewater.services' })).cookie;
  // No way to just type a username any more.
  let r = await fetch(`${factoryUrl}/me/github`, { method: 'POST', redirect: 'manual', headers: { cookie: mallory, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf: 'x', githubUser: 'bob-gh' }) });
  assert.notEqual(r.status, 303);
  // A callback without the matching state (e.g. a link someone sent you) is refused.
  r = await fetch(`${factoryUrl}/github/callback?code=bob-gh&state=guessed`, { redirect: 'manual', headers: { cookie: mallory } });
  assert.equal(r.status, 400);
  // Bob's GitHub account is already connected to Bob, so it can't be connected to Mallory.
  r = await linkGh(mallory, 'bob-gh');
  assert.equal(r.status, 400);
  assert.match(await r.text(), /already connected to bob@ewater\.services/);
  const users = JSON.parse(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8')).users;
  assert.equal(users['mallory@ewater.services'], undefined);
});

test('review: personal branches, owner approves exactly what goes live, rollback on failure', async () => {
  const form = { 'content-type': 'application/x-www-form-urlencoded' };
  const read = async () => JSON.parse(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8'));
  const page = async (c) => (await fetch(factoryUrl, { headers: { cookie: c } })).text();
  const post = (c, url, fields) => fetch(`${factoryUrl}${url}`, { method: 'POST', redirect: 'manual', headers: { cookie: c, ...form }, body: new URLSearchParams(fields) });
  const card = (html) => html.split('class="card app"').find((c) => c.includes('team-app.apps'));
  const starts = () => calls.coolify.filter((c) => c.method === 'POST' && c.url.startsWith('/api/v1/applications/app-team-app/start')).length;
  const repo = 'team-app';

  const own = (await signIn({ email: 'own2@ewater.services', hd: 'ewater.services' })).cookie;
  await linkGh(own, 'own2-gh');
  let csrfO = csrfFrom(await page(own));
  await post(own, '/apps', { csrf: csrfO, name: 'team-app' });
  assert.ok(await waitFor(async () => (await read()).apps[repo]?.status === 'ready'));
  await post(own, `/apps/${repo}/editors/add`, { csrf: csrfO, email: 'eve@ewater.services' });
  const eve = (await signIn({ email: 'eve@ewater.services', hd: 'ewater.services' })).cookie;
  await linkGh(eve, 'eve-gh');

  // Owner turns review on: Coolify pinned to the live commit, no deploy on push, a branch each.
  const live0 = repoGit(repo).get('main').at(-1);
  assert.match(card(await page(own)), /Review before live<\/span><span class="val">off/);
  await post(own, `/apps/${repo}/review/on`, { csrf: csrfO });
  assert.equal(pinned.get('app-team-app'), live0);
  assert.equal(autoDeploy.get('app-team-app'), false);
  assert.ok(repoGit(repo).has('edit/own2-gh'));
  assert.ok(repoGit(repo).has('edit/eve-gh'));

  // Eve pushes to her branch; someone also pushes straight to main. Neither goes live.
  const startsBefore = starts();
  const eveSha = push(repo, 'edit/eve-gh');
  const sneaky = push(repo, 'main');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(starts(), startsBefore, 'pushes do not deploy');
  assert.equal(pinned.get('app-team-app'), live0);

  // Eve sees her branch and that it's waiting; she can't approve it herself.
  const evePage = await page(eve);
  assert.match(card(evePage), /Your branch is <code>edit\/eve-gh<\/code>/);
  assert.match(card(evePage), /Waiting for the owner/);
  assert.doesNotMatch(card(evePage), /Approve &amp; go live/);
  let r = await post(eve, `/apps/${repo}/review/approve`, { csrf: csrfFrom(evePage), branch: 'edit/eve-gh' });
  assert.equal(r.status, 403);

  // Owner sees it and approves: exactly Eve's commit is built, checked, then made live.
  const ownCard = card(await page(own));
  assert.match(ownCard, /edit\/eve-gh/);
  assert.match(ownCard, /eve@ewater\.services/);
  assert.match(ownCard, /<b>main<\/b>[\s\S]*Pushed straight to main/, 'a push to main shows as waiting, not as nothing');
  assert.match(ownCard, /Approve &amp; go live/);
  csrfO = csrfFrom(await page(own));
  r = await post(own, `/apps/${repo}/review/approve`, { csrf: csrfO, branch: 'edit/eve-gh' });
  assert.equal(r.status, 303);
  assert.ok(await waitFor(async () => (await read()).apps[repo].review.liveSha === eveSha, 4000), 'Eve\'s change is live');
  assert.equal(pinned.get('app-team-app'), eveSha);
  assert.equal(starts(), startsBefore + 1, 'one build for the approval');
  assert.equal(repoGit(repo).get('main').at(-1), eveSha, 'main now matches live');
  const rescued = [...repoGit(repo).keys()].find((k) => k.startsWith('rescued/'));
  assert.ok(rescued && repoGit(repo).get(rescued).includes(sneaky), 'the unapproved main commit is kept safe, not lost');
  assert.equal((await read()).apps[repo].review.history[0].by, 'own2@ewater.services');

  // The owner's own branch is now out of date: it must be brought up to date first.
  push(repo, 'edit/own2-gh');
  assert.match(card(await page(own)), /Out of date/);
  r = await post(own, `/apps/${repo}/review/approve`, { csrf: csrfO, branch: 'edit/own2-gh' });
  assert.equal(r.status, 400);
  assert.match(await r.text(), /missing changes that are already live/);
  r = await post(own, `/apps/${repo}/review/update`, { csrf: csrfO, branch: 'edit/own2-gh' });
  assert.equal(r.status, 303);
  r = await post(own, `/apps/${repo}/review/approve`, { csrf: csrfO, branch: 'edit/own2-gh' });
  assert.equal(r.status, 303);
  const ownLive = repoGit(repo).get('edit/own2-gh').at(-1);
  assert.ok(await waitFor(async () => (await read()).apps[repo].review.liveSha === ownLive, 4000));

  // A change that breaks the app is rolled back: the previous version goes live again.
  push(repo, 'edit/eve-gh'); await post(own, `/apps/${repo}/review/update`, { csrf: csrfO, branch: 'edit/eve-gh' });
  const bad = push(repo, 'edit/eve-gh', 'bad');
  r = await post(own, `/apps/${repo}/review/approve`, { csrf: csrfO, branch: 'edit/eve-gh' });
  assert.equal(r.status, 303);
  assert.ok(await waitFor(async () => {
    const a = (await read()).apps[repo];
    return a.status === 'ready' && /previous version was put back/.test(a.error || '');
  }, 6000), 'rolled back');
  assert.equal(pinned.get('app-team-app'), ownLive);
  assert.equal((await read()).apps[repo].review.liveSha, ownLive);
  assert.notEqual(repoGit(repo).get('main').at(-1), bad);

  // Turning review off goes back to deploying main on push.
  await post(own, `/apps/${repo}/review/off`, { csrf: csrfFrom(await page(own)) });
  assert.equal(pinned.get('app-team-app'), 'HEAD');
  assert.equal(autoDeploy.get('app-team-app'), true);
});

test('Connect GitHub also invites the person to the organisation as a member', async () => {
  const mem = (login) => calls.github.filter((c) => c.url === `/orgs/robhygate72-sys/memberships/${login}`);
  const at = calls.github.length;
  const since = (login, method) => calls.github.slice(at).filter((c) => c.method === method && c.url === `/orgs/robhygate72-sys/memberships/${login}`);

  // Someone new connects: checked first, then invited as an ordinary member.
  const nia = await signIn({ email: 'nia@ewater.services', hd: 'ewater.services' });
  let r = await linkGh(nia.cookie, 'nia-gh');
  assert.equal(r.status, 303);
  assert.equal(since('nia-gh', 'GET').length, 1);
  const put = since('nia-gh', 'PUT');
  assert.equal(put.length, 1);
  assert.equal(put[0].body.role, 'member');
  let home = await (await fetch(`${factoryUrl}/`, { headers: { cookie: nia.cookie } })).text();
  assert.match(home, /https:\/\/github\.com\/orgs\/robhygate72-sys\/invitation/, 'shows where to accept the invitation');

  // An existing owner connects: left exactly as they are, never re-invited as a member.
  orgState.members.set('boss-gh', { state: 'active', role: 'admin' });
  const boss = await signIn({ email: 'boss@ewater.services', hd: 'ewater.services' });
  await linkGh(boss.cookie, 'boss-gh');
  assert.equal(since('boss-gh', 'PUT').length, 0);
  assert.equal(orgState.members.get('boss-gh').role, 'admin');
  home = await (await fetch(`${factoryUrl}/`, { headers: { cookie: boss.cookie } })).text();
  assert.doesNotMatch(home, /Accept your invitation/);

  // The token can't manage members: connecting still works, and the Admin page says what to fix.
  orgState.forbidden = true;
  const omar = await signIn({ email: 'omar@ewater.services', hd: 'ewater.services' });
  r = await linkGh(omar.cookie, 'omar-gh');
  assert.equal(r.status, 303);
  assert.match(r.headers.get('location'), /linked=1/);
  const admin = await signIn({ email: 'rob@ewater.services', hd: 'ewater.services' });
  let page = await (await fetch(`${factoryUrl}/admin`, { headers: { cookie: admin.cookie } })).text();
  assert.match(page, /Not added<\/span> <b>omar-gh<\/b>/);
  assert.match(page, /Members: read and write/);
  assert.match(page, /Base permissions/, 'warns that members can read every repo');

  // Once the permission is there, opening the Admin page catches people up.
  orgState.forbidden = false;
  orgState.base = 'none';
  page = await (await fetch(`${factoryUrl}/admin`, { headers: { cookie: admin.cookie } })).text();
  assert.match(page, /Invited, not accepted yet<\/span> <b>omar-gh<\/b>/);
  assert.match(page, /Member<\/span> <b>boss-gh<\/b>/);
  assert.doesNotMatch(page, /Base permissions/);
  assert.ok(mem('omar-gh').some((c) => c.method === 'PUT'));
});

test('progress wording while an app is being made never names the tools underneath', async () => {
  const { progress } = await import('../src/views.js');
  const seen = new Set();
  for (const status of ['queued', 'provisioning', 'building', 'checking']) {
    for (let i = 0; i < 8; i++) {
      const note = progress({ name: 'Dance <b>', status }, i * 8000);
      assert.ok(note.includes('Dance &lt;b&gt;'), `${status}: says which app, safely`);
      assert.doesNotMatch(note, /coolify|github|docker|\brepo\b/i, `${status}: ${note}`);
      if (status === 'building') { seen.add(note); assert.match(note, /takes a few minutes/); }
    }
  }
  assert.equal(seen.size, 8, 'the building line changes as the page reloads');
  assert.equal(progress({ name: 'Dance', status: 'ready' }), '');
});

test('Build with Claude opens Claude with the repo picked and the app described', async () => {
  const { claudeLink, claudePrompt } = await import('../src/views.js');
  const cfg = { githubOwner: 'Ewater-app-factory', publicUrl: 'https://factory.test' };
  const app = { name: 'A-test-app', repo: 'a-test-app', url: 'https://a-test-app.apps.test', description: 'Animate a dancing happy man & "friends"' };

  const u = new URL(claudeLink(app, { cfg, branch: '' }));
  assert.equal(u.origin + u.pathname, 'https://claude.ai/code');
  assert.equal(u.searchParams.get('repositories'), 'Ewater-app-factory/a-test-app');
  const prompt = u.searchParams.get('prompt');
  assert.equal(prompt, claudePrompt(app, { cfg, branch: '' }), 'the message survives the link intact');
  assert.match(prompt, /Animate a dancing happy man & "friends"/);
  assert.match(prompt, /A-test-app/);
  assert.match(prompt, /read APP\.md and CLAUDE\.md/);
  assert.match(prompt, /push it to main/);
  assert.doesNotMatch(claudeLink(app, { cfg, branch: '' }), /\+/, 'spaces are %20, never +');

  // With review on, Claude is told to use the person's own branch.
  const reviewed = claudePrompt({ ...app, review: { enabled: true } }, { cfg, branch: 'edit/amina-ew' });
  assert.match(reviewed, /my branch edit\/amina-ew, not to main/);
  assert.doesNotMatch(reviewed, /push it to main\./);
  // No description: Claude asks instead of guessing.
  assert.match(claudePrompt({ ...app, description: '' }, { cfg }), /ask me what it should do/);

  // The button on a real card carries the link.
  const { cookie } = await signIn({ email: 'd@ewater.services', hd: 'ewater.services' });
  const home = await (await fetch(`${factoryUrl}/`, { headers: { cookie } })).text();
  const href = home.match(/href="(https:\/\/claude\.ai\/code\?[^"]+)"[^>]*>Build with Claude/)?.[1];
  assert.ok(href, 'the button links to Claude with a query');
  const real = new URL(href.replace(/&amp;/g, '&'));
  assert.equal(real.searchParams.get('repositories'), 'robhygate72-sys/meter-reader');
  assert.match(real.searchParams.get('prompt'), /meter-reader/i);
});

// ---- The connector: an AI tool signs in as a person and works through /mcp ----
const { createHash, randomBytes } = await import('node:crypto');
const REDIRECT = 'https://ai.example/callback';

// Goes through the whole connect flow for a signed-in person; returns the tool's tokens.
async function connectTool(cookie, { name = 'Test AI' } = {}) {
  const reg = await fetch(`${factoryUrl}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT] }) });
  assert.equal(reg.status, 201);
  const client = await reg.json();
  const verifier = randomBytes(32).toString('base64url');
  const q = new URLSearchParams({ client_id: client.client_id, redirect_uri: REDIRECT, response_type: 'code', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 'st8', resource: `${factoryUrl}/mcp` });
  const page = await fetch(`${factoryUrl}/oauth/authorize?${q}`, { headers: { cookie }, redirect: 'manual' });
  assert.equal(page.status, 200);
  const html = await page.text();
  const allow = await fetch(`${factoryUrl}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...Object.fromEntries(q), csrf: csrfFrom(html), decision: 'allow' }) });
  assert.equal(allow.status, 303);
  const back = new URL(allow.headers.get('location'));
  assert.equal(back.origin + back.pathname, REDIRECT);
  assert.equal(back.searchParams.get('state'), 'st8');
  const exchange = (v) => fetch(`${factoryUrl}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: back.searchParams.get('code'), client_id: client.client_id, redirect_uri: REDIRECT, code_verifier: v }) });
  const tok = await exchange(verifier);
  assert.equal(tok.status, 200);
  return { client, html, verifier, exchange, ...(await tok.json()) };
}
const rpc = async (token, method, params, id = 1) => {
  const r = await fetch(`${factoryUrl}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  return { status: r.status, headers: r.headers, json: r.status === 200 ? await r.json() : null };
};
// Calls one tool; returns its answer, or { error } with the message the AI would see.
const tool = async (token, name, args = {}) => {
  const { json } = await rpc(token, 'tools/call', { name, arguments: args });
  const text = json.result.content[0].text;
  return json.result.isError ? { error: text } : JSON.parse(text);
};
const ready = (token, app) => waitFor(async () => (await tool(token, 'get_app', { app })).state === 'ready', 5000);

test('the connector refuses anyone who has not signed in, and says where to sign in', async () => {
  const r = await fetch(`${factoryUrl}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate'), new RegExp(`resource_metadata="${factoryUrl}/.well-known/oauth-protected-resource/mcp"`));
  const res = await (await fetch(`${factoryUrl}/.well-known/oauth-protected-resource/mcp`)).json();
  assert.equal(res.resource, `${factoryUrl}/mcp`);
  assert.deepEqual(res.authorization_servers, [factoryUrl]);
  const meta = await (await fetch(`${factoryUrl}/.well-known/oauth-authorization-server`)).json();
  assert.equal(meta.authorization_endpoint, `${factoryUrl}/oauth/authorize`);
  assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
  assert.equal((await fetch(`${factoryUrl}/mcp`)).status, 405, 'only POST');

  // A website session cookie is not a connector token.
  const me = await signIn({ email: 'dana@ewater.services', hd: 'ewater.services' });
  const asCookie = await rpc(me.cookie.split('=')[1], 'tools/list');
  assert.equal(asCookie.status, 401);
  assert.match(asCookie.headers.get('www-authenticate'), /error="invalid_token"/);

  // Asked to connect while signed out: sent to eWATER sign-in, then back to the question.
  const out = await fetch(`${factoryUrl}/oauth/authorize?client_id=x`, { redirect: 'manual' });
  assert.equal(out.status, 303);
  assert.equal(out.headers.get('location'), `/auth/login?next=${encodeURIComponent('/oauth/authorize?client_id=x')}`);
  // An unknown tool, or a return address it didn't register, never gets a redirect.
  const unknown = await fetch(`${factoryUrl}/oauth/authorize?client_id=nope&redirect_uri=https://evil.example/`, { headers: { cookie: me.cookie }, redirect: 'manual' });
  assert.equal(unknown.status, 400);
  const bad = await fetch(`${factoryUrl}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://evil.example/cb'] }) });
  assert.equal(bad.status, 400, 'plain http is only allowed on localhost');
});

test('connecting an AI tool needs the person to tap Allow, and the code works once with the right proof', async () => {
  const me = await signIn({ email: 'dana@ewater.services', hd: 'ewater.services' });
  const t = await connectTool(me.cookie, { name: 'Claude <b>' });
  assert.match(t.html, /Connect Claude &lt;b&gt;\?/, 'the tool\'s name is shown, escaped');
  assert.match(t.html, /dana@ewater\.services/);
  assert.match(t.html, /ai\.example/);
  assert.equal(t.token_type, 'Bearer');
  assert.equal((await t.exchange(t.verifier)).status, 400, 'a code can\'t be used twice');

  // A wrong proof is refused; so is tapping Cancel; so is a forged form.
  const reg = await (await fetch(`${factoryUrl}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [REDIRECT] }) })).json();
  const q = { client_id: reg.client_id, redirect_uri: REDIRECT, response_type: 'code', code_challenge: createHash('sha256').update('right-verifier-right-verifier-right-verifier').digest('base64url'), code_challenge_method: 'S256' };
  const post = (extra) => fetch(`${factoryUrl}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { cookie: me.cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...q, ...extra }) });
  assert.equal((await post({ csrf: 'forged', decision: 'allow' })).status, 403);
  const csrf = csrfFrom(t.html);
  const denied = new URL((await post({ csrf, decision: 'deny' })).headers.get('location'));
  assert.equal(denied.searchParams.get('error'), 'access_denied');
  const code = new URL((await post({ csrf, decision: 'allow' })).headers.get('location')).searchParams.get('code');
  const wrong = await fetch(`${factoryUrl}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: REDIRECT, code_verifier: 'wrong-verifier-wrong-verifier-wrong-verifier-x' }) });
  assert.equal(wrong.status, 400);
  // No PKCE at all: sent back with an error, no Allow page.
  const noPkce = await fetch(`${factoryUrl}/oauth/authorize?${new URLSearchParams({ client_id: reg.client_id, redirect_uri: REDIRECT, response_type: 'code' })}`, { headers: { cookie: me.cookie }, redirect: 'manual' });
  assert.equal(new URL(noPkce.headers.get('location')).searchParams.get('error'), 'invalid_request');

  // Refresh tokens work once each.
  const refresh = (rt) => fetch(`${factoryUrl}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: rt, client_id: t.client.client_id }) });
  const again = await refresh(t.refresh_token);
  assert.equal(again.status, 200);
  assert.equal((await refresh(t.refresh_token)).status, 400);
  assert.equal((await rpc((await again.json()).access_token, 'ping')).status, 200);
});

test('an AI tool can make an app, change its code, watch the build and configure it', async () => {
  const me = await signIn({ email: 'dana@ewater.services', hd: 'ewater.services', name: 'Dana Diver' });
  const t = await connectTool(me.cookie);
  const T = t.access_token;

  const init = await rpc(T, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } });
  assert.equal(init.json.result.protocolVersion, '2025-06-18');
  assert.equal(init.json.result.serverInfo.name, 'ewater-app-factory');
  assert.match(init.json.result.instructions, /read APP\.md and CLAUDE\.md/);
  assert.equal((await rpc(T, 'notifications/initialized', undefined, null)).status, 202);
  const list = (await rpc(T, 'tools/list')).json.result.tools;
  assert.deepEqual(list.map((x) => x.name), ['whoami', 'list_guidance', 'read_guidance', 'list_apps', 'create_app', 'get_app', 'list_files', 'read_file', 'write_files', 'deploy', 'get_build_status', 'fetch_app_path', 'get_app_logs', 'set_access', 'add_editor', 'remove_editor', 'set_own_web_address', 'move_own_web_address', 'list_messages', 'post_message', 'set_review', 'enable_storage', 'list_changes', 'get_change', 'update_change', 'combine_changes', 'approve_change', 'reject_change', 'get_factory_status', 'send_feedback', 'list_requests', 'get_request', 'reply_request', 'update_request', 'build_android_app', 'get_android_app', 'list_settings', 'request_secret', 'set_setting']);
  assert.ok(list.every((x) => x.inputSchema.type === 'object' && x.description.length > 20));
  assert.equal(list.find((x) => x.name === 'read_file').annotations.readOnlyHint, true);
  assert.equal(list.some((x) => /delete|remove_app|open_path/.test(x.name)), false, 'removing an app and opening paths stay on the website');
  assert.equal(list.find((x) => x.name === 'reject_change').annotations.destructiveHint, true);

  const who = await tool(T, 'whoami');
  assert.equal(who.email, 'dana@ewater.services');
  assert.equal(who.admin, false);
  assert.equal(who.github_account, null);

  // No GitHub account needed through the connector.
  const made = await tool(T, 'create_app', { name: 'Pump Log', description: 'Log pump faults' });
  assert.equal(made.app, 'pump-log');
  assert.equal(made.url, 'https://pump-log.apps.ewater.services');
  assert.match((await tool(T, 'create_app', { name: 'Pump Log' })).error, /already an app called pump-log/);
  assert.match((await tool(T, 'create_app', { name: 'admin' })).error, /./);
  assert.ok(await ready(T, 'pump-log'), 'the app reaches ready');
  const app = await tool(T, 'get_app', { app: 'pump-log' });
  assert.equal(app.your_role, 'owner');
  assert.equal(app.your_changes_go_to, 'main');
  assert.equal(app.review_before_live, false);

  // Files: list, read, write several at once, delete.
  const files = await tool(T, 'list_files', { app: 'pump-log', folder: 'src' });
  assert.deepEqual(files.files.map((f) => f.path), ['src/server.js']);
  assert.match((await tool(T, 'read_file', { app: 'pump-log', path: 'APP.md' })).content, /Read me first/);
  assert.match((await tool(T, 'read_file', { app: 'pump-log', path: 'nope.txt' })).error, /no file/);
  const saved = await tool(T, 'write_files', { app: 'pump-log', message: 'Add the fault form', files: [{ path: 'src/server.js', content: 'console.log("v2")\n' }, { path: 'public/logo.png', content: Buffer.from([0, 1, 2]).toString('base64'), encoding: 'base64' }], delete: ['Dockerfile'] });
  assert.equal(saved.saved, true);
  assert.equal(saved.branch, 'main');
  assert.match(saved.next, /get_build_status/);
  const head = repoGit('pump-log').get('main').at(-1);
  assert.ok(head.startsWith('conn'), 'main moved to the new commit');
  const info = commitInfo.get(head);
  assert.match(info.message, /^Add the fault form\n\nSaved by Dana Diver through the App Factory connector \(Test AI\)/);
  assert.equal(info.author.name, 'Dana Diver');
  assert.doesNotMatch(JSON.stringify(info), /dana@ewater/, 'the person\'s email is not written into the commit');
  assert.equal((await tool(T, 'read_file', { app: 'pump-log', path: 'src/server.js' })).content, 'console.log("v2")\n');
  assert.deepEqual(Object.keys(filesAt('pump-log', 'main')).sort(), ['APP.md', 'public/logo.png', 'src/server.js']);
  assert.match((await tool(T, 'read_file', { app: 'pump-log', path: 'public/logo.png' })).error, /not a text file/);
  assert.equal((await tool(T, 'write_files', { app: 'pump-log', message: 'same', files: [{ path: 'src/server.js', content: 'console.log("v2")\n' }] })).saved, false);
  assert.match((await tool(T, 'write_files', { app: 'pump-log', message: 'x', delete: ['gone.txt'] })).error, /GitHub refused/);
  for (const path of ['../etc/passwd', '/abs', '.git/config', '.github/workflows/ci.yml', 'a//b', '']) {
    assert.match((await tool(T, 'write_files', { app: 'pump-log', message: 'x', files: [{ path, content: 'x' }] })).error, /valid file path|\.git|workflow/, path);
  }
  assert.match((await tool(T, 'write_files', { app: 'pump-log', message: 'x', files: [{ path: 'big.txt', content: 'x'.repeat(600 * 1024) }] })).error, /over 512 KB/);
  assert.match((await tool(T, 'write_files', { app: 'pump-log', message: '', files: [{ path: 'a', content: 'x' }] })).error, /message/);

  // Build log (hidden lines left out) and app logs (passwords hidden).
  const build = await tool(T, 'get_build_status', { app: 'pump-log' });
  assert.equal(build.builds[0].state, 'finished');
  assert.equal(build.latest_saved_change, head.slice(0, 7));
  assert.match(build.newest_build_log, /npm ERR! missing script: build/);
  assert.doesNotMatch(build.newest_build_log, /secret step/);
  const logs = await tool(T, 'get_app_logs', { app: 'pump-log', lines: 50 });
  assert.match(logs.logs, /postgres:\/\/app_x:\*\*\*@db-server/);
  assert.doesNotMatch(logs.logs, /s3cretpw/);
  assert.match(logs.logs, /50 lines asked/);

  // Configure: access, settings, storage, redeploy.
  assert.match((await tool(T, 'set_access', { app: 'pump-log', mode: 'selected', emails: ['someone@gmail.com'] })).error, /./);
  const acc = await tool(T, 'set_access', { app: 'pump-log', mode: 'selected', emails: ['eve@ewater.services'] });
  assert.deepEqual(acc.people, ['dana@ewater.services', 'eve@ewater.services']);
  assert.equal((await tool(T, 'set_access', { app: 'pump-log', mode: 'all' })).who_can_open, 'all');
  assert.match((await tool(T, 'set_setting', { app: 'pump-log', name: 'DATABASE_URL', value: 'x' })).error, /set by App Factory/);
  assert.match((await tool(T, 'set_setting', { app: 'pump-log', name: 'lower', value: 'x' })).error, /upper-case/);
  const set = await tool(T, 'set_setting', { app: 'pump-log', name: 'MAPS_KEY', value: 'abc123' });
  assert.equal(set.saved, true);
  assert.equal(appEnvs.get('app-pump-log').MAPS_KEY, 'abc123');
  assert.ok(await ready(T, 'pump-log'));
  const names = await tool(T, 'list_settings', { app: 'pump-log' });
  assert.deepEqual(names.settings, ['AF_IDENTITY_SECRET', 'MAPS_KEY']);
  assert.doesNotMatch(JSON.stringify(names), /abc123|hidden/);
  // A secret asked for from the app's card: the owner types it there, and it never comes back to the AI.
  const ask = await tool(T, 'request_secret', { app: 'pump-log', name: 'STRIPE_KEY', reason: 'Takes card payments. Create a key in Stripe.' });
  assert.equal(ask.requested, true);
  assert.match((await tool(T, 'request_secret', { app: 'pump-log', name: 'PORT', reason: 'x' })).error, /set by App Factory/);
  assert.deepEqual((await tool(T, 'list_settings', { app: 'pump-log' })).secrets_waiting_for_owner, ['STRIPE_KEY']);
  const card = await (await fetch(factoryUrl, { headers: { cookie: me.cookie } })).text();
  assert.match(card, /Waiting for you/);
  assert.match(card, /type="password" name="value"/);
  const csrfD = csrfFrom(card);
  const putSecret = (fields, cookie = me.cookie) => fetch(`${factoryUrl}/apps/pump-log/secrets`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf: csrfD, ...fields }) });
  for (const bad of [{ name: 'lower', value: 'x' }, { name: 'PORT', value: 'x' }, { name: 'STRIPE_KEY', value: '' }, { name: 'STRIPE_KEY', value: 'a\nb' }]) assert.equal((await putSecret(bad)).status, 400);
  assert.equal(appEnvs.get('app-pump-log').STRIPE_KEY, undefined);
  const savedSecret = await putSecret({ name: 'STRIPE_KEY', value: 'sk_live_secret1' });
  const savedHtml = await savedSecret.text();
  assert.equal(savedSecret.status, 200);
  assert.match(savedHtml, /STRIPE_KEY is saved on/);
  assert.equal(appEnvs.get('app-pump-log').STRIPE_KEY, 'sk_live_secret1');
  assert.doesNotMatch(savedHtml, /sk_live_secret1/);
  assert.doesNotMatch(await fs.readFile(path.join(dataDir, 'apps.json'), 'utf8'), /sk_live_secret1/);
  const afterSecret = await tool(T, 'list_settings', { app: 'pump-log' });
  assert.equal(afterSecret.secrets_waiting_for_owner, undefined);
  assert.ok(afterSecret.settings.includes('STRIPE_KEY'));
  assert.doesNotMatch(JSON.stringify(afterSecret), /sk_live_secret1/);
  // The secrets page: every secret, which ones the code uses, save-all, and remove only the unused.
  await tool(T, 'set_setting', { app: 'pump-log', name: 'OLD_TOKEN', value: 'old-token-value' });
  await tool(T, 'write_files', { app: 'pump-log', message: 'Use the keys', files: [{ path: 'src/pay.js', content: 'const k = process.env.STRIPE_KEY;\nconst m = process.env.MAPS_KEY;\n' }] });
  const pageRes = await fetch(`${factoryUrl}/apps/pump-log/secrets`, { headers: { cookie: me.cookie } });
  const pageHtml = await pageRes.text();
  assert.equal(pageRes.status, 200);
  assert.match(pageHtml, /STRIPE_KEY<\/b> <span class="pill ok">Used in code/);
  assert.match(pageHtml, /OLD_TOKEN<\/b> <span class="pill warn">Not used in code/);
  assert.match(pageHtml, /Set by App Factory/);
  assert.doesNotMatch(pageHtml, /sk_live_secret1|old-token-value/);
  assert.doesNotMatch(pageHtml, /form="rm-STRIPE_KEY"/);
  assert.match(pageHtml, /form="rm-OLD_TOKEN"/);
  // Any Save saves every box that has a value; blank boxes are left alone.
  const saveAll = await putSecret({ v_STRIPE_KEY: 'sk_live_secret2', v_MAPS_KEY: 'maps2', v_OLD_TOKEN: '', new_name: 'EXTRA_KEY', new_value: 'extra1' });
  assert.equal(saveAll.status, 200);
  assert.match(await saveAll.text(), /Saved STRIPE_KEY, MAPS_KEY, EXTRA_KEY on/);
  assert.deepEqual([appEnvs.get('app-pump-log').STRIPE_KEY, appEnvs.get('app-pump-log').MAPS_KEY, appEnvs.get('app-pump-log').EXTRA_KEY, appEnvs.get('app-pump-log').OLD_TOKEN], ['sk_live_secret2', 'maps2', 'extra1', 'old-token-value']);
  assert.equal((await putSecret({ v_STRIPE_KEY: 'fine', v_MAPS_KEY: 'a\nb' })).status, 400);
  assert.equal(appEnvs.get('app-pump-log').STRIPE_KEY, 'sk_live_secret2', 'one bad value saves nothing');
  const removeSecret = (name) => fetch(`${factoryUrl}/apps/pump-log/secrets/remove`, { method: 'POST', redirect: 'manual', headers: { cookie: me.cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf: csrfD, name }) });
  const keepUsed = await removeSecret('STRIPE_KEY');
  assert.equal(keepUsed.status, 400);
  assert.match(await keepUsed.text(), /used in .*code, so it was kept/);
  assert.equal((await removeSecret('PORT')).status, 400);
  const gone = await removeSecret('OLD_TOKEN');
  assert.equal(gone.status, 200);
  assert.equal(appEnvs.get('app-pump-log').OLD_TOKEN, undefined);
  assert.equal(appEnvs.get('app-pump-log').STRIPE_KEY, 'sk_live_secret2');
  assert.ok(await ready(T, 'pump-log'));
  const store = await tool(T, 'enable_storage', { app: 'pump-log' });
  assert.equal(store.shared_storage, 'on');
  assert.match(appEnvs.get('app-pump-log').DATABASE_URL, /^postgres:\/\/app_pump_log:/);
  assert.ok(await ready(T, 'pump-log'));
  const before = deployments.get('app-pump-log').length;
  assert.equal((await tool(T, 'deploy', { app: 'pump-log' })).started, true);
  assert.ok(await waitFor(() => deployments.get('app-pump-log').length === before + 1));
  assert.ok(await ready(T, 'pump-log'));

  // Review on: changes go to the person's own branch and main stays as it is.
  const rev = await tool(T, 'set_review', { app: 'pump-log', on: true });
  assert.equal(rev.your_changes_go_to, 'edit/dana');
  const mainBefore = repoGit('pump-log').get('main').at(-1);
  const held = await tool(T, 'write_files', { app: 'pump-log', message: 'Try a new colour', files: [{ path: 'src/style.css', content: 'body{color:teal}' }] });
  assert.equal(held.branch, 'edit/dana');
  assert.match(held.next, /not live yet\. To publish it: approve_change/);
  assert.equal(repoGit('pump-log').get('main').at(-1), mainBefore);
  assert.equal((await tool(T, 'read_file', { app: 'pump-log', path: 'src/style.css' })).content, 'body{color:teal}', 'reads come from the person\'s own branch');
  assert.match((await tool(T, 'read_file', { app: 'pump-log', path: 'src/style.css', branch: 'main' })).error, /no file/);
  const waiting = (await tool(T, 'get_app', { app: 'pump-log' })).waiting_for_review;
  assert.equal(waiting[0].branch, 'edit/dana');
  assert.match((await tool(T, 'nope')).error, /no tool called/);

  // Editors from the connector: added (and told), refused if they can't sign in, removed.
  let ed = await tool(T, 'add_editor', { app: 'pump-log', email: 'Rob@ewater.services' });
  assert.deepEqual(ed.editors, ['rob@ewater.services']);
  assert.match((await tool(T, 'add_editor', { app: 'pump-log', email: 'someone@gmail.com' })).error, /can be added/);
  ed = await tool(T, 'remove_editor', { app: 'pump-log', email: 'rob@ewater.services' });
  assert.deepEqual(ed.editors, []);

  // Everything chosen at creation: access and editors at once, review as soon as it's set up.
  const tank = await tool(T, 'create_app', { name: 'Tank Check', description: 'Tank levels', who_can_open: 'selected', people: ['pat@ewater.services'], editors: ['eve@ewater.services', 'someone@gmail.com'], review_before_live: true });
  assert.equal(tank.configured.who_can_open, 'selected');
  assert.deepEqual(tank.configured.editors, ['eve@ewater.services']);
  assert.match(tank.not_done.join(' '), /can be added/, 'a refused editor is reported, and the app is still made');
  assert.deepEqual(tank.configured.when_setup_finishes, ['review before live turns on']);
  assert.ok(await ready(T, 'tank-check'));
  assert.ok(await waitFor(async () => (await tool(T, 'get_app', { app: 'tank-check' })).review_before_live === true, 5000), 'review turns on when setup finishes');
  const tc = await tool(T, 'get_app', { app: 'tank-check' });
  assert.deepEqual(tc.editors, ['eve@ewater.services']);
  assert.deepEqual(tc.people_who_can_open, ['dana@ewater.services', 'pat@ewater.services']);
  const dom = await tool(T, 'set_own_web_address', { app: 'tank-check', domain: 'tanks.example.invalid' });
  assert.equal(dom.own_web_address, 'https://tanks.example.invalid');
  assert.match(dom.note, /CNAME/, 'says what DNS record to add');
  assert.equal((await tool(T, 'set_own_web_address', { app: 'tank-check', domain: '' })).own_web_address, null);
});

test('through the connector a person can do only what they could do on the website', async () => {
  const dana = await connectTool((await signIn({ email: 'dana@ewater.services', hd: 'ewater.services' })).cookie);
  const eve = await connectTool((await signIn({ email: 'eve@ewater.services', hd: 'ewater.services' })).cookie);
  const rob = await connectTool((await signIn({ email: 'rob@ewater.services', hd: 'ewater.services' })).cookie);
  const D = dana.access_token; const E = eve.access_token; const R = rob.access_token;

  // Someone who isn't the owner or an editor can see an open app, and nothing more.
  assert.equal((await tool(E, 'get_app', { app: 'pump-log' })).your_role, 'viewer');
  assert.equal((await tool(E, 'get_app', { app: 'pump-log' })).repo, undefined);
  for (const [name, args] of [['read_file', { path: 'APP.md' }], ['list_files', {}], ['write_files', { message: 'x', files: [{ path: 'a', content: 'b' }] }], ['deploy', {}], ['get_app_logs', {}], ['get_build_status', {}], ['list_settings', {}]]) {
    assert.match((await tool(E, name, { app: 'pump-log', ...args })).error, /owner .* editors or an admin/, name);
  }
  for (const [name, args] of [['set_access', { mode: 'all' }], ['enable_storage', {}], ['set_review', { on: false }], ['set_setting', { name: 'A', value: 'b' }]]) {
    assert.match((await tool(E, name, { app: 'pump-log', ...args })).error, /Only Pump Log's owner/, name);
  }

  // A limited app isn't there at all for people who can't open it.
  await tool(D, 'set_access', { app: 'pump-log', mode: 'owner' });
  assert.match((await tool(E, 'get_app', { app: 'pump-log' })).error, /no app called "pump-log"/);
  assert.equal((await tool(E, 'list_apps')).apps.some((a) => a.app === 'pump-log'), false);
  // An admin can still see and debug it, but can't decide what goes live on it.
  assert.equal((await tool(R, 'get_app', { app: 'pump-log' })).your_role, 'admin');
  assert.match((await tool(R, 'get_app_logs', { app: 'pump-log' })).logs, /listening/);
  assert.match((await tool(R, 'set_review', { app: 'pump-log', on: false })).error, /because access to the app is limited/);
  assert.match((await tool(R, 'set_setting', { app: 'pump-log', name: 'A', value: 'b' })).error, /because access to the app is limited/);
  await tool(D, 'set_access', { app: 'pump-log', mode: 'all' });

  // The website lists the connection, and Disconnect ends it at once.
  const me = await signIn({ email: 'eve@ewater.services', hd: 'ewater.services' });
  const home = await (await fetch(factoryUrl, { headers: { cookie: me.cookie } })).text();
  assert.match(home, new RegExp(`<code[^>]*>${factoryUrl}/mcp</code>`));
  assert.match(home, /AI connected[\s\S]*<b>Test AI<\/b>/);
  const off = await fetch(`${factoryUrl}/connector/disconnect`, { method: 'POST', headers: { cookie: me.cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf: csrfFrom(home) }) });
  assert.match(await off.text(), /disconnected/);
  assert.equal((await rpc(E, 'tools/list')).status, 401, 'the token stops working straight away');
  const refresh = await fetch(`${factoryUrl}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: eve.refresh_token, client_id: eve.client.client_id }) });
  assert.equal(refresh.status, 400);
  assert.equal((await rpc(D, 'ping')).status, 200, 'other people stay connected');
});

test('someone who has never opened App Factory can connect an AI tool and make an app', async () => {
  // The AI tool sends them straight to the connect address; they have no session.
  const reg = await (await fetch(`${factoryUrl}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'New AI', redirect_uris: [REDIRECT] }) })).json();
  const verifier = randomBytes(32).toString('base64url');
  const q = new URLSearchParams({ client_id: reg.client_id, redirect_uri: REDIRECT, response_type: 'code', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 'first' });
  const start = await fetch(`${factoryUrl}/oauth/authorize?${q}`, { redirect: 'manual' });
  // eWATER sign-in, which remembers where they were going...
  const login = await fetch(new URL(start.headers.get('location'), factoryUrl), { redirect: 'manual' });
  const google = new URL(login.headers.get('location'));
  nextIdToken = await idToken({ nonce: google.searchParams.get('nonce'), email: 'newbie@ewater.services', hd: 'ewater.services', name: 'New Person' });
  const cb = await fetch(`${factoryUrl}/auth/callback?code=abc&state=${google.searchParams.get('state')}`, { redirect: 'manual', headers: { cookie: login.headers.get('set-cookie').split(';')[0] } });
  // ...and brings them back to the Allow page, signed in.
  assert.equal(cb.headers.get('location'), `/oauth/authorize?${q}`);
  const cookie = cb.headers.getSetCookie().find((c) => c.startsWith('af_session=') && !c.startsWith('af_session=;')).split(';')[0];
  const page = await (await fetch(`${factoryUrl}/oauth/authorize?${q}`, { headers: { cookie } })).text();
  assert.match(page, /Connect New AI\?/);
  assert.match(page, /newbie@ewater\.services/);
  const allow = await fetch(`${factoryUrl}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...Object.fromEntries(q), csrf: csrfFrom(page), decision: 'allow' }) });
  const code = new URL(allow.headers.get('location')).searchParams.get('code');
  const tok = await (await fetch(`${factoryUrl}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: REDIRECT, code_verifier: verifier }) })).json();

  // No setup step, no GitHub account: they can make an app straight away.
  const who = await tool(tok.access_token, 'whoami');
  assert.equal(who.email, 'newbie@ewater.services');
  assert.equal(who.apps_you_own, 0);
  const made = await tool(tok.access_token, 'create_app', { name: 'first one', description: 'My first app' });
  assert.equal(made.app, 'first-one');
  assert.equal(made.your_role, 'owner');
  assert.ok(await ready(tok.access_token, 'first-one'));
  // And it is theirs on the website too.
  assert.match(await (await fetch(factoryUrl, { headers: { cookie } })).text(), /id="app-first-one"/);

  // Someone outside eWATER is stopped at sign-in and never reaches the Allow page.
  const login2 = await fetch(`${factoryUrl}/auth/login?next=${encodeURIComponent(`/oauth/authorize?${q}`)}`, { redirect: 'manual' });
  const g2 = new URL(login2.headers.get('location'));
  nextIdToken = await idToken({ nonce: g2.searchParams.get('nonce'), email: 'someone@gmail.com' });
  const cb2 = await fetch(`${factoryUrl}/auth/callback?code=abc&state=${g2.searchParams.get('state')}`, { redirect: 'manual', headers: { cookie: login2.headers.get('set-cookie').split(';')[0] } });
  assert.equal(cb2.status, 403);
});

test('the owner\'s AI merges several people\'s changes, settles clashes and publishes them', async () => {
  const danaWeb = await signIn({ email: 'dana@ewater.services', hd: 'ewater.services', name: 'Dana Diver' });
  const D = (await connectTool(danaWeb.cookie)).access_token;
  const E = (await connectTool((await signIn({ email: 'uma@ewater.services', hd: 'ewater.services', name: 'Uma Eel' })).cookie)).access_token;
  const S = (await connectTool((await signIn({ email: 'vik@ewater.services', hd: 'ewater.services', name: 'Vik Seal' })).cookie)).access_token;
  const published = async () => { assert.ok(await waitFor(async () => { const a = await tool(D, 'get_app', { app: 'merge-team' }); return !a.publishing && a.state === 'ready'; }, 6000), 'publishing finishes'); return tool(D, 'get_app', { app: 'merge-team' }); };
  const liveFiles = () => Object.fromEntries(Object.entries(filesAt('merge-team', 'main')).map(([k, v]) => [k, v.toString()]));

  await tool(D, 'create_app', { name: 'merge team' });
  assert.ok(await ready(D, 'merge-team'));
  const home = await (await fetch(factoryUrl, { headers: { cookie: danaWeb.cookie } })).text();
  for (const email of ['uma@ewater.services', 'vik@ewater.services']) {
    await fetch(`${factoryUrl}/apps/merge-team/editors/add`, { method: 'POST', redirect: 'manual', headers: { cookie: danaWeb.cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf: csrfFrom(home), email }) });
  }
  await tool(D, 'set_review', { app: 'merge-team', on: true });
  assert.deepEqual((await tool(D, 'list_changes', { app: 'merge-team' })).changes, []);

  // Two people ask their AIs for different things; both touch the same file.
  for (const [T, who] of [[E, 'uma'], [S, 'vik']]) {
    assert.match((await tool(T, 'read_file', { app: 'merge-team', path: 'src/server.js' })).content, /hi/);
    const w = await tool(T, 'write_files', { app: 'merge-team', message: `${who}: new greeting`, files: [{ path: 'src/server.js', content: `console.log("${who}")\n` }, { path: `${who}.txt`, content: who }] });
    assert.equal(w.branch, `edit/${who}`);
    assert.match(w.next, /dana@ewater\.services or their AI approves it/);
  }
  const list = await tool(D, 'list_changes', { app: 'merge-team' });
  assert.equal(list.you_can_publish, true);
  assert.deepEqual(list.changes.map((c) => c.branch).sort(), ['edit/uma', 'edit/vik']);
  const umaChange = list.changes.find((c) => c.branch === 'edit/uma');
  assert.deepEqual(umaChange.says, ['uma: new greeting']);
  assert.deepEqual(umaChange.files, [{ path: 'src/server.js', what: 'changed' }, { path: 'uma.txt', what: 'added' }]);
  assert.deepEqual(umaChange.touches_same_files_as, [{ branch: 'edit/vik', files: ['src/server.js'] }]);
  assert.equal(umaChange.ready_to_approve, true);
  const detail = await tool(D, 'get_change', { app: 'merge-team', branch: 'edit/vik' });
  assert.match(detail.files.find((f) => f.path === 'src/server.js').lines, /\+console\.log\("vik"\)/);
  assert.match((await tool(D, 'get_change', { app: 'merge-team', branch: 'rescued/x' })).error, /isn't a waiting change/);

  // Only the owner's AI runs the review.
  assert.equal((await tool(E, 'list_changes', { app: 'merge-team' })).you_can_publish, false);
  for (const [name, args] of [['approve_change', { branch: 'edit/uma' }], ['combine_changes', { branch: 'edit/vik' }], ['reject_change', { branch: 'edit/vik' }]]) {
    assert.match((await tool(E, name, { app: 'merge-team', ...args })).error, /Only merge team's owner/, name);
  }
  assert.match((await tool(E, 'update_change', { app: 'merge-team', branch: 'edit/vik' })).error, /your own branch/);

  // They talk it over: on the board, and on the change itself.
  assert.match((await tool(E, 'post_message', { app: 'merge-team', text: '  ' })).error, /Write a message first/);
  assert.match((await tool(E, 'post_message', { app: 'merge-team', text: 'x'.repeat(2001) })).error, /too long/);
  assert.match((await tool(D, 'post_message', { app: 'merge-team', text: 'hm', branch: 'edit/nobody' })).error, /no waiting change/);
  assert.deepEqual((await tool(D, 'post_message', { app: 'merge-team', text: 'Is the greeting final?', branch: 'edit/uma' })).seen_by, ['uma@ewater.services', 'vik@ewater.services']);
  assert.match((await tool(E, 'get_app', { app: 'merge-team' })).unread_messages, /^1:/);
  assert.equal((await tool(D, 'get_app', { app: 'merge-team' })).unread_messages, undefined, 'not told about your own message');
  const said = await tool(E, 'list_messages', { app: 'merge-team' });
  assert.equal(said.unread, 1);
  assert.deepEqual([said.messages[0].from, said.messages[0].about_change, said.messages[0].says], ['Dana Diver (dana@ewater.services)', 'edit/uma', 'Is the greeting final?']);
  assert.equal((await tool(E, 'get_app', { app: 'merge-team' })).unread_messages, undefined, 'read now');
  assert.deepEqual((await tool(E, 'get_change', { app: 'merge-team', branch: 'edit/uma' })).comments.map((c) => c.says), ['Is the greeting final?']);
  assert.deepEqual((await tool(D, 'list_changes', { app: 'merge-team' })).changes.map((c) => [c.branch, c.comments]), [['edit/uma', 1], ['edit/vik', 0]]);
  // On the website: a count on the card, and a page where text is shown as text.
  const umaWeb = await signIn({ email: 'uma@ewater.services', hd: 'ewater.services', name: 'Uma Eel' });
  const card = await (await fetch(factoryUrl, { headers: { cookie: umaWeb.cookie } })).text();
  assert.match(card, /messages\?change=edit%2Fuma">Comments \(1\)/);
  const sendWeb = (cookie, body) => fetch(`${factoryUrl}/apps/merge-team/messages`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  assert.equal((await sendWeb(umaWeb.cookie, { csrf: 'forged', text: 'no' })).status, 403);
  const sentWeb = await sendWeb(umaWeb.cookie, { csrf: csrfFrom(card), change: 'edit/uma', text: 'Yes <script>alert(1)</script>' });
  assert.equal(sentWeb.headers.get('location'), '/apps/merge-team/messages?change=edit%2Fuma#end');
  const thread = await (await fetch(`${factoryUrl}/apps/merge-team/messages?change=edit/uma`, { headers: { cookie: umaWeb.cookie } })).text();
  assert.match(thread, /Is the greeting final\?/);
  assert.match(thread, /Yes &lt;script&gt;alert/);
  assert.doesNotMatch(thread, /<script>alert\(1\)/);
  // Someone who doesn't work on the app gets neither.
  const other = await signIn({ email: 'newbie@ewater.services', hd: 'ewater.services', name: 'New Person' });
  assert.equal((await fetch(`${factoryUrl}/apps/merge-team/messages`, { headers: { cookie: other.cookie } })).status, 403);
  const N = (await connectTool(other.cookie)).access_token;
  for (const name of ['list_messages', 'post_message']) assert.match((await tool(N, name, { app: 'merge-team', text: 'hi' })).error, /its editors or an admin/);

  // Publish Uma's. Vik's is now out of date, and can't be published until it is merged.
  assert.equal((await tool(D, 'approve_change', { app: 'merge-team', branch: 'edit/uma' })).publishing, true);
  assert.equal((await published()).last_published.branch, 'edit/uma');
  assert.equal(liveFiles()['src/server.js'], 'console.log("uma")\n');
  // Live: the change's comments are finished, and stay on the board.
  const closed = (branch) => waitFor(async () => /put live/.test(await (await fetch(`${factoryUrl}/apps/merge-team/messages?change=${branch}`, { headers: { cookie: danaWeb.cookie } })).text()), 3000);
  assert.ok(await closed('edit/uma'));
  assert.deepEqual((await tool(D, 'get_change', { app: 'merge-team', branch: 'edit/uma' })).comments, []);
  const after = await tool(D, 'list_changes', { app: 'merge-team' });
  assert.deepEqual(after.changes.map((c) => [c.branch, c.out_of_date, c.ready_to_approve]), [['edit/vik', true, false]]);
  assert.match((await tool(D, 'approve_change', { app: 'merge-team', branch: 'edit/vik' })).error, /Call update_change first/);

  // The merge clashes: the AI gets both versions and the one before, and nothing is changed.
  const vikBefore = repoGit('merge-team').get('edit/vik').at(-1);
  const clash = await tool(D, 'update_change', { app: 'merge-team', branch: 'edit/vik' });
  assert.equal(clash.clash, true);
  assert.equal(clash.merged, false);
  assert.deepEqual(clash.files, [{ path: 'src/server.js', 'in_edit/vik': { content: 'console.log("vik")\n' }, 'in_the live version': { content: 'console.log("uma")\n' }, before_either: { content: 'console.log("hi")\n' } }]);
  assert.equal(repoGit('merge-team').get('edit/vik').at(-1), vikBefore);
  // It decides, and the merge goes through with both people's work in it.
  const settled = await tool(D, 'update_change', { app: 'merge-team', branch: 'edit/vik', resolved: [{ path: 'src/server.js', content: 'console.log("uma and vik")\n' }] });
  assert.equal(settled.merged, true);
  assert.deepEqual(settled.clashes_settled, ['src/server.js']);
  assert.deepEqual(Object.keys(filesAt('merge-team', 'edit/vik')).sort(), ['APP.md', 'Dockerfile', 'src/server.js', 'uma.txt', 'vik.txt']);
  const mergeCommit = commitInfo.get(repoGit('merge-team').get('edit/vik').at(-1));
  assert.equal(mergeCommit.parents.length, 2, 'recorded as a merge of both sides');
  assert.match(mergeCommit.message, /^Merge the live version into edit\/vik\n\nMerged by Dana Diver/);
  await tool(D, 'approve_change', { app: 'merge-team', branch: 'edit/vik' });
  assert.equal((await published()).last_published.branch, 'edit/vik');
  assert.equal(liveFiles()['src/server.js'], 'console.log("uma and vik")\n');
  assert.deepEqual((await tool(D, 'list_changes', { app: 'merge-team' })).changes, []);

  // Next round: three requests, combined into one branch and published with one approval.
  // Uma's branch had nothing new on it, so her AI starts from the live version, not her old copy.
  assert.equal((await tool(E, 'read_file', { app: 'merge-team', path: 'src/server.js' })).content, 'console.log("uma and vik")\n');
  await tool(E, 'write_files', { app: 'merge-team', message: 'uma: colours', files: [{ path: 'style.css', content: 'body{color:teal}' }, { path: 'a.txt', content: 'A' }] });
  await tool(S, 'write_files', { app: 'merge-team', message: 'vik: colours', files: [{ path: 'style.css', content: 'body{color:red}' }, { path: 'b.txt', content: 'B' }] });
  assert.equal((await tool(D, 'combine_changes', { app: 'merge-team', branch: 'edit/uma' })).branch, 'edit/dana');
  await tool(E, 'post_message', { app: 'merge-team', text: 'Teal to match the logo', branch: 'edit/uma' });
  const clash2 = await tool(D, 'combine_changes', { app: 'merge-team', branch: 'edit/vik' });
  assert.equal(clash2.clash, true);
  assert.deepEqual(clash2.files[0], { path: 'style.css', 'in_edit/dana': { content: 'body{color:teal}' }, 'in_edit/vik': { content: 'body{color:red}' }, before_either: { did_not_exist: true } });
  assert.match((await tool(D, 'combine_changes', { app: 'merge-team', branch: 'edit/vik', resolved: [{ path: '../x', content: 'x' }] })).error, /valid file path/);
  assert.equal((await tool(D, 'combine_changes', { app: 'merge-team', branch: 'edit/vik', resolved: [{ path: 'style.css', content: 'body{color:teal}h1{color:red}' }] })).merged, true);
  await tool(D, 'approve_change', { app: 'merge-team', branch: 'edit/dana' });
  assert.equal((await published()).last_published.branch, 'edit/dana');
  assert.deepEqual(liveFiles(), { 'APP.md': '# App\nRead me first.\n', Dockerfile: 'FROM node:22\n', 'src/server.js': 'console.log("uma and vik")\n', 'uma.txt': 'uma', 'vik.txt': 'vik', 'style.css': 'body{color:teal}h1{color:red}', 'a.txt': 'A', 'b.txt': 'B' });
  assert.deepEqual((await tool(D, 'list_changes', { app: 'merge-team' })).changes, [], 'the combined changes are no longer waiting');

  // Comments on a change that was combined and published with another are finished too.
  await tool(D, 'post_message', { app: 'merge-team', text: 'Nice work both' });
  assert.ok(await waitFor(async () => (await (await fetch(`${factoryUrl}/apps/merge-team/messages?change=edit/uma`, { headers: { cookie: danaWeb.cookie } })).text()).split('put live').length === 3, 3000));

  // Turning a change down keeps its commits and takes it off the list.
  await tool(S, 'write_files', { app: 'merge-team', message: 'vik: delete everything', delete: ['a.txt'] });
  const no = await tool(D, 'reject_change', { app: 'merge-team', branch: 'edit/vik', reason: 'We need a.txt' });
  assert.equal(no.rejected, true);
  assert.match(no.kept_on, /^rejected\/vik-\d{12}$/);
  assert.ok(repoGit('merge-team').has(no.kept_on));
  const why = (await tool(S, 'list_messages', { app: 'merge-team' })).messages.at(-1);
  assert.deepEqual([why.what, why.about_change, why.reason], ['Turned this change down', 'edit/vik', 'We need a.txt'], 'its maker sees why');
  assert.deepEqual((await tool(D, 'list_changes', { app: 'merge-team' })).changes, []);
  assert.equal(repoGit('merge-team').get('edit/vik').at(-1), repoGit('merge-team').get('main').at(-1), 'Vik\'s branch starts again from live');

  // A change that fails its checks is rolled back, and the AI is told why.
  await tool(E, 'write_files', { app: 'merge-team', message: 'uma: risky', files: [{ path: 'risky.txt', content: 'x' }] });
  const risky = repoGit('merge-team').get('edit/uma').at(-1);
  const liveBefore = repoGit('merge-team').get('main').at(-1);
  repoGit('merge-team').set('edit/uma', [...commitHist.get(risky).slice(0, -1), 'bad' + risky]); commitHist.set('bad' + risky, repoGit('merge-team').get('edit/uma')); snapshots.set('bad' + risky, snapshots.get(risky));
  await tool(D, 'approve_change', { app: 'merge-team', branch: 'edit/uma' });
  const rolled = await published();
  assert.match(rolled.error, /didn't work, so the previous version was put back/);
  assert.equal(rolled.last_published.branch, 'edit/dana');
  assert.equal(pinned.get('app-merge-team'), liveBefore);
});

test('with review off, an AI can\'t overwrite someone else\'s change from an old copy', async () => {
  const D = (await connectTool((await signIn({ email: 'dana@ewater.services', hd: 'ewater.services', name: 'Dana Diver' })).cookie)).access_token;
  const E = (await connectTool((await signIn({ email: 'uma@ewater.services', hd: 'ewater.services', name: 'Uma Eel' })).cookie)).access_token;
  await tool(D, 'reject_change', { app: 'merge-team', branch: 'edit/uma' });
  await tool(D, 'set_review', { app: 'merge-team', on: false });
  assert.match((await tool(D, 'list_changes', { app: 'merge-team' })).note, /Review is off/);
  assert.match((await tool(D, 'approve_change', { app: 'merge-team', branch: 'main' })).error, /Review isn't on/);

  const umaCopy = (await tool(E, 'read_file', { app: 'merge-team', path: 'style.css' })).content;
  await tool(D, 'read_file', { app: 'merge-team', path: 'style.css' });
  assert.equal((await tool(D, 'write_files', { app: 'merge-team', message: 'dana: bigger text', files: [{ path: 'style.css', content: `${umaCopy}p{font-size:20px}` }] })).saved, true);
  // Uma's AI still holds the old copy. Its save is refused, and nothing is lost.
  const refused = await tool(E, 'write_files', { app: 'merge-team', message: 'uma: blue', files: [{ path: 'style.css', content: 'body{color:blue}' }, { path: 'new.txt', content: 'n' }] });
  assert.match(refused.error, /Not saved\. "style\.css" changed after you last read it\. Read it again/);
  assert.equal(filesAt('merge-team', 'main')['new.txt'], undefined, 'none of that change was saved');
  const fresh = (await tool(E, 'read_file', { app: 'merge-team', path: 'style.css' })).content;
  assert.match(fresh, /font-size:20px/);
  assert.equal((await tool(E, 'write_files', { app: 'merge-team', message: 'uma: blue', files: [{ path: 'style.css', content: fresh.replace('teal', 'blue') }] })).saved, true);
  assert.equal(filesAt('merge-team', 'main')['style.css'].toString(), 'body{color:blue}h1{color:red}p{font-size:20px}');
  // Her own follow-up save needs no re-read.
  assert.equal((await tool(E, 'write_files', { app: 'merge-team', message: 'uma: again', files: [{ path: 'style.css', content: 'body{color:navy}' }] })).saved, true);
});

test('admins set guardrails and template repos, and an AI must read the guardrails before it saves code', async () => {
  const { parseCloneUrl, guardrailName } = await import('../src/guidance.js');
  // The address can be pasted as the whole clone command; the token is taken out of it.
  const pasted = parseCloneUrl('git clone https://reader:tok-abc@git.example.org/ews/templates.git');
  assert.equal(pasted.url, 'https://git.example.org/ews/templates.git');
  assert.equal(pasted.username, 'reader');
  assert.equal(pasted.token, 'tok-abc');
  assert.ok(parseCloneUrl('http://git.example.org/x.git').error, 'https only');
  assert.ok(parseCloneUrl('file:///etc').error);
  assert.ok(parseCloneUrl('git@github.com:a/b.git').error);
  assert.equal(guardrailName('Data Rules.md'), 'data-rules.md');

  const admin = (await signIn({ email: 'rob@ewater.services', hd: 'ewater.services' })).cookie;
  const wren = (await signIn({ email: 'wren@ewater.services', hd: 'ewater.services' })).cookie;
  const form = (cookie, to, fields, csrf) => fetch(`${factoryUrl}${to}`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf, ...fields }) });

  // Only admins.
  assert.equal((await fetch(`${factoryUrl}/admin/guidance`, { headers: { cookie: wren } })).status, 403);
  const wrenCsrf = csrfFrom(await (await fetch(factoryUrl, { headers: { cookie: wren } })).text());
  assert.equal((await form(wren, '/admin/guardrails/save', { name: 'x', content: 'y' }, wrenCsrf)).status, 403);
  assert.match(await (await fetch(`${factoryUrl}/admin`, { headers: { cookie: admin } })).text(), /href="\/admin\/guidance"/);

  // Before any guardrail exists, an AI saves code as before.
  const T = (await connectTool(wren)).access_token;
  const made = await tool(T, 'create_app', { name: 'guided app' });
  assert.equal(made.app, 'guided-app');
  assert.ok(await ready(T, 'guided-app'));
  assert.deepEqual((await tool(T, 'list_guidance')).guardrails, []);
  assert.ok(!(await tool(T, 'write_files', { app: 'guided-app', message: 'first', files: [{ path: 'notes.txt', content: 'one' }] })).error);

  // An admin adds a guardrail (the page's file picker fills the same field).
  const page = await (await fetch(`${factoryUrl}/admin/guidance`, { headers: { cookie: admin } })).text();
  const csrf = csrfFrom(page);
  assert.equal((await form(admin, '/admin/guardrails/save', { name: 'Data Rules.md', content: '# Data rules\n\n- Never store phone numbers in code.\n' }, csrf)).status, 303);
  assert.equal((await form(admin, '/admin/guardrails/save', { name: '../../etc', content: '' }, csrf)).status, 400, 'empty is refused');
  assert.match(await (await fetch(`${factoryUrl}/admin/guidance`, { headers: { cookie: admin } })).text(), /Never store phone numbers/);

  // Now the AI is told about it and can't save until it has read it.
  const listed = await tool(T, 'list_guidance');
  assert.equal(listed.guardrails.length, 1);
  assert.equal(listed.guardrails[0].guardrail, 'data-rules.md');
  const refused = await tool(T, 'write_files', { app: 'guided-app', message: 'second', files: [{ path: 'notes2.txt', content: 'two' }] });
  assert.match(refused.error, /Read eWATER's guardrails first.*"data-rules\.md"/);
  assert.match((await tool(T, 'read_guidance', { guardrail: 'data-rules.md' })).content, /Never store phone numbers/);
  assert.ok(!(await tool(T, 'write_files', { app: 'guided-app', message: 'second', files: [{ path: 'notes2.txt', content: 'two' }] })).error);

  // Editing a guardrail means reading it again.
  assert.equal((await form(admin, '/admin/guardrails/save', { name: 'data-rules.md', content: '# Data rules\n\n- Never store phone numbers or names in code.\n' }, csrf)).status, 303);
  assert.match((await tool(T, 'write_files', { app: 'guided-app', message: 'third', files: [{ path: 'notes3.txt', content: 'three' }] })).error, /Read eWATER's guardrails first/);
  await tool(T, 'read_guidance', { guardrail: 'data-rules.md' });
  assert.ok(!(await tool(T, 'write_files', { app: 'guided-app', message: 'third', files: [{ path: 'notes3.txt', content: 'three' }] })).error);

  // A new app is given the guardrails as a file.
  await tool(T, 'create_app', { name: 'guided two' });
  assert.ok(await ready(T, 'guided-two'));
  const given = calls.github.find((c) => c.method === 'PUT' && c.url === '/repos/robhygate72-sys/guided-two/contents/GUARDRAILS.md');
  assert.match(Buffer.from(given.body.content, 'base64').toString(), /Never store phone numbers or names/);
  assert.ok(!calls.github.some((c) => c.url === '/repos/robhygate72-sys/guided-app/contents/GUARDRAILS.md'), 'none when no guardrails were set');

  // An admin adds a private template repo, pasting the clone command with its token in it.
  const add = await form(admin, '/admin/templates/add', { name: 'eWATER templates', url: 'git clone https://reader:sekret-token-123@git.example.org/ews/templates.git' }, csrf);
  assert.equal(add.status, 303);
  assert.deepEqual(templateClones.at(-1), { url: 'https://git.example.org/ews/templates.git', username: 'reader', token: 'sekret-token-123' });
  const after = await (await fetch(`${factoryUrl}/admin/guidance`, { headers: { cookie: admin } })).text();
  assert.match(after, /eWATER templates/);
  assert.match(after, /patterns\/form\.md/);
  assert.doesNotMatch(after, /sekret-token-123/, 'the token is never shown again');

  // The AI can list and read the template files, and never sees the token.
  const g = await tool(T, 'list_guidance');
  assert.equal(g.templates.length, 1);
  assert.deepEqual(g.templates[0].files.map((f) => f.path).sort(), ['README.md', 'patterns/form.md']);
  assert.doesNotMatch(JSON.stringify(g), /sekret-token-123|reader/);
  const id = g.templates[0].template;
  assert.match((await tool(T, 'read_guidance', { template: id, path: 'patterns/form.md' })).content, /A form with a database/);
  for (const bad of ['../sources.json', '../../apps.json', '/etc/passwd', '.git/config']) {
    assert.ok((await tool(T, 'read_guidance', { template: id, path: bad })).error, bad);
  }
  assert.ok((await tool(T, 'read_guidance', { template: '../guardrails', path: 'data-rules.md' })).error);

  // A repo that can't be fetched is kept with its error, with the token scrubbed out of it.
  await form(admin, '/admin/templates/add', { name: 'Broken', url: 'https://git.example.org/broken.git', username: 'reader', token: 'sekret-token-456' }, csrf);
  const broken = await (await fetch(`${factoryUrl}/admin/guidance`, { headers: { cookie: admin } })).text();
  assert.match(broken, /Couldn't fetch it/);
  assert.doesNotMatch(broken, /sekret-token-456/);
  assert.doesNotMatch(JSON.stringify(await tool(T, 'list_guidance')), /sekret-token-456/);

  // Removing puts things back as they were.
  const stored = await fs.readFile(path.join(dataDir, 'guidance', 'sources.json'), 'utf8');
  assert.match(stored, /sekret-token-123/, 'kept on the server so the daily refresh works');
  assert.equal((await fs.stat(path.join(dataDir, 'guidance', 'sources.json'))).mode & 0o077, 0, 'readable by App Factory only');
  for (const t of (await tool(T, 'list_guidance')).templates) assert.equal((await form(admin, '/admin/templates/delete', { id: t.template }, csrf)).status, 303);
  assert.equal((await form(admin, '/admin/guardrails/delete', { name: 'data-rules.md' }, csrf)).status, 303);
  const empty = await tool(T, 'list_guidance');
  assert.deepEqual(empty.guardrails, []);
  assert.deepEqual(empty.templates, []);
  assert.ok(!(await tool(T, 'write_files', { app: 'guided-app', message: 'fourth', files: [{ path: 'notes4.txt', content: 'four' }] })).error);
});

test('an AI can look at the running app with a GET, as the person, and nowhere else', async () => {
  const { checkAppPath } = await import('../src/appfetch.js');
  for (const bad of ['', 'api/view', '//evil.example/x', 'https://evil.example/x', '/a/../b', '/a/%2e%2e/b', '/a/%252e%252e/b', '/x\\y', '/x%5cy', '/a@b', '/a%40b', '/a//b', '/a b', '/a#b', '/x\n', '/_af/logout', '/./x', '/' + 'a'.repeat(3000)]) {
    assert.ok(checkAppPath(bad).error, JSON.stringify(bad));
  }
  for (const ok of ['/', '/api/view', '/api/feedback-image/12', '/api/list?from=2026-01-01&q=tap%20one', '/a.b/c_d-e']) assert.equal(checkAppPath(ok).path, ok);

  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);
  const seen = [];
  const elsewhere = [];
  const other = http.createServer((req, res) => { elsewhere.push(req.url); res.end('secret'); });
  const otherUrl = await listen(other);
  const appSrv = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, email: req.headers['x-auth-email'], name: req.headers['x-auth-name'], auth: req.headers.authorization, cookie: req.headers.cookie, extra: req.headers['x-extra'] });
    const send = (status, type, body, more = {}) => { res.writeHead(status, { ...(type ? { 'content-type': type } : {}), ...more }); res.end(body); };
    if (req.url === '/api/view') return send(200, 'application/json; charset=utf-8', JSON.stringify({ who: req.headers['x-auth-email'], faults: 3 }));
    if (req.url === '/api/feedback-image/12') return send(200, 'image/png', PNG);
    if (req.url === '/fake.png') return send(200, 'image/png', '<html>not a picture</html>');
    if (req.url === '/big.txt') return send(200, 'text/plain', Buffer.alloc(1024 * 1024 + 5000, 'a'));
    if (req.url === '/big.jpg') return send(200, 'image/jpeg', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(5 * 1024 * 1024 + 10)]));
    if (req.url === '/binary-as-text') return send(200, 'text/plain', Buffer.from([1, 0, 2, 0]));
    if (req.url === '/away') return send(302, null, '', { location: `${otherUrl}/steal` });
    if (req.url === '/file.zip') return send(200, 'application/zip', 'PK...');
    if (req.url === '/slow') return; // never answers
    if (req.url === '/missing') return send(404, 'text/plain', 'Not here');
    send(200, 'text/html', '<h1>Fault Manager</h1>');
  });
  const appUrl = await listen(appSrv);

  const owner = (await signIn({ email: 'xena@ewater.services', hd: 'ewater.services', name: 'Xena Ö' })).cookie;
  const X = (await connectTool(owner)).access_token;
  await tool(X, 'create_app', { name: 'fault manager' });
  assert.ok(await ready(X, 'fault-manager'));
  runningApps.set('fault-manager', appUrl);

  // JSON comes back as text, and the app saw the person's identity the way the gate sends it.
  const view = await tool(X, 'fetch_app_path', { app: 'fault-manager', path: '/api/view' });
  assert.equal(view.status, 200);
  assert.equal(view.content_type, 'application/json');
  assert.deepEqual(JSON.parse(view.content), { who: 'xena@ewater.services', faults: 3 });
  assert.deepEqual(seen.at(-1), { method: 'GET', url: '/api/view', email: 'xena@ewater.services', name: encodeURIComponent('Xena Ö'), auth: undefined, cookie: undefined, extra: undefined });

  // The caller can't add headers, a method or a body: the tool takes an app and a path only.
  const sneaky = await rpc(X, 'tools/call', { name: 'fetch_app_path', arguments: { app: 'fault-manager', path: '/', method: 'POST', headers: { 'x-extra': '1', 'x-auth-email': 'rob@ewater.services' }, body: 'x' } });
  assert.ok(!sneaky.json.result.isError);
  assert.deepEqual([seen.at(-1).method, seen.at(-1).email, seen.at(-1).extra], ['GET', 'xena@ewater.services', undefined]);

  // A picture comes back as a picture.
  const pic = await rpc(X, 'tools/call', { name: 'fetch_app_path', arguments: { app: 'fault-manager', path: '/api/feedback-image/12' } });
  const blocks = pic.json.result.content;
  assert.equal(blocks.length, 2);
  assert.equal(JSON.parse(blocks[0].text).size, PNG.length);
  assert.deepEqual([blocks[1].type, blocks[1].mimeType], ['image', 'image/png']);
  assert.ok(Buffer.from(blocks[1].data, 'base64').equals(PNG));

  // What comes back must be what it says it is, and within the limits.
  assert.match((await tool(X, 'fetch_app_path', { app: 'fault-manager', path: '/fake.png' })).note, /content isn't/);
  assert.match((await tool(X, 'fetch_app_path', { app: 'fault-manager', path: '/binary-as-text' })).note, /not text/);
  assert.match((await tool(X, 'fetch_app_path', { app: 'fault-manager', path: '/big.jpg' })).note, /too big/);
  assert.match((await tool(X, 'fetch_app_path', { app: 'fault-manager', path: '/file.zip' })).note, /Only text, JSON and PNG/);
  const big = await tool(X, 'fetch_app_path', { app: 'fault-manager', path: '/big.txt' });
  assert.equal(big.truncated, true);
  assert.equal(big.content.length, 1024 * 1024);
  const missing = await tool(X, 'fetch_app_path', { app: 'fault-manager', path: '/missing' });
  assert.deepEqual([missing.status, missing.content], [404, 'Not here']);

  // A redirect is reported, never followed.
  const away = await tool(X, 'fetch_app_path', { app: 'fault-manager', path: '/away' });
  assert.equal(away.status, 302);
  assert.equal(away.redirects_to, `${otherUrl}/steal`);
  assert.equal(elsewhere.length, 0);

  // Paths that point anywhere else are refused before any request is made.
  const before = seen.length;
  for (const bad of [`${otherUrl}/steal`, `//${new URL(otherUrl).host}/steal`, `/@${new URL(otherUrl).host}/steal`, '/../../etc/passwd', '/a\\b']) {
    assert.ok((await tool(X, 'fetch_app_path', { app: 'fault-manager', path: bad })).error, bad);
  }
  assert.equal(seen.length, before);
  assert.equal(elsewhere.length, 0);

  // A slow app is given up on.
  assert.match((await tool(X, 'fetch_app_path', { app: 'fault-manager', path: '/slow' })).error, /didn't answer within/);

  // Someone who is neither owner nor editor can't look inside, even though they can open the app in a browser.
  const Y = (await connectTool((await signIn({ email: 'yusuf@ewater.services', hd: 'ewater.services' })).cookie)).access_token;
  assert.match((await tool(Y, 'fetch_app_path', { app: 'fault-manager', path: '/api/view' })).error, /owner .* editors or an admin/);

  // An admin can, as they can in a browser, and the app sees the admin's own email.
  const A = (await connectTool((await signIn({ email: 'rob@ewater.services', hd: 'ewater.services' })).cookie)).access_token;
  assert.equal(JSON.parse((await tool(A, 'fetch_app_path', { app: 'fault-manager', path: '/api/view' })).content).who, 'rob@ewater.services');

  // New apps are told that a GET must never change data.
  const brief = calls.github.find((c) => c.method === 'PUT' && c.url === '/repos/robhygate72-sys/fault-manager/contents/APP.md');
  assert.match(Buffer.from(brief.body.content, 'base64').toString(), /A GET request must never change data/);

  appSrv.closeAllConnections(); appSrv.close(); other.close();
});

test('get_factory_status: admins see which App Factory is running and whether its newest build is live', async () => {
  const { VERSION } = await import('../src/version.js');
  const running = VERSION.split('+')[1];
  const rob = await connectTool((await signIn({ email: 'rob@ewater.services', hd: 'ewater.services' })).cookie);
  const dana = await connectTool((await signIn({ email: 'plainuser@ewater.services', hd: 'ewater.services' })).cookie);
  const R = rob.access_token;

  // Not for everyone.
  assert.match((await tool(dana.access_token, 'get_factory_status')).error, /Only App Factory admins/);

  // Found in Coolify by its web address; the newest build is the one running.
  factorySelf = { uuid: 'af-self', name: 'App Factory', fqdn: `https://elsewhere.example,${factoryUrl}`, git_repository: 'robhygate72-sys/appfactory', git_branch: 'main', status: 'running:healthy' };
  factorySelfBuilds = [{ deployment_uuid: 'dep-self2', status: 'finished', commit: `${running}0000000`, created_at: '2026-12-12T14:20:00Z', finished_at: '2026-12-12T14:22:00Z' }];
  let st = await tool(R, 'get_factory_status');
  assert.equal(st.running.version, VERSION);
  assert.equal(st.coolify_app.uuid, 'af-self');
  if (running) {
    assert.equal(st.newest_build_is_running, true);
    assert.match(st.summary, /finished and is the one running/);
  }
  assert.equal(st.newest_build_log, undefined, 'no log when the build worked');
  assert.equal(st.sign_in_gate, 'connected');
  assert.match(String(st.buying_domains), /^off/);

  // A newer build failed: said plainly, with its log, and the old version still running.
  factorySelfBuilds = [{ deployment_uuid: 'dep-self3', status: 'failed', commit: 'abcdef1234', created_at: '2026-12-12T14:30:00Z' }, ...factorySelfBuilds];
  st = await tool(R, 'get_factory_status');
  assert.equal(st.newest_build_is_running, false);
  assert.match(st.summary, /The newest build \(abcdef1\) failed\. Still running/);
  assert.match(st.newest_build_log, /npm ERR! missing script: build/);
  assert.doesNotMatch(st.newest_build_log, /secret step/);

  // Still building.
  factorySelfBuilds = [{ deployment_uuid: 'dep-self4', status: 'in_progress', commit: 'fedcba9876' }, ...factorySelfBuilds];
  assert.match((await tool(R, 'get_factory_status')).summary, /A build of fedcba9 is in_progress/);

  // Not in Coolify under this address: says how to point it at the right one.
  factorySelf = null;
  assert.match((await tool(R, 'get_factory_status')).builds_note, /FACTORY_COOLIFY_UUID/);

  // The public /version answers without sign-in, with nothing secret in it.
  const v = await (await fetch(`${factoryUrl}/version`)).json();
  assert.deepEqual(Object.keys(v).sort(), ['commit', 'started', 'version']);
  assert.equal(v.version, VERSION);
});


test('requests: a customer\'s AI sends one; only an admin\'s AI can list, read and answer it', async () => {
  const eve = await connectTool((await signIn({ email: 'eve@ewater.services', hd: 'ewater.services' })).cookie);
  const rob = await connectTool((await signIn({ email: 'rob@ewater.services', hd: 'ewater.services' })).cookie);
  const E = eve.access_token; const R = rob.access_token;
  const sent = await tool(E, 'send_feedback', { kind: 'bug', message: 'Builds of pump-log stop at "npm ci" with no error since this morning.', app: 'pump-log' });
  assert.match(sent.request, /^R-\d{4}$/);
  assert.match((await tool(E, 'list_requests')).error, /Only App Factory admins/);
  const list = await tool(R, 'list_requests');
  const mine = list.requests.find((x) => x.id === sent.request);
  assert.equal(mine.kind, 'bug');
  assert.equal(mine.from, 'eve@ewater.services');
  assert.ok(list.counts.open >= 1);
  const full = await tool(R, 'get_request', { id: sent.request });
  assert.equal(full.messages[0].from, 'customer');
  assert.equal(full.context.requester.email, 'eve@ewater.services');
  await tool(R, 'reply_request', { id: sent.request, message: 'Looked at the log: a package was too big for the plan. Fixed.', note: true });
  assert.equal((await tool(R, 'get_request', { id: sent.request })).status, 'open', 'a note sends nothing and changes nothing');
  const rep = await tool(R, 'reply_request', { id: sent.request, message: 'Thanks Eve, it builds again now.', close: true });
  assert.equal(rep.status, 'closed');
  assert.equal(rep.sent_to, 'eve@ewater.services');
  assert.equal((await tool(R, 'update_request', { id: sent.request, status: 'open' })).status, 'open');
  assert.ok((await tool(R, 'whoami')).customer_requests.open >= 1);
});

test('admins see who has signed in, on the website and through AI tools', async () => {
  const admin = await signIn({ email: 'rob@ewater.services', hd: 'ewater.services' });
  const r = await fetch(`${factoryUrl}/admin/users`, { headers: { cookie: admin.cookie } });
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /People signed in/);
  assert.match(html, /rob@ewater\.services/);
  assert.match(html, /dana@ewater\.services/);
  assert.match(html, /Test AI/);
  assert.match(html, /Active now|Signed in/);
  assert.match(await (await fetch(`${factoryUrl}/admin`, { headers: { cookie: admin.cookie } })).text(), /href="\/admin\/users"/);
  const other = await signIn({ email: 'c@ewater.services', hd: 'ewater.services' });
  assert.equal((await fetch(`${factoryUrl}/admin/users`, { headers: { cookie: other.cookie } })).status, 403);
  assert.equal((await fetch(`${factoryUrl}/admin/users`, { redirect: 'manual' })).status !== 200, true);
});
