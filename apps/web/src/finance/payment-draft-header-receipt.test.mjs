import test from 'node:test';
import assert from 'node:assert/strict';
import {requireDraftHeaderReceipt as check} from './payment-draft-header-receipt.ts';
const command={paymentDate:'2026-12-08',amount:'9007199254740993.01',paymentMethod:'Transfer',reference:'REF'};
const row={...command,paymentDate:'2026-12-08T00:00:00.000Z',state:'DRAFT',cancelledAt:null,reviewPin:'a'.repeat(64)};
test('exact header readback accepts canonical UTC date and exact decimal without floating point',()=>{
 const receipt={data:row};assert.equal(check(receipt,command),receipt);
 const equivalent={data:{...row,amount:'45.00',paymentMethod:null,reference:null}};
 assert.equal(check(equivalent,{...command,amount:'45',paymentMethod:null,reference:null}),equivalent);
});
test('stale, malformed or substituted values never acknowledge the save',()=>{
 for(const patch of [{amount:'9007199254740993.02'},{amount:'1.001'},{paymentDate:'2026-12-08T01:00:00.000Z'},{paymentDate:'2026-12-09'},{paymentDate:'2026-02-30'},{paymentMethod:null},{reference:'OTHER'},{state:'SUBMITTED'},{cancelledAt:'2026-12-08'},{reviewPin:undefined},{reviewPin:'invalid'}])
  assert.throws(()=>check({data:{...row,...patch}},command),/could not be confirmed/);
 assert.throws(()=>check({data:{...row,paymentDate:'2026-02-30'}},{...command,paymentDate:'2026-02-30'}),/could not be confirmed/);
});
