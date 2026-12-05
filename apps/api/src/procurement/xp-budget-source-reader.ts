import {selectXpBudgetSources} from './xp-budget-sources';
import type {Approval,BudgetRevision,PoRevision} from './xp-budget-sources';

// A Prisma transaction satisfies this narrow structural contract. No root-client
// fallback: the caller supplies the existing first-fenced Serializable context.
export type XpBudgetSourceTx = {$queryRaw<T>(query:TemplateStringsArray,...values:unknown[]):PromiseLike<T>};
type Context<T extends XpBudgetSourceTx> = Readonly<{tx:T;auth:{companyId:string;permissions:readonly string[]};epoch:bigint}>;
type ScopeCheck<T extends XpBudgetSourceTx> = (tx:T,ids:readonly string[])=>Promise<boolean>;
type RawApproval = Omit<Approval,'completedAt'>&{completedAt:string|null};
type RawBudget = Omit<BudgetRevision,'approvalInstance'>&{approvalInstance:RawApproval|null};
type RawPo = Omit<PoRevision,'approvalInstance'>&{approvalInstance:RawApproval|null};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hold=():never=>{throw new Error('XP_BUDGET_SOURCE_HOLD');};
const approval=(a:RawApproval|null):Approval|null=>a&&({...a,completedAt:a.completedAt===null?null:new Date(a.completedAt)});

// This helper does not provide a shared writer fence. The existing authority
// fence authenticates the actor; future budget reservations must coordinate ALL
// commitment writers. Do not use this snapshot as proof of spendable headroom.
export async function readXpBudgetSources<T extends XpBudgetSourceTx>(context:Context<T>,projectIds:readonly string[],checkScope:ScopeCheck<T>){
 const {tx,auth,epoch}=context;
 const ids=[...projectIds].sort();
 if(typeof epoch!=='bigint'||epoch<0n||!uuid.test(auth.companyId)||!auth.permissions.includes('budget.cost.full_view')||
   !ids.length||ids.some(id=>!uuid.test(id))||new Set(ids).size!==ids.length)hold();
 if(await checkScope(tx,ids)!==true)hold();
 const joined=ids.join(',');
 const budgets=await tx.$queryRaw<RawBudget[]>`
 SELECT b.id,b.company_id AS "companyId",b.project_id AS "projectId",b.revision_no AS "revisionNo",
  b.currency_code AS "currencyCode",b.approval_instance_id AS "approvalInstanceId",
  jsonb_build_object('id',a.id,'companyId',a.company_id,'entityType',a.entity_type,'entityId',a.entity_id,
   'approvalState',a.approval_state,'completedAt',a.completed_at) AS "approvalInstance",
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id',l.id,'amount',l.amount::text,'wbsId',l.wbs_id,'costCodeId',l.cost_code_id) ORDER BY l.id)
   FROM public.budget_revision_lines l WHERE l.budget_revision_id=b.id),'[]'::jsonb) AS lines
 FROM public.budget_revisions b JOIN public.approval_instances a ON a.id=b.approval_instance_id
 WHERE b.company_id=${auth.companyId}::uuid AND b.project_id::text=ANY(string_to_array(${joined},','))
 AND a.approval_state='APPROVED' ORDER BY b.project_id,b.revision_no`;
 // Discover families from ANY persisted revision, not just the current selected
 // Project. Then read every approved member, including a cancelled successor.
 const orders=await tx.$queryRaw<RawPo[]>`
 WITH families AS (
  SELECT DISTINCT p.po_number FROM public.purchase_orders p
  WHERE p.company_id=${auth.companyId}::uuid AND
    (p.project_id::text=ANY(string_to_array(${joined},',')) OR EXISTS(
     SELECT 1 FROM public.purchase_order_lines l WHERE l.purchase_order_id=p.id AND
       l.allocation_project_id::text=ANY(string_to_array(${joined},','))))
 )
 SELECT p.id,p.company_id AS "companyId",p.po_number AS "poNumber",p.revision_no AS "revisionNo",
  p.project_id AS "projectId",p.scope_kind::text AS "scopeKind",p.currency_code AS "currencyCode",
  p.cancelled_at AS "cancelledAt",p.approval_instance_id AS "approvalInstanceId",
  jsonb_build_object('id',a.id,'companyId',a.company_id,'entityType',a.entity_type,'entityId',a.entity_id,
   'approvalState',a.approval_state,'completedAt',a.completed_at) AS "approvalInstance",
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id',l.id,'amount',l.amount::text,'wbsId',l.wbs_id,'costCodeId',l.cost_code_id,
    'allocationCompanyId',l.allocation_company_id,'allocationProjectId',l.allocation_project_id,'quotationAwardId',l.quotation_award_id) ORDER BY l.id)
   FROM public.purchase_order_lines l WHERE l.purchase_order_id=p.id),'[]'::jsonb) AS lines
 FROM public.purchase_orders p JOIN families f ON f.po_number=p.po_number
 JOIN public.approval_instances a ON a.id=p.approval_instance_id
 WHERE p.company_id=${auth.companyId}::uuid AND a.approval_state='APPROVED'
 ORDER BY p.po_number,p.revision_no`;
 const snapshot=selectXpBudgetSources(auth.companyId,ids,budgets.map(b=>({...b,approvalInstance:approval(b.approvalInstance)})),
  orders.map(p=>({...p,approvalInstance:approval(p.approvalInstance)})));
 const union=[...new Set([...ids,...snapshot.affectedProjectIds])].sort();
 // No hidden historical allocation or cross-Project value escapes the boundary.
 if(union.some(id=>!uuid.test(id))||await checkScope(tx,union)!==true)hold();
 return snapshot;
}
