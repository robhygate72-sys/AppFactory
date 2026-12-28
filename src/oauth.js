import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { sign, unsign, randomId } from './session.js';
import { emailAllowed } from './config.js';

// Sign-in for the App Factory connector (the /mcp address an AI tool connects to).
//
// App Factory is its own OAuth 2.1 authorisation server, and the only way through it is
// the same eWATER Google sign-in the website uses. An AI tool registers itself, sends the
// person to /oauth/authorize, they sign in and tap Allow, and the tool gets a token that
// acts as that person and nobody else.
//
// - Tools are public clients: no client secret, PKCE (S256) is required.
// - Access tokens last an hour and are signed, not stored. Refresh tokens are stored
//   hashed, change on every use, and stop working 30 days after the person signed in,
//   so someone who has left eWATER can't keep a connection alive for ever.
// - "Disconnect" on the website ends every connection a person has, at once.

export const ACCESS_TOKEN_SECONDS = 3600;
export const GRANT_DAYS = 30;
const CODE_SECONDS = 300;
const MAX_CLIENTS = 500;
const MAX_REDIRECTS = 5;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('base64url');

// A redirect address a tool may register: https anywhere, or http on this computer only
// (desktop tools listen on localhost). No fragments, no logins in the address.
export function validRedirect(uri, hosts = []) {
  let u;
  try {
    u = new URL(String(uri));
  } catch {
    return false;
  }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === 'https:') return !hosts.length || hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
}

