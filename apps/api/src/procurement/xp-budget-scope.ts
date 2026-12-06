// Held diagnostic scope discovery, before any budget/family lock or amount read.
// Scope is the transitive union of persisted PO family allocations, not a
// proposed spending policy. Disconnected Projects are never added by callers.
type Tx={$queryRaw<T>(sql:TemplateStringsArray,...values:unknown[]):PromiseLike<T>};
type Context<T extends Tx>=Readonly<{tx:T;auth:{companyId:string;permissions:readonly string[]};epoch:bigint}>;
type Row=Readonly<{orderId:string;companyId:string;poNumber:string;scopeKind:string;projectId:string|null;lineId:string|null;allocationCompanyId:string|null;allocationProjectId:string|null}>;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hold=():never=>{throw Error('XP_BUDGET_SCOPE_HOLD');};
export async function discoverXpBudgetScope<T extends Tx>(context:Context<T>,orderId:string,checkScope:(tx:T,ids:readonly string[])=>Promise<boolean>){
 const {tx,auth,epoch}=context;
 if(typeof epoch!=='bigint'||epoch<0n||!uuid.test(auth.companyId)||!uuid.test(orderId)||
   !['budget.cost.full_view','procurement.po.view'].every(p=>auth.permissions.includes(p)))hold();
 let known:string[]=[];
 for(;;){
  const rows=await tx.$queryRaw<Row[]>`
   WITH families AS (
    SELECT DISTINCT p.po_number FROM public.purchase_orders p
    WHERE p.company_id=${auth.companyId}::uuid AND (p.id=${orderId}::uuid OR
     p.project_id::text=ANY(string_to_array(${known.join(',')},',')) OR EXISTS(
      SELECT 1 FROM public.purchase_order_lines l WHERE l.purchase_order_id=p.id AND
       l.allocation_project_id::text=ANY(string_to_array(${known.join(',')},','))))
   ) SELECT p.id AS "orderId",p.company_id AS "companyId",p.po_number AS "poNumber",
    p.scope_kind::text AS "scopeKind",p.project_id AS "projectId",l.id AS "lineId",
    l.allocation_company_id AS "allocationCompanyId",l.allocation_project_id AS "allocationProjectId"
   FROM public.purchase_orders p JOIN families f ON f.po_number=p.po_number
   LEFT JOIN public.purchase_order_lines l ON l.purchase_order_id=p.id
   WHERE p.company_id=${auth.companyId}::uuid ORDER BY p.id,l.id`;
  if(!rows.some(r=>r.orderId===orderId))hold();
  const projects=new Set<string>(),lines=new Set<string>();
  const shapes=new Map<string,string>();
  for(const r of rows){
   if(r.companyId!==auth.companyId||!uuid.test(r.orderId)||!r.poNumber||!r.lineId||!uuid.test(r.lineId)||lines.has(r.lineId))return hold();
   lines.add(r.lineId);
   const shape=JSON.stringify([r.poNumber,r.scopeKind,r.projectId]);
   if(shapes.has(r.orderId)&&shapes.get(r.orderId)!==shape)hold();shapes.set(r.orderId,shape);
   const pid=r.scopeKind==='SINGLE_PROJECT'&&r.allocationCompanyId===null&&r.allocationProjectId===null?r.projectId:
    r.scopeKind==='CONSOLIDATED'&&r.projectId===null&&r.allocationCompanyId===auth.companyId?r.allocationProjectId:null;
   if(!pid||!uuid.test(pid))return hold();projects.add(pid);
  }
  const next=[...projects].sort();
  if(!next.length||known.some(id=>!projects.has(id))||await checkScope(tx,next)!==true)hold();
  // Monotone closure over finite persisted rows in the same snapshot. No late
  // lock expansion: caller acquires the final exact scope once after discovery.
  if(next.length===known.length)return next;
  known=next;
 }
}
