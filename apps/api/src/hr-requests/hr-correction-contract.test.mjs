import assert from 'node:assert/strict';
import test from 'node:test';
import {askInput,closeInput,hasPrivateNumber,subjects} from '../../dist/hr-requests/hr-correction-contract.js';
const id='11111111-1111-4111-8111-000000000001',today='2026-12-27',ask=(change={})=>askInput({requestKey:id,subject:'ATTENDANCE',workDate:'2026-12-01',detail:' Left at 18:30 ',...change},today);
test('only attendance has a date, and it is never in the future',()=>{
 assert.deepEqual([ask().detail,ask().workDate.toISOString().slice(0,10),ask({workDate:today}).holdsNumber],['Left at 18:30','2026-12-01',false]);
 for(const change of [{workDate:null},{workDate:'2026-12-28'},{detail:' '},{detail:'x'.repeat(501)},{subject:'SALARY'},{employeeId:id},{requestKey:'x'}])assert.throws(()=>ask(change));
 for(const subject of subjects.slice(1)){assert.equal(askInput({requestKey:id,subject,detail:'Wrong'},today).workDate,null);assert.throws(()=>ask({subject}));}
});
test('bank and identity numbers are caught however they are typed, except in a phone request',()=>{
 for(const text of ['1234567890','1-2345-67890-12-3','123 456 7890','๑๒๓๔๕๖๗๘๙๐','１２３４５６７８９０','acct 123–456–7890'])assert.ok(hasPrivateNumber(text),text);
 for(const text of ['Left at 18:30, not 17:00','House 99/123 Moo 4','2026-12-01'])assert.ok(!hasPrivateNumber(text),text);
 assert.equal(askInput({requestKey:id,subject:'PHONE',detail:'081 234 5678'},today).holdsNumber,false);assert.equal(askInput({requestKey:id,subject:'BANK',detail:'081 234 5678'},today).holdsNumber,true);
});
test('a refusal needs a reason and a cancellation has none',()=>{
 assert.deepEqual(closeInput({state:'DONE'}),{state:'DONE',note:null,holdsNumber:false});assert.equal(closeInput({state:'DECLINED',note:' No '}).note,'No');assert.equal(closeInput({state:'DONE',note:'1234567890'}).holdsNumber,true);
 for(const bad of [{state:'DECLINED'},{state:'CANCELLED',note:'x'},{state:'OPEN'},{state:'DONE',extra:1}])assert.throws(()=>closeInput(bad));
});
