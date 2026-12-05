import assert from 'node:assert/strict';
import test from 'node:test';
import {isXpCurrentChoice} from '../xp/xp-current-choice.ts';
const id=option=>option.id;
const code=option=>option.workflowCode;
test('absent, failed or refreshing choice data never permits a stale selection',()=>{
 assert.equal(isXpCurrentChoice(undefined,'doc-a',id),false);
 assert.equal(isXpCurrentChoice([],'doc-a',id),false);
 assert.equal(isXpCurrentChoice([{id:'doc-a'}],'',id),false);
});
test('a selected document must exist in the current authorized option set',()=>{
 assert.equal(isXpCurrentChoice([{id:'doc-a'},{id:'doc-b'}],'doc-a',id),true);
 assert.equal(isXpCurrentChoice([{id:'doc-b'}],'doc-a',id),false);
 assert.equal(isXpCurrentChoice([{id:'doc-a'}],'DOC-A',id),false);
});
test('workflow codes remain usable after a successful refresh only when still returned',()=>{
 const old=[{workflowCode:'PO_APPROVAL'}],next=[{workflowCode:'GR_APPROVAL'}];
 assert.equal(isXpCurrentChoice(old,'PO_APPROVAL',code),true);
 assert.equal(isXpCurrentChoice(undefined,'PO_APPROVAL',code),false);
 assert.equal(isXpCurrentChoice(next,'PO_APPROVAL',code),false);
 assert.equal(isXpCurrentChoice(next,'GR_APPROVAL',code),true);
});
