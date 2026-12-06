// Read-only preparation; never authorizes a batch or changes a Payment.
export type RunPayment = { id: string; companyId: string; projectId: string; paymentNumber: string; paymentDirection: string; state: string; amount: string; currencyCode: string; updatedAt: string; approvalInstanceId: string | null; cancelledAt: string | null };
export type RunSelection = { id: string; revision: string };
const minor = (value: string) => /^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(value) ? BigInt(value.split('.')[0]!) * 100n + BigInt((value.split('.')[1] ?? '').padEnd(2, '0')) : null;
export const paymentRunRevision = (p: RunPayment) => JSON.stringify([p.id,p.companyId,p.projectId,p.paymentNumber,p.paymentDirection,p.state,p.amount,p.currencyCode,p.updatedAt,p.approvalInstanceId,p.cancelledAt]);
export function paymentRunEligible(p: RunPayment, projectId: string) {
  const amount = minor(p.amount);
  return Boolean(projectId && p.projectId === projectId && p.companyId && p.id && p.updatedAt && p.paymentDirection === 'OUTBOUND' && p.currencyCode === 'THB' && amount !== null && amount > 0n && p.cancelledAt === null && ((p.state === 'DRAFT' && p.approvalInstanceId === null) || (p.state === 'SUBMITTED' && p.approvalInstanceId)));
}
export function preparePaymentRun(projectId: string, rows: readonly RunPayment[], selection: readonly RunSelection[]) {
  const hold = (reason: string) => ({ status: 'HOLD' as const, reason, draftCount: 0, submittedCount: 0, draftSatang: '0', submittedSatang: '0', rows: [] as RunPayment[] });
  if (!projectId || rows.length > 10000 || selection.length > 10000) return hold('SCOPE_OR_LIMIT');
  const indexed = new Map<string, RunPayment>();
  for (const row of rows) {
    if (!row.id || row.projectId !== projectId || !row.companyId || indexed.has(row.id)) return hold('SOURCE_SCOPE_OR_DUPLICATE');
    indexed.set(row.id, row);
  }
  if (new Set(rows.map(row => row.companyId)).size > 1) return hold('SOURCE_SCOPE_OR_DUPLICATE');
  const seen = new Set<string>(); const selected: RunPayment[] = [];
  let draftCount = 0, submittedCount = 0, draft = 0n, submitted = 0n;
  for (const pin of selection) {
    if (seen.has(pin.id)) return hold('DUPLICATE_SELECTION');
    seen.add(pin.id);
    const row = indexed.get(pin.id);
    if (!row || !paymentRunEligible(row, projectId) || paymentRunRevision(row) !== pin.revision) return hold('SELECTION_STALE_OR_INELIGIBLE');
    selected.push(row);
    if (row.state === 'DRAFT') { draftCount++; draft += minor(row.amount)!; }
    else { submittedCount++; submitted += minor(row.amount)!; }
  }
  return { status: 'PREVIEW_ONLY' as const, reason: '', draftCount, submittedCount, draftSatang: draft.toString(), submittedSatang: submitted.toString(), rows: selected };
}
export function formatRunSatang(satang: string) {
  const s = satang.padStart(3, '0'); return s.slice(0, -2) + '.' + s.slice(-2);
}

export type ReviewedRunMember = { projectId:string; paymentId:string; expectedReviewPin:string; paymentNumber:string; amount:string; revision:string };
// New commands must still match the reviewed draft headers. An exact outstanding
// command may be replayed after its members changed state; the server compares
// the original review pins and action key atomically. Never refresh those pins here.
export function reviewedRunCommand(projectId:string,rows:readonly RunPayment[]|undefined,members:readonly ReviewedRunMember[],workflowCode:string,workflows:readonly {workflowCode:string}[]|undefined,pendingKeys:ReadonlyMap<string,string>){
  if(!rows||!workflows||!workflowCode||!workflows.some(w=>w.workflowCode===workflowCode)||!members.length||members.length>25||members.some(m=>m.projectId!==projectId||!m.paymentId||!(/^[a-f0-9]{64}$/).test(m.expectedReviewPin)))return null;
  if(preparePaymentRun(projectId,rows,[]).status==='HOLD'||new Set(members.map(m=>m.paymentId)).size!==members.length)return null;
  const payload=members.map(m=>({paymentId:m.paymentId,expectedReviewPin:m.expectedReviewPin})).sort((a,b)=>a.paymentId.localeCompare(b.paymentId));
  const signature=JSON.stringify(['run-submit',projectId,workflowCode,payload]);
  if(pendingKeys.has(signature)){
    if(members.some(m=>!rows.some(r=>r.id===m.paymentId&&r.paymentDirection==='OUTBOUND'&&r.currencyCode==='THB')))return null;
    return {signature,members:payload,kind:'RETRY' as const,draftSatang:null};
  }
  const prepared=preparePaymentRun(projectId,rows,members.map(m=>({id:m.paymentId,revision:m.revision})));
  if(prepared.status!=='PREVIEW_ONLY'||prepared.draftCount!==members.length||members.some(m=>!prepared.rows.some(r=>r.id===m.paymentId&&r.paymentNumber===m.paymentNumber&&r.amount===m.amount)))return null;
  return {signature,members:payload,kind:'NEW' as const,draftSatang:prepared.draftSatang};
}

// Do not consume the outstanding command key until the returned canonical
// member set has been checked. A malformed success response is uncertain.
export function assertReviewedRunReceipt(raw:unknown,projectId:string,companyId:string,workflowCode:string,members:readonly ReviewedRunMember[]):void{
 const invalid=():never=>{throw Error('PAYMENT_RUN_RESPONSE_INVALID');};
 const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
 if(!projectId||!companyId||!workflowCode||!members.length||members.length>25||!object(raw)||!object(raw.data)||typeof raw.data.replayed!=='boolean'||!Array.isArray(raw.data.rows)||raw.data.rows.length!==members.length)return invalid();
 const expected=new Map(members.map(m=>[m.paymentId,m]));const approvals=new Set<string>();
 if(expected.size!==members.length||members.some(m=>m.projectId!==projectId))return invalid();
 for(const r of raw.data.rows){
  if(!object(r)||typeof r.id!=='string'||!expected.has(r.id)||r.projectId!==projectId||r.companyId!==companyId||r.paymentDirection!=='OUTBOUND'||r.currencyCode!=='THB'||typeof r.amount!=='string'||typeof r.approvalInstanceId!=='string'||!r.approvalInstanceId||approvals.has(r.approvalInstanceId)||!object(r.approvalInstance)||r.approvalInstance.id!==r.approvalInstanceId||!object(r.approvalInstance.workflow)||r.approvalInstance.workflow.workflowCode!==workflowCode)return invalid();
  const m=expected.get(r.id)!;
  if(r.paymentNumber!==m.paymentNumber||minor(r.amount)===null||minor(r.amount)!==minor(m.amount)||typeof r.state!=='string'||(raw.data.replayed?!['SUBMITTED','APPROVED','REJECTED','CANCELLED'].includes(r.state):r.state!=='SUBMITTED'))return invalid();
  expected.delete(r.id);approvals.add(r.approvalInstanceId);
 }
 if(expected.size)return invalid();
}
