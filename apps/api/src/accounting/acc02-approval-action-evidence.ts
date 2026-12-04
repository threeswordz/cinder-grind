import type { Prisma } from '@prisma/client';
import type { apApprovalAuditEvidence } from './accounting-source-audit';

type Tx = Pick<Prisma.TransactionClient, 'approvalInstance' | 'approvalAction'>;
type AuditEvidence = ReturnType<typeof apApprovalAuditEvidence>;
const invalid = (): never => { throw Error('ACC02_APPROVAL_ACTION_SOURCE_INVALID'); };
const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200 && value.trim() === value;
const positive = (value: number) => Number.isSafeInteger(value) && value > 0;
const iso = (value: Date) => {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return invalid();
  return value.toISOString();
};
const actionSelect = {
  id: true, approvalInstanceId: true, approvalStepId: true, action: true, actionByUserId: true, actionAt: true,
  approvalStep: { select: { id: true, approvalWorkflowId: true, stepNo: true } },
  actionByUser: { select: { id: true, companyId: true } },
} as const satisfies Prisma.ApprovalActionSelect;

// Called only after canonical invoice/Project authorization and audit read, on
// the same guarded RepeatableRead transaction. Observational, not a write token.
export async function readApApprovalActionEvidence(tx: Tx, companyId: string, audit: AuditEvidence) {
  if (!id(companyId) || !id(audit.invoiceId)) return invalid();
  const base = { invoiceId: audit.invoiceId, approvalInstanceId: audit.approvalInstanceId,
    finalActionUniquelyIdentified: false, historicalWorkflowProven: false, recognitionAuthorized: false, journalPosted: false };
  if (audit.approvalInstanceId === null || audit.approvalState === null) {
    return { ...base, workflowId: null, currentStepNo: null, actionPins: [], terminalStepActorActionId: null, status: 'HOLD_MISSING_APPROVAL_SOURCE' };
  }
  const scope = { companyId, entityType: 'SUPPLIER_INVOICE', entityId: audit.invoiceId };
  const instance = await tx.approvalInstance.findFirst({
    where: { id: audit.approvalInstanceId, ...scope },
    select: { id: true, companyId: true, entityType: true, entityId: true, approvalWorkflowId: true,
      approvalState: true, completedAt: true, currentStepNo: true,
      workflow: { select: { id: true, companyId: true, entityType: true } } },
  });
  if (!instance || instance.id !== audit.approvalInstanceId || instance.companyId !== companyId ||
    instance.entityType !== scope.entityType || instance.entityId !== scope.entityId ||
    instance.approvalState !== audit.approvalState || (instance.completedAt === null ? null : iso(instance.completedAt)) !== audit.approvalCompletedAt ||
    !id(instance.approvalWorkflowId) || !positive(instance.currentStepNo) ||
    instance.workflow?.id !== instance.approvalWorkflowId || instance.workflow.companyId !== companyId || instance.workflow.entityType !== scope.entityType) return invalid();
  const rows = await tx.approvalAction.findMany({
    where: { approvalInstanceId: instance.id, approvalInstance: scope },
    select: actionSelect, orderBy: { id: 'asc' }, take: 101,
  });
  if (!Array.isArray(rows) || rows.length > 100) return invalid();
  const seen = new Set<string>();
  const identities = new Set<string>();
  const actionPins = rows.map(row => {
    if (!row || !id(row.id) || seen.has(row.id) || row.approvalInstanceId !== instance.id ||
      !id(row.approvalStepId) || row.approvalStep?.id !== row.approvalStepId || row.approvalStep.approvalWorkflowId !== instance.approvalWorkflowId ||
      !positive(row.approvalStep.stepNo) || !id(row.actionByUserId) || row.actionByUser?.id !== row.actionByUserId || row.actionByUser.companyId !== companyId ||
      !['APPROVE', 'REJECT', 'RETURN', 'CANCEL'].includes(row.action)) return invalid();
    const key = JSON.stringify([row.approvalStepId, row.actionByUserId, row.action]);
    if (identities.has(key)) return invalid();
    identities.add(key); seen.add(row.id);
    return { id: row.id, stepId: row.approvalStepId, stepNo: row.approvalStep.stepNo,
      actorUserId: row.actionByUserId, action: row.action, actionAt: iso(row.actionAt) };
  }).sort((a, b) => a.id < b.id ? -1 : 1);
  const matching = actionPins.filter(row => row.action === 'APPROVE' && row.stepNo === instance.currentStepNo && row.actorUserId === audit.approvedByUserId);
  // Mutable workflow metadata and transaction timestamps cannot prove which
  // action completed a historic approval. Pin the matching action only, never
  // claim final causality or infer approval threshold/order/recognition policy.
  const corroborated = audit.status === 'SOURCE_RECORDED' && audit.invoiceState === 'APPROVED' &&
    matching.length === 1 && actionPins.every(row => row.action === 'APPROVE' && row.actorUserId !== audit.creatorUserId && row.stepNo <= instance.currentStepNo);
  return { ...base, workflowId: instance.approvalWorkflowId, currentStepNo: instance.currentStepNo, actionPins,
    terminalStepActorActionId: corroborated ? matching[0]!.id : null,
    status: audit.invoiceState !== 'APPROVED' ? 'NOT_APPROVED' : corroborated ? 'TERMINAL_STEP_ACTOR_CORROBORATED' : 'HOLD_MISSING_OR_CONFLICTING_ACTION_SOURCE' };
}
