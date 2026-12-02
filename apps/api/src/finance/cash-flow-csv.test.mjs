import test from 'node:test';
import assert from 'node:assert/strict';
import { renderCashFlowCsv as render } from './cash-flow-csv.ts';
const d = value => ({toFixed: places => { assert.equal(places, 2); return value; }});
const row = (overrides = {}) => ({paymentNumber:'PAY-1',paymentDate:new Date('2026-12-01T00:00:00Z'),paymentDirection:'OUTBOUND',counterparty:{type:'SUPPLIER',code:'S-1',name:'บริษัท, "ทดสอบ"'},currencyCode:'THB',paymentMethod:null,reference:'=1+1',settlementStatus:'PARTIALLY_ALLOCATED',amount:d('9007199254740993.01'),inflowAmount:d('0.00'),outflowAmount:d('9007199254740993.01'),signedAmount:d('-9007199254740993.01'),allocatedAmount:d('0.01'),unallocatedAmount:d('9007199254740993.00'),...overrides});
test('one Payment row, exact amounts and escaped references',()=>{
 const csv=render([row()]);
 assert.equal(csv.split('\r\n').length,3);
 assert.ok(csv.startsWith('\uFEFFPayment,Payment date,'));
 assert.ok(csv.endsWith('"PAY-1","2026-12-01","OUTBOUND","SUPPLIER","S-1","บริษัท, ""ทดสอบ""","THB","","\'=1+1","PARTIALLY_ALLOCATED",9007199254740993.01,0.00,9007199254740993.01,-9007199254740993.01,0.01,9007199254740993.00\r\n'));
});
test('no counterparty, unallocated inbound and negative numeric values handled without inventing labels',()=>{
 const csv=render([row({paymentNumber:'PAY-2',paymentDirection:'INBOUND',counterparty:null,reference:null,settlementStatus:'UNALLOCATED',amount:d('12.34'),inflowAmount:d('12.34'),outflowAmount:d('0.00'),signedAmount:d('12.34'),allocatedAmount:d('0.00'),unallocatedAmount:d('12.34')})]);
 assert.ok(csv.endsWith('"PAY-2","2026-12-01","INBOUND","","","","THB","","","UNALLOCATED",12.34,12.34,0.00,12.34,0.00,12.34\r\n'));
});
test('empty report has header; formula controls protected; each input row appears once',()=>{
 assert.equal(render([]).split('\r\n').length,2);
 const csv=render([row({paymentNumber:'\t+PAY'}),row({paymentNumber:'PAY-2'})]);
 assert.equal(csv.split('\r\n').length,4);assert.ok(csv.includes('"\'\t+PAY"'));
});
