import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {identityLinkSources as sources,buildIdentityLink as build,identityLinkSendAllowed as allowed,assertEmployeePage as page,assertEmploymentHistory as history} from './hr-lifecycle-policy.ts';
const a=randomUUID(),b=randomUUID(),employee=randomUUID(),prior=randomUUID(),key=randomUUID();
const choice=id=>({id,categories:['identity'],permissions:['hr.identity.manage']});
test('identity link requires both Company grants and actor permission, not employment or bank privilege',()=>{
  const choices=[choice(a),choice(b),{id:randomUUID(),categories:['bank'],permissions:['hr.identity.manage']}];
  assert.deepEqual(sources(['hr.identity.manage'],choices,a),choices.slice(0,2));
  assert.deepEqual(sources(['hr.employment.manage'],choices,a),[]);assert.deepEqual(sources(['hr.identity.manage'],[choice(b)],a),[]);
});
test('explicit verified link rejects self-link, missing reason, malformed ID and unauthorized source',()=>{
  assert.deepEqual(build(a,employee,b,prior,' verified ',key,[choice(b)]),{requestId:key,source:{companyId:b,employeeId:prior,verificationReason:'verified'}});
  for(const args of [[a,employee,b,employee,'verified',key,[choice(b)]],[a,employee,b,prior,' ',key,[choice(b)]],[a,employee,b,'bad','verified',key,[choice(b)]],[a,employee,b,prior,'verified',key,[]]])assert.equal(build(...args),null);
});
test('same submitted link cannot be sent during revalidation or after source revocation',()=>{
  const body=build(a,employee,b,prior,'verified',key,[choice(b)]);assert.ok(body);
  assert.equal(allowed(body,[choice(b)],false),true);assert.equal(allowed(body,[choice(b)],true),false);assert.equal(allowed(body,[],false),false);
});
test('employee cursor page is strictly ordered, complete and non-repeating',()=>{
  const rows=Array.from({length:100},()=>({id:randomUUID()})).sort((a,b)=>a.id.localeCompare(b.id));
  const full={items:rows,nextCursor:rows[99].id};assert.equal(page(full,''),full);
  assert.throws(()=>page({...full,nextCursor:null},''));assert.throws(()=>page(full,rows[0].id));
  assert.throws(()=>page({items:[rows[1],rows[0]],nextCursor:null},''));assert.throws(()=>page({items:[rows[0],rows[0]],nextCursor:null},''));
  assert.throws(()=>page({items:[],nextCursor:rows[0].id},''));assert.deepEqual(page({items:[],nextCursor:null},rows[0].id),{items:[],nextCursor:null});
});
test('employment history binds exact employee, contiguous versions and unique revision IDs',()=>{
  const revisions=[{id:randomUUID(),version:1},{id:randomUUID(),version:2}];const h={employee:{id:employee},employment:{currentVersion:2,revisions}};
  assert.equal(history(h,employee),h);assert.throws(()=>history(h,prior));assert.throws(()=>history({...h,employment:{currentVersion:3,revisions}},employee));
  assert.throws(()=>history({...h,employment:{currentVersion:2,revisions:[revisions[0],{...revisions[0],version:2}]}},employee));
  assert.throws(()=>history({...h,employment:{currentVersion:2,revisions:[revisions[1],revisions[0]]}},employee));
  assert.deepEqual(history({employee:{id:employee},employment:null},employee),{employee:{id:employee},employment:null});
});
