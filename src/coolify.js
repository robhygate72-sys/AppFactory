// Coolify API (v4, /api/v1) calls App Factory needs.
export class CoolifyError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export function createCoolify(cfg) {
  async function api(method, path, body) {
    const res = await fetch(`${cfg.coolifyUrl}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${cfg.coolifyToken}`,
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
    if (!res.ok) {
      let detail = json?.message || text || res.statusText;
      if (json?.errors) detail += ' ' + JSON.stringify(json.errors);
      if (json?.conflicts) detail += ' ' + json.conflicts.map((c) => `${c.domain} is used by ${c.resource_name}`).join('; ');
      throw new CoolifyError(`Coolify ${method} ${path} failed (${res.status}): ${detail}`, res.status, json);
    }
    return json;
  }

  // Fill in project / server / GitHub-app UUIDs when they aren't set and there is only one choice.
  let resolved = null;
  async function resolveTargets() {
    if (resolved) return resolved;
    const pick = async (configured, path, label) => {
      if (configured) return configured;
      const items = await api('GET', path);
      if (Array.isArray(items) && items.length === 1) return items[0].uuid;
      throw new Error(`Set ${label} in App Factory's settings (Coolify has ${Array.isArray(items) ? items.length : 0} to choose from — see /admin).`);
    };
    resolved = {
      projectUuid: await pick(cfg.coolifyProjectUuid, '/projects', 'COOLIFY_PROJECT_UUID'),
      serverUuid: await pick(cfg.coolifyServerUuid, '/servers', 'COOLIFY_SERVER_UUID'),
      githubAppUuid: await pick(cfg.coolifyGithubAppUuid, '/github-apps', 'COOLIFY_GITHUB_APP_UUID'),
    };
    return resolved;
  }

  return {
    api,
    resolveTargets,

    version: () => api('GET', '/version'),
    listProjects: () => api('GET', '/projects'),
    listServers: () => api('GET', '/servers'),
    listGithubApps: () => api('GET', '/github-apps'),

    async createApp({ name, description, repoFullName, deployNow = true, limits = null }) {
      const t = await resolveTargets();
      return api('POST', '/applications/private-github-app', {
        project_uuid: t.projectUuid,
        server_uuid: t.serverUuid,
        environment_name: cfg.coolifyEnvironment,
        github_app_uuid: t.githubAppUuid,
        git_repository: repoFullName,
        git_branch: 'main',
        build_pack: 'dockerfile',
        ports_exposes: cfg.appPort,
        name,
        description,
        // No public address: the only route in is App Factory's sign-in gate.
        autogenerate_domain: false,
        is_preview_deployments_enabled: false,
        is_consistent_container_name_enabled: true, // container is reachable as http://<uuid>:<port>
        is_auto_deploy_enabled: true,
        is_force_https_enabled: true,
        health_check_enabled: true, // Coolify checks /health inside the container
        health_check_path: '/health',
        health_check_port: cfg.appPort,
        ...(limits ? limits : cfg.appMemoryLimit ? { limits_memory: cfg.appMemoryLimit } : {}),
        tags: ['app-factory'],
        instant_deploy: deployNow,
      });
    },

    getApp: (uuid) => api('GET', `/applications/${uuid}`),
    // Review mode: deploy only this exact commit, and never on push. sha null = back to normal.
    pinCommit: (uuid, sha) =>
      api('PATCH', `/applications/${uuid}`, sha ? { git_commit_sha: sha, is_auto_deploy_enabled: false } : { git_commit_sha: 'HEAD', is_auto_deploy_enabled: true }),
    updateApp: (uuid, body) => api('PATCH', `/applications/${uuid}`, body),
    // Remove every public address Coolify has for the app.
    async clearDomains(uuid) {
      try {
        return await api('PATCH', `/applications/${uuid}`, { domains: '' });
      } catch (e) {
        if (e.status !== 422 && e.status !== 400) throw e;
        return api('PATCH', `/applications/${uuid}`, { domains: null });
      }
    },
    // Set one environment variable on an app (change it if it exists, else add it). A secret is
    // also marked "shown once", so Coolify hides the value after it is saved; an older Coolify
    // that doesn't know that flag gets the plain call.
    async setEnv(uuid, key, value, { secret = false } = {}) {
      const send = async (extra) => {
        const body = { key, value, is_preview: false, ...extra };
        try {
          return await api('PATCH', `/applications/${uuid}/envs`, body);
        } catch (e) {
          if (e.status !== 404) throw e;
          return api('POST', `/applications/${uuid}/envs`, body);
        }
      };
      if (!secret) return send({});
      try {
        return await send({ is_shown_once: true });
      } catch (e) {
        if (e.status !== 422 && e.status !== 400) throw e;
        return send({});
      }
    },
    // Names only: values are secrets and never leave Coolify through App Factory.
    async listEnvNames(uuid) {
      const r = await api('GET', `/applications/${uuid}/envs`);
      return [...new Set((Array.isArray(r) ? r : []).filter((e) => !e.is_preview).map((e) => e.key))].sort();
    },
    // Every variable with its Coolify id (no values), for removing one.
    async listEnvs(uuid) {
      const r = await api('GET', `/applications/${uuid}/envs`);
      return (Array.isArray(r) ? r : []).filter((e) => !e.is_preview).map((e) => ({ key: e.key, uuid: e.uuid }));
    },
    // Remove one environment variable from an app (every copy of that name).
    async deleteEnv(uuid, key) {
      const hits = (await this.listEnvs(uuid)).filter((e) => e.key === key);
      for (const e of hits) await api('DELETE', `/applications/${uuid}/envs/${e.uuid}`);
      return hits.length;
    },
    // What the running app has printed lately.
    async appLogs(uuid, lines = 100) {
      const r = await api('GET', `/applications/${uuid}/logs?lines=${lines}`);
      return typeof r === 'string' ? r : String(r?.logs ?? r?.raw ?? '');
    },
    getDeployment: (deploymentUuid) => api('GET', `/deployments/${deploymentUuid}`),
    listBackups: (databaseUuid) => api('GET', `/databases/${databaseUuid}/backups`),
    listDeployments: (uuid) => api('GET', `/deployments/applications/${uuid}?skip=0&take=5`),
    // Stops the app's container (its code, settings and database are kept).
    stopApp: (uuid) => api('POST', `/applications/${uuid}/stop`),
    // Starts the app's container again from the image it already has, without building.
    restartApp: (uuid) => api('POST', `/applications/${uuid}/restart`),
    // Stops a build that is still running. Older Coolify versions have no such call.
    activeBuilds: () => api('GET', '/deployments'),
    // CPU % and memory in MB over the last minutes. Coolify 4.8 or later, with metrics turned on.
    appMetrics: (uuid, minutes) => api('GET', `/applications/${uuid}/metrics?minutes=${minutes}`),
    async cancelDeployment(deploymentUuid) {
      try {
        return await api('POST', `/deployments/${deploymentUuid}/cancel`);
      } catch (e) {
        if (e.status === 404 || e.status === 405) return null;
        throw e;
      }
    },
    redeploy: (uuid) => api('POST', `/applications/${uuid}/start?force=false`),
    deleteApp: (uuid) => api('DELETE', `/applications/${uuid}?delete_volumes=true&docker_cleanup=true`),
  };
}
