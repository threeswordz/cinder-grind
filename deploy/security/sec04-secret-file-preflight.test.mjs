import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, chmod, symlink, link, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inspectSecretFile } from './sec04-secret-file-preflight.mjs';

const synthetic = 'SYNTHETIC_SECRET_NEVER_PRINT_92831';
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'erp-sec04-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'fixture.env');
  await writeFile(file, synthetic, { mode: 0o600 });
  return { dir, file };
}

test('owner-only regular file passes metadata only, never deployment', async t => {
  const { file } = await fixture(t);
  for (const mode of [0o600, 0o400]) {
    await chmod(file, mode);
    const out = await inspectSecretFile(file);
    assert.equal(out.status, 'METADATA_CHECK_PASSED');
    assert.deepEqual(out.gaps, []);
    assert.equal(out.contentsRead, false);
    assert.equal(out.ancestorDirectoryCustodyVerified, false);
    assert.equal(out.effectiveAclVerified, false);
    assert.equal(out.actualCredentialValidityVerified, false);
    assert.equal(out.productionAuthorized, false);
  }
});
test('group, other, execute and special mode bits fail closed', async t => {
  const { file } = await fixture(t);
  for (const mode of [0o640, 0o604, 0o644, 0o700, 0o4600, 0o200]) {
    await chmod(file, mode);
    assert.ok((await inspectSecretFile(file)).gaps.includes('OWNER_ONLY_FILE_MODE_REQUIRED'));
  }
});
test('symlinks, directories, multiple links and missing files fail closed', async t => {
  const { dir, file } = await fixture(t);
  const alias = join(dir, 'alias');
  await symlink(file, alias);
  assert.ok((await inspectSecretFile(alias)).gaps.includes('REGULAR_NON_SYMLINK_FILE_REQUIRED'));
  assert.ok((await inspectSecretFile(dir)).gaps.includes('REGULAR_NON_SYMLINK_FILE_REQUIRED'));
  await link(file, join(dir, 'hardlink'));
  assert.ok((await inspectSecretFile(file)).gaps.includes('SINGLE_LINK_REQUIRED'));
  assert.ok((await inspectSecretFile(join(dir, 'missing'))).gaps.includes('FILE_METADATA_UNAVAILABLE'));
});
test('relative paths and mismatched or invalid owner declarations fail closed', async t => {
  const { file } = await fixture(t);
  assert.ok((await inspectSecretFile('relative.env')).gaps.includes('ABSOLUTE_FILE_PATH_REQUIRED'));
  assert.ok((await inspectSecretFile(file, process.getuid() + 1)).gaps.includes('FILE_OWNER_MISMATCH'));
  assert.ok((await inspectSecretFile(file, -1)).gaps.includes('EXPECTED_OWNER_UID_REQUIRED'));
});
test('CLI has nonzero hold and emits no credential values or file paths', async t => {
  const { file } = await fixture(t);
  const script = fileURLToPath(new URL('./sec04-secret-file-preflight.mjs', import.meta.url));
  const pass = execFileSync(process.execPath, [script, '--file', file], { encoding: 'utf8' });
  assert.equal(JSON.parse(pass).status, 'METADATA_CHECK_PASSED');
  assert.ok(!pass.includes(synthetic) && !pass.includes(file));
  await chmod(file, 0o644);
  assert.throws(() => execFileSync(process.execPath, [script, '--file', file], { encoding: 'utf8' }), e => {
    assert.equal(e.status, 1);
    assert.equal(JSON.parse(e.stdout).status, 'METADATA_HOLD');
    assert.ok(!e.stdout.includes(synthetic) && !e.stdout.includes(file));
    return true;
  });
});
