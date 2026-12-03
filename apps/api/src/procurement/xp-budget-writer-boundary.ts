// Held integration contract. The Coordinator supplies the actual common row
// store and outer Serializable transaction. Nothing here grants spending.
import {advanceXpBudgetWriterFence,type XpBudgetVersionPin,type XpBudgetVersionAdapter} from './xp-budget-writer-fence-contract';
type Context<T>=Readonly<{tx:T;auth:{companyId:string};epoch:bigint}>;
type Evidence<T>=Readonly<{affectedProjectIds:readonly string[];value:T}>;
type Adapter<T,E>=XpBudgetVersionAdapter<T>&Readonly<{
 readPins(tx:T,companyId:string,projectIds:readonly string[]):Promise<readonly XpBudgetVersionPin[]>;
 readEvidence(tx:T,projectIds:readonly string[]):Promise<Evidence<E>>;
}>;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hold=():never=>{throw Error('XP_BUDGET_WRITER_BOUNDARY_HOLD');};
const same=(a:readonly string[],b:readonly string[])=>a.length===b.length&&[...a].sort().every((id,i)=>id===b[i]);
// Must run AFTER the first Company authority fence and common project locks,
// BEFORE domain mutation. Caller must abort the whole tx on any exception.
// No callback for spending: only the Coordinator can connect a domain writer.
export async function prepareXpBudgetWriter<T,E>(context:Context<T>,lockedProjectIds:readonly string[],adapter:Adapter<T,E>){
 const {tx,auth,epoch}=context,ids=[...lockedProjectIds].sort();
 if(typeof epoch!=='bigint'||epoch<0n||!uuid.test(auth.companyId)||!ids.length||ids.some(id=>!uuid.test(id))||new Set(ids).size!==ids.length)hold();
 const initial=await adapter.readPins(tx,auth.companyId,ids);
 const advanced=await advanceXpBudgetWriterFence(context,ids,initial,adapter);
 const evidence=await adapter.readEvidence(tx,ids);
 if(!same(evidence.affectedProjectIds,ids))hold();
 // A second canonical read verifies the same transaction can see exactly the
 // advanced rows. This is not a substitute for a protected real row UPDATE.
 const observed=await adapter.readPins(tx,auth.companyId,ids);
 if(observed.length!==ids.length)hold();
 const expected=new Map(advanced.advanced.map(pin=>[pin.projectId,pin.version]));
 for(const pin of observed){
  if(pin.companyId!==auth.companyId||expected.get(pin.projectId)!==pin.version||typeof pin.version!=='bigint')hold();
  expected.delete(pin.projectId);
 }
 if(expected.size)hold();
 return {advanced:advanced.advanced,evidence:evidence.value,completeBudgetAvailability:false as const,runtimeAdmission:false as const};
}
