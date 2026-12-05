import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const script = new URL('./stamp-release-build.mjs', import.meta.url);
const compiled = readFileSync(new URL('../dist/health/release-build-identity.js', import.meta.url), 'utf8');
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'erp-api-release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Synthetic test');
  git('config', 'user.email', 'synthetic@example.invalid');
  const scripts = join(root, 'apps/api/scripts');
  const health = join(root, 'apps/api/dist/health');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(health, { recursive: true });
  const path = join(scripts, 'stamp-release-build.mjs');
  cpSync(script, path);
  writeFileSync(join(root, '.gitignore'), 'dist/\n');
  git('add', '.'); git('commit', '-qm', 'fixture');
  const commit = git('rev-parse', 'HEAD');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const target = join(health, 'release-build-identity.js');
  writeFileSync(target, compiled);
  const run = (...args) => spawnSync(process.execPath, [path, ...args], { encoding: 'utf8' });
  const read = () => JSON.parse(execFileSync(process.execPath, ['-e', 'console.log(JSON.stringify(require(process.argv[1]).RELEASE_BUILD_IDENTITY))', target], { encoding: 'utf8', env: { ...process.env, RELEASE_COMMIT: 'f'.repeat(40) } }));
  return { root, target, health, commit, tree, run, read };
}

test('unstamped build is null; stamped module exposes pinned identity, not runtime environment', t => {
  const f = fixture(t);
  assert.equal(f.read(), null);
  assert.equal(f.run(f.commit, f.tree).status, 0);
  assert.deepEqual(f.read(), { commit: f.commit, tree: f.tree });
  const before = readFileSync(f.target);
  assert.notEqual(f.run(f.commit, f.tree).status, 0);
  assert.deepEqual(readFileSync(f.target), before);
});
test('wrong commit, wrong tree, and dirty source refuse to stamp', t => {
  const f = fixture(t);
  assert.notEqual(f.run('f'.repeat(40), f.tree).status, 0);
  assert.notEqual(f.run(f.commit, 'f'.repeat(40)).status, 0);
  writeFileSync(join(f.root, 'unexpected'), 'dirty');
  assert.notEqual(f.run(f.commit, f.tree).status, 0);
  assert.equal(f.read(), null);
});
test('symlinked compiled module is refused without changing its target', t => {
  const f = fixture(t);
  const other = join(f.health, 'other.js');
  writeFileSync(other, compiled);
  rmSync(f.target);
  symlinkSync(other, f.target);
  assert.notEqual(f.run(f.commit, f.tree).status, 0);
  assert.equal(readFileSync(other, 'utf8'), compiled);
});
