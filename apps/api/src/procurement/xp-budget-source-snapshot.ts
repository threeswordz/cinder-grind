import type {PrismaService} from '../prisma/prisma.service';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {readXpBudgetSources} from './xp-budget-source-reader';
import {summarizeXpBudgetSources} from './xp-budget-source-totals';
import {withXpBudgetConsumptionLocks} from './xp-budget-consumption-lock';
import {bindXpPoFamily} from './xp-po-lifecycle';
import {buildXpBudgetCandidate} from './xp-budget-candidate';
import {projectXpBudgetReplacement} from './xp-budget-replacement';
import {discoverXpBudgetScope} from './xp-budget-scope';
import {assertXpBudgetTerminalApprovals} from './xp-budget-approval-proof';

// Internal read-only consumer; deliberately unregistered in HTTP. The actual
// authority fence and canonical access service must both use the same tx.
export async function readXpCanonicalBudgetSnapshot(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,projectIds:readonly string[]){
 const requested=[...projectIds];
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  const snapshot=await readXpBudgetSources(context,requested,async(client,ids)=>{
   if(client!==tx)return false;
   const scope=await access.scopeWhere(auth,tx);
   const visible=await tx.project.findMany({where:{AND:[scope,{companyId:auth.companyId,isActive:true,id:{in:[...ids]}}]},select:{id:true}});
   const actual=visible.map(p=>p.id).sort();
   return actual.length===ids.length&&actual.every((id,i)=>id===ids[i]);
  });
  return {snapshot,totals:summarizeXpBudgetSources(snapshot),runtimeAdmission:false as const};
 });
}

// Separate held diagnostic entry; existing read-only snapshot remains unchanged.
// Caller supplies the complete affected scope, including historical allocation
// Projects. It cannot authorize a reservation or spending; every shared writer
// still requires the Coordinator-approved row-version fence and policy basis.
export async function readXpLockedBudgetSnapshot(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,projectIds:readonly string[]){
 const requested=[...projectIds];
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  const checkScope=async(client:typeof tx,ids:readonly string[])=>{
   if(client!==tx)return false;
   const scope=await access.scopeWhere(auth,tx);
   const visible=await tx.project.findMany({where:{AND:[scope,{companyId:auth.companyId,isActive:true,id:{in:[...ids]}}]},select:{id:true}});
   const actual=visible.map(p=>p.id).sort();
   return actual.length===ids.length&&actual.every((id,i)=>id===ids[i]);
  };
  return withXpBudgetConsumptionLocks(context,requested,checkScope,async(client,ids)=>{
   if(client!==tx)throw Error('XP_BUDGET_CONSUMPTION_HOLD');
   const snapshot=await readXpBudgetSources(context,ids,checkScope);
   return {affectedProjectIds:snapshot.affectedProjectIds,evidence:{snapshot,totals:summarizeXpBudgetSources(snapshot)}};
  });
 });
}

// Internal persisted-PO preview only. Lock the complete Project union BEFORE
// family/award locks; then rederive the actual candidate and approved source
// on the same authority-fenced tx. Do not register a route or spend from this.
export async function readXpLockedPoBudgetReplacement(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,orderId:string,projectIds:readonly string[]){
 const requested=[...projectIds];
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  if(!auth.permissions.includes('procurement.po.view'))throw Error('XP_BUDGET_CONSUMPTION_HOLD');
  const checkScope=async(client:typeof tx,ids:readonly string[])=>{
   if(client!==tx)return false;
   const scope=await access.scopeWhere(auth,tx);
   const visible=await tx.project.findMany({where:{AND:[scope,{companyId:auth.companyId,isActive:true,id:{in:[...ids]}}]},select:{id:true}});
   return JSON.stringify(visible.map(p=>p.id).sort())===JSON.stringify(ids);
  };
  const canonical=await discoverXpBudgetScope(context,orderId,checkScope);
  if(JSON.stringify([...requested].sort())!==JSON.stringify(canonical))throw Error('XP_BUDGET_SCOPE_HOLD');
  return withXpBudgetConsumptionLocks(context,canonical,checkScope,async(client,ids)=>{
   if(client!==tx)throw Error('XP_BUDGET_CONSUMPTION_HOLD');
   const bound=await bindXpPoFamily(context,access,orderId);
   const candidate=buildXpBudgetCandidate(auth.companyId,orderId,bound.family,ids);
   const snapshot=await readXpBudgetSources(context,ids,checkScope);
   await assertXpBudgetTerminalApprovals(tx,auth.companyId,[
    ...snapshot.budgets.map(b=>({entityType:'BUDGET_REVISION' as const,entityId:b.id,approvalInstanceId:b.approvalInstanceId!})),
    ...snapshot.familyHeads.map(h=>({entityType:'PURCHASE_ORDER' as const,entityId:h.orderId,approvalInstanceId:h.approvalInstanceId})),
   ]);
   return {affectedProjectIds:[...new Set([...bound.projectIds,...snapshot.affectedProjectIds])].sort(),
    evidence:projectXpBudgetReplacement(snapshot,candidate)};
  });
 });
}
