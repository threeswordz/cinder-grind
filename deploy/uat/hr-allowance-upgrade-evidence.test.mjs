import test from 'node:test';
import assert from 'node:assert/strict';
import {assertAllowanceUpgrade,assertAllowanceSnapshotUpgrade} from './hr-allowance-upgrade-evidence.mjs';
const key='public.hr_payroll_allowance_sources';
const row={rows:1,digest:'a'.repeat(64)},empty={rows:0,digest:'b'.repeat(64)};
const before={'public.employees':row};
const after={...before,[key]:empty};
test('preserves populated historical fingerprint and admits only empty allowance table',()=>assert.deepEqual(assertAllowanceUpgrade(before,after),{historicalTables:1,preserved:true,newTableEmpty:true}));
test('rejects equal-count historical content drift',()=>assert.throws(()=>assertAllowanceUpgrade(before,{...after,'public.employees':{...row,digest:'c'.repeat(64)}})));
test('rejects missing or unexpected table',()=>{assert.throws(()=>assertAllowanceUpgrade(before,{[key]:empty}));assert.throws(()=>assertAllowanceUpgrade(before,{...after,'public.unexpected':empty}));});
test('rejects preexisting or populated allowance source',()=>{assert.throws(()=>assertAllowanceUpgrade(after,after));assert.throws(()=>assertAllowanceUpgrade(before,{...after,[key]:row}));});
test('rejects empty predecessor and malformed fingerprints',()=>{assert.throws(()=>assertAllowanceUpgrade({}, {[key]:empty}));assert.throws(()=>assertAllowanceUpgrade({'public.employees':empty},{'public.employees':empty,[key]:empty}));assert.throws(()=>assertAllowanceUpgrade(before,{...after,[key]:{rows:0,digest:'bad'}}));});

test('native snapshot adapter preserves exact count and digest',()=>{
 const before={tables:{employees:{count:'1',digest:row.digest}}};
 const after={tables:{...before.tables,hr_payroll_allowance_sources:{count:'0',digest:empty.digest}}};
 assert.equal(assertAllowanceSnapshotUpgrade(before,after).preserved,true);
 for(const count of ['01','9007199254740993','-1',1])assert.throws(()=>assertAllowanceSnapshotUpgrade({tables:{employees:{count,digest:row.digest}}},after));
 assert.throws(()=>assertAllowanceSnapshotUpgrade(before,{tables:{...after.tables,employees:{count:'1',digest:empty.digest}}}));
});
