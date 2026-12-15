import { emailAllowed, validEmail, whoMaySignIn } from './config.js';

// Who can change each app's code (and so work on it with their Claude).
//
// GitHub gives repo access to GitHub accounts, not email addresses, so App Factory
// keeps one link per person: eWATER email -> GitHub account. The link is only made by
// the person signing in to GitHub ("Connect GitHub"), so nobody can point an invite at
// someone else's account. Owners invite colleagues by eWATER email; if the colleague
// has connected GitHub the repo invite goes out at once, otherwise it waits and goes
// out as soon as they connect.

export function createEditors({ cfg, github, registry, log = console, onAccess }) {
  const owner = cfg.githubOwner;
  const norm = (e) => String(e || '').trim().toLowerCase();
  const allowedEmail = (e) => emailAllowed(cfg, e);

  // Is GITHUB_OWNER a personal account rather than an organisation? Asked once.
  let ownerType = null;
  async function ownerIsUser() {
    if (ownerType === null) {
      try { ownerType = (await github.ownerType?.(owner)) || 'Organization'; } catch { return false; }
    }
    return ownerType === 'User';
  }

  const isOwner = (app, user) => norm(app.createdBy) === norm(user.email);
  const editorEntry = (app, email) => (app.editors || []).find((x) => norm(x.email) === norm(email));
  const canEdit = (app, user) => user.isAdmin || isOwner(app, user) || !!editorEntry(app, user.email);
  const canManage = (app, user) => user.isAdmin || isOwner(app, user);

  // Give one editor entry repo access, if they have linked GitHub.
  async function grant(app, entry) {
    const person = await registry.getUser(entry.email);
    if (!person?.githubUser || !person.verified) {
      entry.status = 'needs-github';
      entry.githubUser = null;
      return;
    }
    if (!app.steps?.repo) {
      entry.status = 'waiting-for-repo';
      return;
    }
    try {
      await github.addCollaborator(owner, app.repo, person.githubUser);
      entry.githubUser = person.githubUser;
      entry.status = 'invited';
      entry.error = null;
      await onAccess?.(app, person.githubUser); // e.g. their own branch, if review is on
    } catch (e) {
      entry.status = 'error';
      entry.error = e.message;
    }
  }

  // Make this person a member of the GitHub organisation that owns the apps, so tools
  // that check organisation membership (Claude's GitHub link, for one) accept them.
  // Never fails the caller: the outcome is kept on the person's record.
  async function ensureMember(email) {
    const person = await registry.getUser(email);
    if (!person?.verified || !person.githubUser) return null;
    // A personal GitHub account has no members: repo invites are all that's needed.
    if (await ownerIsUser()) return null;
    let org;
    try {
      const have = await github.orgMembership(owner, person.githubUser);
      org = have ? { state: have.state } : { state: await github.inviteToOrg(owner, person.githubUser) };
    } catch (e) {
      const hint = e.status === 403 || e.status === 404
        ? ` App Factory's GitHub token needs the organisation permission "Members: read and write" on ${owner}.`
        : '';
      org = { state: 'error', error: `${e.message}${hint}` };
      log.error?.(`[editors] ${email}: could not add ${person.githubUser} to ${owner}: ${e.message}`);
    }
    org.login = person.githubUser;
    org.at = new Date().toISOString();
    await registry.putUser(email, { ...(await registry.getUser(email)), org });
    return org;
  }

  return {
    canEdit,
    canManage,
    ensureMember,

    // Catch up everyone who connected GitHub before membership existed, or whose invite
    // failed or is still waiting. Returns one row per connected person.
    async syncMembers() {
      const rows = [];
      if (await ownerIsUser()) return rows;
      for (const [email, person] of Object.entries(await registry.allUsers())) {
        if (!person?.verified || !person.githubUser) continue;
        const current = person.org?.login === person.githubUser ? person.org : null;
        const org = current?.state === 'active' ? current : await ensureMember(email);
        rows.push({ email, login: person.githubUser, state: org?.state || 'error', error: org?.error || null });
      }
      return rows;
    },
    isOwner,
    allowedEmail,
    ownerIsUser,

    async add(app, email, by) {
      email = norm(email);
      if (cfg.inviteAnyone ? !validEmail(email) : !allowedEmail(email)) {
        return cfg.inviteAnyone ? `"${email.slice(0, 80)}" isn't an email address.` : `Only people who can sign in to App Factory (${whoMaySignIn(cfg)}) can be added.`;
      }
      if ((app.editors || []).length >= 25) return 'An app can have at most 25 editors.';
      if (norm(app.createdBy) === email) return 'That person already owns this app.';
      if (editorEntry(app, email)) return `${email} is already an editor.`;
      const entry = { email, addedBy: by.email, addedAt: new Date().toISOString(), status: 'pending', githubUser: null, error: null };
      app.editors = [...(app.editors || []), entry];
      await grant(app, entry);
      await registry.put(app);
      return null;
    },

    async remove(app, email) {
      const entry = editorEntry(app, email);
      if (!entry) return 'Not an editor.';
      if (entry.githubUser) await github.removeAccess(owner, app.repo, entry.githubUser);
      app.editors = app.editors.filter((x) => x !== entry);
      await registry.put(app);
      return null;
    },

    // Re-try every editor entry that is still waiting (e.g. after the repo was created).
    async grantPending(app) {
      let changed = false;
      for (const entry of app.editors || []) {
        if (entry.status !== 'invited') {
          await grant(app, entry);
          changed = true;
        }
      }
      if (changed) await registry.put(app);
    },

    // Someone has just proved a GitHub account is theirs (signed in to GitHub).
    // Update every app they own or edit.
    async linkVerified(user, { login, id }) {
      for (const [email, other] of Object.entries(await registry.allUsers())) {
        if (email !== String(user.email).toLowerCase() && other.verified && String(other.githubId) === String(id)) {
          return `That GitHub account (${login}) is already connected to ${email}. Each person needs their own.`;
        }
      }
      const before = await registry.getUser(user.email);
      const prevLogin = before?.verified ? before.githubUser : null;
      await registry.putUser(user.email, { ...(before || {}), githubUser: login, githubId: id, verified: true, name: user.name, linkedAt: new Date().toISOString() });

      for (const app of await registry.all()) {
        if (!app.steps?.repo) continue;
        try {
          if (isOwner(app, user) && (app.githubUser || '').toLowerCase() !== login.toLowerCase()) {
            if (app.githubUser) await github.removeAccess(owner, app.repo, app.githubUser).catch(() => {});
            await github.addCollaborator(owner, app.repo, login);
            app.githubUser = login;
            app.steps.collaborator = true;
            await registry.put(app);
            await onAccess?.(app, login);
          }
          const entry = editorEntry(app, user.email);
          if (entry && (entry.status !== 'invited' || entry.githubUser !== login)) {
            if (entry.githubUser && entry.githubUser !== login) await github.removeAccess(owner, app.repo, entry.githubUser).catch(() => {});
            await grant(app, entry);
            await registry.put(app);
          }
        } catch (e) {
          log.error?.(`[editors] ${app.slug}: ${e.message}`);
        }
      }
      if (prevLogin && prevLogin.toLowerCase() !== login.toLowerCase()) log.info?.(`[editors] ${user.email}: GitHub ${prevLogin} -> ${login}`);
      await ensureMember(user.email);
      return null;
    },

    // Apps where this person has been added but can't get in until they link GitHub.
    async waitingFor(user) {
      const out = [];
      for (const app of await registry.all()) {
        const entry = editorEntry(app, user.email);
        if (entry && entry.status === 'needs-github') out.push(app);
      }
      return out;
    },
  };
}
