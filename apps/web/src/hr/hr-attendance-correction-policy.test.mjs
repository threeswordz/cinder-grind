import assert from 'node:assert/strict';
import test from 'node:test';
import {hasLocalAttendanceOverlap,officeAttendanceReadReady} from './hr-attendance-correction-policy.ts';
const line=(startMinute,endMinute,employeeId='synthetic-a',workDate='2026-12-01')=>({employeeId,workDate,startMinute,endMinute});
test('rejects partial, identical and nested overlap independent of order',()=>{
  for(const rows of [[line(90,150),line(60,120)],[line(60,120),line(60,120)],[line(0,1440),line(60,120)]])assert.equal(hasLocalAttendanceOverlap(rows),true);
});
test('permits touching intervals and distinct employees or days',()=>{
  assert.equal(hasLocalAttendanceOverlap([line(60,120),line(0,60),line(120,1440),line(0,1440,'synthetic-b'),line(0,1440,'synthetic-a','2026-12-02')]),false);
});
test('does not mutate the correction snapshot order',()=>{
  const rows=Object.freeze([Object.freeze(line(60,120)),Object.freeze(line(0,60))]);
  assert.equal(hasLocalAttendanceOverlap(rows),false);assert.equal(rows[0].startMinute,60);
});

test('office attendance read hides retained success during a paused or active refresh, denial and initial load',()=>{
 const ready={isSuccess:true,isError:false,isFetching:false,isPaused:false};
 assert.equal(officeAttendanceReadReady(ready),true);
 for(const changed of [{isSuccess:false},{isError:true},{isFetching:true},{isPaused:true}])assert.equal(officeAttendanceReadReady({...ready,...changed}),false);
});

import './hr-office-preview-diff.test.mjs';

import './hr-attendance-readback.test.mjs';

import './hr-attendance-revision-diff.test.mjs';

import './hr-allocation-read.test.mjs';
