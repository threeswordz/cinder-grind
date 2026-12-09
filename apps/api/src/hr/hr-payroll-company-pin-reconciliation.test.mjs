import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID as uuid} from 'node:crypto';
import {reconcileCompanyOvertimePins as reconcile} from './hr-payroll-company-pin-reconciliation.ts';
const companyId=uuid(),projectId=uuid(),pin={batchId:uuid(),revisionId:uuid(),version:1,lineId:uuid()};
const member=(p=pin,scope={})=>({scope:{companyId,projectId,employeeId:uuid(),...scope},rows:[{attendancePins:[p]}]});
const second=(p={},scope={})=>member({...pin,lineId:uuid(),...p},scope);
test('different authorized employees can share a revision and use distinct lines; separate revisions can share a batch',()=>{
 assert.equal(reconcile(companyId,[member(),second(),second({version:2,revisionId:uuid()})]),null);
 assert.equal(reconcile(companyId,[member(),second({batchId:uuid(),revisionId:uuid()},{projectId:null})]),null);
});
test('company-wide reconciliation holds inconsistent persisted identities across member scopes',()=>{
 for(const m of [second({},{projectId:null}),second({},{projectId:uuid()}),second({batchId:uuid()}),second({version:2}),second({revisionId:uuid()})])assert.equal(reconcile(companyId,[member(),m]),'PAYROLL_COMPANY_CENSUS_CONFLICTING_PIN_HOLD');
 assert.equal(reconcile(companyId,[member(),member()]),'PAYROLL_COMPANY_CENSUS_SHARED_PIN_HOLD');
});
test('malformed scope and pins hold without inferring payable totals',()=>{
 for(const m of [second({},{companyId:uuid()}),second({version:0}),second({lineId:''}),{...member(),rows:[{attendancePins:[]}]}])assert.equal(reconcile(companyId,[member(),m]),'PAYROLL_COMPANY_CENSUS_MEMBER_MISMATCH');
});
test('company source size is bounded without truncation',()=>{
 const rows=Array.from({length:10001},()=>({attendancePins:[{...pin,lineId:uuid()}]}));
 assert.equal(reconcile(companyId,[{...member(),rows}]),'PAYROLL_CENSUS_BOUND_HOLD');
});
