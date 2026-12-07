import assert from 'node:assert/strict';
import test from 'node:test';
import {siteSourcesReady,canWriteSiteSource,assertSiteSourceReceipt} from './hr06-site-source-policy.ts';
const ok={isSuccess:true,isFetching:false,isError:false,isPaused:false};
const draft={id:'synthetic-batch',version:2,state:'DRAFT'};
const returned={...draft,state:'RETURNED'};
const submitted={...draft,state:'SUBMITTED'};
test('both current queries and valid day are required',()=>{
  assert.equal(siteSourcesReady(ok,ok,true),true);
  for(const denied of [{...ok,isError:true},{...ok,isFetching:true},{...ok,isSuccess:false},{...ok,isPaused:true}]){
    assert.equal(siteSourcesReady(denied,ok,true),false);
    assert.equal(siteSourcesReady(ok,denied,true),false);
  }
  assert.equal(siteSourcesReady(ok,ok,false),false);
});
test('create and edit require a changed nonempty snapshot; edit requires reason',()=>{
  assert.equal(canWriteSiteSource('CREATE',null,true,1,'',true),true);
  assert.equal(canWriteSiteSource('CREATE',draft,true,1,'',true),false);
  assert.equal(canWriteSiteSource('CREATE',null,false,1,'',true),false);
  assert.equal(canWriteSiteSource('EDIT',draft,true,1,' correction ',true),true);
  assert.equal(canWriteSiteSource('EDIT',returned,true,1,' ',true),false);
  assert.equal(canWriteSiteSource('EDIT',submitted,true,1,'reason',true),false);
});
test('only saved draft can submit and only saved returned batch can resubmit',()=>{
  assert.equal(canWriteSiteSource('SUBMIT',draft,false,1,'',true),true);
  assert.equal(canWriteSiteSource('RESUBMIT',returned,false,1,'',true),true);
  for(const [action,snapshot] of [['SUBMIT',returned],['RESUBMIT',draft],['SUBMIT',submitted],['RESUBMIT',null]])assert.equal(canWriteSiteSource(action,snapshot,false,1,'',true),false);
  assert.equal(canWriteSiteSource('SUBMIT',draft,true,1,'',true),false);
});
test('pending, denied and out-of-bound snapshots cannot write',()=>{
  for(const count of [0,1001])assert.equal(canWriteSiteSource('CREATE',null,true,count,'',true),false);
  assert.equal(canWriteSiteSource('EDIT',draft,true,1,'reason',false),false);
});
test('receipt must match exact next version and existing batch identity',()=>{
  assert.doesNotThrow(()=>assertSiteSourceReceipt(null,{id:'new',version:1}));
  assert.doesNotThrow(()=>assertSiteSourceReceipt(draft,{id:draft.id,version:3}));
  for(const receipt of [{id:'other',version:3},{id:draft.id,version:2},{id:draft.id,version:4}])assert.throws(()=>assertSiteSourceReceipt(draft,receipt));
  assert.throws(()=>assertSiteSourceReceipt(null,{id:'new',version:2}));
});
