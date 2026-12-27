import assert from 'node:assert/strict';
import test from 'node:test';
import {balanceText,departureWords,emptyLine,momentText,startBody,summaryLines} from '../hr/hr-departure-policy.ts';
test('all three languages have every label',()=>{for(const language of ['th','zh-TW']){assert.deepEqual(Object.keys(departureWords[language]).sort(),Object.keys(departureWords.en).sort());assert.ok(Object.values(departureWords[language]).every(v=>v.trim()));}});
test('amounts must be complete, and no line means nothing is outstanding',()=>{
 assert.deepEqual(summaryLines([]),[]);assert.deepEqual(summaryLines([{detail:' Keys ',owedBy:'EMPLOYEE',amount:'1,300.5'}]),[{detail:'Keys',owedBy:'EMPLOYEE',amount:'1300.5'}]);for(const bad of [{},{detail:'x',amount:'0'},{detail:'x',amount:'1.234'},{detail:'x',amount:'-1'},{amount:'1'}])assert.equal(summaryLines([{...emptyLine,...bad}]),null);
 const t=departureWords.en;assert.equal(balanceText(t,'-1300.50'),'Net 1,300.50 THB · employee owes the company');assert.equal(balanceText(t,'20.00'),'Net 20.00 THB · company owes the employee');assert.equal(balanceText(t,'0.00'),'nothing outstanding');
});
test('the end of access is shown in Thai time and needs a real clock time',()=>{
 assert.equal(momentText('2026-01-31T17:30:00.000Z'),'2026-02-01 00:30');const form={employeeId:'e',lastDay:'2026-01-31',endTime:'17:00',reason:' Left '};assert.equal(startBody(form).reason,'Left');for(const bad of [{endTime:'5pm'},{endTime:'24:00'},{lastDay:''},{reason:' '},{employeeId:''}])assert.equal(startBody({...form,...bad}),null);
});
