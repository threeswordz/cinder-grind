// Execute inside the existing owned canonical transaction, never open another.
import {canonicalAuditKind,ownedCanonicalAuditCount,sealOwnedCanonicalAudit} from './data-owned-audit-proof.mjs';
const need=v=>{if(!v)throw Error('SYNTHETIC_OWNED_AUDIT_HOLD');};
export async function withOwnedCanonicalAuditProof({tx,canonicalCreate,context,plan,work}){
 const {expectedOwnedPlanFingerprint:planFingerprint,expectedCompanyId:companyId,expectedAuditFingerprint,receipt}=plan;
 const actorId=context.auth.userId,correlationId=context.correlationId,inserted=receipt.inserted,count=ownedCanonicalAuditCount(inserted);
 need(count!==null&&typeof actorId==='string'&&typeof correlationId==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(correlationId));
 const replay=expectedAuditFingerprint!==undefined;need(!replay||(typeof expectedAuditFingerprint==='string'&&/^[a-f0-9]{64}$/u.test(expectedAuditFingerprint)));
 const events=()=>tx.auditLog.findMany({where:{companyId,correlationId},orderBy:{id:'asc'},take:count+1});
 const before=await events();need(before.length===(replay?count:0));
 const actions=[];
 const value=await work({tx,canonicalCreate:async(kind,row)=>{need(!replay&&actions.length<count);const copy=structuredClone(row);const result=await canonicalCreate(kind,row);need(result?.created===true);actions.push({kind,row:copy});return result;}});
 need(value?.status===(replay?'SYNTHETIC_TRANSACTION_REPLAY_NOOP':'SYNTHETIC_TRANSACTION_RECONCILED')&&value.simulatedInsertCount===(replay?0:count)&&value.planFingerprint===plan.expectedPlanFingerprint&&value.afterFingerprint===receipt.afterFingerprint);
 const after=await events();need(after.length===count);
 const persisted=[];
 for(const event of after){const kind=canonicalAuditKind(event.entityType);need(kind!==null&&event.companyId===companyId&&event.actorUserId===actorId&&event.correlationId===correlationId);
  const model=kind==='uom'?'unitOfMeasure':kind;
  const row=await tx[model].findFirst({where:{id:event.entityId,companyId},...(kind==='material'?{include:{defaultUom:true}}:{})});need(row);persisted.push({auditId:event.id,row});
 }
 const proof=sealOwnedCanonicalAudit({planFingerprint,companyId,actorId,correlationId,inserted,events:after,persisted,actions:replay?undefined:actions,expectedAuditFingerprint});need(proof.status==='SYNTHETIC_CANONICAL_AUDIT_VERIFIED');
 return {...value,auditFingerprint:proof.auditFingerprint,auditCount:proof.auditCount};
}
