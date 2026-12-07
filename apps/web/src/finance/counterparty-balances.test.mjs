import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeCounterpartyBalances as summarize} from './counterparty-balances.ts';
const row=(id,partyId,currencyCode,totalAmount,allocatedAmount,outstandingAmount,code='C',name='Same display name')=>({id,currencyCode,totalAmount,allocatedAmount,outstandingAmount,party:{id:partyId,code,name}});
const read=rows=>summarize(rows,r=>r.party);
test('positive and negative balances stay separate, exact large decimals, independent IDs and currencies',()=>{
 const rows=[row('1','A','THB','9007199254740993.01','0','9007199254740993.01'),row('2','A','THB','1','1.02','-0.02'),row('3','A','THB','2','2','0'),row('4','A','USD','3','0','3'),row('5','B','THB','1','0','1')];
 const result=read(rows);assert.equal(result.length,3);
 assert.deepEqual(result[0],{partyId:'A',code:'C',name:'Same display name',currencyCode:'THB',positiveOutstanding:'9007199254740993.01',negativeOutstanding:'-0.02',netOutstanding:'9007199254740992.99',openCount:1,negativeCount:1,settledCount:1});
 assert.equal(result[1].currencyCode,'USD');assert.equal(result[2].partyId,'B');assert.deepEqual(read([...rows].reverse()),result);
});
test('duplicates, inconsistent balances, conflicting identity metadata and invalid precision withhold the summary',()=>{
 const a=row('1','A','THB','1','0','1');
 for(const rows of [[a,a],[{...a,outstandingAmount:'0'}],[{...a,totalAmount:'1.0000000000000000001'}],[a,row('2','A','USD','1','0','1','OTHER')],[{...a,party:{...a.party,id:''}}]])assert.equal(read(rows),null);
 assert.deepEqual(read([]),[]);
});
test('a negative-only group is not treated as collectible or payable',()=>{
 const [a]=read([row('1','A','THB','1','1.001','-0.001')]);assert.equal(a.positiveOutstanding,'0.00');assert.equal(a.negativeOutstanding,'-0.001');assert.equal(a.openCount,0);assert.equal(a.negativeCount,1);
});
