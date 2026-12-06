import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {preflightOpeningBalanceSource as check,verifyOpeningBalanceSourcePin as verify} from './data-opening-balance-source.mjs';
import {bindOpeningTargetPin as bind} from './data-opening-balance-target-pin.mjs';
const limit=999999999999999999n,company='SYN_OPENING',journalId='12345678-1234-1234-1234-123456789abc',sourcePin='a'.repeat(64);
const payload=(debit,credit=debit)=>({currency:'THB',sourceEventKey:'SYNTHETIC:'+journalId,rows:[...debit.map((a,i)=>({accountCode:'D'+i,projectCode:null,side:'DEBIT',satang:String(a)})),...credit.map((a,i)=>({accountCode:'C'+i,projectCode:null,side:'CREDIT',satang:String(a)}))]});
const pin=(lines,extra={})=>bind({mode:'fingerprint',sourcePin,journalId,lines,...extra});
const lines=p=>p.rows.map((r,i)=>({lineNo:i+1,account:{code:r.accountCode},project:null,side:r.side,amountSatang:BigInt(r.satang)}));
test('R13 exact canonical maximum is accepted and independent source and target pins remain stable',()=>{
 const p=payload([limit-1n,1n],[limit]),s=check(company,p),l=lines(p),t=pin(l);
 assert.equal(s.status,'SYNTHETIC_OPENING_BALANCE_SOURCE_VALID');assert.equal(verify(company,{...p,rows:[...p.rows].reverse()},s.sourceFingerprint).sourceFingerprint,s.sourceFingerprint);assert.match(t.targetFingerprint,/^[a-f0-9]{64}$/);assert.deepEqual(pin([...l].reverse()),t);assert.equal(pin(l,{mode:'compare',targetPin:t.targetFingerprint}).targetPinStatus,'MATCHED');
});
test('R13 single line or combined balanced journal above canonical capacity holds before source pin or target pin',()=>{
 for(const p of [payload([limit+1n]),payload([limit,1n])]){assert.equal(check(company,p).status,'HOLD');assert.equal(pin(lines(p)).status,'HOLD');}
});
test('R13 target pin refuses unbalanced journal and line numbers outside canonical range',()=>{
 const a=lines(payload([1n],[2n]));assert.equal(pin(a).status,'HOLD');const l=lines(payload([1n]));l[1].lineNo=1001;assert.equal(pin(l).status,'HOLD');
});
test('R13 actual source CLI fails closed on capacity overflow with no monetary data in output',()=>{
 const cli=fileURLToPath(new URL('./data-opening-balance-source.mjs',import.meta.url));const p=payload([limit,1n]),r=spawnSync(process.execPath,[cli,company],{input:JSON.stringify(p),encoding:'utf8',timeout:5000});assert.equal(r.status,1);assert.equal(JSON.parse(r.stdout).status,'HOLD');assert.doesNotMatch(r.stdout+r.stderr,/999999999999999999|D0|C0/);
});