export function createOAuth({ cfg, dataDir = cfg.dataDir, now = () => Date.now() }) {
  const file = path.join(dataDir, 'oauth.json');
  // Read each time, not once: the public address is a setting.
  const where = () => ({ issuer: cfg.publicUrl, resource: `${cfg.publicUrl}/mcp` });
  // A key of its own, so a website session cookie can never pass as a connector token.
  const tokenKey = crypto.createHmac('sha256', cfg.sessionSecret).update('mcp-access-token').digest('base64url');
  const codes = new Map(); // code hash -> pending sign-in (kept in memory: they live 5 minutes)
  let cache = null;
  let writing = Promise.resolve();

  async function load() {
    if (cache) return cache;
    try {
      cache = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      cache = {};
    }
    cache.clients ??= {};
    cache.grants ??= {};
    cache.revokedBefore ??= {};
    return cache;
  }
  async function save() {
    const data = JSON.stringify(cache, null, 2);
    writing = writing.then(async () => {
      await fs.mkdir(dataDir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, data, { mode: 0o600 });
      await fs.rename(tmp, file);
    });
    return writing;
  }

  const metadata = ({ issuer } = where()) => ({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['apps'],
  });
  const resourceMetadata = ({ issuer, resource } = where()) => ({
    resource,
    authorization_servers: [issuer],
    bearer_methods_supported: ['header'],
    scopes_supported: ['apps'],
    resource_name: `${cfg.orgName} App Factory`,
  });

  const oauthError = (status, error, description) => ({ status, body: { error, error_description: description } });

  async function register(body) {
    const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.map(String) : [];
    if (!uris.length || uris.length > MAX_REDIRECTS || !uris.every((u) => validRedirect(u, cfg.connectorHosts || []))) {
      return oauthError(400, 'invalid_redirect_uri', cfg.connectorHosts?.length ? `This App Factory only connects AI tools at ${cfg.connectorHosts.join(', ')}.` : 'Give one to five redirect addresses: https, or http on localhost.');
    }
    const data = await load();
    // Anyone can register, so the list is capped: the tools unused for longest go first.
    const ids = Object.keys(data.clients);
    if (ids.length >= MAX_CLIENTS) {
      ids.sort((a, b) => (data.clients[a].usedAt || data.clients[a].createdAt).localeCompare(data.clients[b].usedAt || data.clients[b].createdAt));
      for (const id of ids.slice(0, ids.length - MAX_CLIENTS + 1)) delete data.clients[id];
    }
    const client = {
      client_id: `af_${randomId(18)}`,
      client_name: String(body.client_name || 'An AI tool').replace(/[^\x20-\x7e]/g, '').slice(0, 80) || 'An AI tool',
      redirect_uris: uris,
      createdAt: new Date(now()).toISOString(),
    };
    data.clients[client.client_id] = client;
    await save();
    return {
      status: 201,
      body: {
        client_id: client.client_id,
        client_name: client.client_name,
        redirect_uris: client.redirect_uris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        client_id_issued_at: Math.floor(now() / 1000),
      },
    };
  }

  // Checks an /oauth/authorize request. `fatal` means the tool or its redirect address is
  // not one we know, so the person must be shown an error page and never sent anywhere.
  async function checkAuthorize(q) {
    const data = await load();
    const id = String(q.client_id || '');
    const client = Object.hasOwn(data.clients, id) ? data.clients[id] : null;
    if (!client) return { fatal: 'This AI tool isn\'t known to App Factory. Remove the connector in your AI tool and add it again.' };
    const redirectUri = String(q.redirect_uri || '');
    if (!client.redirect_uris.includes(redirectUri)) return { fatal: 'The address this AI tool asked to return to isn\'t one it registered.' };
    const back = (error, description) => {
      const u = new URL(redirectUri);
      u.searchParams.set('error', error);
      u.searchParams.set('error_description', description);
      if (q.state) u.searchParams.set('state', String(q.state));
      return { redirect: u.toString() };
    };
    if (q.response_type !== 'code') return back('unsupported_response_type', 'Only response_type=code is supported.');
    if (q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(String(q.code_challenge || ''))) {
      return back('invalid_request', 'PKCE with S256 is required.');
    }
    const { issuer, resource } = where();
    if (q.resource && ![resource, issuer, `${issuer}/`].includes(String(q.resource))) return back('invalid_target', 'That token would be for a different service.');
    return { client, redirectUri, state: q.state ? String(q.state) : '', challenge: String(q.code_challenge) };
  }

  // The person tapped Allow: hand the tool a one-time code.
  function approve(request, user) {
    const code = randomId(32);
    codes.set(sha256(code), {
      clientId: request.client.client_id,
      redirectUri: request.redirectUri,
      challenge: request.challenge,
      email: user.email,
      name: user.name || user.email,
      exp: now() + CODE_SECONDS * 1000,
    });
    for (const [k, v] of codes) if (v.exp < now()) codes.delete(k);
    const u = new URL(request.redirectUri);
    u.searchParams.set('code', code);
    if (request.state) u.searchParams.set('state', request.state);
    return u.toString();
  }
  function deny(request) {
    const u = new URL(request.redirectUri);
    u.searchParams.set('error', 'access_denied');
    if (request.state) u.searchParams.set('state', request.state);
    return u.toString();
  }

  function accessToken(grant) {
    return sign(tokenKey, { t: 'mcp', aud: where().resource, email: grant.email, name: grant.name, cid: grant.clientId, iat: now() }, ACCESS_TOKEN_SECONDS);
  }
  async function issue(grant) {
    const data = await load();
    const refresh = randomId(32);
    data.grants[sha256(refresh)] = grant;
    if (Object.hasOwn(data.clients, grant.clientId)) data.clients[grant.clientId].usedAt = new Date(now()).toISOString();
    await save();
    return {
      status: 200,
      body: { access_token: accessToken(grant), token_type: 'Bearer', expires_in: ACCESS_TOKEN_SECONDS, refresh_token: refresh, scope: 'apps' },
    };
  }

  async function token(form) {
    const data = await load();
    const clientId = String(form.client_id || '');
    if (form.grant_type === 'authorization_code') {
      const key = sha256(String(form.code || ''));
      const pending = codes.get(key);
      codes.delete(key); // one use only, whatever happens next
      if (!pending || pending.exp < now()) return oauthError(400, 'invalid_grant', 'That sign-in code has expired or was already used.');
      if (pending.clientId !== clientId || pending.redirectUri !== String(form.redirect_uri || '')) return oauthError(400, 'invalid_grant', 'That code belongs to a different tool.');
      if (sha256(String(form.code_verifier || '')) !== pending.challenge) return oauthError(400, 'invalid_grant', 'PKCE check failed.');
      return issue({ clientId, email: pending.email, name: pending.name, authAt: new Date(now()).toISOString() });
    }
    if (form.grant_type === 'refresh_token') {
      const key = sha256(String(form.refresh_token || ''));
      const grant = data.grants[key];
      if (!grant || grant.clientId !== clientId) return oauthError(400, 'invalid_grant', 'That connection has ended. Connect again.');
      delete data.grants[key]; // each refresh token works once
      const started = Date.parse(grant.authAt);
      const revoked = Date.parse(data.revokedBefore[grant.email] || 0) || 0;
      if (now() - started > GRANT_DAYS * 86400000 || started <= revoked) {
        await save();
        return oauthError(400, 'invalid_grant', 'That connection has ended. Connect again and sign in.');
      }
      return issue(grant);
    }
    return oauthError(400, 'unsupported_grant_type', 'Use authorization_code or refresh_token.');
  }

  // Who a bearer token acts as, or null. Checked on every connector request.
  async function verify(bearer) {
    const t = unsign(tokenKey, bearer);
    if (!t || t.t !== 'mcp' || t.aud !== where().resource || !t.email) return null;
    const email = String(t.email).toLowerCase();
    // Still allowed in (the allowed domains and addresses can change after a token was issued).
    // With paid plans on, someone with no live plan stays connected as a guest: their AI can
    // tell them so and hand them the link to choose one (src/mcp.js), and nothing else.
    const guest = !emailAllowed(cfg, email) && !(cfg.adminEmails || []).includes(email);
    if (guest && !cfg.allowGuests) return null;
    const data = await load();
    const revoked = Date.parse(data.revokedBefore[email] || 0) || 0;
    if (t.iat <= revoked) return null; // issued before the person disconnected
    return { email, name: t.name || email, guest, clientId: t.cid, client: data.clients[t.cid]?.client_name || 'An AI tool' };
  }

  // The AI tools a person has connected (one row per live connection).
  async function connections(email) {
    const data = await load();
    const revoked = Date.parse(data.revokedBefore[email] || 0) || 0;
    return Object.values(data.grants)
      .filter((g) => g.email === email && Date.parse(g.authAt) > revoked && now() - Date.parse(g.authAt) <= GRANT_DAYS * 86400000)
      .map((g) => ({ client: data.clients[g.clientId]?.client_name || 'An AI tool', since: g.authAt }));
  }

  // Every live connection, for the admin's list of people: email -> [{ client, since }].
  async function allConnections() {
    const data = await load();
    const out = {};
    for (const g of Object.values(data.grants)) {
      const revoked = Date.parse(data.revokedBefore[g.email] || 0) || 0;
      if (Date.parse(g.authAt) <= revoked || now() - Date.parse(g.authAt) > GRANT_DAYS * 86400000) continue;
      (out[g.email] ??= []).push({ client: data.clients[g.clientId]?.client_name || 'An AI tool', since: g.authAt });
    }
    return out;
  }

  // End every connection a person has, including tokens already handed out.
  async function disconnect(email) {
    const data = await load();
    for (const [k, g] of Object.entries(data.grants)) if (g.email === email) delete data.grants[k];
    data.revokedBefore[email] = new Date(now()).toISOString();
    await save();
  }

  return { get resource() { return where().resource; }, metadata, resourceMetadata, register, checkAuthorize, approve, deny, token, verify, connections, allConnections, disconnect };
}
