import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {dayText,deadlineBody,emptyDeadline,recordable,stageColor,words} from '../hr/hr-deadline-policy.ts';
test('all three languages have every label, and the kinds match the server',()=>{
 for(const language of ['th','zh-TW']){assert.deepEqual(Object.keys(words[language]).sort(),Object.keys(words.en).sort());assert.ok(Object.values(words[language]).every(v=>v.trim()));}
 const source=readFileSync(new URL('../../../api/src/hr-requests/hr-deadline-contract.ts',import.meta.url),'utf8');assert.deepEqual([...recordable],source.match(/deadlineKinds = \[([^\]]+)/)[1].match(/[A-Z_]+/g));
});
test('late and near dates stand out, and a date needs every field',()=>{
 assert.deepEqual([-2,0,3].map(n=>dayText(words.en,n)),['2 days late','today','3 days left']);assert.deepEqual(['OVERDUE','THREE','SEVEN','TEN'].map(stageColor),['error','error','warning','info']);
 const form={employeeId:'e',kind:'DOCUMENT',dueOn:'2026-01-05',detail:' Work permit '};assert.equal(deadlineBody(form).detail,'Work permit');assert.equal(deadlineBody(emptyDeadline),null);for(const field of Object.keys(form))assert.equal(deadlineBody({...form,[field]:''}),null);
});
