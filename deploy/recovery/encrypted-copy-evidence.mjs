// INF02: transport-neutral byte identity for encrypted recovery copies.
// This does not authenticate plaintext, prove offsite location, or authorize restore.
import { createHash } from 'node:crypto';
import { constants, realpathSync } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const FILES = ['database.enc', 'documents.enc', 'manifest.enc', 'ready.enc', 'receipt.json'];
const SHA = /^[a-f0-9]{64}$/u;
const require = condition => { if (!condition) throw Error('ENCRYPTED_COPY_EVIDENCE_HOLD'); };
const same = (a, b) => ['dev','ino','size','mode','uid','nlink','mtimeNs','ctimeNs'].every(k => a[k] === b[k]);
const namesMatch = names => names.slice().sort().join('\0') === FILES.join('\0');
async function fileEvidence(root, name) {
  const path = join(root, name);
  const before = await lstat(path, {bigint:true});
  require(before.isFile() && before.nlink === 1n && before.uid === BigInt(process.getuid()) && !(before.mode & 0o077n));
  require(before.size > 0n && before.size <= BigInt(Number.MAX_SAFE_INTEGER));
  if (name === 'receipt.json') require(before.size <= 8192n);
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const buffer = Buffer.alloc(65536);
  try {
    require(same(before, await fd.stat({bigint:true})));
    const hash = createHash('sha256');
    let bytes = 0;
    while (bytes < Number(before.size)) {
      const {bytesRead} = await fd.read(buffer, 0, Math.min(buffer.length, Number(before.size)-bytes), bytes);
      require(bytesRead > 0); hash.update(buffer.subarray(0, bytesRead)); bytes += bytesRead;
    }
    require((await fd.read(buffer,0,1,bytes)).bytesRead === 0);
    require(same(before, await fd.stat({bigint:true})) && same(before, await lstat(path,{bigint:true})));
    return {row:{name, bytes, sha256:hash.digest('hex')}, stat:before};
  } finally { buffer.fill(0); await fd.close(); }
}
export async function encryptedCopyEvidence({root, receiptSha256, expectedFingerprint}) {
  require(typeof root === 'string' && root !== '/' && resolve(root) === root && await realpath(root) === root);
  require(typeof receiptSha256 === 'string' && SHA.test(receiptSha256));
  require(expectedFingerprint === undefined || (typeof expectedFingerprint === 'string' && SHA.test(expectedFingerprint)));
  const dir = await lstat(root,{bigint:true});
  require(dir.isDirectory() && dir.uid === BigInt(process.getuid()) && !(dir.mode & 0o077n));
  require(namesMatch(await readdir(root)));
  const entries = [];
  for (const name of FILES) entries.push(await fileEvidence(root,name));
  for (const {row,stat} of entries) require(same(stat,await lstat(join(root,row.name),{bigint:true})));
  require(namesMatch(await readdir(root)) && same(dir,await lstat(root,{bigint:true})));
  const artifacts = entries.map(e => e.row);
  require(artifacts.find(a => a.name === 'receipt.json').sha256 === receiptSha256);
  const fingerprint = createHash('sha256').update(JSON.stringify({version:1,artifacts})).digest('hex');
  require(expectedFingerprint === undefined || fingerprint === expectedFingerprint);
  return {status:expectedFingerprint === undefined ? 'ENCRYPTED_COPY_FINGERPRINT_CREATED' : 'ENCRYPTED_COPY_BYTES_MATCH',fingerprint,receiptSha256,artifactCount:FILES.length,contentAuthenticated:false,offsiteLocationVerified:false,restoreVerified:false,productionAuthorized:false};
}
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const [mode, root, receiptSha256, expectedFingerprint] = process.argv.slice(2);
  try {
    require((mode === 'fingerprint' && process.argv.length === 5) || (mode === 'compare' && process.argv.length === 6));
    console.log(JSON.stringify(await encryptedCopyEvidence({root,receiptSha256,expectedFingerprint})));
  } catch {
    console.log(JSON.stringify({status:'HOLD',code:'ENCRYPTED_COPY_EVIDENCE_HOLD',productionAuthorized:false}));
    process.exitCode = 1;
  }
}
