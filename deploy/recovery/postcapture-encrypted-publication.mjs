// INF02: operator-invoked post-capture publication. No database connection,
// capture, service control, scheduler installation, production authorization,
// offsite-location assertion or restore is performed here.
import { createHash, randomUUID } from 'node:crypto';
import { constants, realpathSync } from 'node:fs';
import { lstat, open, realpath, readdir, link, unlink } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { encryptPairedRecoverySet, verifyPairedRecoverySet, planRecoverySet } from './encrypted-paired-recovery-set.mjs';
import { encryptedCopyEvidence } from './encrypted-copy-evidence.mjs';
import { publishEncryptedCopy } from './encrypted-copy-publish.mjs';
import { checkEncryptedCopyFreshness } from './encrypted-copy-freshness.mjs';

const run = promisify(execFile);
const checkout = fileURLToPath(new URL('../../', import.meta.url));
const verifier = fileURLToPath(new URL('./verify-recovery-set.sh', import.meta.url));
const FILES = ['database.dump', 'documents.tar.gz', 'manifest.json', 'RECOVERY-SET.READY'];
const SHA = /^[a-f0-9]{64}$/u, RELEASE = /^[a-f0-9]{40}$/u;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const need = condition => { if (!condition) throw new Error('POSTCAPTURE_HOLD'); };
const flags = { offsiteLocationVerified: false, restoreVerified: false, nativeDatabaseVerified: false, productionAuthorized: false };
const canonical = path => typeof path === 'string' && isAbsolute(path) && resolve(path) === path && path !== '/';
const within = (root, path) => {
  const rel = relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel));
};
const disjoint = (a, b) => !within(a, b) && !within(b, a);
const same = (a, b) => ['dev','ino','mode','uid','nlink','size','mtimeNs','ctimeNs'].every(k => a[k] === b[k]);
const namesMatch = (actual, expected) => actual.slice().sort().join('\0') === expected.slice().sort().join('\0');

async function privateDir(path) {
  need(canonical(path) && await realpath(path) === path);
  const stat = await lstat(path,{bigint:true});
  need(stat.isDirectory() && stat.uid === BigInt(process.getuid()) && !(stat.mode & 0o077n));
  return stat;
}

async function realDirectory(path) {
  need(canonical(path) && await realpath(path) === path && (await lstat(path)).isDirectory());
  return path;
}

async function absent(path) {
  try { await lstat(path); } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('POSTCAPTURE_OCCUPIED');
}

async function privateFileStat(path) {
  const stat = await lstat(path,{bigint:true});
  need(stat.isFile() && stat.nlink === 1n && stat.uid === BigInt(process.getuid()) &&
    !(stat.mode & 0o077n) && stat.size > 0n && stat.size <= BigInt(Number.MAX_SAFE_INTEGER));
  return stat;
}

async function readSmallPrivate(path, maximum) {
  await privateDir(dirname(path));
  const before = await privateFileStat(path);
  need(before.size <= BigInt(maximum));
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytes;
  try {
    need(same(before, await handle.stat({bigint:true})));
    bytes = Buffer.alloc(Number(before.size));
    for(let offset=0;offset<bytes.length;){
      const {bytesRead} = await handle.read(bytes,offset,bytes.length-offset,offset);
      need(bytesRead > 0); offset += bytesRead;
    }
    const extra = Buffer.alloc(1);
    try { need((await handle.read(extra,0,1,bytes.length)).bytesRead === 0); }
    finally { extra.fill(0); }
    need(same(before,await handle.stat({bigint:true})) && same(before,await lstat(path,{bigint:true})));
    return bytes;
  } catch (error) { bytes?.fill(0); throw error; }
  finally { await handle.close(); }
}

async function syncDir(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
}

// Publish the small evidence document only at the terminal boundary. An
// occupied path is never replaced. If fsync fails after link, the CLI returns
// HOLD; operators must retain the isolated artifacts and investigate.
async function publishRecord(file, record) {
  const parent = dirname(file);
  await privateDir(parent);
  await absent(file);
  const temp = join(parent,'.postcapture-evidence-'+randomUUID());
  const bytes = Buffer.from(JSON.stringify(record,null,2)+'\n');
  let owned = false;
  try {
    const fd = await open(temp,'wx',0o600);
    owned = true;
    try { await fd.writeFile(bytes); await fd.sync(); }
    finally { await fd.close(); }
    await link(temp,file);
    await unlink(temp); owned = false;
    await syncDir(parent);
    const actual = await readSmallPrivate(file,16384);
    need(actual.equals(bytes));
    return sha(bytes);
  } finally {
    if (owned) await unlink(temp);
  }
}

