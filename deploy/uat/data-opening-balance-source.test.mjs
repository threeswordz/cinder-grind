import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {preflightOpeningBalanceSource as check} from './data-opening-balance-source.mjs';
const company='SYN_OPENING';
const fixture=()=>({currency:'THB',sourceEventKey:'SYNTHETIC:12345678-1234-1234-1234-123456789abc',rows:[{accountCode:'CASH',projectCode:null,side:'DEBIT',satang:'9007199254740993'},{accountCode:'EQUITY',projectCode:'P1',side:'CREDIT',satang:'9007199254740993'}]});
test('exact balanced integer dimensions have stable company/event-bound fingerprint',()=>{
 const p=fixture(),a=check(company,p);assert.equal(a.status,'SYNTHETIC_OPENING_BALANCE_SOURCE_VALID');
 assert.equal(a.dimensionCount,2);assert.equal(a.writeCount,0);assert.equal(a.actualImport,false);
 assert.equal(check(company,{...p,rows:p.rows.slice().reverse()}).sourceFingerprint,a.sourceFingerprint);
 assert.notEqual(check('SYN_OTHER',p).sourceFingerprint,a.sourceFingerprint);
 assert.notEqual(check(company,{...p,sourceEventKey:p.sourceEventKey.replace('abc','abd')}).sourceFingerprint,a.sourceFingerprint);
});
test('one satang imbalance, duplicate dimension, numeric amount, overflow and foreign currency hold',()=>{
 const p=fixture();
 for(const changed of [{...p,rows:[{...p.rows[0],satang:'9007199254740992'},p.rows[1]]},{...p,rows:[...p.rows,...p.rows]},{...p,rows:p.rows.map(r=>({...r,satang:1}))},{...p,rows:p.rows.map(r=>({...r,satang:'9223372036854775808'}))},{...p,currency:'USD'}])assert.equal(check(company,changed).status,'HOLD');
 assert.equal(check('REAL',p).code,'INTAKE_SCOPE_INVALID');
});
test('offline CLI outputs only bounded evidence and rejects malformed input',()=>{
 const script=fileURLToPath(new URL('./data-opening-balance-source.mjs',import.meta.url));
 const run=input=>spawnSync(process.execPath,[script,company],{input,encoding:'utf8',timeout:10000});
 const ok=run(JSON.stringify(fixture()));assert.equal(ok.status,0);assert.equal(JSON.parse(ok.stdout).dimensionCount,2);assert(!ok.stdout.includes('9007199254740993'));assert(!ok.stdout.includes('EQUITY'));
 assert.equal(run('{bad').status,1);
});
