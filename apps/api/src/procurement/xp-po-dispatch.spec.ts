import assert from 'node:assert/strict';
import test from 'node:test';
import {ForbiddenException} from '@nestjs/common';
import {recordXpPoDispatch} from './xp-po-dispatch';
const uuid=(n:string)=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const base={requestKey:uuid('1'),orderId:uuid('2'),kind:'DISPATCH' as const,channel:'EMAIL' as const,
 recipient:'supplier@example.invalid',evidenceReference:'Synthetic external report'};
test('PUR07 rejects unbound acknowledgements, document aliases and malformed external reports',async()=>{
 const db={$transaction:async()=>{throw Error('UNEXPECTED_TRANSACTION');}};
 for(const command of [{...base,acknowledgesEventId:uuid('3')},{...base,kind:'ACKNOWLEDGMENT' as const},
  {...base,evidenceDocumentId:uuid('4')},{...base,recipient:'  '}])
  await assert.rejects(recordXpPoDispatch(db as never,{} as never,{} as never,{} as never,command),ForbiddenException);
});
test('PUR07 stale session cannot reach external report lookup',async()=>{
 const calls:string[]=[];
 const tx={$queryRaw:async()=>{calls.push('fence');return [{epoch:1n}];},userSession:{findUnique:async()=>{calls.push('session');return null;}}};
 const db={$transaction:async(work:(client:typeof tx)=>Promise<unknown>)=>work(tx)};
 const auth={sessionId:uuid('3'),companyId:uuid('4'),userId:uuid('5'),roleCodes:['PROCUREMENT_OFFICER'],
  permissions:['procurement.po.view','procurement.po.edit'],csrfTokenHash:'synthetic'};
 await assert.rejects(recordXpPoDispatch(db as never,auth as never,{} as never,{} as never,base),ForbiddenException);
 assert.deepEqual(calls,['fence','session']);
});
