// "Connect GitHub": people prove a GitHub account is theirs by signing in to GitHub.
// App Factory asks for no permissions (no scopes); it only reads who signed in, then
// throws GitHub's token away. GitHub's own screen also lets people create a free account.
export function createGithubOAuth(cfg) {
  const redirectUri = () => `${cfg.publicUrl}/github/callback`;

  return {
    configured: () => !!(cfg.githubOAuthClientId && cfg.githubOAuthClientSecret),

    authorizeUrl(state) {
      const u = new URL(`${cfg.githubWebUrl}/login/oauth/authorize`);
      u.search = new URLSearchParams({
        client_id: cfg.githubOAuthClientId,
        redirect_uri: redirectUri(),
        state,
        allow_signup: 'true',
        prompt: 'select_account',
      }).toString();
      return u.toString();
    },

    // Returns { login, id } for the GitHub account that just signed in.
    async identify(code) {
      const res = await fetch(`${cfg.githubWebUrl}/login/oauth/access_token`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          client_id: cfg.githubOAuthClientId,
          client_secret: cfg.githubOAuthClientSecret,
          code,
          redirect_uri: redirectUri(),
        }),
      });
      const tok = await res.json().catch(() => ({}));
      if (!res.ok || !tok.access_token) throw new Error(`GitHub sign-in failed${tok.error_description ? `: ${tok.error_description}` : ''}`);
      const me = await fetch(`${cfg.githubApiUrl}/user`, {
        headers: { authorization: `Bearer ${tok.access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'ewater-app-factory' },
      });
      const user = await me.json().catch(() => ({}));
      if (!me.ok || !user.login) throw new Error('Could not read your GitHub account');
      return { login: user.login, id: user.id };
    },
  };
}
