import assert from 'node:assert/strict';
import test from 'node:test';
import {isXpCurrentChoice,missingXpChoices} from '../xp/xp-current-choice.ts';
const id=x=>x.id;
test('dependent receiving reads require a current authorized parent choice',()=>{
 for(const options of [undefined,[],[{id:'other'}]])assert.equal(isXpCurrentChoice(options,'po',id),false);
 assert.equal(isXpCurrentChoice([{id:'po'}],'po',id),true);
 assert.equal(isXpCurrentChoice([{id:'po'}],'',id),false);
});
test('all selected allocation IDs must still belong to current material lines',()=>{
 const chosen=['A','B'];
 assert.deepEqual(missingXpChoices([{id:'A'},{id:'B'}],chosen,id),[]);
 assert.deepEqual(missingXpChoices([{id:'A'}],chosen,id),['B']);
 assert.deepEqual(missingXpChoices(undefined,chosen,id),chosen);
});
test('explicitly removing a missing selection preserves the remaining allocation',()=>{
 const current=[{id:'A'}],chosen=['A','B'];
 const missing=missingXpChoices(current,chosen,id);
 const remaining=chosen.filter(x=>!missing.includes(x));
 assert.deepEqual(remaining,['A']);
 assert.deepEqual(missingXpChoices(current,remaining,id),[]);
 assert.deepEqual(missingXpChoices(undefined,[],id),[]);
});
