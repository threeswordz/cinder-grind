import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { prepareHeldProtectedBudget as prepare } from '../../dist/procurement/xp-budget-protected-preflight.js';

const id = n => String(n).repeat(8)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(12);
const company = id(1), a = id(2), b = id(3), foreign = id(4);
function fixture(t, { deniedLock, stale, isolation = 'serializable', afterQuery = () => {} } = {}) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec('CREATE TABLE versions(companyId TEXT,projectId TEXT,version INTEGER,PRIMARY KEY(companyId,projectId));');
  const insert = db.prepare('INSERT INTO versions VALUES(?,?,0)');
  for (const [c,p] of [[company,a],[company,b],[foreign,a]]) insert.run(c,p);
  const read = db.prepare('SELECT companyId,projectId,version FROM versions WHERE companyId=? AND projectId=?'); read.setReadBigInts(true);
  const cas = db.prepare('UPDATE versions SET version=version+1 WHERE companyId=? AND projectId=? AND version=? RETURNING companyId,projectId,version'); cas.setReadBigInts(true);
  const calls = [];
  const projects = [b, a];
  const versionQuery = (action, args, operation) => {
    const call = action + ':' + args[1];
    calls.push(call);
    const result = operation(...args);
    afterQuery(call, context, projects);
    return result;
  };
  const tx = { async $queryRaw(parts, ...args) {
    const sql = parts.join('?');
    if (sql.includes('current_setting')) { calls.push('isolation'); return [{transaction_isolation:isolation}]; }
    if (sql.includes('pg_try_advisory_xact_lock')) { calls.push('lock:'+args[0]); return [{acquired:!deniedLock || !args[0].endsWith(deniedLock)}]; }
    if (sql.includes('xp_project_budget_version_read')) return versionQuery('read', args, (...params) => read.all(...params));
    if (sql.includes('xp_project_budget_version_advance')) return versionQuery('cas', args, (...params) => stale===params[1]?[]:cas.all(...params));
    throw Error('UNEXPECTED_SQL');
  } };
  const context = {tx,auth:{companyId:company,permissions:['budget.cost.full_view']},epoch:1n};
  const version = (p,c=company) => read.get(c,p).version;
  const scope = async (actual, ids) => { assert.equal(actual,tx); calls.push('scope'); assert.deepEqual(ids,[a,b]); return true; };
  const evidence = async (actual,ids) => { assert.equal(actual,tx); calls.push('evidence'); assert.deepEqual(ids,[a,b]); assert.equal(version(a),1n); assert.equal(version(b),1n); return {affectedProjectIds:ids,value:'canonical evidence'}; };
  const run = async (check=scope, inspect=evidence) => {
    db.exec('BEGIN');
    try { const r=await prepare(context,projects,check,inspect); db.exec('COMMIT'); return r; }
    catch(e) { db.exec('ROLLBACK'); throw e; }
  };
  return {context,calls,run,version,scope,evidence};
}
const lockKey = p => 'lock:xp-budget-consumption:v1:'+company+':'+p;
test('scope and sorted locks precede all version reads, CAS and exact evidence readback', async t => {
  const f=fixture(t), r=await f.run();
  assert.deepEqual(f.calls,['scope','isolation',lockKey(a),lockKey(b),'read:'+a,'read:'+b,'cas:'+a,'cas:'+b,'evidence','read:'+a,'read:'+b]);
  assert.deepEqual(r.lockedProjectIds,[a,b]); assert.deepEqual(r.advanced.map(p=>p.version),[1n,1n]);
  assert.equal(r.evidence,'canonical evidence'); assert.equal(r.runtimeAdmission,false); assert.equal(r.completeBudgetAvailability,false); assert.equal(f.version(a,foreign),0n);
});
test('scope or permission denial never reaches a lock or a version row', async t => {
  const f=fixture(t); await assert.rejects(f.run(async()=>false),/HOLD/); assert.deepEqual(f.calls,[]);
  f.context.auth.permissions=[]; await assert.rejects(f.run(),/HOLD/); assert.deepEqual(f.calls,[]);
});
test('nonserializable and conflicting Project lock stop before any version read', async t => {
  const f=fixture(t,{isolation:'read committed'}); await assert.rejects(f.run(),/HOLD/); assert.deepEqual(f.calls,['scope','isolation']);
  const g=fixture(t,{deniedLock:b}); await assert.rejects(g.run(),/RETRY/); assert.deepEqual(g.calls,['scope','isolation',lockKey(a),lockKey(b)]); assert.equal(g.version(a),0n);
});
test('second CAS failure rolls back first advance without reading evidence', async t => {
  const f=fixture(t,{stale:b}); await assert.rejects(f.run(),/FENCE_RETRY/); assert.equal(f.version(a),0n); assert.equal(f.version(b),0n); assert.ok(!f.calls.includes('evidence'));
});
test('incomplete evidence or lost authority rolls back the complete locked union', async t => {
  const f=fixture(t); await assert.rejects(f.run(f.scope,async()=>({affectedProjectIds:[a],value:'partial'})),/HOLD/); assert.equal(f.version(a),0n); assert.equal(f.version(b),0n);
  await assert.rejects(f.run(f.scope,async(tx,ids)=>{const result=await f.evidence(tx,ids); f.context.auth.permissions=[]; return result;}),/HOLD/); assert.equal(f.version(a),0n); assert.equal(f.version(b),0n);
});

test('outer authority or Project-set drift stops at the first affected version-store operation', async t => {
  const changes = [
    context => context.epoch++,
    context => { context.tx = {}; },
    context => { context.auth.companyId = foreign; },
    context => { context.auth.permissions = []; },
    (_context, projects) => projects.pop(),
  ];
  for (const drift of changes) {
    for (const first of ['read', 'cas']) {
      const f = fixture(t, { afterQuery(call, context, projects) {
        if (call === first + ':' + a) drift(context, projects);
      } });
      await assert.rejects(f.run(), /HOLD/);
      assert.equal(f.calls.at(-1), first + ':' + a);
      assert.equal(f.version(a), 0n);
      assert.equal(f.version(b), 0n);
      assert.equal(f.version(a, foreign), 0n);
    }
  }
});
