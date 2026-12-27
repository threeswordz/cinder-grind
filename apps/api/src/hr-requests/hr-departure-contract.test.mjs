import assert from 'node:assert/strict';
import test from 'node:test';
import {answerInput,balanceOf,checkInput,startInput,stepInput} from '../../dist/hr-requests/hr-departure-contract.js';
const id='11111111-1111-4111-8111-000000000001',line=(c={})=>({detail:'Unreturned tool',owedBy:'EMPLOYEE',amount:'150.50',...c});
test('the end of the last working day is one exact moment in Thailand',()=>{
 const body={id,employeeId:id,lastDay:'2026-01-31',endTime:'17:30',reason:' Resigned '},v=startInput(body);assert.equal(v.endsAt.toISOString(),'2026-01-31T10:30:00.000Z');assert.equal(v.reason,'Resigned');
 for(const bad of [{endTime:'24:00'},{endTime:''},{lastDay:'2026-02-30'},{reason:' '},{extra:1}])assert.throws(()=>startInput({...body,...bad}));
});
test('a problem must say what is wrong, and checks have a kind and a person',()=>{
 assert.deepEqual(answerInput({state:'CONFIRMED',note:''}),{state:'CONFIRMED',note:null});assert.throws(()=>answerInput({state:'PROBLEM'}));assert.throws(()=>answerInput({state:'OPEN',note:'x'}));
 assert.equal(checkInput({id,kind:'ASSET',detail:' Laptop ',checkerUserId:id}).detail,'Laptop');for(const bad of [{kind:'OTHER'},{detail:''},{checkerUserId:null}])assert.throws(()=>checkInput({id,kind:'ASSET',detail:'x',checkerUserId:id,...bad}));
});
test('amounts add up exactly and an empty list means nothing is outstanding',()=>{
 assert.equal(balanceOf([line(),line({owedBy:'COMPANY',amount:'100.25'})]),'-50.25');assert.equal(balanceOf([]),'0.00');assert.equal(balanceOf([line({owedBy:'COMPANY',amount:'999999999999.99'}),line({owedBy:'COMPANY',amount:'0.01'})]),'1000000000000.00');
 const send=c=>stepInput({step:'SEND',expectedVersion:1,lines:[line(c)]});assert.equal(send({amount:'5'}).lines[0].amount,'5.00');for(const bad of [{amount:'0'},{amount:'-1'},{amount:'1.234'},{owedBy:'X'},{detail:''},{more:1}])assert.throws(()=>send(bad));
 assert.throws(()=>stepInput({step:'SEND',expectedVersion:1}));assert.throws(()=>stepInput({step:'APPROVE',expectedVersion:1,lines:[]}));assert.throws(()=>stepInput({step:'RETURN',expectedVersion:1}));assert.throws(()=>stepInput({step:'APPROVE',expectedVersion:1,note:'x'}));assert.throws(()=>stepInput({step:'ACCESS',expectedVersion:0}));
});
