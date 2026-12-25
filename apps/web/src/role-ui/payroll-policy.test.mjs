import assert from 'node:assert/strict';
import test from 'node:test';
import {hoursToMinutes,lineBody,lineForm,runSteps,transferCsv} from '../payroll/payroll-policy.ts';
const user=(id,...n)=>({id,permissions:n.map(x=>'hr.payroll.'+x)}),run=(state,c={})=>({state,events:[{action:'START',actor:{id:'koh'}}],employees:[{problems:[],payments:[]}],...c});
test('unknown tax is sent as unknown, never as zero, and unfinished rows block saving',()=>{
 const form=lineForm(null,4830);assert.equal(form.hours,'80:30');assert.deepEqual([lineBody(form,true).workedMinutes,lineBody(form,true).tax],[4830,null]);assert.equal(lineBody(form,false).workedMinutes,null);
 for(const c of [{hours:'8.5'},{tax:'x'},{priorEmployee:'5'},{time:[{date:'',kind:'LATE',minutes:'5'}]},{adjustments:[{amount:'5',note:' '}]}])assert.equal(lineBody({...form,...c},true),null,JSON.stringify(c));
 assert.equal(hoursToMinutes('8:60'),null);
});
test('steps follow the person, the state and who prepared the payroll',()=>{
 const koh=user('koh','prepare'),nancy=user('nancy','approve','prepare');
 assert.equal(runSteps(run('DRAFT'),koh).review,true);assert.equal(runSteps(run('DRAFT',{employees:[{problems:['TAX_MISSING'],payments:[]}]}),koh).review,false);assert.equal(runSteps(run('REVIEWED'),koh).approve,false);
 assert.deepEqual([runSteps(run('REVIEWED'),nancy).approve,runSteps(run('REVIEWED'),nancy).standIn,runSteps(run('REVIEWED',{events:[{action:'SAVE',actor:{id:'nancy'}}]}),nancy).standIn],[true,false,true]);
 assert.equal(runSteps(run('APPROVED',{employees:[{problems:[],payments:[1]}]}),nancy).giveBack,false);assert.equal(runSteps(run('APPROVED'),user('porn','transfer')).transfer,true);
});
test('the transfer file keeps leading zeros and cannot start a formula from a name',()=>{
 const text=transferCsv([{employeeCode:'T1',employeeName:'=1+1',bankName:'B',accountNumber:'0012345678',accountHolder:null,amount:'10.00'}]);assert.ok(text.includes('"\'=1+1"'));assert.ok(text.includes('"=""0012345678"""'));
});
