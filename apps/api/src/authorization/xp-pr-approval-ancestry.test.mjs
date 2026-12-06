import assert from 'node:assert/strict';
import test from 'node:test';
import { hasXpApprovedDemand, xpPrApprovalSelect } from './xp-pr-approval-ancestry.ts';
const source = () => ({ id: 'pr-a', companyId: 'co-a', approvalInstanceId: 'approval-a', cancelledAt: null,
  approvalInstance: { id: 'approval-a', companyId: 'co-a', entityType: 'PURCHASE_REQUEST', entityId: 'pr-a', approvalState: 'APPROVED', completedAt: new Date() } });
test('canonical same-company approved demand is recognized', () => {
  assert.equal(hasXpApprovedDemand(source(), 'co-a'), true);
  assert.deepEqual(Object.keys(xpPrApprovalSelect).sort(), Object.keys(source().approvalInstance).sort());
});
test('status alone never admits unrelated approval ancestry', () => {
  for (const patch of [{id:'approval-b'}, {companyId:'co-b'}, {entityType:'PURCHASE_ORDER'}, {entityId:'pr-b'}, {approvalState:'SUBMITTED'}, {approvalState:'REJECTED'}]) {
    const s = source(); Object.assign(s.approvalInstance, patch);
    assert.equal(hasXpApprovedDemand(s, 'co-a'), false);
  }
});
test('missing, cancelled, wrong-company and mismatched source bindings deny', () => {
  for (const patch of [{approvalInstance:null}, {approvalInstanceId:null}, {approvalInstanceId:'approval-b'}, {cancelledAt:new Date()}, {id:'pr-b'}, {companyId:'co-b'}]) {
    assert.equal(hasXpApprovedDemand({...source(), ...patch}, 'co-a'), false);
  }
  assert.equal(hasXpApprovedDemand(source(), 'co-b'), false);
  assert.equal(hasXpApprovedDemand(source(), ''), false);
});
