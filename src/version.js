// The version shown at the foot of every page: the number from package.json, then the
// commit that is running, e.g. 0.2.0+8bc460c. A commit can't contain its own number, so
// it comes from Coolify, which gives every container the commit it was built from in
// SOURCE_COMMIT. When run from a git checkout (development), it is read from .git.
import fs from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (rel) => {
  try { return fs.readFileSync(new URL(rel, root), 'utf8').trim(); } catch { return ''; }
};
const isSha = (s) => /^[0-9a-f]{7,40}$/i.test(s || '');

function checkoutCommit() {
  const head = read('.git/HEAD');
  if (isSha(head)) return head;
  const ref = head.match(/^ref: (\S+)$/)?.[1];
  if (!ref) return '';
  const direct = read(`.git/${ref}`);
  if (isSha(direct)) return direct;
  const packed = read('.git/packed-refs').split('\n').find((line) => line.endsWith(` ${ref}`));
  return packed ? packed.split(' ')[0] : '';
}

export function appVersion(env = process.env, { number = JSON.parse(read('package.json') || '{}').version || '0.0.0', checkout = checkoutCommit } = {}) {
  const commit = [env.SOURCE_COMMIT, env.GIT_COMMIT].find(isSha) || checkout();
  return isSha(commit) ? `${number}+${commit.slice(0, 7).toLowerCase()}` : number;
}

export const VERSION = appVersion();
