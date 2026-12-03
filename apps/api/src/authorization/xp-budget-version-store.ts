// Held Coordinator adapter for the protected Project version-store candidate.
// Caller owns the first Company authority fence, complete Project locks and
// Serializable transaction. No runtime grant or domain writer is admitted.
type VersionPin = Readonly<{companyId:string;projectId:string;version:bigint}>;
type QueryTx = { $queryRaw<T = unknown>(query:TemplateStringsArray,...values:unknown[]):PromiseLike<T> };
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const max=9223372036854775807n;
const hold=():never=>{throw Error('XP_BUDGET_VERSION_STORE_HOLD');};
function exactRow(rows:unknown,companyId:string,projectId:string,expected?:bigint):VersionPin {
 if(!Array.isArray(rows)||rows.length!==1) return hold();
 const r=rows[0];
 if(!r||r.companyId!==companyId||r.projectId!==projectId||typeof r.version!=='bigint'||r.version<0n||r.version>max||(expected!==undefined&&r.version!==expected))return hold();
 return Object.freeze({companyId,projectId,version:r.version});
}
export const heldXpBudgetVersionStore=Object.freeze({
 async readPins(tx:QueryTx,companyId:string,projectIds:readonly string[]):Promise<readonly VersionPin[]> {
  const ids=Object.freeze([...projectIds]);
  if(!uuid.test(companyId)||!ids.length||ids.some(id=>!uuid.test(id))||new Set(ids).size!==ids.length||ids.some((id,i)=>i>0&&id<ids[i-1]!))return hold();
  const pins:VersionPin[]=[];
  for(const id of ids){
   const rows=await tx.$queryRaw<unknown>`SELECT "companyId","projectId",version FROM public.xp_project_budget_version_read(${companyId}::uuid,${id}::uuid)`;
   pins.push(exactRow(rows,companyId,id));
  }
  return Object.freeze(pins);
 },
 async advance(tx:QueryTx,pin:VersionPin):Promise<readonly VersionPin[]> {
  const {companyId,projectId,version}=pin;
  if(!uuid.test(companyId)||!uuid.test(projectId)||typeof version!=='bigint'||version<0n||version>=max)return hold();
  const rows=await tx.$queryRaw<unknown>`SELECT "companyId","projectId",version FROM public.xp_project_budget_version_advance(${companyId}::uuid,${projectId}::uuid,${version}::bigint)`;
  if(Array.isArray(rows)&&rows.length===0)return Object.freeze([]);
  return Object.freeze([exactRow(rows,companyId,projectId,version+1n)]);
 },
});
