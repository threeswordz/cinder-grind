import assert from 'node:assert/strict';
import test from 'node:test';
import {analyzeSnapshot,exampleSnapshot} from '../uat/gl07-branch-policy-preflight.mjs';
const snapshot=(checks)=>({...exampleSnapshot(),branch:{name:'main',protected:true},rulesets:[{target:'branch',enforcement:'active',conditions:{ref_name:{include:['~DEFAULT_BRANCH'],exclude:[]}},bypass_actors:[],rules:[{type:'required_status_checks',parameters:{required_status_checks:checks}},{type:'pull_request',parameters:{required_approving_review_count:0}},{type:'non_fast_forward'},{type:'deletion'}]}]});
test('validate must bind the approved GitHub Actions integration',()=>{
 for(const integration_id of [undefined,null,0,-1,123,'15368']){
  const r=analyzeSnapshot(snapshot([{context:'validate',integration_id}]));
  assert.equal(r.proposedPolicyMatchesReadback,false);
  assert.ok(r.gaps.includes('VALIDATE_REQUIRED_CHECK_SOURCE_MISMATCH'));
 }
});
test('correct source matches offline only; conflicting same-name sources fail',()=>{
 const valid={context:'validate',integration_id:15368};
 const r=analyzeSnapshot(snapshot([valid,{context:'other',integration_id:99}]));
 assert.equal(r.proposedPolicyMatchesReadback,true);
 assert.equal(r.actualAdminEnforcementTest,'NOT_RUN');
 assert.equal(r.productionGateClosed,false);
 assert.equal(analyzeSnapshot(snapshot([valid,{context:'validate',integration_id:99}])).proposedPolicyMatchesReadback,false);
 assert.ok(analyzeSnapshot(snapshot([{context:'other',integration_id:15368}])).gaps.includes('VALIDATE_REQUIRED_CHECK_MISSING'));
});
