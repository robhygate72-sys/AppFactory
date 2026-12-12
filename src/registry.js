import fs from 'node:fs/promises';
import path from 'node:path';

// A small JSON file listing the apps App Factory has made and who made them.
// Keep DATA_DIR on a persistent volume in Coolify.
export function createRegistry(dataDir) {
  const file = path.join(dataDir, 'apps.json');
  let cache = null;
  let writing = Promise.resolve();

  async function load() {
    if (cache) return cache;
    try {
      cache = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      cache = { apps: {} };
    }
    cache.users ??= {};
    return cache;
  }

  async function save() {
    const data = JSON.stringify(cache, null, 2);
    writing = writing.then(async () => {
      await fs.mkdir(dataDir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, data);
      await fs.rename(tmp, file);
    });
    return writing;
  }

  return {
    async all() {
      const { apps } = await load();
      return Object.values(apps).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async get(slug) {
      return (await load()).apps[slug] || null;
    },
    async put(app) {
      (await load()).apps[app.slug] = app;
      await save();
      return app;
    },
    // People: eWATER email -> { githubUser, name, linkedAt }
    async getUser(email) {
      return (await load()).users[String(email).toLowerCase()] || null;
    },
    async allUsers() {
      return { ...(await load()).users };
    },
    async putUser(email, data) {
      (await load()).users[String(email).toLowerCase()] = data;
      await save();
      return data;
    },
    async remove(slug) {
      delete (await load()).apps[slug];
      await save();
    },
  };
}
