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

test('accepted decimal spellings acknowledge only the same exact canonical amount',()=>{
 for(const [input,amount] of [['.50','0.50'],['01.00','1.00'],['+1.','1.00'],['1.000','1.00'],['5e-1','0.50'],['900719925474099301e-2','9007199254740993.01']]){
  const receipt={data:{...row,amount}};
  assert.equal(check(receipt,{...command,amount:input}),receipt);
 }
 for(const input of ['.501','1e-3','1e99999999999999999999','10000000000000000','-1','0','NaN','Infinity','1x']){
  assert.throws(()=>check({data:{...row,amount:'1.00'}},{...command,amount:input}),/could not be confirmed/);
 }
 assert.throws(()=>check({data:{...row,amount:'0.51'}},{...command,amount:'.50'}),/could not be confirmed/);
});
