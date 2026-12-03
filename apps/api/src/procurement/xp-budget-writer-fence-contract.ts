// Candidate shared writer protocol, NOT a deployed schema or authorization.
// Coordinator must provide a durable row per Company/Project and require every
// commitment/revision writer to advance it inside its own Serializable tx.
// Each advance must be a real conditional row UPDATE, not an advisory lock,
// cached value, or SELECT-only check. Any failure must abort the outer tx.
export type XpBudgetVersionPin=Readonly<{companyId:string;projectId:string;version:bigint}>;
type Context<T>=Readonly<{tx:T;auth:{companyId:string};epoch:bigint}>;
export type XpBudgetVersionAdapter<T> = Readonly<{
 advance(tx:T,pin:XpBudgetVersionPin):Promise<readonly XpBudgetVersionPin[]>;
}>;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const maxVersion=9223372036854775807n;
const hold=():never=>{throw Error('XP_BUDGET_WRITER_FENCE_HOLD');};
export async function advanceXpBudgetWriterFence<T>(context:Context<T>,lockedProjectIds:readonly string[],pins:readonly XpBudgetVersionPin[],adapter:XpBudgetVersionAdapter<T>){
 const {tx,auth,epoch}=context;
 const ids=[...lockedProjectIds].sort();
 if(typeof epoch!=='bigint'||epoch<0n||!uuid.test(auth.companyId)||!ids.length||ids.some(id=>!uuid.test(id))||new Set(ids).size!==ids.length||pins.length!==ids.length)hold();
 const byProject=new Map<string,XpBudgetVersionPin>();
 for(const pin of pins){
  if(pin.companyId!==auth.companyId||!ids.includes(pin.projectId)||byProject.has(pin.projectId)||
    typeof pin.version!=='bigint'||pin.version<0n||pin.version>=maxVersion)hold();
  byProject.set(pin.projectId,Object.freeze({...pin}));
 }
 const advanced:XpBudgetVersionPin[]=[];
 for(const id of ids){
  const pin=byProject.get(id)!;
  const rows=await adapter.advance(tx,pin);
  if(rows.length!==1||rows[0]?.companyId!==pin.companyId||rows[0]?.projectId!==id||rows[0]?.version!==pin.version+1n)
   throw Error('XP_BUDGET_WRITER_FENCE_RETRY');
  advanced.push({...rows[0]});
 }
 // This is protocol evidence only. No business action is authorized here.
 return {advanced,completeBudgetAvailability:false as const,runtimeAdmission:false as const};
}
