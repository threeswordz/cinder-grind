import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeFinanceAging as aging} from './finance-balance-summary.ts';
const row=(id,dueDate,totalAmount='1.25',allocatedAmount='0',outstandingAmount=totalAmount,currencyCode='THB')=>({id,dueDate,totalAmount,allocatedAmount,outstandingAmount,currencyCode});
const prior=(days)=>new Date(Date.UTC(2026,11,8)-days*86400000).toISOString().slice(0,10);
test('day boundaries include due today and future separately from overdue',()=>{
 const rows=[-1,0,1,30,31,60,61,90,91].map((d,i)=>row(String(i),prior(d)));
 assert.deepEqual(aging(rows,'2026-12-08')[0].buckets.map(b=>[b.bucket,b.count,b.outstandingAmount]),[['not-due',2,'2.50'],['1-30',2,'2.50'],['31-60',2,'2.50'],['61-90',2,'2.50'],['91-plus',1,'1.25']]);
});
test('exact balances, currencies and unavailable due dates never blend into overdue',()=>{
 const rows=[row('a',prior(1),'9007199254740993.001'),row('b',prior(2)+'T00:00:00.000Z','0.002'),row('c',null),row('d','2026-02-30'),row('e',prior(1),'1','1','0'),row('f',prior(1),'1','1.01','-0.01'),row('g',prior(1),'2','0','2','USD')];
 assert.deepEqual(aging(rows,'2026-12-08'),[{currencyCode:'THB',buckets:[{bucket:'1-30',count:2,outstandingAmount:'9007199254740993.003'},{bucket:'undated',count:1,outstandingAmount:'1.25'},{bucket:'invalid-date',count:1,outstandingAmount:'1.25'},{bucket:'settled',count:1,outstandingAmount:'0.00'},{bucket:'negative',count:1,outstandingAmount:'-0.01'}]},{currencyCode:'USD',buckets:[{bucket:'1-30',count:1,outstandingAmount:'2.00'}]}]);
});
test('invalid reference dates and contradictory or duplicate financial rows fail closed',()=>{
 const a=row('a',prior(1));
 for(const ref of ['', '2026-02-30','2026-12-08T00:00:00.000Z','2026-2-8'])assert.equal(aging([a],ref),null);
 assert.equal(aging([a,a],'2026-12-08'),null);
 assert.equal(aging([{...a,outstandingAmount:'0.01'}],'2026-12-08'),null);
 assert.deepEqual(aging([],'2026-12-08'),[]);
});
