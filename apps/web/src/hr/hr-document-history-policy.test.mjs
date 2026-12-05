import assert from 'node:assert/strict';
import test from 'node:test';
import { assertHrDocumentPage } from './hr-document-history-policy.ts';
const row=(version,id='synthetic-'+version)=>({id,version});
const page=(items,nextCursor=null)=>({items,nextCursor});
test('accepts empty initial and final pages, short pages and the canonical full-page cursor',()=>{
  assert.doesNotThrow(()=>assertHrDocumentPage(page([]),0));
  assert.doesNotThrow(()=>assertHrDocumentPage(page([]),100));
  assert.doesNotThrow(()=>assertHrDocumentPage(page([row(101),row(102)]),100));
  assert.doesNotThrow(()=>assertHrDocumentPage(page(Array.from({length:100},(_,i)=>row(i+101)),200),100));
});
test('rejects duplicate, reversed, unsafe or pre-cursor versions',()=>{
  for(const items of [[row(3),row(3)],[row(4),row(3)],[row(2)],[row(2.5)],[row(Number.MAX_SAFE_INTEGER+1)]]) {
    assert.throws(()=>assertHrDocumentPage(page(items),2),/Invalid HR document page/);
  }
});
test('rejects duplicate attachment identifiers even with distinct versions',()=>{
  assert.throws(()=>assertHrDocumentPage(page([row(1,'same'),row(2,'same')]),0),/Invalid HR document page/);
});
test('rejects malformed continuation, nonterminal short page and oversized page',()=>{
  const full=Array.from({length:100},(_,i)=>row(i+1));
  for(const value of [page(full),page(full,99),page(full,101),page([row(1)],1),page([],10),page([...full,row(101)],101)]) {
    assert.throws(()=>assertHrDocumentPage(value,0),/Invalid HR document page/);
  }
});
test('rejects invalid initial cursor',()=>{
  for(const cursor of [-1,1.5,NaN,Infinity]) assert.throws(()=>assertHrDocumentPage(page([]),cursor),/Invalid HR document page/);
});
