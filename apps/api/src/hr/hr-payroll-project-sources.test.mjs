import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcilePayrollProjectSources as reconcile} from './hr-payroll-project-sources.ts';
const s=(lineId,employeeId,sourceProjectId,recordedMinutes)=>({lineId,employeeId,sourceProjectId,recordedMinutes});
const p=(lineId,employeeId,projectId)=>({lineId,employeeId,projectId});
const o=(employeeId,projectId,requestRevisionId,recordedActualMinutes,companyId='C')=>({scope:{companyId,employeeId,projectId},rows:[{requestRevisionId,workDate:'2026-12-01',recordedActualMinutes}]});
test('office and project sources remain separate; overtime is not added to attendance',()=>{
 const submitted=[s('a','E',null,120),s('b','E','P',90),s('c','F','P',60)];
 const pending=[p('d','F','P'),p('e','E','Q')];
 const overtime=[o('E','P','R',30),o('E',null,'Z',0)];
 assert.deepEqual(reconcile('C',submitted,pending,overtime),[
  {projectId:null,observedWorkerCount:1,submittedIntervals:1,rawSubmittedMinutes:120,pendingIntervals:0,actualOvertimeSources:1,positiveActualOvertimeSources:0,costAllocationAuthorized:false},
  {projectId:'P',observedWorkerCount:2,submittedIntervals:2,rawSubmittedMinutes:150,pendingIntervals:1,actualOvertimeSources:1,positiveActualOvertimeSources:1,costAllocationAuthorized:false},
  {projectId:'Q',observedWorkerCount:1,submittedIntervals:0,rawSubmittedMinutes:0,pendingIntervals:1,actualOvertimeSources:0,positiveActualOvertimeSources:0,costAllocationAuthorized:false}]);
 assert.deepEqual(reconcile('C',[...submitted].reverse(),[...pending].reverse(),[...overtime].reverse()),reconcile('C',submitted,pending,overtime));
});
test('duplicates and foreign overtime are held, not counted twice',()=>{
 const a=s('a','E','P',120),b=o('E','P','R',30);
 assert.equal(reconcile('C',[a,a],[],[]),null);
 assert.equal(reconcile('C',[a],[p('a','E','P')],[]),null);
 assert.equal(reconcile('C',[],[],[b,b]),null);
 assert.equal(reconcile('C',[],[],[o('E','P','R',30,'OTHER')]),null);
});
test('invalid minutes are rejected, empty evidence does not imply a completed allocation',()=>{
 for(const minutes of [-1,0,1.5,1441])assert.equal(reconcile('C',[s('a','E','P',minutes)],[],[]),null);
 for(const minutes of [-1,1.5,1441])assert.equal(reconcile('C',[],[],[o('E','P','R',minutes)]),null);
 assert.deepEqual(reconcile('C',[],[],[]),[]);
});
