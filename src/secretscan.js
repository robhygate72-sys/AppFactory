// Which of an app's secrets its code actually refers to. A secret is "used" when its name
// appears in a text file of the app's repo (process.env.NAME, a Dockerfile ARG, a config
// file, a doc). A secret nothing mentions is "unused" and safe to offer for removal.
// When the repo can't be read in full the answer is "unknown", never "unused".

const SKIP_DIR = /(^|\/)(node_modules|\.git|dist|build|\.next|vendor|coverage)\//;
const SKIP_FILE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$|\.(png|jpe?g|gif|webp|ico|svg|pdf|zip|gz|woff2?|ttf|eot|mp[34]|mov|wasm|sqlite3?|db|bin)$/i;
const MAX_FILES = 400;
const MAX_BYTES = 300 * 1024;
const PARALLEL = 8;

const mentions = (text, name) => new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(text);

// names: ['STRIPE_KEY', ...]. Returns { complete, used: Set } where `used` holds every name
// found, and `complete` says the whole repo was checked (so a name not in `used` really is unused).
export async function scanSecretUse(github, owner, repo, branch, names) {
  const used = new Set();
  const tree = await github.listTree(owner, repo, branch);
  let complete = !tree.truncated;
  const files = tree.files.filter((f) => !SKIP_DIR.test(f.path) && !SKIP_FILE.test(f.path) && f.size <= MAX_BYTES);
  if (files.length > MAX_FILES) complete = false;
  const todo = files.slice(0, MAX_FILES);
  let next = 0;
  async function worker() {
    while (next < todo.length && used.size < names.length) {
      const f = todo[next++];
      let got;
      try { got = await github.readFile(owner, repo, branch, f.path); } catch { complete = false; continue; }
      if (!got || got.bytes.includes(0)) continue;
      const text = got.bytes.toString('utf8');
      for (const n of names) if (!used.has(n) && mentions(text, n)) used.add(n);
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return { complete, used };
}
