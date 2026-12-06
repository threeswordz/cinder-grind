import assert from 'node:assert/strict';
import test from 'node:test';
import {analyzeSnapshot,targetApplies,exampleSnapshot} from '../uat/gl07-branch-policy-preflight.mjs';

const activeRuleset=()=>({
 target:'branch',enforcement:'active',conditions:{ref_name:{include:['~DEFAULT_BRANCH'],exclude:[]}},
 bypass_actors:[],rules:[
  {type:'required_status_checks',parameters:{required_status_checks:[{context:'validate',integration_id:15368}]}},
  {type:'pull_request',parameters:{required_approving_review_count:0}},
  {type:'non_fast_forward'},
  {type:'deletion'}
 ]});
const snapshot=()=>({...exampleSnapshot(),branch:{name:'main',protected:true},rulesets:[activeRuleset()]});

test('unprotected main remains a blocker even when source CI would be green',()=>{
 const result=analyzeSnapshot(exampleSnapshot());
 assert.equal(result.status,'GOVERNANCE_READBACK_GAPS');
 assert.equal(result.proposedPolicyMatchesReadback,false);
 assert.ok(result.gaps.includes('MAIN_BRANCH_NOT_PROTECTED'));
 assert.ok(result.gaps.includes('VALIDATE_REQUIRED_CHECK_MISSING'));
 assert.equal(result.productionGateClosed,false);
});
test('matching rules are a policy proposal check, never deployment/security acceptance',()=>{
 const result=analyzeSnapshot(snapshot());
 assert.equal(result.proposedPolicyMatchesReadback,true);
 assert.equal(result.status,'PROPOSED_POLICY_MATCHES_READBACK_ADMIN_ENFORCEMENT_TEST_PENDING');
 assert.equal(result.mainProtectionIndependentlyConfirmed,false);
 assert.equal(result.actualAdminEnforcementTest,'NOT_RUN');
 assert.equal(result.productionGateClosed,false);
 assert.equal(result.changesApplied,false);
});
test('ruleset must enforce main and cannot quietly exempt default branch',()=>{
 const original=activeRuleset();
 assert.equal(targetApplies(original),true);
 for(const changed of [
  {...original,enforcement:'evaluate'},
  {...original,conditions:{ref_name:{include:['~DEFAULT_BRANCH'],exclude:['refs/heads/main']}}},
  {...original,conditions:{ref_name:{include:['refs/heads/feature'],exclude:[]}}},
  {...original,conditions:{ref_name:{include:['~DEFAULT_BRANCH'],exclude:['refs/heads/m*']}}},
  {...original,conditions:{ref_name:{include:['~DEFAULT_BRANCH']}}},
 ])assert.equal(targetApplies(changed),false);
});
test('fail closed on missing check, PR requirement, force-push and deletion prohibitions',()=>{
 for(const type of ['required_status_checks','pull_request','non_fast_forward','deletion']){
  const s=snapshot();
  s.rulesets[0].rules=s.rulesets[0].rules.filter(r=>r.type!==type);
  const result=analyzeSnapshot(s);
  assert.equal(result.proposedPolicyMatchesReadback,false);
  assert.ok(result.gaps.length);
 }
});
test('sole-owner approval count must be explicit zero on every applicable PR rule',()=>{
 for(const count of [1,-1,'0',null,undefined,0.1]){
  const s=snapshot();
  s.rulesets[0].rules.find(r=>r.type==='pull_request').parameters.required_approving_review_count=count;
  assert.ok(analyzeSnapshot(s).gaps.includes('SOLE_OWNER_APPROVAL_COUNT_MISMATCH'));
 }
 const s=snapshot();
 s.rulesets.push({...activeRuleset(),rules:[{type:'pull_request',parameters:{required_approving_review_count:1}}]});
 assert.equal(analyzeSnapshot(s).proposedPolicyMatchesReadback,false);
});
test('no unreviewed bypass actors or unverifiable ruleset actor field',()=>{
 const s=snapshot();
 s.rulesets[0].bypass_actors=[{actor_id:1,actor_type:'RepositoryRole',bypass_mode:'always'}];
 assert.ok(analyzeSnapshot(s).gaps.includes('BYPASS_ACTORS_UNVERIFIED'));
 delete s.rulesets[0].bypass_actors;
 assert.ok(analyzeSnapshot(s).gaps.includes('BYPASS_ACTORS_UNVERIFIED'));
});
test('a matching ruleset cannot mask missing or malformed applicable rule details',()=>{
 for(const details of [undefined,null,'not-a-rule-list',[null],[{}],[['deletion']]]){
  const s=snapshot();
  const incomplete={...activeRuleset(),rules:details};
  if(details===undefined)delete incomplete.rules;
  s.rulesets.push(incomplete);
  const result=analyzeSnapshot(s);
  assert.equal(result.proposedPolicyMatchesReadback,false);
  assert.ok(result.gaps.includes('APPLICABLE_RULESET_RULE_DETAILS_UNVERIFIED'));
  assert.equal(result.productionGateClosed,false);
 }
});
test('complete applicable rulesets may collectively supply controls, including a known empty set',()=>{
 const s=snapshot();
 const rules=s.rulesets[0].rules;
 s.rulesets[0].rules=rules.slice(0,2);
 s.rulesets.push({...activeRuleset(),rules:rules.slice(2)});
 s.rulesets.push({...activeRuleset(),rules:[]});
 assert.equal(analyzeSnapshot(s).proposedPolicyMatchesReadback,true);
});
test('reject wrong repository, branch and malformed snapshot',()=>{
 assert.throws(()=>analyzeSnapshot({...snapshot(),repository:{full_name:'someone/other',default_branch:'main'}}),/INVALID_GITHUB_SETTINGS_SNAPSHOT/);
 assert.throws(()=>analyzeSnapshot({...snapshot(),branch:{name:'staging',protected:true}}),/INVALID_GITHUB_SETTINGS_SNAPSHOT/);
 assert.throws(()=>analyzeSnapshot({}),/INVALID_GITHUB_SETTINGS_SNAPSHOT/);
});
