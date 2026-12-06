import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, writeFileSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const [commit, tree, ...extra] = process.argv.slice(2);
const oid = /^[0-9a-f]{40}$/;
if (!oid.test(commit ?? '') || !oid.test(tree ?? '') || extra.length) {
  throw new Error('Expected exact release commit and tree.');
}
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
if (git('rev-parse', 'HEAD') !== commit || git('rev-parse', 'HEAD^{tree}') !== tree || git('status', '--porcelain')) {
  throw new Error('Release stamp requires the clean approved checkout.');
}
const dist = join(root, 'apps/api/dist');
const health = join(dist, 'health');
const target = join(health, 'release-build-identity.js');
for (const path of [dist, health]) {
  if (!lstatSync(path).isDirectory()) throw new Error('Expected a real compiled directory.');
}
const stat = lstatSync(target);
if (!stat.isFile() || stat.nlink !== 1) throw new Error('Expected a private compiled identity module.');
const source = readFileSync(target, 'utf8');
const placeholder = 'exports.RELEASE_BUILD_IDENTITY = null;';
if (source.split(placeholder).length !== 2) throw new Error('Expected one unstamped compiled identity.');
const stamped = source.replace(placeholder, `exports.RELEASE_BUILD_IDENTITY = Object.freeze(${JSON.stringify({ commit, tree })});`);
const scratch = mkdtempSync(join(health, '.release-build-'));
try {
  const output = join(scratch, 'identity.js');
  writeFileSync(output, stamped, { mode: stat.mode & 0o777, flag: 'wx' });
  renameSync(output, target);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
