// GitHub REST calls App Factory needs. Uses one token (fine-grained PAT or
// GitHub App installation token) with Administration + Contents write on GITHUB_OWNER.
export class GitHubError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export function createGitHub(cfg, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  async function gh(method, path, body) {
    const res = await fetch(`${cfg.githubApiUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${cfg.githubToken}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'ewater-app-factory',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
    if (!res.ok) {
      const detail = json?.message || text || res.statusText;
      throw new GitHubError(`GitHub ${method} ${path} failed (${res.status}): ${detail}`, res.status, json);
    }
    return json;
  }

  return {
    // For the admin page: who the token belongs to and which of the owner's repos it can see.
    async diagnose(owner) {
      const out = {};
      try { out.login = (await gh('GET', '/user'))?.login; } catch (e) { out.loginError = e.message; }
      try {
        let repos;
        try { repos = await gh('GET', `/orgs/${owner}/repos?per_page=100&type=all`); }
        catch (e) { if (e.status !== 404) throw e; repos = await gh('GET', `/users/${owner}/repos?per_page=100&type=all`); }
        out.repos = (repos || []).map((r) => r.name);
      } catch (e) { out.reposError = e.message; }
      return out;
    },

    async getRepo(owner, name) {
      try {
        return await gh('GET', `/repos/${owner}/${name}`);
      } catch (e) {
        if (e.status === 404) return null;
        throw e;
      }
    },

    // Removing an app deletes its repo for good. Returns false when the repo was already gone.
    async deleteRepo(owner, name) {
      try {
        await gh('DELETE', `/repos/${owner}/${name}`);
        return true;
      } catch (e) {
        if (e.status === 404) return false;
        if (e.status === 403) throw new GitHubError(`GitHub would not delete the repo ${owner}/${name}. App Factory's GitHub token needs the repository permission "Administration: read and write", and the organisation must allow repositories to be deleted.`, 403, e.body);
        throw e;
      }
    },

    async userExists(username) {
      try {
        await gh('GET', `/users/${encodeURIComponent(username)}`);
        return true;
      } catch (e) {
        if (e.status === 404) return false;
        throw e;
      }
    },

    async createFromTemplate({ owner, name, description }) {
      const [tOwner, tRepo] = cfg.githubTemplate.split('/');
      return gh('POST', `/repos/${tOwner}/${tRepo}/generate`, {
        owner,
        name,
        description,
        private: cfg.repoPrivate,
        include_all_branches: false,
      });
    },

    // Repos made from a template fill in a few seconds after the API answers.
    async waitForBranch(owner, name, branch = 'main', tries = 15) {
      for (let i = 0; i < tries; i++) {
        try {
          return await gh('GET', `/repos/${owner}/${name}/branches/${branch}`);
        } catch (e) {
          if (e.status !== 404 && e.status !== 409) throw e;
        }
        await sleep(2000);
      }
      throw new Error(`The new repo ${owner}/${name} has no ${branch} branch yet; try again in a minute.`);
    },

    async putFile(owner, name, path, content, message) {
      let sha;
      try {
        const existing = await gh('GET', `/repos/${owner}/${name}/contents/${path}`);
        sha = existing?.sha;
      } catch (e) {
        if (e.status !== 404) throw e;
      }
      return gh('PUT', `/repos/${owner}/${name}/contents/${path}`, {
        message,
        content: Buffer.from(content).toString('base64'),
        ...(sha ? { sha } : {}),
      });
    },

    // ---- branches (review mode) ----
    async branchSha(owner, name, branch) {
      try {
        return (await gh('GET', `/repos/${owner}/${name}/branches/${encodeURIComponent(branch)}`))?.commit?.sha || null;
      } catch (e) {
        if (e.status === 404) return null;
        throw e;
      }
    },
    async listBranches(owner, name) {
      return ((await gh('GET', `/repos/${owner}/${name}/branches?per_page=100`)) || []).map((b) => ({ name: b.name, sha: b.commit?.sha }));
    },
    async createBranch(owner, name, branch, sha) {
      try {
        await gh('POST', `/repos/${owner}/${name}/git/refs`, { ref: `refs/heads/${branch}`, sha });
        return true;
      } catch (e) {
        if (e.status === 422) return false; // already exists
        throw e;
      }
    },
    async setBranch(owner, name, branch, sha) {
      return gh('PATCH', `/repos/${owner}/${name}/git/refs/heads/${branch}`, { sha, force: true });
    },
    // What `head` has that `base` hasn't (and vice versa).
    async compare(owner, name, base, head) {
      const c = await gh('GET', `/repos/${owner}/${name}/compare/${base}...${encodeURIComponent(head)}`);
      return {
        ahead: c.ahead_by,
        behind: c.behind_by,
        url: c.html_url,
        files: (c.files || []).length,
        commits: (c.commits || []).map((x) => ({
          sha: x.sha,
          message: String(x.commit?.message || '').split('\n')[0],
          author: x.author?.login || x.commit?.author?.name || '',
          date: x.commit?.author?.date || '',
        })),
      };
    },
    // Merge `head` (branch or sha) into branch `base`. Returns the new sha, or null if nothing to merge.
    async merge(owner, name, base, head, message) {
      try {
        const r = await gh('POST', `/repos/${owner}/${name}/merges`, { base, head, commit_message: message });
        return r?.sha || null;
      } catch (e) {
        if (e.status === 409) {
          const err = new Error('These changes clash with the live version and need sorting out by hand.');
          err.conflict = true;
          throw err;
        }
        throw e;
      }
    },

    async removeAccess(owner, name, username) {
      try {
        await gh('DELETE', `/repos/${owner}/${name}/collaborators/${encodeURIComponent(username)}`);
      } catch (e) {
        if (e.status !== 404) throw e;
      }
      // Also cancel an invitation they haven't accepted yet.
      const invites = (await gh('GET', `/repos/${owner}/${name}/invitations?per_page=100`)) || [];
      for (const inv of invites) {
        if (String(inv.invitee?.login || '').toLowerCase() === username.toLowerCase()) {
          await gh('DELETE', `/repos/${owner}/${name}/invitations/${inv.id}`);
        }
      }
    },

    // 'User' or 'Organization': who owns the apps' repos. A personal account has no members.
    async ownerType(owner) {
      return (await gh('GET', `/users/${encodeURIComponent(owner)}`))?.type || null;
    },

    // ---- organisation membership ----
    // 'active', 'pending' (invited, not accepted yet), or null when they aren't a member.
    // Also returns the role, so an owner is never touched.
    async orgMembership(org, username) {
      try {
        const m = await gh('GET', `/orgs/${org}/memberships/${encodeURIComponent(username)}`);
        return m?.state ? { state: m.state, role: m.role || 'member' } : null;
      } catch (e) {
        if (e.status === 404) return null;
        throw e;
      }
    },
    // Invites the account as an ordinary member. Needs the token's organisation
    // permission "Members: read and write". Only call it for someone who is not a member:
    // on an existing member this call sets their role.
    async inviteToOrg(org, username) {
      const m = await gh('PUT', `/orgs/${org}/memberships/${encodeURIComponent(username)}`, { role: 'member' });
      return m?.state || 'pending';
    },
    // What every member can do on every repo: 'none', 'read', 'write' or 'admin'.
    // null when GitHub doesn't say (the owner is a personal account, or the token can't see it).
    async orgBasePermission(org) {
      try {
        return (await gh('GET', `/orgs/${org}`))?.default_repository_permission || null;
      } catch (e) {
        if (e.status === 404 || e.status === 403) return null;
        throw e;
      }
    },

    // ---- files (the App Factory connector works on an app's code through these) ----
    // Every file on a branch: [{ path, size }]. `truncated` if GitHub cut a huge repo short.
    async listTree(owner, name, branch) {
      const t = await gh('GET', `/repos/${owner}/${name}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
      return { files: (t.tree || []).filter((x) => x.type === 'blob').map((x) => ({ path: x.path, size: x.size || 0, sha: x.sha })), truncated: !!t.truncated };
    },
    // One file's bytes, or null when it isn't there.
    async readFile(owner, name, branch, filePath) {
      try {
        const f = await gh('GET', `/repos/${owner}/${name}/contents/${filePath.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(branch)}`);
        if (Array.isArray(f) || f?.type !== 'file') return null;
        if (f.content != null && f.encoding === 'base64' && f.content !== '') return { bytes: Buffer.from(f.content, 'base64'), size: f.size, sha: f.sha };
        // Files over 1 MB come back without content: fetch the blob.
        const b = await gh('GET', `/repos/${owner}/${name}/git/blobs/${f.sha}`);
        return { bytes: Buffer.from(b.content || '', 'base64'), size: f.size, sha: f.sha };
      } catch (e) {
        if (e.status === 404) return null;
        throw e;
      }
    },
    // One commit that writes and deletes several files. `files` is [{ path, base64 }].
    // Fails (conflict) if the branch moved while the commit was being made.
    async commitFiles(owner, name, branch, { files = [], deletes = [], message, author }) {
      const head = await gh('GET', `/repos/${owner}/${name}/git/ref/heads/${branch}`);
      const parent = head.object.sha;
      const base = (await gh('GET', `/repos/${owner}/${name}/git/commits/${parent}`)).tree.sha;
      const tree = [];
      const blobs = {};
      for (const f of files) {
        const blob = await gh('POST', `/repos/${owner}/${name}/git/blobs`, { content: f.base64, encoding: 'base64' });
        blobs[f.path] = blob.sha;
        tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
      }
      for (const p of deletes) tree.push({ path: p, mode: '100644', type: 'blob', sha: null });
      const made = await gh('POST', `/repos/${owner}/${name}/git/trees`, { base_tree: base, tree });
      if (made.sha === base) return { sha: parent, unchanged: true, blobs };
      const commit = await gh('POST', `/repos/${owner}/${name}/git/commits`, { message, tree: made.sha, parents: [parent], ...(author ? { author } : {}) });
      try {
        await gh('PATCH', `/repos/${owner}/${name}/git/refs/heads/${branch}`, { sha: commit.sha, force: false });
      } catch (e) {
        if (e.status === 422) {
          const err = new Error('Someone else changed the code at the same moment. Read the files again and retry.');
          err.conflict = true;
          throw err;
        }
        throw e;
      }
      return { sha: commit.sha, blobs };
    },

    // What `head` changed since the point where it and `base` last agreed: one row per
    // file, with the file's new blob (sha) and, for text, the lines that changed (patch).
    async compareDetail(owner, name, base, head) {
      const c = await gh('GET', `/repos/${owner}/${name}/compare/${base}...${encodeURIComponent(head)}`);
      const files = [];
      for (const f of c.files || []) {
        // A rename is the old name going and the new one arriving.
        if (f.status === 'renamed' && f.previous_filename) files.push({ path: f.previous_filename, status: 'removed', sha: null });
        files.push({ path: f.filename, status: f.status === 'removed' ? 'removed' : f.status === 'added' || f.status === 'renamed' ? 'added' : 'changed', sha: f.status === 'removed' ? null : f.sha, additions: f.additions || 0, deletions: f.deletions || 0, patch: f.patch || '' });
      }
      return { ahead: c.ahead_by, behind: c.behind_by, mergeBase: c.merge_base_commit?.sha || null, files, commits: (c.commits || []).map((x) => ({ sha: x.sha, message: String(x.commit?.message || '').split('\n')[0], author: x.author?.login || x.commit?.author?.name || '', date: x.commit?.author?.date || '' })) };
    },
    // A merge made file by file: `branch` keeps its own files, takes `entries` on top
    // ([{ path, sha }] to use an existing blob, { path, base64 } for new content, sha null to
    // delete), and records both sides as parents. parents[0] must be the branch's head.
    async mergeCommit(owner, name, branch, { parents, entries, message, author }) {
      const base = (await gh('GET', `/repos/${owner}/${name}/git/commits/${parents[0]}`)).tree.sha;
      const tree = [];
      for (const e of entries) {
        let sha = e.sha;
        if (e.base64 != null) sha = (await gh('POST', `/repos/${owner}/${name}/git/blobs`, { content: e.base64, encoding: 'base64' })).sha;
        tree.push({ path: e.path, mode: '100644', type: 'blob', sha });
      }
      const made = await gh('POST', `/repos/${owner}/${name}/git/trees`, { base_tree: base, tree });
      const commit = await gh('POST', `/repos/${owner}/${name}/git/commits`, { message, tree: made.sha, parents, ...(author ? { author } : {}) });
      try {
        await gh('PATCH', `/repos/${owner}/${name}/git/refs/heads/${branch}`, { sha: commit.sha, force: false });
      } catch (e) {
        if (e.status === 422) {
          const err = new Error('The branch changed at the same moment. Try again.');
          err.conflict = true;
          throw err;
        }
        throw e;
      }
      return { sha: commit.sha };
    },
    async deleteBranch(owner, name, branch) {
      try {
        await gh('DELETE', `/repos/${owner}/${name}/git/refs/heads/${branch}`);
      } catch (e) {
        if (e.status !== 404 && e.status !== 422) throw e;
      }
    },

    async addCollaborator(owner, name, username) {
      return gh('PUT', `/repos/${owner}/${name}/collaborators/${encodeURIComponent(username)}`, { permission: 'push' });
    },
  };
}
