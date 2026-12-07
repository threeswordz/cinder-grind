import test from 'node:test';
import assert from 'node:assert/strict';
import {officePreviewDiff,officePreviewChanges} from './hr-office-preview-diff.ts';
const row=(employeeId,overrides={})=>Object.freeze({employeeId,workDate:'2026-12-01',startMinute:480,endMinute:1020,workType:'NORMAL',...overrides});
test('full replacement summary handles unchanged, added, removed and corrected intervals',()=>{
 const a=row('A'),b=row('B'),c=row('C');
 const before=Object.freeze([a,b,c]);const after=Object.freeze([row('A',{workDate:'2026-12-01T00:00:00.000Z'}),row('B',{endMinute:1030}),row('D')]);
 assert.deepEqual(officePreviewDiff(before,after),{unchanged:1,added:2,removed:2});
 assert.deepEqual(officePreviewDiff([],after),{unchanged:0,added:3,removed:0});
 assert.deepEqual(officePreviewDiff(before,[]),{unchanged:0,added:0,removed:3});
 assert.equal(before[1].endMinute,1020);
});
test('comparison preserves multiplicity, order independence, employee, date and work type boundaries',()=>{
 const a=row('A'),b=row('B');
 assert.deepEqual(officePreviewDiff([a,b],[b,a]),{unchanged:2,added:0,removed:0});
 assert.deepEqual(officePreviewDiff([a,a],[a]),{unchanged:1,added:0,removed:1});
 for(const changed of [row('B'),row('A',{workDate:'2026-12-02'}),row('A',{workType:'OTHER'})])assert.deepEqual(officePreviewDiff([a],[changed]),{unchanged:0,added:1,removed:1});
});
test('detail identifies both sides of corrections and preserves multiplicity and ordering',()=>{
 const a=row('A'),b=row('B'),changed=row('B',{endMinute:1030}),c=row('C');
 const before=Object.freeze([a,b,a]),after=Object.freeze([changed,row('A',{workDate:'2026-12-01T00:00:00.000Z'}),c]);
 assert.deepEqual(officePreviewChanges(before,after),{added:[changed,c],removed:[b,a]});
 assert.deepEqual(officePreviewChanges([],after),{added:[...after],removed:[]});
 assert.deepEqual(officePreviewChanges(before,[]),{added:[],removed:[...before]});
 assert.deepEqual(officePreviewChanges([a,b],[b,a]),{added:[],removed:[]});
});
test('changed employee, work date, start, end or work type yields exact removed and added rows',()=>{
 const a=row('A');
 for(const changed of [row('B'),row('A',{workDate:'2026-12-02'}),row('A',{startMinute:490}),row('A',{endMinute:1030}),row('A',{workType:'OTHER'})])assert.deepEqual(officePreviewChanges([a],[changed]),{added:[changed],removed:[a]});
});