async function inputs({source,localTarget,copyTarget,evidenceFile,keyFile,liveStorageRoot,expectedRelease,manifestSha256}) {
  need(typeof expectedRelease === 'string' && RELEASE.test(expectedRelease) && typeof manifestSha256 === 'string' && SHA.test(manifestSha256));
  const paths = [source,localTarget,copyTarget,evidenceFile,keyFile,liveStorageRoot];
  need(paths.every(canonical));
  const checkoutRoot = await realpath(checkout);
  for (const path of paths) need(disjoint(checkoutRoot,path));
  for (let i=0;i<paths.length;i++) for(let j=i+1;j<paths.length;j++) need(disjoint(paths[i],paths[j]));
  await privateDir(source);
  await realDirectory(liveStorageRoot);
  const parents = [dirname(localTarget),dirname(copyTarget),dirname(evidenceFile),dirname(keyFile)];
  for (let i=0;i<parents.length;i++) {
    await privateDir(parents[i]);
    need(disjoint(parents[i],source) && disjoint(parents[i],liveStorageRoot) && disjoint(parents[i],checkoutRoot));
    for(let j=i+1;j<parents.length;j++) need(disjoint(parents[i],parents[j]));
  }
  // Reject every occupied destination before performing even local encryption.
  await Promise.all([absent(localTarget),absent(copyTarget),absent(evidenceFile)]);
  need(namesMatch(await readdir(source), FILES));
  const stats = await Promise.all(FILES.map(name => privateFileStat(join(source,name))));
  return { directory: await privateDir(source), stats };
}

async function sourceUnchanged(source, before) {
  need(same(before.directory,await privateDir(source)) && namesMatch(await readdir(source),FILES));
  for (const [index,name] of FILES.entries()) need(same(before.stats[index],await privateFileStat(join(source,name))));
}

/**
 * A fresh independently supplied manifest SHA and exact release are inputs.
 * The result is a *new* pin record for external operator custody, not an
 * assertion that this host physically holds an independent offsite copy.
 * Caller must use already-approved, separately provisioned private roots.
 */
