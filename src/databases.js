// Shared storage: a Postgres database per app, on one Postgres server.
//
// An admin creates the Postgres server once in Coolify, with a nightly backup of all
// its databases to off-server storage, and gives App Factory its admin address
// (DATABASE_ADMIN_URL). When an owner turns storage on for an app, App Factory creates
// a database and a login that can reach only that database, and hands the app its
// address in the DATABASE_URL setting. The password is kept nowhere else: turning
// storage on again makes a new one and updates the setting.
import crypto from 'node:crypto';
import pg from 'pg';

// tap-placement -> app_tap_placement (database and login share the name).
export const databaseName = (slug) => `app_${String(slug).replace(/-/g, '_')}`;
const ident = (name) => {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(name)) throw new Error(`Not a safe database name: ${name}`);
  return `"${name}"`;
};

async function pgConnect(url) {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 8000, statement_timeout: 30000 });
  await client.connect();
  return client;
}

export function createDatabases({ cfg, coolify, connect = pgConnect, newPassword = () => crypto.randomBytes(24).toString('hex') }) {
  const configured = () => !!cfg.databaseAdminUrl;

  async function withAdmin(fn) {
    if (!configured()) throw new Error('Shared storage isn\'t set up in App Factory yet (DATABASE_ADMIN_URL). Ask an admin.');
    let client;
    try {
      client = await connect(cfg.databaseAdminUrl);
    } catch (e) {
      throw new Error(`App Factory couldn't reach the database server: ${e.message}`);
    }
    try {
      return await fn(client);
    } finally {
      await client.end().catch(() => {});
    }
  }

  // The address the app uses: same server as the admin address, its own database and login.
  function appUrl(name, password) {
    const u = new URL(cfg.databaseAdminUrl);
    u.username = name;
    u.password = password;
    u.pathname = `/${name}`;
    return u.toString();
  }

  // Renames a left-over database and its login, so a new app of that name starts empty and
  // can't reach the old data. Nothing is deleted: the Admin page still lists it.
  async function setAside(db, name) {
    const suffix = `_old_${Date.now().toString(36)}`;
    const aside = ident(`${name.slice(0, 63 - suffix.length)}${suffix}`);
    const id = ident(name);
    if ((await db.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount) {
      await db.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [name]);
      await db.query(`ALTER DATABASE ${id} RENAME TO ${aside}`);
    }
    if ((await db.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name])).rowCount) {
      await db.query(`ALTER ROLE ${id} RENAME TO ${aside}`);
      await db.query(`ALTER ROLE ${aside} NOLOGIN`);
    }
  }

  return {
    configured,

    // The app is being removed: delete its database and login for good. Anything still
    // connected is cut off. Safe to run again. Needs Postgres 13 or later.
    async remove(app) {
      const name = app.database?.name;
      if (!name) return;
      if (!name.startsWith('app_')) throw new Error(`Not an app's database: ${name}`);
      const id = ident(name);
      await withAdmin(async (db) => {
        await db.query(`DROP DATABASE IF EXISTS ${id} WITH (FORCE)`);
        await db.query(`DROP ROLE IF EXISTS ${id}`);
      });
    },

    // Create (or repair) the app's database and login, and give the app its address.
    // Safe to run again: the data is kept, the password is replaced.
    async enable(app) {
      const name = databaseName(app.slug);
      const id = ident(name);
      const password = newPassword();
      if (!/^[a-f0-9]{32,}$/.test(password)) throw new Error('Bad generated password');
      await withAdmin(async (db) => {
        // This app has never had storage, yet the name is in use: it was left by an app of the
        // same name that was removed. Its data isn't this app's, so it is put aside, login too.
        if (!app.database) await setAside(db, name);
        const role = await db.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name]);
        await db.query(`${role.rowCount ? 'ALTER' : 'CREATE'} ROLE ${id} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 20`);
        const exists = await db.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
        if (!exists.rowCount) await db.query(`CREATE DATABASE ${id} OWNER ${id}`);
        // Only this app's login (and the admin) can connect to it, and app logins can't
        // connect to the server's own "postgres" database.
        await db.query(`REVOKE ALL ON DATABASE ${id} FROM PUBLIC`);
        await db.query(`GRANT ALL ON DATABASE ${id} TO ${id}`);
        await db.query('REVOKE CONNECT ON DATABASE postgres FROM PUBLIC');
      });
      await coolify.setEnv(app.coolifyUuid, 'DATABASE_URL', appUrl(name, password));
      return { name };
    },

    // For the Admin page: is the server reachable, and how big is each app's database?
    async status() {
      if (!configured()) return { configured: false };
      try {
        return await withAdmin(async (db) => {
          const r = await db.query("SELECT datname AS name, pg_database_size(datname) AS bytes FROM pg_database WHERE datname LIKE 'app\\_%' ORDER BY datname");
          return { configured: true, ok: true, databases: r.rows.map((x) => ({ name: x.name, bytes: Number(x.bytes) })) };
        });
      } catch (e) {
        return { configured: true, ok: false, error: e.message };
      }
    },

    // Over its plan's database space: new connections can read but not write, and the
    // app's open connections are closed so that takes effect now. `on: false` undoes it.
    async setReadOnly(name, on) {
      const id = ident(name);
      await withAdmin(async (db) => {
        await db.query(on ? `ALTER ROLE ${id} SET default_transaction_read_only = on` : `ALTER ROLE ${id} RESET default_transaction_read_only`);
        await db.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [name]);
      });
    },

    // Newest backup run that Coolify reports for the Postgres server, if it will say.
    async lastBackup() {
      if (!cfg.coolifyDatabaseUuid) return null;
      try {
        const r = await coolify.listBackups(cfg.coolifyDatabaseUuid);
        const schedules = Array.isArray(r) ? r : r?.backups || r?.data || [];
        const runs = schedules.flatMap((s) => s.executions || s.latest_executions || []);
        const newest = runs.filter((x) => x && (x.finished_at || x.created_at)).sort((a, b) => String(b.finished_at || b.created_at).localeCompare(String(a.finished_at || a.created_at)))[0];
        return { schedules: schedules.length, toS3: schedules.some((s) => s.save_s3), newest: newest ? { at: newest.finished_at || newest.created_at, status: String(newest.status || '') } : null };
      } catch (e) {
        return { error: e.message };
      }
    },
  };
}
