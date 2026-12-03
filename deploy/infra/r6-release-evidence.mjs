// Offline candidate helpers. No activation, network, recovery or authorization.
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, openSync, closeSync, fstatSync, readSync, constants } from 'node:fs';
import { resolve, join } from 'node:path';

const sha = v => typeof v === 'string' && /^[a-f0-9]{40}$/.test(v);
const digest = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).sort().join(',') === [...keys].sort().join(',');
const pin = v => exact(v, ['commit', 'tree']) && sha(v.commit) && sha(v.tree);
const same = (a, b) => pin(a) && pin(b) && a.commit === b.commit && a.tree === b.tree;
const safePath = p => typeof p === 'string' && p.split('/').every(s => /^[A-Za-z0-9_@.-]+$/.test(s) && s !== '.' && s !== '..');
const hold = code => ({ status: 'HOLD', code, productionAuthorized: false });
const fail = code => { throw new Error(code); };
const statSame = (a, b) => ['dev','ino','size','mtimeNs','ctimeNs','mode','nlink'].every(k => a[k] === b[k]);

function hashFile(path, expected, before) {
  if (!before.isFile() || before.nlink !== 1n || before.size !== BigInt(expected.bytes)) fail('ARTIFACT_TYPE_OR_SIZE');
  if (typeof constants.O_NOFOLLOW !== 'number') fail('NOFOLLOW_UNAVAILABLE');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!statSame(before, fstatSync(fd, { bigint: true }))) fail('ARTIFACT_CHANGED');
    const hash = createHash('sha256'), buf = Buffer.alloc(65536);
    let total = 0, n;
    while ((n = readSync(fd, buf, 0, buf.length, null)) > 0) {
      total += n;
      if (total > expected.bytes) fail('ARTIFACT_CHANGED');
      hash.update(buf.subarray(0, n));
    }
    if (total !== expected.bytes || !statSame(before, fstatSync(fd, { bigint: true })) || !statSame(before, lstatSync(path, { bigint: true }))) fail('ARTIFACT_CHANGED');
    if (hash.digest('hex') !== expected.sha256) fail('ARTIFACT_DIGEST_MISMATCH');
  } finally { closeSync(fd); }
}

// Trusted manifest and observed source pin must come from independent inputs.
// Run only on a quiescent, isolated candidate artifact directory. This is not a
// race-proof hostile-host verifier, source build attestation or live host gate.
export function verifyArtifactInventory(root, approved, observedSource) {
  try {
    if (!exact(approved, ['source','files']) || !same(approved.source, observedSource) || !Array.isArray(approved.files) || !approved.files.length) return hold('ARTIFACT_MANIFEST_OR_PIN');
    const expected = new Map(), dirs = new Set();
    for (const entry of approved.files) {
      if (!exact(entry, ['path','bytes','sha256']) || !safePath(entry.path) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || !digest(entry.sha256) || expected.has(entry.path)) return hold('ARTIFACT_MANIFEST_INVALID');
      expected.set(entry.path, entry);
      const parts = entry.path.split('/');
      for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0,i).join('/'));
    }
    if ([...dirs].some(d => expected.has(d))) return hold('ARTIFACT_MANIFEST_INVALID');
    let files = 0;
    function visit(dir, relative) {
      const before = lstatSync(dir, { bigint: true });
      if (!before.isDirectory()) fail('ARTIFACT_DIRECTORY_INVALID');
      for (const name of readdirSync(dir)) {
        const rel = relative ? relative + '/' + name : name;
        const path = join(dir, name), stat = lstatSync(path, { bigint: true });
        if (stat.isSymbolicLink()) fail('ARTIFACT_LINK');
        if (stat.isDirectory()) {
          if (!dirs.has(rel)) fail('ARTIFACT_UNEXPECTED_ENTRY');
          visit(path, rel);
        } else {
          if (!expected.has(rel)) fail('ARTIFACT_UNEXPECTED_ENTRY');
          hashFile(path, expected.get(rel), stat);
          files++;
        }
      }
      if (!statSame(before, lstatSync(dir, { bigint: true }))) fail('ARTIFACT_CHANGED');
    }
    visit(resolve(root), '');
    if (files !== expected.size) return hold('ARTIFACT_MISSING_ENTRY');
    return { status: 'CANDIDATE_ARTIFACT_BYTES_MATCH', source: observedSource, files, productionAuthorized: false };
  } catch (e) { return hold(/^ARTIFACT_[A-Z_]+$|^NOFOLLOW_UNAVAILABLE$/.test(e.message) ? e.message : 'ARTIFACT_READ_FAILED'); }
}

// Application-only rollback evidence consumer. Existing migration compatibility
// and smoke operators remain authoritative; this never runs those operations.
// An ordered synthetic receipt cannot independently prove host execution.
export function verifyRollbackReadback(input) {
  if (!exact(input, ['current','previous','migrationHistoryUnchanged','events'])) return hold('ROLLBACK_RECEIPT_INVALID');
  const { current, previous, migrationHistoryUnchanged, events } = input;
  if (!pin(current) || !pin(previous) || current.commit === previous.commit || migrationHistoryUnchanged !== true) return hold('ROLLBACK_COMPATIBILITY_REQUIRED');
  const stages = ['traffic-offline','api-stopped','compatibility-pass','pointer-readback','api-ready','https-smoke-pass'];
  if (!Array.isArray(events) || events.length !== stages.length) return hold('ROLLBACK_SEQUENCE_INCOMPLETE');
  let prior = -Infinity;
  for (let i = 0; i < stages.length; i++) {
    const e = events[i];
    if (!exact(e, ['stage','at','source','ok']) || e.stage !== stages[i] || e.ok !== true || !same(e.source, i < 2 ? current : previous)) return hold('ROLLBACK_STAGE_OR_PIN');
    const at = typeof e.at === 'string' ? Date.parse(e.at) : NaN;
    if (!Number.isFinite(at) || new Date(at).toISOString() !== e.at || at <= prior) return hold('ROLLBACK_EVENT_ORDER');
    prior = at;
  }
  return { status: 'SYNTHETIC_ROLLBACK_RECEIPT_MATCH', source: previous, productionAuthorized: false, hostExecutionVerified: false, rtoVerified: false };
}
