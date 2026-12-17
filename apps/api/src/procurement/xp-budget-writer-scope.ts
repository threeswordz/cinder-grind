// Held coordinator glue. Only usable on the owned disposable guard fixture.
// The caller owns the first Company authority fence, canonical scope discovery,
// the outer Serializable transaction and full rollback. No domain mutation or
// spending decision is admitted by this result.
import { prepareHeldProtectedBudget } from './xp-budget-protected-preflight';

type Tx = { $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T> };
type Context<T extends Tx> = Readonly<{tx:T;auth:{companyId:string;permissions:readonly string[]};epoch:bigint}>;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hold=():never=>{throw Error('XP_BUDGET_WRITER_SCOPE_HOLD');};
const same=(a:unknown,b:readonly string[]):a is readonly string[]=>Array.isArray(a)&&a.length===b.length&&a.every((id,i)=>id===b[i]);

export async function openHeldBudgetWriterScope<T extends Tx,E>(
 context:Context<T>,completeProjectIds:readonly string[],
 checkScope:(tx:T,ids:readonly string[])=>Promise<boolean>,
 readEvidence:(tx:T,ids:readonly string[])=>Promise<{affectedProjectIds:readonly string[];value:E}>
){
 const {tx,epoch}=context, companyId=context.auth.companyId;
 const ids=Object.freeze([...completeProjectIds].sort());
 if(!uuid.test(companyId)||!ids.length||ids.some(id=>!uuid.test(id))||new Set(ids).size!==ids.length)hold();
 const unchanged=()=>{
  if(context.tx!==tx||context.epoch!==epoch||context.auth.companyId!==companyId||
   !context.auth.permissions.includes('budget.cost.full_view')||!same([...completeProjectIds].sort(),ids))hold();
 };
 unchanged();
 // Reuse sorted scope, advisory locks, CAS, exact evidence and readback; do
 // not rebuild a second fence or grant budget visibility to other writers.
 const prepared=await prepareHeldProtectedBudget(context,completeProjectIds,checkScope,readEvidence);
 unchanged();
 if(!same(prepared.lockedProjectIds,ids)||prepared.advanced.length!==ids.length||
   prepared.advanced.some((pin,i)=>pin.companyId!==companyId||pin.projectId!==ids[i]))hold();
 const rows=await tx.$queryRaw<unknown>`
 SELECT "companyId", "projectIds", "transactionId"
 FROM public.xp_budget_writer_scope_open(${companyId}::uuid,string_to_array(${ids.join(',')},',')::uuid[])
 `;
 unchanged();
 if(!Array.isArray(rows)||rows.length!==1||!rows[0]||rows[0].companyId!==companyId||
  !same(rows[0].projectIds,ids)||typeof rows[0].transactionId!=='string'||
  !/^[1-9][0-9]{0,19}$/.test(rows[0].transactionId)||BigInt(rows[0].transactionId)>18446744073709551615n)hold();
 return Object.freeze({...prepared,writerFenceOpened:true as const,transactionId:rows[0].transactionId as string,
  runtimeAdmission:false as const,completeBudgetAvailability:false as const});
}
