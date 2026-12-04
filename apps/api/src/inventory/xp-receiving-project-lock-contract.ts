// Existing receiving locks serialize custody operations, not spending or
// visibility. Multiple awards in one Project are normal; lock it once.
type Tx={$queryRaw<T>(query:TemplateStringsArray,...values:unknown[]):PromiseLike<T>};
type Context=Readonly<{tx:Tx;auth:{companyId:string;userId:string;sessionId:string};epoch:bigint}>;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export class XpReceivingScopeError extends Error {}
export class XpReceivingContentionError extends Error {}
const deny=():never=>{throw new XpReceivingScopeError('XP_ROOT_PROJECT_SCOPE_REQUIRED');};
export async function acquireXpReceivingProjects(context:Context,projectIds:readonly string[]):Promise<readonly string[]>{
 const {tx,epoch}=context,{companyId,userId,sessionId}=context.auth;
 const canonical=()=>[...new Set(projectIds)].sort();
 const projects=Object.freeze(canonical());
 if(!uuid.test(companyId)||!uuid.test(userId)||!uuid.test(sessionId)||typeof epoch!=='bigint'||epoch<0n||!projects.length||projects.some(id=>!uuid.test(id)))deny();
 const unchanged=()=>{
  const current=canonical();
  if(context.tx!==tx||context.epoch!==epoch||context.auth.companyId!==companyId||context.auth.userId!==userId||context.auth.sessionId!==sessionId||
   current.length!==projects.length||current.some((id,i)=>id!==projects[i]))deny();
 };
 for(const projectId of projects){
  unchanged();
  const rows=await tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(${'receiving-project:'+projectId},0)) AS acquired`;
  unchanged();
  if(rows.length!==1||rows[0]?.acquired!==true)throw new XpReceivingContentionError('XP_ROOT_RETRY');
 }
 return projects;
}
