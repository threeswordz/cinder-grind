const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { readApApprovalActionEvidence } = require('../../apps/api/dist/accounting/acc02-approval-action-evidence.js');
const stamp = '2026-12-04T00:00:00.000Z';
const audit = { invoiceId: 'inv', invoiceState: 'APPROVED', approvalInstanceId: 'a', approvalState: 'APPROVED', approvalCompletedAt: stamp, creatorUserId: 'maker', approvedByUserId: 'checker', status: 'SOURCE_RECORDED' };
const instance = { id: 'a', companyId: 'c', entityType: 'SUPPLIER_INVOICE', entityId: 'inv', approvalWorkflowId: 'w', approvalState: 'APPROVED', completedAt: stamp, currentStepNo: 2, workflow: { id: 'w', companyId: 'c', entityType: 'SUPPLIER_INVOICE' } };
function row(id, step, actor, action = 'APPROVE') {
  return { id, approvalInstanceId: 'a', approvalStepId: 's' + step, action, actionByUserId: actor, actionAt: stamp, approvalStep: { id: 's' + step, approvalWorkflowId: 'w', stepNo: step }, actionByUser: { id: actor, companyId: 'c' }, comment: 'private' };
}
function fixture(rows = [row('first', 1, 'checker'), row('terminal', 2, 'checker')], header = instance) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE instances (id TEXT, company TEXT, doc TEXT, PRIMARY KEY(id,company)); CREATE TABLE actions (id TEXT, instance TEXT, company TEXT, doc TEXT, PRIMARY KEY(id,instance,company))');
  db.prepare('INSERT INTO instances VALUES (?,?,?)').run('a', 'c', JSON.stringify(header));
  db.prepare('INSERT INTO instances VALUES (?,?,?)').run('a', 'foreign', JSON.stringify({...instance, companyId:'foreign'}));
  const insert = db.prepare('INSERT INTO actions VALUES (?,?,?,?)');
  for (const [i, value] of rows.entries()) insert.run(String(i), 'a', 'c', JSON.stringify(value));
  insert.run('foreign', 'a', 'foreign', JSON.stringify(row('foreign', 2, 'foreign')));
  const digest = () => JSON.stringify([db.prepare('SELECT * FROM instances ORDER BY id,company').all(),db.prepare('SELECT * FROM actions ORDER BY id,instance,company').all()]);
  const calls = [];
  const scoped = { companyId:'c',entityType:'SUPPLIER_INVOICE',entityId:'inv' };
  const tx = {
    approvalInstance: {findFirst:async q => {
      assert.equal(db.prepare('PRAGMA query_only').get().query_only,1);
      assert.deepEqual(q.where,{id:'a',...scoped}); calls.push('instance');
      const v = JSON.parse(db.prepare('SELECT doc FROM instances WHERE id=? AND company=?').get(q.where.id,q.where.companyId).doc);
      return {...v,completedAt:v.completedAt===null?null:new Date(v.completedAt)};
    }},
    approvalAction: {findMany:async q => {
      assert.equal(db.prepare('PRAGMA query_only').get().query_only,1);
      assert.deepEqual(q.where,{approvalInstanceId:'a',approvalInstance:scoped});
      assert.equal(q.take,101); assert.equal(q.select.comment,undefined); assert.deepEqual(q.orderBy,{id:'asc'}); calls.push('actions');
      return db.prepare('SELECT doc FROM actions WHERE instance=? AND company=? ORDER BY id LIMIT ?').all(q.where.approvalInstanceId,q.where.approvalInstance.companyId,q.take).map(r=>{const v=JSON.parse(r.doc);return {...v,actionAt:new Date(v.actionAt)}});
    }},
  };
  db.exec('PRAGMA query_only=ON'); db.exec('BEGIN');
  return {db,tx,calls,digest,close(){db.exec('ROLLBACK');db.close()}};
}
async function withFixture(rows,fn,header){const f=fixture(rows,header);try{await fn(f)}finally{f.close()}}
test('scoped read pins the current-step matching actor, not earlier same-actor action; no writes or recognition',async()=>withFixture(undefined,async f=>{
  const before=f.digest();const r=await readApApprovalActionEvidence(f.tx,'c',audit);
  assert.equal(r.status,'TERMINAL_STEP_ACTOR_CORROBORATED');assert.equal(r.terminalStepActorActionId,'terminal');
  assert.equal(r.finalActionUniquelyIdentified,false);assert.equal(r.historicalWorkflowProven,false);assert.equal(r.recognitionAuthorized,false);assert.equal(r.journalPosted,false);
  assert.deepEqual(r.actionPins.map(x=>x.id),['first','terminal']);assert.ok(!JSON.stringify(r).includes('private'));assert.ok(!JSON.stringify(r).includes('foreign'));
  assert.equal(f.digest(),before);assert.throws(()=>f.db.exec('DELETE FROM actions'),/readonly/i);
}));
test('missing terminal action or uncorroborated source stays held',async()=>{
  await withFixture([row('first',1,'checker')],async f=>assert.equal((await readApApprovalActionEvidence(f.tx,'c',audit)).status,'HOLD_MISSING_OR_CONFLICTING_ACTION_SOURCE'));
  await withFixture(undefined,async f=>assert.equal((await readApApprovalActionEvidence(f.tx,'c',{...audit,status:'HOLD_MISSING_OR_UNCONFIRMED_SOURCE'})).terminalStepActorActionId,null));
});
test('missing approval source performs no query; submitted source is not approved',async()=>{
  await withFixture(undefined,async f=>{assert.equal((await readApApprovalActionEvidence(f.tx,'c',{...audit,approvalInstanceId:null,approvalState:null})).status,'HOLD_MISSING_APPROVAL_SOURCE');assert.deepEqual(f.calls,[])});
  await withFixture([row('first',1,'checker')],async f=>assert.equal((await readApApprovalActionEvidence(f.tx,'c',{...audit,invoiceState:'SUBMITTED',approvalState:'SUBMITTED',approvalCompletedAt:null,approvedByUserId:null,status:'NOT_APPROVED'})).status,'NOT_APPROVED'),{...instance,approvalState:'SUBMITTED',completedAt:null});
});
test('rejects foreign workflow and changed instance before action reads',async()=>{
  for(const header of [{...instance,workflow:{...instance.workflow,companyId:'foreign'}},{...instance,completedAt:'2026-12-03T00:00:00.000Z'}]) await withFixture(undefined,async f=>{await assert.rejects(readApApprovalActionEvidence(f.tx,'c',audit),/ACC02_APPROVAL_ACTION_SOURCE_INVALID/);assert.deepEqual(f.calls,['instance'])},header);
});
test('rejects foreign actor, step or instance and duplicate action identities',async()=>{
  const terminal=row('terminal',2,'checker');
  for(const rows of [[{...terminal,actionByUser:{...terminal.actionByUser,companyId:'foreign'}}],[{...terminal,approvalStep:{...terminal.approvalStep,approvalWorkflowId:'other'}}],[{...terminal,approvalInstanceId:'other'}],[terminal,{...terminal,id:'duplicate'}],[terminal,terminal]]) await withFixture(rows,async f=>assert.rejects(readApApprovalActionEvidence(f.tx,'c',audit),/ACC02_APPROVAL_ACTION_SOURCE_INVALID/));
});
test('self-approval, contradictory action or later step cannot corroborate terminal source',async()=>{
  for(const extra of [row('maker-action',1,'maker'),row('reject',1,'other','REJECT'),row('later',3,'other')]) await withFixture([row('terminal',2,'checker'),extra],async f=>assert.equal((await readApApprovalActionEvidence(f.tx,'c',audit)).terminalStepActorActionId,null));
});
test('bounded history fails closed instead of truncating',async()=>withFixture(Array.from({length:101},(_,i)=>row('row'+i,1,'actor'+i)),async f=>assert.rejects(readApApprovalActionEvidence(f.tx,'c',audit),/ACC02_APPROVAL_ACTION_SOURCE_INVALID/)));