export async function publishPostcaptureEncryptedSet(config) {
  const {source,localTarget,copyTarget,evidenceFile,keyFile,expectedRelease,manifestSha256} = config;
  let stage = 'INPUT', key;
  try {
    const sourceBefore = await inputs(config);
    key = await readSmallPrivate(keyFile,32);
    need(key.length === 32);
    stage = 'SOURCE';
    const manifestBytes = await readSmallPrivate(join(source,'manifest.json'),65536);
    need(sha(manifestBytes) === manifestSha256);
    const manifest = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(manifestBytes));
    const readyBytes = await readSmallPrivate(join(source,'RECOVERY-SET.READY'),256);
    need(basename(source) === manifest.recoverySetId && readyBytes.equals(Buffer.from(manifest.recoverySetId+'\n')));
    planRecoverySet(manifest,{expectedRelease,manifestSha256,manifestBytes:manifestBytes.length,
      readySha256:sha(readyBytes),readyBytes:readyBytes.length});
    // Refuse future captures before any output. The final age is evaluated
    // independently again *after* authentication of the destination.
    need(Date.parse(manifest.createdAt) <= Date.now());
    const env = { PATH: process.env.PATH || '/usr/bin:/bin', LC_ALL: 'C', TAR_OPTIONS: '',
      EXPECTED_RECOVERY_RELEASE_COMMIT: expectedRelease };
    // Execute existing real manifest/archive verification; discard stdout and
    // stderr so source identifiers and unexpected subprocess details aren't
    // emitted to the operator evidence stream.
    await run('bash',[verifier,source],{ env, maxBuffer: 1024*1024 });
    need(sha(await readSmallPrivate(join(source,'manifest.json'),65536)) === manifestSha256);
    await sourceUnchanged(source,sourceBefore);
    stage = 'ENCRYPT';
    const encrypted = await encryptPairedRecoverySet({source,target:localTarget,key,manifestSha256,expectedRelease});
    need(encrypted.status === 'ENCRYPTED_PAIRED_SET_CREATED' && encrypted.encryptedSetVerified === true && SHA.test(encrypted.receiptSha256));
    const receiptSha256 = encrypted.receiptSha256;
    const beforeCopy = await encryptedCopyEvidence({root:localTarget,receiptSha256});
    need(beforeCopy.status === 'ENCRYPTED_COPY_FINGERPRINT_CREATED' && SHA.test(beforeCopy.fingerprint));
    const expectedFingerprint = beforeCopy.fingerprint;
    stage = 'COPY';
    const copied = await publishEncryptedCopy({source:localTarget,target:copyTarget,receiptSha256,expectedFingerprint});
    need(copied.status === 'ENCRYPTED_COPY_PUBLISHED_AND_MATCHED' && copied.copyPublished === true && copied.fingerprint === expectedFingerprint);
    const authenticated = await verifyPairedRecoverySet({root:copyTarget,key,receiptSha256,manifestSha256,expectedRelease});
    need(authenticated.status === 'ENCRYPTED_PAIRED_SET_AUTHENTICATED' && authenticated.encryptedSetVerified === true &&
      authenticated.artifactCount === 4 && authenticated.releaseCommit === expectedRelease &&
      authenticated.manifestSha256 === manifestSha256 && authenticated.capturedAt === manifest.createdAt);
    stage = 'FRESHNESS';
    // Read bytes at the destination one more time against the locally computed
    // pin and check capturedAt against the actual clock, not copy time.
    const freshness = await checkEncryptedCopyFreshness({root:copyTarget,receiptSha256,expectedFingerprint,expectedRelease});
    const fresh = freshness.status === 'PINNED_COPY_CAPTURE_WITHIN_24H';
    const stale = freshness.status === 'HOLD' && freshness.code === 'FRESHNESS_24H_EXCEEDED';
    need((fresh || stale) && Number.isSafeInteger(freshness.captureAgeSeconds) &&
      freshness.capturedAtMs === Date.parse(manifest.createdAt) && Number.isSafeInteger(freshness.evaluatedAtMs));
    // If source or either copy changed while we were working, don't publish
    // terminal evidence. Existing artifacts are retained for inspection.
    need(sha(await readSmallPrivate(join(source,'manifest.json'),65536)) === manifestSha256);
    await sourceUnchanged(source,sourceBefore);
    await encryptedCopyEvidence({root:localTarget,receiptSha256,expectedFingerprint});
    await encryptedCopyEvidence({root:copyTarget,receiptSha256,expectedFingerprint});
    // Repeat point-in-time freshness after the final byte checks. This also
    // avoids treating an outdated earlier sample as current RPO evidence.
    const finalEvaluatedAtMs = Date.now();
    const finalAge = finalEvaluatedAtMs - freshness.capturedAtMs;
    need(finalEvaluatedAtMs >= freshness.evaluatedAtMs && Number.isSafeInteger(finalAge) && finalAge >= 0);
    const within24h = finalAge <= 86400000;
    const record = {
      schema:'construction-erp-postcapture-publication-v1',
      status:within24h ? 'POSTCAPTURE_COPY_PUBLISHED' : 'POSTCAPTURE_COPY_PUBLISHED_RPO_HOLD',
      releaseCommit:expectedRelease, manifestSha256, receiptSha256, expectedFingerprint,
      capturedAt:manifest.createdAt, verifiedAt:new Date(freshness.capturedAtMs+finalAge).toISOString(),
      captureAgeSeconds:Math.floor(finalAge/1000), captureWithin24h:within24h,
      sourceManifestPinned:true, sourceArchiveVerified:true, encryptedCopyBytesMatched:true,
      copiedContentAuthenticated:true, ...flags,
    };
    stage = 'RECORD';
    const evidenceSha256 = await publishRecord(evidenceFile,record);
    return {...record,evidenceSha256};
  } catch {
    // No raw file names, host paths, credentials or external key contents in
    // error output. Never delete or retry operator-managed recovery sets.
    throw new Error('POSTCAPTURE_'+stage+'_HOLD');
  } finally { key?.fill(0); }
}

if(process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url){
  const args=process.argv.slice(2);
  if(args.length !== 8){
    console.error('Usage: node postcapture-encrypted-publication.mjs <release-sha> <manifest-sha256> <private-key-file> <source-set> <new-local-encrypted-set> <new-mounted-copy-set> <new-evidence-file> <live-documents-root>');
    process.exitCode=2;
  } else {
    const [expectedRelease,manifestSha256,keyFile,source,localTarget,copyTarget,evidenceFile,liveStorageRoot]=args;
    try {
      const result=await publishPostcaptureEncryptedSet({expectedRelease,manifestSha256,keyFile,source,localTarget,copyTarget,evidenceFile,liveStorageRoot});
      console.log(JSON.stringify(result));
      if(!result.captureWithin24h)process.exitCode=1;
    } catch(error) {
      console.log(JSON.stringify({status:'HOLD',code:error.message,...flags}));
      process.exitCode=1;
    }
  }
}
