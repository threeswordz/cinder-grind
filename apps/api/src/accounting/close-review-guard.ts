// Optional review comparison for the existing synthetic period-lock command.
// This adds no close eligibility rules and does not authorize operational close.
const sha=/^[a-f0-9]{64}$/;
export function closeReviewPin(value:unknown):string|undefined {
 if(value===undefined)return undefined;
 if(typeof value!=='string'||!sha.test(value))throw Error('GL_CLOSE_REVIEW_INVALID');
 return value;
}
export async function runReviewedClose<T>(expected:string|undefined,ops:{readFingerprint:()=>Promise<string>;lock:()=>Promise<T>;readLockedReplay?:(pin:string)=>Promise<T|undefined>}):Promise<T>{
 if(expected!==undefined){
  const replay=await ops.readLockedReplay?.(expected);
  if(replay!==undefined)return replay;
  const actual=await ops.readFingerprint();
  if(!sha.test(actual)||actual!==expected)throw Error('GL_CLOSE_REVIEW_STALE');
 }
 return ops.lock();
}
type ReviewScope={companyId:string;periodId:string;actorUserId:string;ruleRevisionId:string;closedAt:Date};
type LockAudit={companyId:string;entityType:string;entityId:string;action:string;actorUserId:string;newValues:unknown};
// Only the original actor, exact reviewed fingerprint and same synthetic rule
// may recover an already committed reviewed command. Older unscoped audit rows
// are deliberately not promoted to exact replay evidence.
export function matchesReviewedLock(scope:ReviewScope,pin:string,rows:readonly LockAudit[]):boolean{
 if(!sha.test(pin)||!Number.isFinite(scope.closedAt.getTime())||rows.length!==1)return false;
 const row=rows[0]!;
 if(row.companyId!==scope.companyId||row.entityType!=='GL_SYNTHETIC_PERIOD'||row.entityId!==scope.periodId||row.action!=='LOCK'||row.actorUserId!==scope.actorUserId)return false;
 const v=row.newValues;
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==3||!Object.hasOwn(v,'closedAt')||!Object.hasOwn(v,'reviewedEvidenceFingerprint')||!Object.hasOwn(v,'ruleRevisionId'))return false;
 const facts=v as Record<string,unknown>;
 return facts.closedAt===scope.closedAt.toISOString()&&facts.reviewedEvidenceFingerprint===pin&&facts.ruleRevisionId===scope.ruleRevisionId;
}
