import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {preflightOpeningBalanceSource,verifyOpeningBalanceSourcePin as verify} from './data-opening-balance-source.mjs';
const company='SYN_OPENING';
const fixture=()=>({currency:'THB',sourceEventKey:'SYNTHETIC:12345678-1234-1234-1234-123456789abc',rows:[{accountCode:'CASH',projectCode:null,side:'DEBIT',satang:'9007199254740993'},{accountCode:'EQUITY',projectCode:'P1',side:'CREDIT',satang:'9007199254740993'}]});
const pin=p=>preflightOpeningBalanceSource(company,p).sourceFingerprint;
test('retained pin accepts only the same canonical source irrespective of row order',()=>{
 const p=fixture(),expected=pin(p);
 const result=verify(company,{...p,rows:p.rows.slice().reverse()},expected);
 assert.equal(result.status,'SYNTHETIC_OPENING_BALANCE_SOURCE_PIN_MATCH');
 assert.equal(result.sourceFingerprint,expected);
 assert.equal(result.actualImport,false);assert.equal(result.writeCount,0);assert.equal(result.productionAuthorized,false);
});
test('balanced one-satang drift, company, event and Project substitution reject',()=>{
 const p=fixture(),expected=pin(p);
 for(const changed of [{...p,rows:p.rows.map(r=>({...r,satang:'9007199254740994'}))},{...p,sourceEventKey:p.sourceEventKey.replace('abc','abd')},{...p,rows:p.rows.map(r=>({...r,projectCode:'P2'}))}])assert.equal(verify(company,changed,expected).code,'OPENING_BALANCE_SOURCE_PIN_MISMATCH');
 assert.equal(verify('SYN_OTHER',p,expected).code,'OPENING_BALANCE_SOURCE_PIN_MISMATCH');
 for(const invalid of [undefined,'',expected.toUpperCase(),expected+'\n'])assert.equal(verify(company,p,invalid).code,'OPENING_BALANCE_SOURCE_PIN_INVALID');
});
test('CLI checks independent pin without leaking source amounts or dimensions',()=>{
 const p=fixture(),expected=pin(p),script=fileURLToPath(new URL('./data-opening-balance-source.mjs',import.meta.url));
 const run=pin=>spawnSync(process.execPath,[script,company,pin],{input:JSON.stringify(p),encoding:'utf8',timeout:10000});
 const good=run(expected);assert.equal(good.status,0);assert.equal(JSON.parse(good.stdout).sourceFingerprint,expected);
 assert(!good.stdout.includes('9007199254740993'));assert(!good.stdout.includes('CASH'));
 const bad=run('0'.repeat(64));assert.equal(bad.status,1);assert.equal(JSON.parse(bad.stdout).code,'OPENING_BALANCE_SOURCE_PIN_MISMATCH');
});
