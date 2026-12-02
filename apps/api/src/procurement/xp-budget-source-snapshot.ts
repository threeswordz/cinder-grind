import type {PrismaService} from '../prisma/prisma.service';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {readXpBudgetSources} from './xp-budget-source-reader';
import {summarizeXpBudgetSources} from './xp-budget-source-totals';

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
