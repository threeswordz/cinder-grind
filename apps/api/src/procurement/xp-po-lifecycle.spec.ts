import assert from 'node:assert/strict';
import test from 'node:test';
import {ForbiddenException} from '@nestjs/common';
import {reviseConsolidatedPo,submitConsolidatedPo,editConsolidatedPoDraft} from './xp-po-lifecycle';
const uuid=(n:string)=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const request={companyId:uuid('1'),userId:uuid('2'),sessionId:uuid('3'),roleCodes:['PROCUREMENT_OFFICER'],
 permissions:['procurement.po.revise','procurement.po.submit'],csrfTokenHash:'synthetic'};
const input={requestKey:uuid('4'),orderId:uuid('5'),expectedUpdatedAt:'2026-11-30T12:00:00.000Z'};
test('revision and submit deny invalid command/version before transaction',async()=>{
 const db={$transaction:async()=>{throw Error('UNEXPECTED_TRANSACTION');}};
 await assert.rejects(reviseConsolidatedPo(db as never,request as never,{} as never,{...input,reason:' '}),ForbiddenException);
 await assert.rejects(submitConsolidatedPo(db as never,request as never,{} as never,{...input,expectedUpdatedAt:'invalid',workflowCode:'PO'}),ForbiddenException);
});
test('revoked session prevents either lifecycle mutation before operation or family lookup',async()=>{
 const calls:string[]=[];
 const tx={$queryRaw:async()=>{calls.push('fence');return [{epoch:1n}];},
  userSession:{findUnique:async()=>{calls.push('session');return null;}}};
 const db={$transaction:async(work:(client:typeof tx)=>Promise<unknown>)=>work(tx)};
 await assert.rejects(reviseConsolidatedPo(db as never,request as never,{} as never,{...input,reason:'Correct delivery date'}),ForbiddenException);
 await assert.rejects(submitConsolidatedPo(db as never,request as never,{} as never,{...input,workflowCode:'PO'}),ForbiddenException);
 assert.deepEqual(calls,['fence','session','fence','session']);
});

test('draft edit rejects source reassignment, duplicate line edits and excessive decimal precision',async()=>{
 const db={$transaction:async()=>{throw Error('UNEXPECTED_TRANSACTION');}};
 const lineId=uuid('6');
 for(const lines of [[{lineId,allocationProjectId:uuid('7')}],[{lineId,quantity:'1'},{lineId,quantity:'2'}],[{lineId,quantity:'1.00001'}],[{lineId,remove:true as const,quantity:'2'}]]){
  await assert.rejects(editConsolidatedPoDraft(db as never,request as never,{} as never,{...input,lines}),ForbiddenException);
 }
 await assert.rejects(editConsolidatedPoDraft(db as never,request as never,{} as never,{...input,header:{vatRatePercent:'100.01'}}),ForbiddenException);
});
