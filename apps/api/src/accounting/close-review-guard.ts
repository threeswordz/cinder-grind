// Optional review comparison for the existing synthetic period-lock command.
// This adds no close eligibility rules and does not authorize operational close.
const sha=/^[a-f0-9]{64}$/;
export function closeReviewPin(value:unknown):string|undefined {
 if(value===undefined)return undefined;
 if(typeof value!=='string'||!sha.test(value))throw Error('GL_CLOSE_REVIEW_INVALID');
 return value;
}
export async function runReviewedClose<T>(expected:string|undefined,ops:{readFingerprint:()=>Promise<string>;lock:()=>Promise<T>}):Promise<T>{
 if(expected!==undefined){
  const actual=await ops.readFingerprint();
  if(!sha.test(actual)||actual!==expected)throw Error('GL_CLOSE_REVIEW_STALE');
 }
 return ops.lock();
}
