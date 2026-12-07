import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeCashFlowMonths as summarize} from './cash-flow-monthly.ts';
const row=(id,paymentDate,paymentDirection,amount,allocatedAmount,unallocatedAmount)=>({id,paymentDate,paymentDirection,amount,allocatedAmount,unallocatedAmount,currencyCode:'THB'});
test('monthly exact gross movements and directional allocation amounts without offsetting unallocated receipts against payments',()=>{
 const rows=[row('a','2026-12-01','INBOUND','9007199254740993.01','0.02','9007199254740992.99'),row('b','2026-12-31T00:00:00.000Z','OUTBOUND','2.00','1.50','0.50'),row('c','2027-01-01','OUTBOUND','3.00','3.00','0.00')];
 const result=summarize('THB',rows);
 assert.deepEqual(result,[{month:'2026-12',currencyCode:'THB',inflow:'9007199254740993.01',outflow:'2.00',net:'9007199254740991.01',allocatedIn:'0.02',unallocatedIn:'9007199254740992.99',allocatedOut:'1.50',unallocatedOut:'0.50',inCount:1,outCount:1},{month:'2027-01',currencyCode:'THB',inflow:'0.00',outflow:'3.00',net:'-3.00',allocatedIn:'0.00',unallocatedIn:'0.00',allocatedOut:'3.00',unallocatedOut:'0.00',inCount:0,outCount:1}]);
 assert.deepEqual(summarize('THB',[...rows].reverse()),result);
});
test('invalid evidence, duplicate payment identity, noncanonical date, mismatched currency or allocation fail closed',()=>{
 const a=row('a','2026-12-01','INBOUND','10','4','6');
 for(const rows of [[a,a],[{...a,paymentDate:'2026-02-30'}],[{...a,paymentDate:'2026-12-01T01:00:00.000Z'}],[{...a,currencyCode:'USD'}],[{...a,unallocatedAmount:'5'}],[{...a,amount:'10.001'}],[{...a,paymentDirection:'UNKNOWN'}]])assert.equal(summarize('THB',rows),null);
 assert.equal(summarize('thb',[a]),null);assert.deepEqual(summarize('THB',[]),[]);
});
