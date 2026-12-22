import assert from 'node:assert/strict';
import {test} from 'node:test';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(specifier,context,next){
 if(context.parentURL?.endsWith('/operational-gl-rule-http.ts')&&specifier==='./operational-gl-rule-workbench')return next(specifier+'.ts',context);
 return next(specifier,context);
}});
const {createOperationalGlRuleHttpPort:create}=await import('../accounting/operational-gl-rule-http.ts');hook.deregister();
const uid=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const scope={companyId:uid(1),projectId:uid(2),userId:uid(3)},wireScope={companyId:uid(1),projectId:uid(2)};
const accounts=[4,5].map(n=>({id:uid(n),companyId:uid(1),code:'AC'+n,name:'Account '+n,isActive:true}));
const proposal={revisionId:uid(6),ruleCode:'SYN',version:1,direction:'OUTBOUND',effectiveFrom:'2026-01-01',effectiveThrough:'2026-01-31',debitAccountId:uid(4),creditAccountId:uid(5)};
const proposalPin='a'.repeat(64),receipt={revisionId:proposal.revisionId,proposalPin,state:'PREPARED'};
const review={...proposal,...wireScope,preparedByUserId:uid(7),proposalPin,state:'PREPARED'};
const approval={revisionId:proposal.revisionId,expectedProposalPin:proposalPin,reference:'Disposable check'};
const policy={...proposal,...wireScope,sourceEvent:'APPROVED_PAYMENT',dateBasis:'PAYMENT_DATE',preparedByUserId:uid(7),approvedByUserId:scope.userId,approvalReference:approval.reference,approvedAt:'2026-01-03T00:00:00.000Z'};
const query={state:'PREPARED',afterId:null,limit:20};
test('rule API port uses only exact held routes, body scope and cookie/CSRF-owned request',async()=>{
 const calls=[],responses=[receipt,{rows:[review],nextCursor:null},review,policy];
 const port=create(async(path,o)=>{calls.push([path,o.method,o.cache,JSON.parse(o.body)]);return {data:responses.shift()};},scope,accounts);
 assert.deepEqual(await port.prepare(scope,proposal),receipt);
 assert.deepEqual(await port.list(scope,query),{rows:[review],nextCursor:null});
 assert.deepEqual(await port.review(scope,proposal.revisionId),review);
 assert.deepEqual(await port.approve(scope,approval),policy);
 assert.deepEqual(calls,[
  ['/accounting/operational/rules/prepare','POST','no-store',{scope:wireScope,proposal}],
  ['/accounting/operational/rules/list','POST','no-store',{scope:wireScope,query}],
  ['/accounting/operational/rules/review','POST','no-store',{scope:wireScope,revisionId:proposal.revisionId}],
  ['/accounting/operational/rules/approve','POST','no-store',{scope:wireScope,...approval}],
 ]);
});
test('different user, Company, Project or invalid command never invokes transport',async()=>{
 let calls=0;const port=create(async()=>{calls++;return {data:receipt};},scope,accounts);
 for(const s of [{...scope,userId:uid(99)},{...scope,companyId:uid(99)},{...scope,projectId:uid(99)}])await assert.rejects(port.prepare(s,proposal),/HOLD/);
 await assert.rejects(port.prepare(scope,{...proposal,approvedByUserId:uid(2)}),/HOLD/);
 await assert.rejects(port.prepare(scope,{...proposal,version:'1'}),/HOLD/);
 await assert.rejects(port.list(scope,{...query,limit:51}),/HOLD/);
 await assert.rejects(port.approve(scope,{...approval,expectedProposalPin:'bad'}),/HOLD/);
 assert.equal(calls,0);
});
test('malformed or foreign response fails closed; commands do not retry automatically',async()=>{
 for(const response of [{wrong:receipt},{data:receipt,additional:true},{data:{...receipt,revisionId:uid(99)}},{data:{...receipt,proposalPin:'bad'}}]){
  let calls=0;const port=create(async()=>{calls++;return response;},scope,accounts);
  await assert.rejects(port.prepare(scope,proposal),/HOLD/);assert.equal(calls,1);
 }
 const foreign=create(async()=>({data:{...review,companyId:uid(99)}}),scope,accounts);
 await assert.rejects(foreign.review(scope,review.revisionId),/HOLD/);
 const self=create(async()=>({data:{...policy,preparedByUserId:scope.userId}}),scope,accounts);
 await assert.rejects(self.approve(scope,approval),/HOLD/);
});
test('immutable caller scope and exact retained proposal recover a lost response',async()=>{
 const mutable={...scope},commands=[];let lost=true;
 const port=create(async(_path,o)=>{commands.push(o.body);if(lost){lost=false;throw Error('lost response');}return {data:receipt};},mutable,accounts);
 await assert.rejects(port.prepare(scope,proposal),/lost response/);
 mutable.projectId=uid(99);
 await assert.rejects(port.prepare(mutable,proposal),/HOLD/);
 assert.deepEqual(await port.prepare(scope,proposal),receipt);assert.deepEqual(commands,[commands[0],commands[0]]);
});
