// Read-only projection of the existing atomic submission receipt, not a bank run.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const fail = (): never => { throw Error('PAYMENT_RUN_EVIDENCE_INVALID'); };
const shape = (v: unknown, keys: string[]): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
export type RunAudit = { actionKey: string; workflowCode: string; members: {paymentId:string;approvalInstanceId:string}[] };
export function parseRunAudit(value: unknown): RunAudit {
  if (!shape(value,['actionKey','workflowCode','members']) || typeof value.actionKey !== 'string' || !value.actionKey.trim() || value.actionKey.length>120 || typeof value.workflowCode !== 'string' || !value.workflowCode.trim() || value.workflowCode.length>80 || !Array.isArray(value.members) || value.members.length<1 || value.members.length>25) return fail();
  const members: RunAudit['members'] = [];
  for (const m of value.members) {
    if (!shape(m,['paymentId','approvalInstanceId']) || typeof m.paymentId !== 'string' || !uuid.test(m.paymentId) || typeof m.approvalInstanceId !== 'string' || !uuid.test(m.approvalInstanceId)) return fail();
    members.push({paymentId:m.paymentId,approvalInstanceId:m.approvalInstanceId});
  }
  if (new Set(members.map(m=>m.paymentId)).size!==members.length || new Set(members.map(m=>m.approvalInstanceId)).size!==members.length) return fail();
  return {actionKey:value.actionKey,workflowCode:value.workflowCode,members};
}
export type RunReadRow = {id:string;companyId:string;projectId:string;paymentNumber:string;paymentDirection:string;currencyCode:string;amount:{toString():string};state:string;approvalInstanceId:string|null;submittedByUserId:string|null;approvalInstance:{companyId:string;entityType:string;entityId:string;workflow:{workflowCode:string}}|null};
export function projectRunReadback(companyId:string,projectId:string,actorId:string,audit:RunAudit,rows:readonly RunReadRow[]) {
  if(rows.length!==audit.members.length || new Set(rows.map(r=>r.id)).size!==rows.length) return fail();
  const indexed=new Map(rows.map(r=>[r.id,r]));
  return audit.members.map(member=>{
    const row=indexed.get(member.paymentId);
    if(!row || row.companyId!==companyId || row.projectId!==projectId || row.paymentDirection!=='OUTBOUND' || row.currencyCode!=='THB' || row.submittedByUserId!==actorId || row.approvalInstanceId!==member.approvalInstanceId || !row.approvalInstance || row.approvalInstance.companyId!==companyId || row.approvalInstance.entityType!=='PAYMENT' || row.approvalInstance.entityId!==row.id || row.approvalInstance.workflow.workflowCode!==audit.workflowCode || !['SUBMITTED','APPROVED','REJECTED','CANCELLED'].includes(row.state)) return fail();
    const amount=row.amount.toString();
    if(!/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/.test(amount) || !/[1-9]/.test(amount)) return fail();
    return {paymentId:row.id,paymentNumber:row.paymentNumber,amount,currencyCode:'THB' as const,state:row.state};
  });
}
