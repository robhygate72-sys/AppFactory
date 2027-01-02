// Review mode: the owner approves exactly what goes live.
//
// With review on, Coolify is pinned to one commit (the live version) and stops deploying
// on push. Everyone, owner included, works on their own branch (edit/<github-login>).
// App Factory lists each branch that has changes since the live version; the owner looks
// at the changes and taps Approve. App Factory then pins Coolify to that branch's commit,
// rebuilds, runs the usual checks, and only then records it as live and moves `main` to
// it. If the new version fails, the previous one is put back automatically.
//
// This doesn't need GitHub's paid branch protection: editors can push anywhere, but
// nothing reaches the live app unless App Factory deploys it, and only owners and
// admins can make App Factory do that.

export const personalBranch = (login) => `edit/${String(login).toLowerCase()}`;

export function createReview({ cfg, github, coolify, registry, provisioner, log = console, now = () => Date.now() }) {
  const owner = cfg.githubOwner;
  const cache = new Map(); // slug -> { at, list }

  const members = (app) => {
    const out = [];
    if (app.githubUser) out.push({ login: app.githubUser, email: app.createdBy, role: 'owner' });
    for (const e of app.editors || []) if (e.githubUser && e.status === 'invited') out.push({ login: e.githubUser, email: e.email, role: 'editor' });
    return out;
  };
  const whoseBranch = (app, branch) => members(app).find((m) => personalBranch(m.login) === branch) || null;

  async function ensureBranch(app, login) {
    if (!app.review?.enabled || !app.review.liveSha || !login) return;
    await github.createBranch(owner, app.repo, personalBranch(login), app.review.liveSha);
  }

  async function ensureBranches(app) {
    for (const m of members(app)) {
      try {
        await ensureBranch(app, m.login);
      } catch (e) {
        log.error?.(`[review] ${app.slug}: branch for ${m.login}: ${e.message}`);
      }
    }
  }

  // Make main match the live version, keeping any unapproved commits on a rescue branch.
  async function syncMain(app, sha) {
    const mainSha = await github.branchSha(owner, app.repo, 'main');
    if (!mainSha || mainSha === sha) return;
    const extra = await github.compare(owner, app.repo, sha, mainSha);
    if (extra.ahead > 0) {
      const name = `rescued/main-${new Date(now()).toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;
      await github.createBranch(owner, app.repo, name, mainSha);
      log.info?.(`[review] ${app.slug}: main had unapproved commits; kept them on ${name}`);
    }
    await github.setBranch(owner, app.repo, 'main', sha);
  }

  return {
    personalBranch,
    whoseBranch,
    ensureBranch,

    async enable(app, by) {
      const liveSha = await github.branchSha(owner, app.repo, 'main');
      if (!liveSha) throw new Error('The repo has no main branch yet.');
      await coolify.pinCommit(app.coolifyUuid, liveSha);
      app.review = { enabled: true, liveSha, liveAt: new Date(now()).toISOString(), approvedBy: by.email, history: app.review?.history || [], pending: null };
      await registry.put(app);
      await ensureBranches(app);
      cache.delete(app.slug);
    },

    async disable(app) {
      if (app.review?.liveSha) await syncMain(app, app.review.liveSha);
      await coolify.pinCommit(app.coolifyUuid, null);
      app.review = { ...app.review, enabled: false, pending: null };
      await registry.put(app);
      cache.delete(app.slug);
    },

    // Branches with changes that aren't live yet.
    async candidates(app, { fresh = false } = {}) {
      if (!app.review?.enabled) return [];
      const hit = cache.get(app.slug);
      if (!fresh && hit && now() - hit.at < 30000) return hit.list;
      const live = app.review.liveSha;
      const list = [];
      for (const b of (await github.listBranches(owner, app.repo)).slice(0, 30)) {
        // main is listed too: with review on, a push straight to main isn't live, and
        // hiding it left people wondering where their change went.
        if (b.name.startsWith('rescued/') || b.name.startsWith('rejected/') || b.sha === live) continue;
        try {
          const c = await github.compare(owner, app.repo, live, b.name);
          if (c.ahead === 0) continue;
          const m = whoseBranch(app, b.name);
          list.push({ direct: b.name === 'main', branch: b.name, sha: b.sha, ahead: c.ahead, behind: c.behind, files: c.files, url: c.url, commits: c.commits.slice(-3).reverse(), by: m?.email || c.commits.at(-1)?.author || '' });
        } catch (e) {
          log.error?.(`[review] ${app.slug}: compare ${b.name}: ${e.message}`);
        }
      }
      cache.set(app.slug, { at: now(), list });
      return list;
    },

    // Bring a branch up to date with the live version (merge live into it).
    async update(app, branch) {
      await github.merge(owner, app.repo, branch, app.review.liveSha, `Bring ${branch} up to date with the live version`);
      cache.delete(app.slug);
    },

    // Make `target` (a branch) contain everything in `source` (a branch or commit).
    // GitHub merges it line by line when it can. When the two sides changed the same
    // lines, the caller decides: `resolved` gives the final content of each clashing file
    // ([{ path, base64 }] or { path, delete: true }), and the merge is made file by file.
    // Returns { merged, sha } or { clash: [{ path, target, source }] } listing what to decide.
    async mergeInto(app, target, source, { resolved = [], message, author } = {}) {
      const targetSha = await github.branchSha(owner, app.repo, target);
      if (!targetSha) throw new Error(`There's no branch called ${target}.`);
      const sourceSha = (await github.branchSha(owner, app.repo, source)) || source;
      const theirs = await github.compareDetail(owner, app.repo, targetSha, sourceSha); // what source changed
      if (theirs.ahead === 0) return { merged: false, sha: targetSha };
      if (!resolved.length) {
        try {
          const sha = await github.merge(owner, app.repo, target, sourceSha, message);
          cache.delete(app.slug);
          return { merged: true, sha: sha || targetSha };
        } catch (e) {
          if (!e.conflict) throw e;
        }
      }
      const mine = await github.compareDetail(owner, app.repo, sourceSha, targetSha); // what target changed
      const mineBy = new Map(mine.files.map((f) => [f.path, f]));
      const answers = new Map(resolved.map((r) => [r.path, r]));
      const entries = [];
      const clash = [];
      for (const f of theirs.files) {
        const m = mineBy.get(f.path);
        if (!m) entries.push({ path: f.path, sha: f.sha }); // only source touched it: take source's
        else if (m.sha !== f.sha && !answers.has(f.path)) clash.push({ path: f.path, target: m, source: f });
      }
      if (clash.length) return { clash, targetSha, sourceSha, mergeBase: theirs.mergeBase };
      for (const r of resolved) {
        const m = mineBy.get(r.path);
        const gone = m ? m.status === 'removed' : false;
        if (r.delete) {
          const i = entries.findIndex((e) => e.path === r.path);
          if (i >= 0) entries.splice(i, 1);
          if (!gone) entries.push({ path: r.path, sha: null });
        } else {
          const i = entries.findIndex((e) => e.path === r.path);
          if (i >= 0) entries.splice(i, 1);
          entries.push({ path: r.path, base64: r.base64 });
        }
      }
      const made = await github.mergeCommit(owner, app.repo, target, { parents: [targetSha, sourceSha], entries, message, author });
      cache.delete(app.slug);
      return { merged: true, sha: made.sha, resolved: resolved.map((r) => r.path) };
    },

    // Turn a waiting change down. Nothing is lost: its commits are kept on a
    // rejected/... branch. A person's own branch starts again from the live version.
    async reject(app, branch) {
      const sha = await github.branchSha(owner, app.repo, branch);
      if (!sha) throw new Error(`There's no branch called ${branch}.`);
      const kept = `rejected/${branch.replace(/^edit\//, '').replace(/[^a-z0-9-]/gi, '-')}-${new Date(now()).toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;
      await github.createBranch(owner, app.repo, kept, sha);
      if (branch.startsWith('edit/') || branch === 'main') await github.setBranch(owner, app.repo, branch, app.review.liveSha);
      else await github.deleteBranch(owner, app.repo, branch);
      cache.delete(app.slug);
      return { kept };
    },
    forget: (slug) => cache.delete(slug),

    // Owner approves a branch: deploy exactly its current commit, keep it only if it works.
    async approve(app, branch, by) {
      if (!app.review?.enabled) throw new Error('Review isn\'t switched on for this app.');
      if (provisioner.isRunning(app.slug)) throw new Error('A build is already running. Try again when it has finished.');
      const sha = await github.branchSha(owner, app.repo, branch);
      if (!sha) throw new Error(`There's no branch called ${branch}.`);
      const c = await github.compare(owner, app.repo, app.review.liveSha, sha);
      if (c.ahead === 0) throw new Error('That branch has nothing new to approve.');
      if (c.behind > 0) throw new Error(`${branch} is missing changes that are already live. Tap "Bring up to date" first, check it again, then approve.`);

      const prev = app.review.liveSha;
      await coolify.pinCommit(app.coolifyUuid, sha);
      app.review.pending = { sha, branch, by: by.email, at: new Date(now()).toISOString(), prev };
      await registry.put(app);
      cache.delete(app.slug);

      // Build and check in the background; keep it only if it passes.
      const done = provisioner.run(app, { rebuild: true }).then(async (result) => {
        const a = (await registry.get(app.slug)) || result;
        if (a.status === 'ready') {
          a.review.history = [{ sha, branch, by: by.email, at: new Date(now()).toISOString() }, ...(a.review.history || [])].slice(0, 20);
          a.review.liveSha = sha;
          a.review.liveAt = new Date(now()).toISOString();
          a.review.approvedBy = by.email;
          a.review.pending = null;
          await registry.put(a);
          try {
            await syncMain(a, sha);
          } catch (e) {
            log.error?.(`[review] ${a.slug}: couldn't move main: ${e.message}`);
          }
          cache.delete(app.slug);
          return true;
        } else {
          const why = a.error || 'it failed its checks';
          log.error?.(`[review] ${a.slug}: ${branch} failed (${why}); restoring ${prev.slice(0, 7)}`);
          await coolify.pinCommit(a.coolifyUuid, prev);
          a.review.pending = null;
          await registry.put(a);
          await provisioner.run(a, { rebuild: true });
          const b = await registry.get(a.slug);
          b.error = `The approved change from ${branch} didn't work, so the previous version was put back. ${why}`.trim();
          if (b.status === 'ready') b.status = 'ready';
          await registry.put(b);
        }
        cache.delete(app.slug);
        return false;
      });
      // `done` resolves to whether it went live.
      return { done }; // checks above have passed; the build carries on in the background
    },
  };
}
