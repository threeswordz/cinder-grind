import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {assessJourneyCoverage} from './role-r6-journey-coverage.mjs';
import {emptyRoleMatrixTemplate, SCENARIOS} from '../release-candidate/gl04-synthetic-role-matrix-preflight.mjs';

const inventory=JSON.parse(readFileSync(new URL('../../docs/ROLE-REQUIREMENTS-2026-10-30/data/requirements-execution.json',import.meta.url),'utf8'));
const pin='45dde3bd900c15a6199c45b757f38f96e6bcfffc';
const now=Date.parse('2026-12-03T15:00:00Z');
const opts={expectedSha:pin,now};
const pairs={PO:['JAI_PO_CREATE','BEN_PO_APPROVE'],GR:['STORE_GR_CREATE','KHAIMOOK_GR_APPROVE'],COUNT:['STORE_COUNT_CREATE','KHAIMOOK_COUNT_APPROVE'],REQUEST:['STORE_REQUEST_CAPTURE','STORE_RECEIPT_CONFIRM']};
function fixture() {
  const matrix=emptyRoleMatrixTemplate();
  matrix.mainSha=matrix.runtimeSha=pin;
  matrix.capturedAt='2026-12-03T14:59:00Z';
  matrix.fixture.fixtureEvidenceId='EV_FIXTURE_001';
  for(const role of matrix.fixture.functions)
    matrix.fixture.actorBindings[role]={key:'ACTOR_'+role.replaceAll('_',''),roleEvidenceId:'EV_BIND_'+role};
  const byRole=matrix.fixture.actorBindings;
  const makers={BEN_PO_APPROVE:'JAI',KHAIMOOK_GR_APPROVE:'STORE_SITE',KHAIMOOK_COUNT_APPROVE:'STORE_SITE',NANCY_CUSTOMER_BOQ_APPROVE:'BEN'};
  matrix.scenarios.forEach((r,i)=>{
    r.actorKey=byRole[r.actor].key;
    r.observedAt=new Date(now-120000+i*1000).toISOString().replace('.000Z','Z');
    r.evidenceId='EV_PROBE_'+r.id;r.requestAuditId='AUDIT_'+r.id;
    r.httpStatus=r.expectedOutcome==='ALLOW'?200:r.expectedOutcome==='DENY_AUTH'?403:409;
    if(r.separation)r.separation={actorKey:r.actorKey,makerKey:r.expectedOutcome==='DENY_POLICY'?r.actorKey:byRole[makers[r.id]].key,
      immutableDecisionEvidenceId:'EV_DECISION_'+r.id,
      ...(r.expectedOutcome==='DENY_POLICY'?{eligibilityEvidenceId:'EV_ELIGIBILITY_'+r.id}:{})};
  });
  const journeys=Object.entries(pairs).map(([kind,ids])=>{
    const resourceKey='SYN_'+kind+'0001';
    let previousAuditId=null;
    const steps=ids.map(scenarioId=>{
      const r=matrix.scenarios.find(x=>x.id===scenarioId);
      const step={scenarioId,resourceKey,actorKey:r.actorKey,requestAuditId:r.requestAuditId,evidenceId:r.evidenceId,previousAuditId};
      previousAuditId=r.requestAuditId;return step;
    });
    return {kind,resourceKey,steps};
  });
  return {schemaVersion:1,matrix,journeys};
}
const evaluate=p=>assessJourneyCoverage(inventory,p,opts);
function blocked(p,code) {
  const report=evaluate(p);
  assert.equal(report.status,'BLOCKED');
  assert.ok(report.gaps.some(g=>g.code===code));
  assert.equal(report.partialRequirements,0);
  assert.equal(report.notRunRequirements,112);
  assert.equal(report.acceptedRequirements,0);
  assert.equal(report.linkedJourneys.length,0);
}
test('actual baseline: 112 unique IDs, eight roles, unchanged historical lane, partial only',()=>{
  const r=evaluate(fixture());
  assert.equal(r.status,'DECLARATIONS_LINKED_REVIEW_PENDING');
  assert.equal(r.coverage.length,112);
  assert.equal(new Set(r.coverage.map(x=>x.requirementId)).size,112);
  assert.equal(new Set(r.coverage.map(x=>x.role)).size,8);
  assert.equal(r.partialRequirements,16); assert.equal(r.notRunRequirements,96);
  assert.equal(r.verifiedRequirements,0); assert.equal(r.acceptedRequirements,0);
  assert.deepEqual(r.linkedJourneys,['COUNT','GR','PO','REQUEST']);
  assert.ok(r.unmappedProbes.includes('STORE_PR_CREATE'));
  assert.equal(r.coverage.find(x=>x.requirementId==='ACC02').historicalLane,'DEFER_ACCOUNTING');
  assert.equal(r.coverage.find(x=>x.requirementId==='ACC02').status,'NOT_RUN');
  assert.equal(r.coverage.find(x=>x.requirementId==='BEN-BASE-01').linkedJourneys[0],'PO');
  assert.equal(r.coverage.find(x=>x.requirementId==='FM05').linkedJourneys.length,0);
  assert.equal(r.humanUatCompleted,false);assert.equal(r.grantsApplied,false);
  assert.equal(r.productionAuthorized,false);assert.equal(r.gl04GateClosed,false);
  assert.equal(r.networkRequests,0);assert.equal(r.retainedReads,0);
  assert.ok(r.coverage.every(x=>x.humanUat==='NOT_PERFORMED'&&x.effectiveGrants==='NOT_VERIFIED'));
});
test('incomplete journey list never fabricates linkage or requirement acceptance',()=>{
  const p=fixture();p.journeys.pop();const r=evaluate(p);
  assert.equal(r.status,'INCOMPLETE_JOURNEY_DECLARATIONS');
  assert.equal(r.linkedJourneys.length,3);assert.equal(r.acceptedRequirements,0);
  assert.equal(r.coverage.find(x=>x.requirementId==='FM04').linkedJourneys.length,0);
});
test('wrong runtime SHA and unauthenticated denial fail via reused GL04 assessor',()=>{
  const p=fixture();p.matrix.runtimeSha='f'.repeat(40);blocked(p,'EXISTING_GL04_MATRIX_BLOCKED');
  const q=fixture();q.matrix.scenarios.find(x=>x.id==='FOREMAN_COUNT_DENIED').httpStatus=401;blocked(q,'EXISTING_GL04_MATRIX_BLOCKED');
});
test('one broken link clears otherwise consistent positive declarations',()=>{
  for(const [key,value] of Object.entries({resourceKey:'SYN_OTHER999',actorKey:'ACTOR_OTHER',requestAuditId:'AUDIT_FOREIGN',evidenceId:'EV_FOREIGN',previousAuditId:null,scenarioId:'STORE_GR_CREATE'})){
    const p=fixture();p.journeys[0].steps[1][key]=value;blocked(p,'JOURNEY_STEP_PROVENANCE_OR_ORDER_MISMATCH');
  }
});
test('reversed step timestamps and out-of-order scenario sequence fail',()=>{
  const p=fixture();p.matrix.scenarios.find(x=>x.id==='BEN_PO_APPROVE').observedAt='2026-12-03T14:57:59Z';
  blocked(p,'JOURNEY_STEP_PROVENANCE_OR_ORDER_MISMATCH');
  const q=fixture();q.journeys[0].steps.reverse();blocked(q,'JOURNEY_STEP_PROVENANCE_OR_ORDER_MISMATCH');
});
test('duplicate journey, reused resource, and truncated chain fail',()=>{
  const p=fixture();p.journeys[3]=p.journeys[0];blocked(p,'DUPLICATE_JOURNEY');
  const q=fixture();q.journeys[1].resourceKey=q.journeys[0].resourceKey;blocked(q,'REUSED_RESOURCE_KEY');
  const r=fixture();r.journeys[0].steps.pop();blocked(r,'INCOMPLETE_JOURNEY');
});
test('unknown journey and unrecognized data fields fail without echoing values',()=>{
  const p=fixture();p.journeys[0].kind='UNAPPROVED';blocked(p,'INVALID_JOURNEY');
  const q=fixture();q.journeys[0].steps[0].privateValue='SECRET_SENTINEL';blocked(q,'JOURNEY_STEP_PROVENANCE_OR_ORDER_MISMATCH');
  assert.ok(!JSON.stringify(evaluate(q)).includes('SECRET_SENTINEL'));
  const r=fixture();r.realGrants=true;blocked(r,'INVALID_JOURNEY_PACKET');
});
test('existing audit alias and maker/checker drift block all downstream linkage',()=>{
  const p=fixture();p.matrix.scenarios[1].requestAuditId=p.matrix.scenarios[0].requestAuditId;blocked(p,'EXISTING_GL04_MATRIX_BLOCKED');
  const q=fixture();const row=q.matrix.scenarios.find(x=>x.id==='BEN_PO_APPROVE');row.separation.makerKey=row.actorKey;blocked(q,'EXISTING_GL04_MATRIX_BLOCKED');
});
test('null and malformed packets return 112 not-run rows, never success',()=>{
  blocked(null,'INVALID_JOURNEY_PACKET');blocked({schemaVersion:1,matrix:null,journeys:[]},'EXISTING_GL04_MATRIX_BLOCKED');
});
test('baseline structural drift and bad expected pin throw instead of returning coverage',()=>{
  const bad={...inventory,records:inventory.records.slice(1)};
  assert.throws(()=>assessJourneyCoverage(bad,fixture(),opts),/BASELINE_INVALID/);
  const dup={...inventory,records:inventory.records.map((r,i)=>i===1?inventory.records[0]:r)};
  assert.throws(()=>assessJourneyCoverage(dup,fixture(),opts),/BASELINE_ROW_INVALID/);
  assert.throws(()=>assessJourneyCoverage(inventory,fixture(),{...opts,expectedSha:'main'}),/INVALID_PIN/);
});
