// Held XP budget lock protocol. All commitment writers must participate in a
// common row-version fence before this can authorize any spending. An advisory
// lock alone does not refresh an already established Serializable snapshot.
type Tx = {$queryRaw<T>(query:TemplateStringsArray,...values:unknown[]):PromiseLike<T>};
type Context<T extends Tx> = Readonly<{tx:T;auth:{companyId:string;permissions:readonly string[]};epoch:bigint}>;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hold=():never=>{throw Error('XP_BUDGET_CONSUMPTION_HOLD');};

// Call after the Company authority fence but BEFORE domain family/award locks.
// Scope must be the complete server-derived affected Project union. Never
// extend it after a budget read; restart the entire transaction instead.
export async function withXpBudgetConsumptionLocks<T extends Tx,R>(context:Context<T>,projectIds:readonly string[],
 checkScope:(tx:T,ids:readonly string[])=>Promise<boolean>,
 read:(tx:T,ids:readonly string[])=>Promise<{affectedProjectIds:readonly string[];evidence:R}>) {
 const {tx,auth,epoch}=context;
 const ids=[...projectIds].sort();
 if(typeof epoch!=='bigint'||epoch<0n||!uuid.test(auth.companyId)||!auth.permissions.includes('budget.cost.full_view')||
    !ids.length||ids.some(id=>!uuid.test(id))||new Set(ids).size!==ids.length)hold();
 if(await checkScope(tx,ids)!==true)hold();
 const isolation=await tx.$queryRaw<{transaction_isolation:string}[]>`SELECT pg_catalog.current_setting('transaction_isolation') AS transaction_isolation`;
 if(isolation.length!==1||isolation[0]?.transaction_isolation!=='serializable')hold();
 for(const id of ids){
  const key='xp-budget-consumption:v1:'+auth.companyId+':'+id;
  const rows=await tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(${key},0)) AS acquired`;
  if(rows.length!==1||rows[0]?.acquired!==true)throw Error('XP_BUDGET_CONSUMPTION_RETRY');
 }
 const result=await read(tx,ids);
 if(result.affectedProjectIds.some(id=>!ids.includes(id)))hold();
 // Evidence only. No authorization/commit/reservation or lock release here;
 // PostgreSQL owns transaction lock lifetime. The outer caller must abort on
 // any exception and must not retry within the same transaction snapshot.
 return {evidence:result.evidence,lockedProjectIds:ids,completeBudgetAvailability:false as const,runtimeAdmission:false as const};
}
