// PB6 preparation-only synthetic vectors. Never accepts live input or performs I/O.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { evaluateRecoveryEvidence } from '../../deploy/recovery/gl08-evidence-preflight.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value === 'string' && /^synthetic-[a-z0-9-]+$/.test(value);
const now = Date.parse('2026-11-29T12:00:00Z');
const iso = ms => new Date(ms).toISOString().replace('.000Z', 'Z');
const hour = 3600000;
const dimensions = ['database', 'storage', 'keyRoot', 'runtime'];
const witnesses = ['schema', 'rows', 'documents', 'keyInventory'];
const keyRefs = ['synthetic-key-v1', 'synthetic-key-v2'];
const requiredReceipts = ['authenticatedRead', 'companyDeny', 'projectDeny', 'wrongRoleDeny', 'sessionsRevoked', 'ownedProcessesStopped'];

function fixture({ age = 4 * hour, observationLag = 0, duration = hour } = {}) {
  const manifest = {
    version: 1, recoverySetId: 'synthetic-set-01', createdAt: iso(now - age),
    releaseCommit: 'a'.repeat(40), storageDeploymentId: 'synthetic-source-storage',
    documentFileCount: 2, artifacts: {
      database: { file: 'database.dump', bytes: 123, sha256: digest('synthetic database') },
      documents: { file: 'documents.tar.gz', bytes: 456, sha256: digest('synthetic documents') },
    },
  };
  const manifestBytes = JSON.stringify(manifest);
  const before = Object.fromEntries(witnesses.map(k => [k, digest('synthetic witness ' + k)]));
  const source = Object.fromEntries(dimensions.map(k => [k, 'synthetic-source-' + k.toLowerCase()]));
  const target = Object.fromEntries(dimensions.map(k => [k, 'synthetic-target-' + k.toLowerCase()]));
  const packet = {
    observedAt: iso(now - observationLag), manifest,
    checks: { manifestVerified: true, documentArchivePathsVerified: true, readyMarkerMatches: true, databaseDumpReadable: true },
    offHost: { verifiedAt: iso(now - age), independentFailureDomain: true, encryptedAtRest: true,
      artifactHashes: { database: manifest.artifacts.database.sha256, documents: manifest.artifacts.documents.sha256 } },
    restore: { recoverySetId: manifest.recoverySetId, startedAt: iso(now - age), completedAt: iso(now - age + duration),
      releaseCommit: manifest.releaseCommit, sourceStorageDeploymentId: manifest.storageDeploymentId,
      isolatedDestination: true, databaseRestored: true, documentBytesEqual: true, applicationReadinessVerified: true, sourceNotMutated: true },
    synthetic: { manifestBytes, source, target, before: { ...before }, after: { ...before },
      historicalKeyRefs: [...keyRefs], receipts: Object.fromEntries(requiredReceipts.map(k => [k, true])) },
  };
  // Independent fixture expectations, not supplied by the packet under test.
  const expected = { manifestSha: digest(manifestBytes), source: { ...source }, before: { ...before }, keyRefs: [...keyRefs] };
  return { packet, expected };
}

function preflight(packet, expected) {
  const base = evaluateRecoveryEvidence(packet, { now });
  const gaps = new Set(base.gaps);
  const s = packet.synthetic ?? {};
  for (const k of dimensions) {
    if (!id(s.source?.[k]) || !id(s.target?.[k]) || s.source[k] !== expected.source[k] || s.target[k] === s.source[k]) gaps.add('SYNTHETIC_TARGET_IDENTITY');
  }
  if (s.source?.storage !== packet.manifest?.storageDeploymentId) gaps.add('SYNTHETIC_SOURCE_STORAGE_BINDING');
  for (const k of witnesses) {
    if (!hash(s.before?.[k]) || s.before[k] !== expected.before[k] || s.after?.[k] !== expected.before[k]) gaps.add('SYNTHETIC_SOURCE_PRESERVATION');
  }
  try {
    if (typeof s.manifestBytes !== 'string' || digest(s.manifestBytes) !== expected.manifestSha || !isDeepStrictEqual(JSON.parse(s.manifestBytes), packet.manifest)) gaps.add('SYNTHETIC_MANIFEST_BINDING');
  } catch { gaps.add('SYNTHETIC_MANIFEST_BINDING'); }
  const refs = s.historicalKeyRefs;
  if (!Array.isArray(refs) || refs.some(v => !id(v)) || new Set(refs).size !== refs.length || !isDeepStrictEqual([...refs].sort(), [...expected.keyRefs].sort())) gaps.add('SYNTHETIC_HISTORICAL_KEY_REFERENCES');
  for (const k of requiredReceipts) if (s.receipts?.[k] !== true) gaps.add('SYNTHETIC_RECEIPTS_INCOMPLETE');
  return { ...base, status: gaps.size ? 'SYNTHETIC_BLOCKED' : 'SYNTHETIC_FIELDS_CONSISTENT_ONLY', gaps: [...gaps].sort(), syntheticOnly: true };
}

