import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {assertAllowanceUpgrade,assertAllowanceSnapshotUpgrade} from './hr-allowance-upgrade-evidence.mjs';
import {allowanceMigration} from '../release-candidate/hr-allowance-release-contract.mjs';
const key='public.hr_payroll_allowance_sources';
const row={rows:1,digest:'a'.repeat(64)},empty={rows:0,digest:createHash('sha256').update('').digest('hex')};
const before=Object.fromEntries(['companies','users','employees','hr_employment_revisions','hr_attendance_lines','hr_work_request_revisions','approval_instances','approval_actions'].map(n=>['public.'+n,row]));
const after={...before,[key]:empty};
test('exact historical fingerprints and canonical empty addition',()=>assert.deepEqual(assertAllowanceUpgrade(before,after),{historicalTables:8,preserved:true,newTableEmpty:true}));
test('rejects equal-count drift',()=>assert.throws(()=>assertAllowanceUpgrade(before,{...after,'public.employees':{...row,digest:'b'.repeat(64)}})));
test('rejects missing, unexpected, preexisting and populated tables',()=>{
 assert.throws(()=>assertAllowanceUpgrade(before,{[key]:empty}));
 assert.throws(()=>assertAllowanceUpgrade(before,{...after,'public.unexpected':empty}));
 assert.throws(()=>assertAllowanceUpgrade(after,after));
 assert.throws(()=>assertAllowanceUpgrade(before,{...after,[key]:row}));
});
test('another layer may add only its named tables, once each and empty',()=>{
 const wide={...after,'public.extra':empty};
 assert.equal(assertAllowanceUpgrade(before,wide,['public.extra']).preserved,true);
 for(const [found,names] of [[wide,[]],[after,['public.extra']],[{...wide,'public.extra':row},['public.extra']],[{...wide,'public.other':empty},['public.extra']],[wide,['public.extra','public.extra']],[wide,['public.extra','public.employees']],[after,[key]]])
  assert.throws(()=>assertAllowanceUpgrade(before,found,names));
});
test('rejects empty or insufficient fixture, incorrect empty digest and malformed fingerprints',()=>{
 assert.throws(()=>assertAllowanceUpgrade({}, {[key]:empty}));
 assert.throws(()=>assertAllowanceUpgrade({'public.employees':row},{'public.employees':row,[key]:empty}));
 assert.throws(()=>assertAllowanceUpgrade(before,{...after,[key]:{rows:0,digest:row.digest}}));
 assert.throws(()=>assertAllowanceUpgrade(before,{...after,[key]:{rows:0,digest:'bad'}}));
});
const migration={name:'prior',checksum:'b'.repeat(64),finished:true,rolledBack:false,digest:'c'.repeat(64)};
const next={...migration,name:allowanceMigration};
const snapshot=(tables,migrations)=>({tables:Object.fromEntries(Object.entries(tables).map(([k,v])=>[k,{count:String(v.rows),digest:v.digest}])),migrations});
test('installed ledger only admits exact checksum and exactly one new successful migration',()=>{
 const a=snapshot(before,[migration]),b=snapshot(after,[migration,next]);
 assert.equal(assertAllowanceSnapshotUpgrade(a,b,next.checksum).preserved,true);
 for(const ledger of [[next],[migration,next,next],[migration,{...next,finished:false}],[migration,{...next,checksum:'f'.repeat(64)}],[{...migration,digest:'e'.repeat(64)},next]])
  assert.throws(()=>assertAllowanceSnapshotUpgrade(a,{...b,migrations:ledger},next.checksum));
 for(const count of ['01','9007199254740993','-1',1])assert.throws(()=>assertAllowanceSnapshotUpgrade({...a,tables:{...a.tables,'public.employees':{count,digest:row.digest}}},b,next.checksum));
});
test('another layer is admitted only by exact name and checksum, complete and once',()=>{
 const gl={...migration,name:'gl',checksum:'d'.repeat(64)},layer=[{name:gl.name,checksum:gl.checksum}];
 const a=snapshot(before,[migration]),b=migrations=>snapshot(after,migrations);
 assert.equal(assertAllowanceSnapshotUpgrade(a,b([migration,next,gl]),next.checksum,layer).preserved,true);
 assert.throws(()=>assertAllowanceSnapshotUpgrade(a,b([migration,next,gl]),next.checksum),/historical migration ledger changed/);
 for(const ledger of [[migration,next],[migration,next,gl,gl],[migration,next,{...gl,checksum:'e'.repeat(64)}],[migration,next,{...gl,finished:false}],[migration,next,{...gl,rolledBack:true}],[migration,next,gl,{...gl,name:'other'}],[migration,gl]])
  assert.throws(()=>assertAllowanceSnapshotUpgrade(a,b(ledger),next.checksum,layer));
 assert.throws(()=>assertAllowanceSnapshotUpgrade(snapshot(before,[migration,gl]),b([migration,next,gl]),next.checksum,layer));
 assert.throws(()=>assertAllowanceSnapshotUpgrade(a,b([migration,next,gl]),next.checksum,[...layer,...layer]));
});
