import assert from 'node:assert/strict';
import test from 'node:test';
import {resolveActualCapture as resolve} from './hr-actual-capture-receipt.ts';
const pin={batchId:'batch',revisionId:'attendance',version:2,lineId:'line'},data={id:'capture',companyId:'company',revisionId:'request',workDate:new Date('2026-12-01'),actorUserId:'actor',requestedMinutes:90,actualMinutes:60,excessReason:null,attendancePins:[pin],selectedIntervals:[{...pin,startMinute:1020,endMinute:1080}]};
test('exact immutable capture with reordered JSON object keys replays, new day slot remains new',()=>{
 assert.equal(resolve(null,data),'NEW');assert.equal(resolve({...structuredClone(data),attendancePins:[{lineId:'line',version:2,revisionId:'attendance',batchId:'batch'}]},data),'EXACT_REPLAY');
});
test('different evidence ID or actor, Company, revision, day, time or reason cannot reuse occupied slot',()=>{
 for(const patch of [{id:'other'},{companyId:'other'},{revisionId:'other'},{actorUserId:'other'},{workDate:new Date('2026-12-02')},{requestedMinutes:60},{actualMinutes:0},{excessReason:'changed'}])assert.equal(resolve({...data,...patch},data),'CONFLICT');
});
test('stale or changed pins and selected intervals cannot be accepted as current replay',()=>{
 for(const patch of [{attendancePins:[{...pin,version:3}]},{attendancePins:[pin,pin]},{selectedIntervals:[]},{selectedIntervals:[{...pin,startMinute:1020,endMinute:1081}]},{attendancePins:[{...pin,extra:'unknown'}]}])assert.equal(resolve({...data,...patch},data),'CONFLICT');
});
test('zero evidence is a distinct explicitly captured receipt, malformed stored JSON fails closed',()=>{
 const zero={...data,actualMinutes:0,selectedIntervals:[]};assert.equal(resolve(structuredClone(zero),zero),'EXACT_REPLAY');assert.equal(resolve(zero,data),'CONFLICT');
 assert.equal(resolve({...data,attendancePins:undefined},data),'CONFLICT');assert.equal(resolve({...data,selectedIntervals:new Date()},data),'CONFLICT');
});
