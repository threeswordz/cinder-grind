import assert from 'node:assert/strict';
import test from 'node:test';
import {Prisma} from '@prisma/client';
import {decisionInput,holdReason,ruleFor,ruleInput,sheetDigest,sheetInput} from '../../dist/accounting/ledger-entry-contract.js';
const id=n=>'11111111-1111-4111-8111-'+String(n).padStart(12,'0'),day=v=>new Date(v+'T00:00:00Z');
const on={isActive:true},rule=(n,from,extra={})=>({id:id(n),kind:'DEPOSIT_PAID',effectiveFrom:day(from),debitAccount:on,creditAccount:on,...extra});
test('the latest rule that has started applies and no rule is ever assumed',()=>{
 const rules=[rule(2,'2026-03-01'),rule(1,'2026-01-01'),rule(3,'2026-02-01',{kind:'SALARY_PAID'})],at=value=>ruleFor(rules,{kind:'DEPOSIT_PAID',occurredOn:day(value)})?.id??null;
 assert.deepEqual(['2025-12-31','2026-01-01','2026-02-28','2026-03-01'].map(at),[null,id(1),id(1),id(2)]);
 assert.equal(holdReason(false,null),'NO_RULE');assert.equal(holdReason(true,rules[0]),'PERIOD_CLOSED');assert.equal(holdReason(false,rules[0]),null);
 assert.equal(holdReason(false,rule(1,'2026-01-01',{creditAccount:{isActive:false}})),'ACCOUNT_INACTIVE');
});
test('the sheet digest ignores order but pins every fact',()=>{
 const row=(n,extra={})=>({kind:'DEPOSIT_PAID',sourceId:id(n),occurredOn:day('2026-01-05'),amount:new Prisma.Decimal('20.00'),projectId:id(9),detail:'Synthetic',ruleId:id(1),...extra}),base=sheetDigest(id(5),[row(1),row(2)]);
 assert.equal(sheetDigest(id(5),[row(2),row(1)]),base);assert.equal(sheetDigest(id(5),[row(1,{amount:new Prisma.Decimal('20')}),row(2)]),base);
 for(const change of [{amount:new Prisma.Decimal('20.01')},{occurredOn:day('2026-01-06')},{projectId:null},{detail:'Other'},{ruleId:id(2)},{kind:'SUBCONTRACTOR_PAID'}])assert.notEqual(sheetDigest(id(5),[row(1,change),row(2)]),base);
 assert.notEqual(sheetDigest(id(6),[row(1),row(2)]),base);
});
test('inputs are exact: listed kinds, two accounts, and a reason only for a refusal',()=>{
 const input={id:id(1),kind:'SALARY_PAID',effectiveFrom:'2026-01-01',debitAccountId:id(2),creditAccountId:id(3),reference:'Synthetic'};
 assert.equal(ruleInput(input).kind,'SALARY_PAID');
 for(const bad of [{kind:'SUPPLIER_INVOICE'},{kind:undefined},{creditAccountId:id(2)},{reference:''},{effectiveFrom:'2026-02-30'},{extra:1}])assert.throws(()=>ruleInput({...input,...bad}));
 const digest='a'.repeat(64);assert.deepEqual(sheetInput({id:id(1),digest}),{id:id(1),digest});assert.throws(()=>sheetInput({id:id(1),digest:'x'}));
 assert.deepEqual(decisionInput({accept:true,digest},true),{accept:true,reason:null,digest});assert.deepEqual(decisionInput({accept:false,reason:' No '},false),{accept:false,reason:'No',digest:null});
 for(const bad of [{accept:true},{accept:false,digest},{accept:true,digest,reason:'x'},{accept:'true',digest}])assert.throws(()=>decisionInput(bad,true));
});
