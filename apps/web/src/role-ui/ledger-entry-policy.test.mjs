import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {canDecide,canPrepare,emptyRule,movementLabel,refusedIds,ruleBody,statusCount,thb,total,waitsForOther} from '../accounting/ledger-entry-policy.ts';
const all=['accounting.entry.view','projects.access_all','accounting.entry.prepare','accounting.entry.approve'],me={id:'u1',permissions:all},row=(id,state='PREPARED')=>({state,preparedBy:{id}});
test('every server kind of movement has a plain name and no other kind is listed',()=>{
 const source=readFileSync(new URL('../../../api/src/accounting/ledger-entry-contract.ts',import.meta.url),'utf8'),kinds=source.slice(source.indexOf('ledgerKinds = ['),source.indexOf('] as const')).match(/'[A-Z_]+'/g).map(k=>k.slice(1,-1));
 assert.equal(kinds.length,13);assert.deepEqual(Object.keys(movementLabel).sort(),[...kinds].sort());
});
test('a different person with every right decides; the preparer only waits',()=>{
 assert.equal(canDecide(me,row('u2')),true);assert.equal(canDecide(me,row('u1')),false);assert.equal(waitsForOther(me,row('u1')),true);assert.equal(canDecide(me,row('u2','POSTED')),false);
 for(const missing of ['accounting.entry.view','projects.access_all','accounting.entry.approve'])assert.equal(canDecide({...me,permissions:all.filter(p=>p!==missing)},row('u2')),false);
 assert.equal(canPrepare(me),true);assert.equal(canPrepare({...me,permissions:all.filter(p=>p!=='projects.access_all')}),false);
});
test('totals are exact and an unreadable amount is never shown as a number',()=>{
 assert.equal(total([{amount:'0.1'},{amount:'0.2'},{amount:'1000'}]),'1000.30');assert.equal(thb('1234567.5'),'THB 1,234,567.50');assert.equal(total([{amount:'1'},{amount:'x'}]),null);assert.equal(thb(null),'Amount unavailable');
 assert.equal(statusCount([{status:'READY'},{status:'HELD'},{status:'READY'}],'READY'),2);
});
test('a rule needs every choice, two accounts and its source; nothing is filled in',()=>{
 assert.ok(Object.values(emptyRule).every(v=>v===''));const form={kind:'SALARY_PAID',effectiveFrom:'2026-01-01',debitAccountId:'a',creditAccountId:'b',reference:' Letter '};
 assert.equal(ruleBody(form).reference,'Letter');for(const bad of [{kind:''},{effectiveFrom:''},{creditAccountId:'a'},{debitAccountId:''},{reference:' '}])assert.equal(ruleBody({...form,...bad}),null);
});
test('a refusal starts a new attempt with the same content; an uncertain resend does not',()=>{
 const sheets=[{id:'s1',state:'PREPARED'}],before=refusedIds([],'RETURNED');assert.equal(refusedIds(sheets,'RETURNED'),before);assert.notEqual(refusedIds([{id:'s1',state:'RETURNED'}],'RETURNED'),before);
});
