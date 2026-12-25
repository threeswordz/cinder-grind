import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewedSplitDraft} from './payment-split-draft.ts';
const choices=[{value:'SUPPLIER_INVOICE:A'},{value:'SUPPLIER_INVOICE:B'}];
const rows=[{source:choices[1].value,amount:'0.02'},{source:choices[0].value,amount:'1000000000000000.01'}];
test('reviewed split retains exact minor units and selected source order is canonical',()=>{
 assert.deepEqual(reviewedSplitDraft('1000000000000000.03',rows,choices),[
  {targetType:'SUPPLIER_INVOICE',targetId:'A',amount:'1000000000000000.01'},
  {targetType:'SUPPLIER_INVOICE',targetId:'B',amount:'0.02'},
 ]);
});
test('unavailable, duplicate, partial, overallocated and inexact input cannot be submitted',()=>{
 for(const [total,input,available] of [
  ['1000000000000000.02',rows,choices],['1000000000000000.04',rows,choices],
  ['1000000000000000.03',rows,[choices[0]]],['1000000000000000.03',[rows[0],{...rows[1],source:rows[0].source}],choices],
  ['1000000000000000.03',[rows[0],{...rows[1],amount:'1000000000000000.010'}],choices],
 ])assert.equal(reviewedSplitDraft(total,input,available),null);
});
