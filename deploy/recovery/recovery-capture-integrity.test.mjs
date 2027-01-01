import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, cp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const recovery = fileURLToPath(new URL('.', import.meta.url));
const run = (command, args, opts = {}) => spawnSync(command, args, {
  encoding: 'utf8', timeout: 30000, ...opts,
});
function ok(result) {
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout.trim();
}
const realTar = ok(run('bash', ['-c', 'command -v tar']));
async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'recovery-capture-integrity-'));
  try {
    const repo = join(root, 'repo'), storage = join(root, 'storage'),
      backup = join(root, 'backup'), bin = join(root, 'bin');
    await mkdir(join(repo, 'deploy', 'recovery'), {recursive: true});
    await mkdir(join(repo, 'deploy', 'production'), {recursive: true});
    await mkdir(join(repo, 'apps', 'api', 'scripts'), {recursive: true});
    for (const name of ['create-recovery-set.sh', 'manifest.mjs', 'common.sh',
      'recovery-capture-lock.sh', 'path-safety.mjs', 'postgres-url.mjs',
      'postgres-url-lib.mjs', 'xp-check-keyless-archive.mjs',
      'verify-documents-archive.sh', 'verify-recovery-set.sh']) {
      await cp(join(recovery, name), join(repo, 'deploy', 'recovery', name));
    }
    await cp(join(recovery, '..', 'production', 'load-env.mjs'),
      join(repo, 'deploy', 'production', 'load-env.mjs'));
    // The DB metadata check and native PostgreSQL tools are controlled seams;
    // actual capture shell, Git, tar, manifest, archive verifier and filesystem run.
    await writeFile(join(repo, 'apps', 'api', 'scripts', 'verify-restored-documents.mjs'),
      'if (!process.env.DOCUMENT_STORAGE_ROOT) process.exit(1);\n');
    ok(run('git', ['init', '-q', repo]));
    ok(run('git', ['-C', repo, 'add', '.']));
    ok(run('git', ['-C', repo, '-c', 'user.name=Synthetic', '-c',
      'user.email=synthetic@example.invalid', 'commit', '-qm', 'fixture']));
    const sha = ok(run('git', ['-C', repo, 'rev-parse', 'HEAD']));
    await mkdir(storage); await mkdir(backup); await mkdir(bin);
    await writeFile(join(storage, '.construction-erp-storage-ready'),
      'construction-erp-production-storage-v1:synthetic-storage\n');
    await writeFile(join(storage, 'document-a'), 'synthetic bytes\n');
    await mkdir(join(storage, 'nested'));
    await writeFile(join(storage, 'nested', 'document-b'), 'other synthetic bytes\n');
    const envFile = join(root, 'env');
    await writeFile(envFile, [
      'NODE_ENV=production', 'RELEASE_COMMIT=' + sha,
      'DATABASE_URL=postgresql://synthetic:fixture@localhost:5432/synthetic',
      'STORAGE_ROOT=' + storage, 'STORAGE_DEPLOYMENT_ID=synthetic-storage',
    ].join('\n') + '\n', {mode: 0o600});
    const shim = async (name, script) => writeFile(join(bin, name), '#!/usr/bin/env bash\nset -euo pipefail\n' + script + '\n', {mode: 0o700});
    await shim('pg_dump', 'if [[ "${1:-}" == --version ]]; then echo "pg_dump synthetic"; else printf "synthetic dump"; fi');
    await shim('pg_restore', 'cat >/dev/null; printf "%s\\n" "; Archive created at synthetic" "1; 1 1 TABLE public synthetic owner"');
    await shim('psql', 'echo 17.11');
    const env = {...process.env, PRODUCTION_ENV_FILE: envFile,
      RECOVERY_ROOT: backup, RECOVERY_SITE_OFFLINE_CONFIRMED: 'YES',
      PATH: bin + ':' + process.env.PATH, TAR_OPTIONS: ''};
    const capture = (extra = {}) => run('bash', [join(repo,'deploy','recovery','create-recovery-set.sh')], {cwd: repo, env: {...env,...extra}});
    await fn({root,repo,storage,backup,bin,env,shim,capture,
      manifest: join(repo,'deploy','recovery','manifest.mjs'),
      verify: join(repo,'deploy','recovery','verify-recovery-set.sh')});
  } finally { await rm(root, {recursive: true,force: true}); }
}
async function sealed(f, extra) {
  const output = ok(f.capture(extra));
  const ids = await readdir(f.backup);
  assert.equal(ids.length, 1);
  const set = join(f.backup, ids[0]);
  assert.equal((await readFile(join(set,'RECOVERY-SET.READY'),'utf8')).trim(), ids[0]);
  assert.equal((await stat(join(set,'RECOVERY-SET.READY'))).mode&0o777,0o600);
  ok(run('bash',[f.verify,set],{env:{...f.env,PATH:process.env.PATH,TAR_OPTIONS:''}}));
  assert.ok(output.endsWith(set));
  return set;
}
test('capture seals a real tar only after full archive verification', () => fixture(async f => {
  await f.shim('tar', `if [[ "${'\$'}{1:-}" == --list ]]; then
    if find "$RECOVERY_ROOT" -name RECOVERY-SET.READY -print -quit | grep -q .; then echo "premature readiness" >&2; exit 77; fi
    printf x >> "${'\$'}{RECOVERY_ROOT}/../archive-listing-observed"
  fi
  exec "${realTar}" "$@"`);
  const set = await sealed(f); // post-capture verification uses the normal real tar
  assert.equal(JSON.parse(await readFile(join(set,'manifest.json'),'utf8')).documentFileCount,3);
  assert.ok((await readFile(join(f.root,'archive-listing-observed'),'utf8')).length >= 2);
}));
test('ambient tar exclusions cannot silently omit a captured file', () => fixture(async f => {
  const set = await sealed(f,{TAR_OPTIONS:'--exclude=./document-a'});
  assert.match(ok(run(realTar,['--list','--gzip','--file='+join(set,'documents.tar.gz')],{env:{...f.env,TAR_OPTIONS:''}})), /document-a/);
}));
test('capture refuses a generated archive with fewer members than the source', () => fixture(async f => {
  await f.shim('tar', `if [[ "${'\$'}{1:-}" == --create ]]; then exec "${realTar}" --exclude=./document-a "$@"; fi
  exec "${realTar}" "$@"`);
  const result=f.capture(); assert.notEqual(result.status,0,result.stdout);
  assert.match(result.stderr,/file count/);
  assert.deepEqual(await readdir(f.backup),[]);
}));
test('capture refuses otherwise regular files that alias on restore targets', t => fixture(async f => {
  await writeFile(join(f.storage,'Document-A'),'case collision');
  // Case-sensitive CI fixture; an insensitive host cannot construct this case.
  if (!(await readdir(f.storage)).includes('Document-A')) { t.skip('case-insensitive filesystem'); return; }
  const result=f.capture(); assert.notEqual(result.status,0,result.stdout);
  assert.match(result.stderr,/duplicate, aliased or ambiguous/);
  assert.deepEqual(await readdir(f.backup),[]);
}));
test('capture refuses unsafe archive names and cleans the failed set', () => fixture(async f => {
  await writeFile(join(f.storage,'unsafe name'),'not valid LOCAL path');
  const result=f.capture(); assert.notEqual(result.status,0,result.stdout);
  assert.match(result.stderr,/duplicate, aliased or ambiguous/);
  assert.deepEqual(await readdir(f.backup),[]);
}));
test('seal rejects an existing readiness marker without modifying it', () => fixture(async f => {
  const set=await sealed(f);
  const marker=join(set,'RECOVERY-SET.READY'), before=await readFile(marker);
  const result=run('node',[f.manifest,'seal',set],{env:f.env});
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/readiness marker already exists/);
  assert.deepEqual(await readFile(marker),before);
}));
test('seal refuses altered artifact bytes before creating a marker', () => fixture(async f => {
  const set=await sealed(f); await rm(join(set,'RECOVERY-SET.READY'));
  await writeFile(join(set,'database.dump'),'changed bytes');
  const result=run('node',[f.manifest,'seal',set],{env:f.env});
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/database.dump does not match manifest/);
  assert.ok(!(await readdir(set)).includes('RECOVERY-SET.READY'));
}));
test('a marker appearing during verification is never replaced by seal', () => fixture(async f => {
  const set=await sealed(f); const marker=join(set,'RECOVERY-SET.READY');
  await rm(marker);
  await f.shim('tar', `if [[ "${'\$'}{1:-}" == --list ]]; then
    printf 'late marker\\n' > "$TEST_MARKER"
  fi
  exec "${realTar}" "$@"`);
  const result=run('node',[f.manifest,'seal',set],{env:{...f.env,TEST_MARKER:marker}});
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/publication failed/);
  assert.equal(await readFile(marker,'utf8'),'late marker\n');
  assert.ok(!(await readdir(set)).some(x=>x.startsWith('.capture-ready-')));
}));
test('manifest replacement while archive verification runs prevents sealing', () => fixture(async f => {
  const set=await sealed(f); await rm(join(set,'RECOVERY-SET.READY'));
  const manifestFile=join(set,'manifest.json');
  await f.shim('tar', `if [[ "${'\$'}{1:-}" == --list ]]; then printf '\\n' >> "$TEST_MANIFEST"; fi
  exec "${realTar}" "$@"`);
  const result=run('node',[f.manifest,'seal',set],{env:{...f.env,TEST_MANIFEST:manifestFile}});
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/manifest changed/);
  assert.ok(!(await readdir(set)).includes('RECOVERY-SET.READY'));
}));
