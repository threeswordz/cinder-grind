import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {reconcileMappedBankStatement as run,parseMappedBankCsv as parse} from './bank-statement-intake.mjs';
const scope={companyCode:'SYN_COMPANY',accountCode:'SYN_BANK',currency:'THB'};
const header='id,date,direction,satang,reference';
const payment=(overrides={})=>({...scope,id:'P1',date:'2026-12-01',direction:'INBOUND',satang:'9007199254740993',reference:'ไทย, "ABC"',state:'APPROVED',cancelled:false,...overrides});
const fixture=(overrides={})=>({...scope,fromDate:'2026-12-01',toDate:'2026-12-02',bankCsv:header+'\nB1,2026-12-01,INBOUND,9007199254740993,"ไทย, ""ABC"""\n',payments:[payment()],...overrides});
test('BOM/reordered mapped headers, Thai, quoted comma and escaped quotes preserve exact satang and match',()=>{
 const f=fixture({bankCsv:'\uFEFFreference,satang,direction,date,id\r\n"ไทย, ""ABC""",9007199254740993,INBOUND,2026-12-01,B1\r\n'});const result=run(f);assert.equal(result.status,'SYNTHETIC_EXACT_CANDIDATES_ONLY');assert.equal(result.totals.matched.inflowSatang,'9007199254740993');assert.deepEqual(result.matches,[{bankRow:1,paymentRow:1}]);assert(!JSON.stringify(result).includes('ไทย'));assert.equal(result.actualReconciliation,false);
});
test('independent pin binds both exact mapped CSV bytes and the canonical payment snapshot',()=>{
 const f=fixture(),r=run(f),pin=r.statementFingerprint;assert.match(pin,/^[a-f0-9]{64}$/);assert.equal(run(f,{expectedFingerprint:pin}).pinStatus,'MATCHED');
 assert.equal(run({...f,bankCsv:f.bankCsv.replaceAll('\n','\r\n')},{expectedFingerprint:pin}).issues[0].code,'BANK_STATEMENT_PIN_MISMATCH');
 assert.equal(run({...f,payments:[payment({satang:'9007199254740994'})]},{expectedFingerprint:pin}).issues[0].code,'BANK_STATEMENT_PIN_MISMATCH');assert.equal(run(f,{expectedFingerprint:'bad'}).issues[0].code,'BANK_STATEMENT_PIN_INVALID');
});
test('declared statement balances reconcile exact signed satang and bind to the preview pin', () => {
 const statementBalances = {openingSatang: '-100', closingSatang: '9007199254740893'};
 const payload = fixture({statementBalances});
 const preview = run(payload);
 assert.equal(preview.balanceControlStatus, 'MATCHED');
 assert.equal(preview.actualReconciliation, false);
 assert.equal(preview.postingAuthorized, false);
 assert.equal(run(payload, {expectedFingerprint: preview.statementFingerprint}).pinStatus, 'MATCHED');
 const shifted = {...payload, statementBalances: {openingSatang: '-99', closingSatang: '9007199254740894'}};
 assert.equal(run(shifted, {expectedFingerprint: preview.statementFingerprint}).issues[0].code, 'BANK_STATEMENT_PIN_MISMATCH');
 const bad = {...payload, statementBalances: {...statementBalances, closingSatang: '9007199254740892'}};
 assert.equal(run(bad).issues[0].code, 'BANK_BALANCE_CONTROL_MISMATCH');
 for (const invalid of [null, {openingSatang: '0'}, {...statementBalances, openingSatang: '-0'}, {...statementBalances, openingSatang: 0}]) {
  assert.equal(run({...payload, statementBalances: invalid}).issues[0].code, 'BANK_BALANCE_CONTROL_INVALID');
 }
 assert.notEqual(preview.statementFingerprint, run(fixture()).statementFingerprint);
 assert.equal(run(fixture()).balanceControlStatus, undefined);
});
test('malformed, duplicate, extra and missing headers or rows hold with sanitized physical row positions',()=>{
 for(const [csv,code] of [[header.replace('reference','satang'),'BANK_CSV_HEADER'],[header+',secret','BANK_CSV_HEADER'],[header+'\nB1,2026-12-01','BANK_CSV_ROW_WIDTH'],[header+'\nB1,2026-12-01,INBOUND,100,"PRIVATE"x','BANK_CSV_SYNTAX'],[header+'\nB1,2026-12-01,INBOUND,100,"PRIVATE\n"','BANK_CSV_SYNTAX']]){
  const r=run(fixture({bankCsv:csv}));assert.equal(r.status,'HOLD');assert.equal(r.issues[0].code,code);assert(!JSON.stringify(r).includes('PRIVATE'));
 }
});
test('invalid dates and noncanonical amounts held without normalization; empty reference unresolved',()=>{
 for(const bad of ['1.00','01','-1','1,000']){const r=run(fixture({bankCsv:header+'\nB1,2026-12-01,INBOUND,"'+bad+'",REF\n'}));assert.equal(r.status,'HOLD');}
 assert.equal(run(fixture({bankCsv:header+'\nB1,01/12/2026,INBOUND,100,REF\n'})).issues[0].code,'ROW_INVALID');
 const r=run(fixture({bankCsv:header+'\nB1,2026-12-01,INBOUND,9007199254740993,\n',payments:[payment({reference:null})]}));assert.equal(r.status,'SYNTHETIC_CANDIDATE_EXCEPTIONS');assert.equal(r.bankUnresolved[0].reason,'MISSING_REFERENCE');
});
test('mapped CSV limits and scope; no hidden columns or source scope override',()=>{
 assert.equal(parse('x'.repeat(8*1024*1024+1),scope).issues[0].code,'BANK_CSV_TYPE_OR_SIZE');assert.equal(parse(header+'\n'+('B1,2026-12-01,INBOUND,1,R\n').repeat(10001),scope).issues[0].code,'BANK_CSV_ROW_LIMIT');
 assert.equal(parse(header+'\nB1,2026-12-01,INBOUND,1,'+'x'.repeat(201),scope).issues[0].code,'BANK_CSV_FIELD_LIMIT');
 assert.equal(run(fixture({companyCode:'REAL'})).issues[0].code,'SYNTHETIC_SCOPE_REQUIRED');assert.equal(run(fixture({bankCsv:header+',companyCode\nB1,2026-12-01,INBOUND,1,R,OTHER'})).status,'HOLD');
});
test('CLI produces fingerprint and matching receipt; exceptions and mismatched pins nonzero',()=>{
 const script=fileURLToPath(new URL('./bank-statement-intake.mjs',import.meta.url));const cli=(f,args=[])=>spawnSync(process.execPath,[script,...args],{input:JSON.stringify(f),encoding:'utf8',timeout:10000});const f=fixture(),first=cli(f);assert.equal(first.status,0);const pin=JSON.parse(first.stdout).statementFingerprint;assert.equal(cli(f,[pin]).status,0);assert.equal(cli(f,['0'.repeat(64)]).status,1);assert.equal(cli({...f,payments:[]}).status,2);
});
