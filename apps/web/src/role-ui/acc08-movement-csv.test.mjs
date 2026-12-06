import assert from 'node:assert/strict';
import test from 'node:test';
import {movementCsv} from '../accounting/acc08-movement-csv.mjs';
function cases(check){
 const p='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',a='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',b='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
 const fixture=()=>({periodId:p,startDate:'2026-11-01',endDate:'2026-11-30',locked:false,syntheticOnly:true,basis:'PERIOD_MOVEMENTS_ONLY',currencyCode:'THB',journalCount:1,rows:[{accountId:a,accountCode:'SYN-A',accountName:'A "quoted", name',accountType:'ASSET',debit:'10.01',credit:'0.00',net:'10.01'},{accountId:b,accountCode:'SYN-B',accountName:'  =1+1',accountType:'EQUITY',debit:'0.00',credit:'10.01',net:'-10.01'}],totalDebit:'10.01',totalCredit:'10.01',balanced:true});
 const denied=(r,id=p)=>{try{movementCsv(r,id);return false;}catch(e){return e.message==='ACC08_EXPORT_INVALID';}};
 check('exact CSV movements, escaped formula and delimiters, no IDs',()=>{const s=movementCsv(fixture(),p);return s.includes('"A ""quoted"", name"')&&s.includes("\"'  =1+1\"")&&s.includes('0.00,10.01,-10.01')&&!s.includes(a)&&!s.includes(p)&&s.endsWith('\r\n');});
 check('wrong period or non-synthetic report denied',()=>denied(fixture(),a)&&denied({...fixture(),syntheticOnly:false}));
 check('unbalanced totals or row net rejected',()=>{const r=fixture();r.rows[0].net='0.01';return denied(r)&&denied({...fixture(),totalDebit:'10.02'});});
 check('duplicate identity or code denied',()=>{const r=fixture();r.rows[1].accountId=a;const s=fixture();s.rows[1].accountCode='SYN-A';return denied(r)&&denied(s);});
 check('unexpected fields, invalid dates and newline control characters rejected',()=>{const r=fixture();r.rows[0].accountName='bad\ntext';return denied(r)&&denied({...fixture(),secret:'PRIVATE'})&&denied({...fixture(),startDate:'2026-02-30'});});
 check('empty report retains explicit period metadata and zero totals',()=>{const s=movementCsv({...fixture(),rows:[],journalCount:0,totalDebit:'0.00',totalCredit:'0.00'},p);return s.includes('PERIOD_MOVEMENTS_ONLY')&&s.includes('"TOTAL"')&&s.includes('0.00,0.00,0.00');});
 check('exact large totals never pass through floating point',()=>{const r=fixture(),v='19999999999999999.98';r.rows[0].debit=v;r.rows[0].net=v;r.rows[1].credit=v;r.rows[1].net='-'+v;r.totalDebit=v;r.totalCredit=v;return movementCsv(r,p).includes(v);});
}
cases((name,fn)=>test(name,()=>assert.equal(fn(),true)));
