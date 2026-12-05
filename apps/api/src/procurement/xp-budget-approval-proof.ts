// Historical decision ancestry only, not a re-evaluation of current roles,
// workflow activation, thresholds or the existing Cost BOQ exception.
export type XpApprovalPin=Readonly<{entityType:'PURCHASE_ORDER'|'BUDGET_REVISION';entityId:string;approvalInstanceId:string}>;
type Row=Readonly<{id:string;companyId:string;entityType:string;entityId:string;approvalState:string;completedAt:Date|null;
 approvalWorkflowId:string;currentStepNo:number;workflowCompanyId:string;workflowEntityType:string;
 actionId:string|null;actionInstanceId:string|null;action:string|null;actionAt:Date|null;actorCompanyId:string|null;
 stepWorkflowId:string|null;stepNo:number|null;actorId:string|null;stepId:string|null;withinDecisionWindow:boolean|null}>;
type Tx={$queryRaw<T>(query:TemplateStringsArray,...values:unknown[]):PromiseLike<T>};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const date=(v:unknown)=>v instanceof Date&&Number.isFinite(v.getTime());
const hold=():never=>{throw Error('XP_BUDGET_APPROVAL_PROOF_HOLD');};
// Require persisted terminal decision evidence for every selected source, even
// a cancelled approved head. No fallback to an earlier revision if malformed.
// Caller has already authorized all source Projects in the same fenced tx.
export async function assertXpBudgetTerminalApprovals(tx:Tx,companyId:string,pins:readonly XpApprovalPin[]){
 if(!uuid.test(companyId)||!pins.length)hold();
 const expected=new Map<string,XpApprovalPin>();const entities=new Set<string>();
 for(const pin of pins){
  if(!['PURCHASE_ORDER','BUDGET_REVISION'].includes(pin.entityType)||!uuid.test(pin.entityId)||!uuid.test(pin.approvalInstanceId)||
   expected.has(pin.approvalInstanceId)||entities.has(pin.entityId))hold();
  expected.set(pin.approvalInstanceId,pin);entities.add(pin.entityId);
 }
 const ids=[...expected.keys()].sort().join(',');
 const rows=await tx.$queryRaw<Row[]>`
  SELECT i.id,i.company_id AS "companyId",i.entity_type AS "entityType",i.entity_id AS "entityId",
   i.approval_state AS "approvalState",i.completed_at AS "completedAt",i.approval_workflow_id AS "approvalWorkflowId",i.current_step_no AS "currentStepNo",
   w.company_id AS "workflowCompanyId",w.entity_type AS "workflowEntityType",a.id AS "actionId",a.approval_instance_id AS "actionInstanceId",
   a.action,a.action_at AS "actionAt",u.company_id AS "actorCompanyId",s.approval_workflow_id AS "stepWorkflowId",s.step_no AS "stepNo",
   a.action_by_user_id AS "actorId",s.id AS "stepId",(i.started_at <= a.action_at AND a.action_at <= i.completed_at) AS "withinDecisionWindow"
  FROM public.approval_instances i JOIN public.approval_workflows w ON w.id=i.approval_workflow_id
  LEFT JOIN public.approval_actions a ON a.approval_instance_id=i.id
  LEFT JOIN public.approval_steps s ON s.id=a.approval_step_id LEFT JOIN public.users u ON u.id=a.action_by_user_id
  WHERE i.company_id=${companyId}::uuid AND i.id::text=ANY(string_to_array(${ids},',')) ORDER BY i.id,a.id`;
 const terminal=new Set<string>(),actions=new Set<string>(),actorSteps=new Set<string>();
 const stepIds=new Map<string,string>(),headers=new Map<string,string>();
 for(const row of rows){
  const pin=expected.get(row.id);
  if(!pin||row.companyId!==companyId||row.entityType!==pin.entityType||row.entityId!==pin.entityId||row.approvalState!=='APPROVED'||!date(row.completedAt)||
   !uuid.test(row.approvalWorkflowId)||row.workflowCompanyId!==companyId||row.workflowEntityType!==pin.entityType||
   !Number.isSafeInteger(row.currentStepNo)||row.currentStepNo<1||!row.actionId||!uuid.test(row.actionId)||actions.has(row.actionId)||
   row.actionInstanceId!==row.id||row.actorCompanyId!==companyId||row.stepWorkflowId!==row.approvalWorkflowId||!date(row.actionAt)||
   row.action!=='APPROVE'||row.stepNo===null||!Number.isSafeInteger(row.stepNo)||row.stepNo<1||row.stepNo>row.currentStepNo||
   !row.actorId||!uuid.test(row.actorId)||!row.stepId||!uuid.test(row.stepId)||row.withinDecisionWindow!==true) return hold();
  const header=JSON.stringify([row.approvalWorkflowId,row.currentStepNo,row.completedAt]);
  if(headers.has(row.id)&&headers.get(row.id)!==header)hold();headers.set(row.id,header);
  const step=JSON.stringify([row.approvalWorkflowId,row.stepNo]);
  if(stepIds.has(step)&&stepIds.get(step)!==row.stepId)hold();stepIds.set(step,row.stepId);
  const actorStep=JSON.stringify([row.id,row.stepId,row.actorId]);
  if(actorSteps.has(actorStep))hold();actorSteps.add(actorStep);
  actions.add(row.actionId);
  if(row.stepNo===row.currentStepNo)terminal.add(row.id);
 }
 if(terminal.size!==expected.size)hold();
 return {verifiedApprovalIds:[...terminal].sort(),runtimeAdmission:false as const};
}
