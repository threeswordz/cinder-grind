// A zero reservation is not evidence of a terminal decision. These predicates
// are used only by the held D02 reader with persisted, same-transaction facts.
type Decision = Readonly<{ action: string; actorId: string; actorCompanyId: string;
  stepWorkflowId: string; workflowCompanyId: string; workflowEntityType: string; stepNo: number; actionAt: Date }>;
type Terminal = Readonly<{ companyId: string; entityType: string; workflowId: string; stepNo: number;
  completedAt: Date | null; action: 'REJECT' | 'CANCEL'; makerId: string | null;
  decisions: readonly Decision[] }>;
const time = (d: unknown) => d instanceof Date && Number.isFinite(d.getTime()) ? d.getTime() : NaN;
const uuid = (value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export function terminalReservationDecision(input: Terminal): Decision | null {
  const d = input.decisions[0];
  if (input.decisions.length !== 1 || !d || !input.companyId || !input.workflowId ||
      !Number.isSafeInteger(input.stepNo) || input.stepNo < 1 || !input.makerId ||
      d.action !== input.action || !d.actorId || d.actorCompanyId !== input.companyId ||
      d.stepWorkflowId !== input.workflowId || d.workflowCompanyId !== input.companyId ||
      d.workflowEntityType !== input.entityType || d.stepNo !== input.stepNo ||
      !(time(d.actionAt) <= time(input.completedAt)) ||
      (input.action === 'REJECT' && d.actorId === input.makerId)) return null;
  return d;
}

export function supplierRejectionReleases(input: Readonly<{
  decision: Decision | null; rejectedBy: string | null; rejectedAt: Date | null;
  decidedAt: Date | null; approvedBy: string | null; approvedAt: Date | null;
}>): boolean {
  return !!input.decision && input.decision.action === 'REJECT' && input.rejectedBy === input.decision.actorId &&
    time(input.rejectedAt) === time(input.decision.actionAt) && time(input.decidedAt) === time(input.rejectedAt) &&
    input.approvedBy === null && input.approvedAt === null;
}

// A rejected PO has no separate header decision columns. The ordinary PO
// rejection audit must corroborate the exact immutable approval action,
// instance and Company, rather than allowing a state label to release spend.
export function poRejectionReleases(input: Readonly<{
  decision: Decision|null; companyId:string; approvalInstanceId:string;
  audits:readonly Readonly<{actorUserId:string;actorCompanyId:string;occurredAt:Date;newValues:unknown}>[];
}>): boolean {
  const a=input.audits[0], d=input.decision;
  if(!d||d.action!=='REJECT'||d.actorCompanyId!==input.companyId||!input.approvalInstanceId||
    input.audits.length!==1||!a||a.actorUserId!==d.actorId||a.actorCompanyId!==input.companyId||
    // PostgreSQL now() is the transaction start; action and audit can
    // legitimately share that instant even when completedAt is later.
    !Number.isFinite(time(a.occurredAt))||!(time(a.occurredAt)>=time(d.actionAt))||
    !a.newValues||typeof a.newValues!=='object'||Array.isArray(a.newValues))return false;
  const values=a.newValues as Record<string,unknown>;
  return values.approvalInstanceId===input.approvalInstanceId&&values.approvalState==='REJECTED';
}

// Certification rejection releases the mapped pending WO usage only when the
// retained header, independent workflow action and domain audit agree. Its
// header decision timestamps are written AFTER the shared approval finishes.
export function certificationRejectionReleases(input: Readonly<{
  decision: Decision|null; companyId:string; approvalInstanceId:string;
  completedAt:Date|null; makerId:string|null; submittedBy:string|null;
  rejectedBy:string|null; rejectedAt:Date|null; decidedAt:Date|null;
  approvedBy:string|null; approvedAt:Date|null; reversedAt:Date|null;
  audits:readonly Readonly<{actorUserId:string;actorCompanyId:string;occurredAt:Date;newValues:unknown}>[];
}>):boolean {
  const d=input.decision;
  return !!d&&!!input.makerId&&!!input.submittedBy&&
    d.actorId!==input.makerId&&d.actorId!==input.submittedBy&&
    d.actorId===input.rejectedBy&&time(d.actionAt)<=time(input.completedAt)&&
    time(input.completedAt)<=time(input.rejectedAt)&&
    time(input.decidedAt)===time(input.rejectedAt)&&
    input.approvedBy===null&&input.approvedAt===null&&input.reversedAt===null&&
    poRejectionReleases(input);
}

// An APPROVED PO keeps its approval instance approved on cancellation. A
// generic CANCEL audit alone therefore cannot establish independent PUR10
// authority. Reconcile the immutable case chain, exact source and supplier
// attestation before treating that commitment as released. Do not resolve
// historical events against today's named-actor configuration.
type ReviewedCancellation = Readonly<{
  companyId: string; projectId: string; orderId: string; poNumber: string;
  revisionNo: number;
  events: readonly Readonly<{ id: string; action: string; actorUserId: string;
    actorCompanyId: string; newValues: unknown }>[];
}>;
function reviewedCancellationMatches(input: ReviewedCancellation | undefined,
  cancelledBy: string, cancelledAt: Date, reason: string): boolean {
  if (!input || input.events.length !== 4 || !input.companyId || !input.projectId ||
      !input.orderId || !input.poNumber || !Number.isSafeInteger(input.revisionNo) || input.revisionNo < 0 ||
      new Set(input.events.map(e=>e.id)).size !== 4) return false;
  const actions = ['PROPOSE','PM_FORWARD','BEN_APPROVE','FINALIZE'];
  const statuses = ['PM_PENDING','BEN_PENDING','BEN_APPROVED','FINALIZED'];
  const byAction = actions.map(action=>input.events.find(e=>e.action===action));
  if (byAction.some(e=>!e)) return false;
  const [maker,pm,ben,final] = byAction as [ReviewedCancellation['events'][number],ReviewedCancellation['events'][number],ReviewedCancellation['events'][number],ReviewedCancellation['events'][number]];
  if (!maker.actorUserId || !pm.actorUserId || !ben.actorUserId ||
      new Set([maker.actorUserId,pm.actorUserId,ben.actorUserId]).size!==3 ||
      ben.actorUserId!==cancelledBy || final.actorUserId!==cancelledBy) return false;
  let caseId: unknown, reviewedAt: unknown, previous: string|null = null;
  for (const [index,event] of [maker,pm,ben,final].entries()) {
    const values=event.newValues;
    if (!event.id || event.actorCompanyId!==input.companyId || !values ||
        typeof values!=='object' || Array.isArray(values)) return false;
    const v=values as Record<string,unknown>;
    if (index===0) {caseId=v.caseId; reviewedAt=v.orderUpdatedAt;}
    if (!uuid(caseId) || typeof reviewedAt!=='string' ||
        !Number.isFinite(Date.parse(reviewedAt)) || new Date(reviewedAt).toISOString()!==reviewedAt || Date.parse(reviewedAt)>time(cancelledAt) ||
        v.caseId!==caseId || v.orderUpdatedAt!==reviewedAt || v.companyId!==input.companyId ||
        v.projectId!==input.projectId || v.orderId!==input.orderId || v.poNumber!==input.poNumber ||
        v.revisionNo!==input.revisionNo || v.version!==index+1 || v.previousEventId!==previous ||
        v.status!==statuses[index] || v.makerUserId!==maker.actorUserId ||
        v.pmUserId!==(index===0?null:pm.actorUserId) ||
        v.benUserId!==(index<2?null:ben.actorUserId) ||
        v.effect!==(index===3?'PO_CANCELLED':'NO_PO_CHANGE')) return false;
    if (index===3) {
      const evidence=v.supplierAgreementEvidence;
      if (v.poCancelled!==true || v.financePosted!==false || v.supplierAgreed!==true ||
          v.noDepositOrPenalty!==true || v.noDeliveryOrInvoice!==true ||
          typeof evidence!=='string' || evidence.trim()!==evidence || evidence.length<10 || evidence.length>1200 ||
          reason!=='PUR10 verified Ben cancellation; supplier evidence: '+evidence) return false;
    }
    previous=event.id;
  }
  return true;
}

export function poCancellationReleases(input: Readonly<{
  state: string; cancelledBy: string | null; cancelledAt: Date | null; reason: string | null;
  decision: Decision | null;
  audits: readonly Readonly<{ actorUserId: string | null; oldValues: unknown; newValues: unknown }>[];
  reviewedCase?: ReviewedCancellation;
}>): boolean {
  const a = input.audits[0];
  if (input.audits.length !== 1 || !a || !input.cancelledBy || !input.reason?.trim() ||
      !Number.isFinite(time(input.cancelledAt)) || a.actorUserId !== input.cancelledBy ||
      !a.oldValues || typeof a.oldValues !== 'object' || Array.isArray(a.oldValues) ||
      !a.newValues || typeof a.newValues !== 'object' || Array.isArray(a.newValues)) return false;
  const old = a.oldValues as Record<string, unknown>, next = a.newValues as Record<string, unknown>;
  const expectedState = input.state === 'CANCELLED' ? 'SUBMITTED' : input.state;
  if (old.lifecycleState !== expectedState || next.lifecycleState !== 'CANCELLED' ||
      next.cancelledAt !== input.cancelledAt!.toISOString() || next.cancellationReason !== input.reason) return false;
  if (input.state === 'APPROVED') return input.decision === null &&
    reviewedCancellationMatches(input.reviewedCase,input.cancelledBy,input.cancelledAt!,input.reason);
  return input.state === 'CANCELLED' && !!input.decision && input.decision.action === 'CANCEL' &&
    input.decision.actorId === input.cancelledBy && time(input.decision.actionAt) <= time(input.cancelledAt);
}
