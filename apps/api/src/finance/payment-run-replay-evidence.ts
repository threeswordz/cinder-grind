// Scoped read-only replay verification for existing payment submission groups.
// Legacy group audits do not contain original review pins: no claim of hash recomputation.
type Scope={companyId:string;projectId:string;actorUserId:string};
type Audit={actionKey:string;members:readonly {paymentId:string}[]};
type ReplayRow={companyId:string;userId:string;actionKey:string;actionType:string;entityType:string;entityId:string;payloadHash:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha=/^[a-f0-9]{64}$/;
const fail=():never=>{throw Error('PAYMENT_RUN_REPLAY_EVIDENCE_INVALID');};
type Query={where:{companyId:string;userId:string;actionKey:{in:string[]}};take:number;select:{companyId:true;userId:true;actionKey:true;actionType:true;entityType:true;entityId:true;payloadHash:true}};
export async function verifyPaymentRunReplay(scope:Scope,run:Audit,memberKey:(key:string,id:string)=>string,read:(query:Query)=>Promise<readonly ReplayRow[]>):Promise<void>{
 if(!uuid.test(scope.companyId)||!uuid.test(scope.projectId)||!uuid.test(scope.actorUserId)||!run.actionKey.trim()||run.actionKey.length>120||run.members.length<1||run.members.length>25)return fail();
 const expected=new Map<string,{actionType:string;entityType:string;entityId:string}>([[run.actionKey,{actionType:'PAYMENT_RUN_SUBMIT',entityType:'PROJECT',entityId:scope.projectId}]]);
 const members=new Set<string>();
 for(const m of run.members){
  if(!uuid.test(m.paymentId)||members.has(m.paymentId))return fail();members.add(m.paymentId);
  const k=memberKey(run.actionKey,m.paymentId);
  if(!/^RUN:[a-f0-9]{64}$/.test(k)||expected.has(k))return fail();
  expected.set(k,{actionType:'PAYMENT_SUBMIT',entityType:'PAYMENT',entityId:m.paymentId});
 }
 const rows=await read({where:{companyId:scope.companyId,userId:scope.actorUserId,actionKey:{in:[...expected.keys()]}},take:expected.size+1,select:{companyId:true,userId:true,actionKey:true,actionType:true,entityType:true,entityId:true,payloadHash:true}});
 if(rows.length!==expected.size)return fail();
 for(const row of rows){
  const fact=expected.get(row.actionKey);
  if(!fact||row.companyId!==scope.companyId||row.userId!==scope.actorUserId||row.actionType!==fact.actionType||row.entityType!==fact.entityType||row.entityId!==fact.entityId||!sha.test(row.payloadHash))return fail();
  expected.delete(row.actionKey);
 }
 if(expected.size)return fail();
}
