import { createHash } from 'node:crypto';
import {
  chmodSync,
  createReadStream,
  readFileSync,
  lstatSync,
  linkSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function fail(message) {
  process.stderr.write(`Recovery manifest check failed: ${message}\n`);
  process.exit(1);
}

async function sha256(file) {
  const hash = createHash('sha256');
  try {
    for await (const chunk of createReadStream(file)) {
      hash.update(chunk);
    }
  } catch (error) {
    fail(
      `unable to checksum ${path.basename(file)}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  return hash.digest('hex');
}

function required(name) {
  const value = process.env[name];
  if (!value) fail(`${name} is required`);
  return value;
}

async function artifact(setDir, name) {
  const target = path.join(setDir, name);
  let stat;
  try {
    stat = lstatSync(target);
  } catch {
    fail(`missing recovery artifact: ${name}`);
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail(`recovery artifact is not a regular file: ${name}`);
  return { file: name, bytes: stat.size, sha256: await sha256(target) };
}

const [command, rawSetDir] = process.argv.slice(2);
if (!command || !rawSetDir) fail('usage: manifest.mjs <create|verify|seal> <recovery-set-dir>');
const setDir = path.resolve(rawSetDir);
const manifestPath = path.join(setDir, 'manifest.json');

if (command === 'create') {
  const databaseUrl = new URL(required('DATABASE_URL'));
  if (!['postgresql:', 'postgres:'].includes(databaseUrl.protocol)) fail('DATABASE_URL must use PostgreSQL');

  const manifest = {
    version: 1,
    recoverySetId: required('RECOVERY_SET_ID'),
    createdAt: required('RECOVERY_CREATED_AT'),
    releaseCommit: required('RELEASE_COMMIT'),
    storageDeploymentId: required('STORAGE_DEPLOYMENT_ID'),
    postgresServerVersion: required('POSTGRES_SERVER_VERSION'),
    pgDumpVersion: required('PG_DUMP_VERSION'),
    database: {
      host: databaseUrl.hostname,
      port: databaseUrl.port || '5432',
      name: decodeURIComponent(databaseUrl.pathname.replace(/^\//, '')),
      schema: databaseUrl.searchParams.get('schema') || 'public',
    },
    documentFileCount: Number(required('RECOVERY_DOCUMENT_FILE_COUNT')),
    ...(process.env.RECOVERY_EMPTY_LOCAL_STORE ? { emptyLocalStore: process.env.RECOVERY_EMPTY_LOCAL_STORE,
      sourceEvidenceHash: createHash('sha256').update(JSON.stringify(JSON.parse(readFileSync(path.join(setDir, 'source-evidence.json'), 'utf8')))).digest('hex') } : {}),
    artifacts: {
      database: await artifact(setDir, 'database.dump'),
      documents: await artifact(setDir, 'documents.tar.gz'),
    },
  };

  if (!Number.isSafeInteger(manifest.documentFileCount) || manifest.documentFileCount < 0) {
    fail('RECOVERY_DOCUMENT_FILE_COUNT must be a nonnegative integer');
  }

  if (manifest.documentFileCount === 0 && manifest.emptyLocalStore !== 'uat-empty-local-v1') {
    fail('zero files require explicit UAT empty LOCAL store evidence');
  }

  if (manifest.emptyLocalStore && (manifest.emptyLocalStore !== 'uat-empty-local-v1' || manifest.documentFileCount !== 0)) fail('empty evidence conflicts with file count');

  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  chmodSync(manifestPath, 0o600);
  process.stdout.write(`${manifest.recoverySetId}\n`);
  process.exit(0);
}

if (command === 'verify' || command === 'seal') {
  const sealing = command === 'seal';
  const ready = path.join(setDir, 'RECOVERY-SET.READY');
  if (sealing) {
    // Capture owns a private directory under the existing recovery-root lock.
    // Do not follow/replace a prior marker, including a dangling symlink.
    try {
      lstatSync(ready);
      fail('readiness marker already exists');
    } catch (error) {
      if (error.code !== 'ENOENT') fail('unable to inspect readiness marker');
    }
    try {
      const stat = lstatSync(manifestPath);
      if (!stat.isFile() || stat.nlink !== 1) fail('capture manifest must be an ordinary unlinked file');
    } catch {
      fail('capture manifest is unavailable');
    }
  }
  let manifest;
  let manifestBytes;
  try {
    manifestBytes = readFileSync(manifestPath);
    manifest = JSON.parse(manifestBytes.toString('utf8'));
  } catch (error) {
    fail(`unable to read manifest.json: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (!Number.isSafeInteger(manifest.documentFileCount) || manifest.documentFileCount < 0) fail('invalid documentFileCount');
  if (manifest.documentFileCount === 0 && (manifest.emptyLocalStore !== 'uat-empty-local-v1' || !/^[a-f0-9]{64}$/.test(manifest.sourceEvidenceHash ?? ''))) fail('missing explicit empty UAT evidence');
  if (manifest.emptyLocalStore === 'uat-empty-local-v1') {
    let sourceEvidence;
    try { sourceEvidence = JSON.parse(readFileSync(path.join(setDir, 'source-evidence.json'), 'utf8')); } catch { fail('source evidence is missing or invalid'); }
    if (createHash('sha256').update(JSON.stringify(sourceEvidence)).digest('hex') !== manifest.sourceEvidenceHash) fail('source evidence does not match manifest');
  }
  if (manifest.emptyLocalStore && manifest.documentFileCount !== 0) fail('empty evidence conflicts with file count');
  if (manifest.version !== 1) fail('unsupported manifest version');
  if (!/^[0-9a-f]{40}$/i.test(manifest.releaseCommit ?? '')) fail('manifest releaseCommit is invalid');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(manifest.storageDeploymentId ?? '')) fail('manifest storageDeploymentId is invalid');

  if (sealing) {
    if (typeof manifest.recoverySetId !== 'string' || !/^[0-9]{8}T[0-9]{6}Z-[0-9a-fA-F]{12}$/.test(manifest.recoverySetId) ||
        manifest.recoverySetId !== path.basename(setDir)) fail('capture recoverySetId does not match its directory');
    // Use the same real archive verifier required for later restore; do not
    // rely on the gzip checksum or the pre-capture source census alone.
    try {
      const archive = lstatSync(path.join(setDir, 'documents.tar.gz'));
      if (!archive.isFile() || archive.nlink !== 1) fail('capture archive must be an ordinary unlinked file');
    } catch {
      fail('capture archive is unavailable');
    }
    const verifier = fileURLToPath(new URL('./verify-documents-archive.sh', import.meta.url));
    const archiveCheck = spawnSync('bash', [verifier, path.join(setDir, 'documents.tar.gz'),
      String(manifest.documentFileCount)], { stdio: 'inherit' });
    if (archiveCheck.error || archiveCheck.status !== 0) fail('capture Documents archive verification failed');
  }

  for (const [key, filename] of [['database', 'database.dump'], ['documents', 'documents.tar.gz']]) {
    const current = await artifact(setDir, filename);
    const expected = manifest.artifacts?.[key];
    if (!expected || expected.file !== filename || expected.bytes !== current.bytes || expected.sha256 !== current.sha256) {
      fail(`${filename} does not match manifest evidence`);
    }
  }

  if (!sealing) {
    let readyId;
    try {
      readyId = readFileSync(ready, 'utf8').trim();
    } catch {
      fail('RECOVERY-SET.READY is missing');
    }
    if (readyId !== manifest.recoverySetId) fail('RECOVERY-SET.READY does not match manifest recoverySetId');
  }

  if (process.env.EXPECTED_RECOVERY_RELEASE_COMMIT && process.env.EXPECTED_RECOVERY_RELEASE_COMMIT !== manifest.releaseCommit) {
    fail('recovery set release commit does not match EXPECTED_RECOVERY_RELEASE_COMMIT');
  }
  if (process.env.EXPECTED_STORAGE_DEPLOYMENT_ID && process.env.EXPECTED_STORAGE_DEPLOYMENT_ID !== manifest.storageDeploymentId) {
    fail('recovery set storage identity does not match EXPECTED_STORAGE_DEPLOYMENT_ID');
  }

  if (sealing) {
    try {
      const stat = lstatSync(manifestPath);
      if (!stat.isFile() || stat.nlink !== 1 || !readFileSync(manifestPath).equals(manifestBytes)) {
        fail('capture manifest changed during verification');
      }
    } catch {
      fail('capture manifest is unavailable at publication');
    }
    // Same-directory hard-link publication is atomic and cannot replace any
    // existing destination entry; readers never see a partially written marker.
    let temporary;
    let publicationError = false;
    try {
      temporary = mkdtempSync(path.join(setDir, '.capture-ready-'));
      const pending = path.join(temporary, 'ready');
      writeFileSync(pending, manifest.recoverySetId + '\n', { flag: 'wx', mode: 0o600 });
      linkSync(pending, ready);
    } catch {
      publicationError = true;
    } finally {
      if (temporary) rmSync(temporary, { recursive: true, force: true });
    }
    if (publicationError) fail('capture readiness marker publication failed');
  }

  process.stdout.write(`Recovery set ${manifest.recoverySetId} verified.\n`);
  process.exit(0);
}

fail(`unsupported command: ${command}`);
