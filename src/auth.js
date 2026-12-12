import { createRemoteJWKSet, jwtVerify } from 'jose';
import { whoMaySignIn } from './config.js';

// Google sign-in (OpenID Connect, authorisation-code flow), limited to the
// Google Workspace domains in ALLOWED_GOOGLE_DOMAINS and the addresses in ALLOWED_EMAILS.
export function createGoogleAuth(cfg) {
  const jwks = createRemoteJWKSet(new URL(cfg.googleJwksUrl));
  const redirectUri = `${cfg.publicUrl}/auth/callback`;

  function authUrl({ state, nonce }) {
    const u = new URL(cfg.googleAuthUrl);
    u.search = new URLSearchParams({
      client_id: cfg.googleClientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      prompt: 'select_account',
      // A hint for Google's account picker; the real check is on the token below.
      ...(cfg.allowedDomains.length === 1 && !cfg.allowedEmails.length ? { hd: cfg.allowedDomains[0] } : {}),
    }).toString();
    return u.toString();
  }

  async function exchange(code, expectedNonce) {
    const res = await fetch(cfg.googleTokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: cfg.googleClientId,
        client_secret: cfg.googleClientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    if (!res.ok) throw new Error(`Google token exchange failed (${res.status})`);
    const { id_token: idToken } = await res.json();
    if (!idToken) throw new Error('Google returned no ID token');

    const { payload } = await jwtVerify(idToken, jwks, {
      issuer: cfg.googleIssuers,
      audience: cfg.googleClientId,
    });
    if (payload.nonce !== expectedNonce) throw new Error('Sign-in check failed (nonce)');
    if (!payload.email_verified) throw new Error('Your Google email address is not verified');

    const email = String(payload.email || '').toLowerCase();
    // A listed address gets in from any domain (Google has verified it belongs to this
    // person). Otherwise the account must belong to an allowed Workspace: `hd` is only
    // present for Workspace accounts, so personal Gmail is refused.
    const hd = String(payload.hd || '').toLowerCase();
    const listed = cfg.allowedEmails.includes(email);
    const inDomain = !!hd && cfg.allowedDomains.includes(hd) && email.endsWith(`@${hd}`);
    // With paid plans on, anyone Google has verified may sign in: without a plan they
    // can only see the plans and pay (src/server.js keeps them there).
    const shared = !!cfg.inviteAnyone && !!cfg.isShared?.(email); // added to someone's app
    if (!listed && !inDomain && !shared && !cfg.isMember?.(email) && cfg.allowGuests) {
      return { email, name: payload.name || email, picture: payload.picture || '' };
    }
    if (!listed && !inDomain && !shared && !cfg.isMember?.(email)) {
      const err = new Error(cfg.allowedEmails.length
        ? `${email} hasn't been invited to App Factory. Ask an admin to add it.`
        : `Only ${whoMaySignIn(cfg)} Google accounts can use App Factory.`);
      err.forbidden = true;
      throw err;
    }
    return { email, name: payload.name || email, picture: payload.picture || '' };
  }

  return { authUrl, exchange };
}