function run({ packet, expected }) {
  const before = structuredClone(packet);
  const result = preflight(packet, expected);
  assert.deepEqual(packet, before, 'no packet mutation');
  for (const k of ['productionAuthorized', 'verifiedByIndependentOperator', 'backupStarted', 'restoreStarted']) assert.equal(result[k], false);
  assert.equal(result.gatesClosed, 0);
  assert.equal(result.networkRequests, 0);
  assert.equal(result.syntheticOnly, true);
  return result;
}

function deny(name, gap, mutate, options) {
  test(name, () => {
    const f = fixture(options);
    mutate(f.packet);
    const result = run(f);
    assert.equal(result.status, 'SYNTHETIC_BLOCKED');
    assert.ok(result.gaps.includes(gap), result.gaps.join(','));
  });
}

test('valid synthetic fields never attest a live restore', () => {
  const result = run(fixture());
  assert.equal(result.status, 'SYNTHETIC_FIELDS_CONSISTENT_ONLY');
  assert.deepEqual(result.gaps, []);
});
for (const k of dimensions) deny('reject same ' + k, 'SYNTHETIC_TARGET_IDENTITY', p => { p.synthetic.target[k] = p.synthetic.source[k]; });
deny('reject missing target', 'SYNTHETIC_TARGET_IDENTITY', p => { delete p.synthetic.target.database; });
deny('reject rewritten source identity', 'SYNTHETIC_TARGET_IDENTITY', p => { p.synthetic.source.database = 'synthetic-other-db'; });
deny('reject different source storage binding', 'SYNTHETIC_SOURCE_STORAGE_BINDING', p => { p.manifest.storageDeploymentId = 'synthetic-other-storage'; });
for (const k of witnesses) deny('reject changed source ' + k, 'SYNTHETIC_SOURCE_PRESERVATION', p => { p.synthetic.after[k] = digest('changed'); });
deny('reject coordinated before/after forgery', 'SYNTHETIC_SOURCE_PRESERVATION', p => { p.synthetic.before.rows = p.synthetic.after.rows = digest('changed'); });
deny('reject manifest byte tampering', 'SYNTHETIC_MANIFEST_BINDING', p => { p.synthetic.manifestBytes += ' '; });
deny('reject manifest metadata tampering', 'SYNTHETIC_MANIFEST_BINDING', p => { p.manifest.documentFileCount++; });
deny('reject replacement manifest and matching packet', 'SYNTHETIC_MANIFEST_BINDING', p => { p.manifest.documentFileCount++; p.synthetic.manifestBytes = JSON.stringify(p.manifest); });
deny('reject malformed manifest', 'SYNTHETIC_MANIFEST_BINDING', p => { p.synthetic.manifestBytes = '{'; });
deny('reject missing historical key', 'SYNTHETIC_HISTORICAL_KEY_REFERENCES', p => { p.synthetic.historicalKeyRefs.pop(); });
deny('reject wrong historical key', 'SYNTHETIC_HISTORICAL_KEY_REFERENCES', p => { p.synthetic.historicalKeyRefs[0] = 'synthetic-key-wrong'; });
deny('reject duplicate key reference', 'SYNTHETIC_HISTORICAL_KEY_REFERENCES', p => { p.synthetic.historicalKeyRefs[1] = p.synthetic.historicalKeyRefs[0]; });
deny('reject missing key inventory', 'SYNTHETIC_HISTORICAL_KEY_REFERENCES', p => { delete p.synthetic.historicalKeyRefs; });
test('exact 24h backup age is admitted as synthetic only', () => { assert.deepEqual(run(fixture({ age: 24 * hour })).gaps, []); });
deny('reject 24h plus one second despite recent observation', 'RECOVERY_POINT_RPO_UNVERIFIED', () => {}, { age: 24 * hour + 1000, observationLag: 30 * 60000 });
deny('reject stale observation', 'SNAPSHOT_TIME_MISSING_OR_STALE', () => {}, { age: 4 * hour, observationLag: hour + 1000 });
deny('reject mismatched off-host artifact hash', 'OFFHOST_HASH_PAIR_UNVERIFIED', p => { p.offHost.artifactHashes.database = digest('changed'); });
deny('reject missing paired backup verification', 'BACKUP_VERIFICATION_INCOMPLETE', p => { delete p.checks.readyMarkerMatches; });
deny('reject restore beyond 8h', 'RESTORE_RTO_TARGET_NOT_MET', () => {}, { age: 10 * hour, duration: 8 * hour + 1000 });
for (const k of requiredReceipts) deny('reject absent receipt ' + k, 'SYNTHETIC_RECEIPTS_INCOMPLETE', p => { delete p.synthetic.receipts[k]; });
