import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {reconcileRoleExceptions} from './role-r6-exception-reconcile.mjs';
const inventory=JSON.parse(readFileSync(new URL('../../docs/ROLE-REQUIREMENTS-2026-10-30/data/requirements-execution.json',import.meta.url),'utf8'));
const pin='45dde3bd900c15a6199c45b757f38f96e6bcfffc';
const repair='a'.repeat(40), other='b'.repeat(40);
const ref=(id,role)=>({id,role});
const make=(key,requirements,candidate=repair)=>({caseKey:'SYN_CASE'+key,category:'OBSERVED_SYNTHETIC_FAILURE',
  requirements,observedEvidence:{artifactKey:'SYN_FAIL'+key,sourceSha:pin},
  repair:candidate?{candidateSha:candidate,artifactKey:'SYN_FIXR'+key}:null});
const hold=(key,requirements,category='CONFIGURATION_HOLD')=>({caseKey:'SYN_CASE'+key,category,requirements,observedEvidence:null,repair:null});
const packet=(cases=[])=>({schemaVersion:1,purpose:'SYNTHETIC_ROLE_EXCEPTION_REHEARSAL',candidateSha:pin,environment:'ISOLATED_SYNTHETIC',cases});
const run=p=>reconcileRoleExceptions(inventory,p,{expectedSha:pin});
const reject=(p,code)=>{
  const r=run(p);assert.equal(r.status,'BLOCKED');assert.ok(r.gaps.some(g=>g.code===code));
  assert.equal(r.declaredCases,0);assert.equal(r.notAssessedRequirements,112);
  assert.equal(r.proposedRetests.length,0);assert.equal(r.acceptedRequirements,0);
};
test('empty packet preserves all eight role queues and 112 unassessed requirements',()=>{
  const r=run(packet());assert.equal(r.status,'SYNTHETIC_RETEST_PROPOSAL_REVIEW_PENDING');
  assert.equal(r.roleQueues.length,8);assert.equal(r.notAssessedRequirements,112);
  assert.equal(r.roleQueues.reduce((n,x)=>n+x.notAssessedRequirements.length,0),112);
  assert.equal(r.humanUatCompleted,false);assert.equal(r.productionAuthorized,false);
  assert.equal(r.verifiedRepairs,0);assert.equal(r.realRoleGrantsVerified,false);
  assert.equal(r.networkRequests,0);assert.equal(r.retainedReads,0);
});
test('cross-role defect links preserve accountable roles and unique retest requests per candidate',()=>{
  const r=run(packet([make('01',[ref('PM08','khaimook'),ref('SS12','store')]),make('02',[ref('PM08','khaimook'),ref('FM05','foreman')])]));
  assert.equal(r.uniqueAffectedRequirements,3);assert.equal(r.notAssessedRequirements,109);
  assert.equal(r.proposedRetests.length,1);assert.equal(r.proposedRetests[0].requirements.length,3);
  assert.deepEqual(r.proposedRetests[0].requirements.find(x=>x.id==='PM08').caseKeys,['SYN_CASE01','SYN_CASE02']);
  assert.equal(r.roleQueues.find(x=>x.role==='store').declaredExceptionRequirements[0],'SS12');
  assert.equal(r.acceptedRequirements,0);assert.equal(r.verifiedDefects,0);
});
test('unresolved policy, dependency, configuration or unrun case holds an overlapping retest',()=>{
  for(const category of ['POLICY_HOLD','DEPENDENCY_HOLD','CONFIGURATION_HOLD','NOT_RUN']){
    const r=run(packet([make('01',[ref('BEN01','ben')]),hold('02',[ref('BEN01','ben')],category)]));
    assert.equal(r.proposedRetests[0].requirements[0].status,'HOLD_OTHER_UNRESOLVED_CASE');
  }
});
test('distinct repair candidates are never silently combined',()=>{
  const r=run(packet([make('01',[ref('PM08','khaimook')]),make('02',[ref('PM08','khaimook')],other)]));
  assert.equal(r.proposedRetests.length,2);
  assert.ok(r.proposedRetests.every(x=>x.requirements[0].status==='HOLD_MULTIPLE_REPAIR_CANDIDATES'));
});
test('unrepaired failure stays blocking without fabricating a retest',()=>{
  const r=run(packet([make('01',[ref('SS12','store')],null)]));
  assert.equal(r.proposedRetests.length,0);assert.equal(r.roleQueues.find(x=>x.role==='store').blockingRequirements[0],'SS12');
});
test('unknown, duplicate or foreign-role requirements fail closed',()=>{
  reject(packet([make('01',[ref('UNKNOWN','ben')])]),'REQUIREMENT_OR_ROLE_MISMATCH');
  reject(packet([make('01',[ref('PM08','store')])]),'REQUIREMENT_OR_ROLE_MISMATCH');
  reject(packet([make('01',[ref('PM08','khaimook'),ref('PM08','khaimook')])]),'REQUIREMENT_OR_ROLE_MISMATCH');
});
test('source and repair pin mismatch, duplicate evidence and duplicate case rejected',()=>{
  const a=make('01',[ref('PM08','khaimook')]);a.observedEvidence.sourceSha=other;
  reject(packet([a]),'FAILURE_EVIDENCE_PIN_OR_ALIAS_INVALID');
  reject(packet([make('01',[ref('PM08','khaimook')],pin)]),'REPAIR_CANDIDATE_PIN_OR_ALIAS_INVALID');
  const b=make('01',[ref('PM08','khaimook')]);const c=make('02',[ref('SS12','store')]);
  c.observedEvidence.artifactKey=b.observedEvidence.artifactKey;
  reject(packet([b,c]),'FAILURE_EVIDENCE_PIN_OR_ALIAS_INVALID');
  reject(packet([b,b]),'DUPLICATE_CASE');
  const d=make('03',[ref('FM05','foreman')]);d.repair.artifactKey=b.repair.artifactKey;
  reject(packet([b,d]),'REPAIR_CANDIDATE_PIN_OR_ALIAS_INVALID');
  const e=make('04',[ref('FM05','foreman')]);e.repair.artifactKey=b.observedEvidence.artifactKey;
  reject(packet([b,e]),'FAILURE_REPAIR_EVIDENCE_ALIAS');
});
test('hold cannot masquerade as verified failure or repair',()=>{
  const h=hold('01',[ref('BEN02','ben')],'POLICY_HOLD');h.repair={candidateSha:repair,artifactKey:'SYN_FIX001'};
  reject(packet([h]),'HOLD_OR_NOT_RUN_CANNOT_CLAIM_FAILURE_OR_REPAIR');
});
test('caller cannot self-approve, leak arbitrary text, or switch to production',()=>{
  const c=make('01',[ref('BEN01','ben')]);c.status='PASS';
  reject(packet([c]),'CASE_SHAPE_INVALID');
  const q=packet([make('02',[ref('BEN01','ben')])]);q.cases[0].privateName='SECRET_SENTINEL';
  reject(q,'CASE_SHAPE_INVALID');assert.ok(!JSON.stringify(run(q)).includes('SECRET_SENTINEL'));
  reject({...packet(),environment:'PRODUCTION'},'PACKET_OR_CANDIDATE_INVALID');
  reject({...packet(),candidateSha:other},'PACKET_OR_CANDIDATE_INVALID');
  reject({...packet(),acceptedRequirements:112},'PACKET_OR_CANDIDATE_INVALID');
});
test('invalid baseline or caller pin is not an empty successful report',()=>{
  assert.throws(()=>reconcileRoleExceptions({...inventory,records:[]},packet(),{expectedSha:pin}),/BASELINE_INVALID/);
  assert.throws(()=>reconcileRoleExceptions(inventory,packet(),{expectedSha:'main'}),/PIN_INVALID/);
});
