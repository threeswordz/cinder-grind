// Offline verifier for normalized synthetic observations; never performs HTTP or grants.
import {createHash} from 'node:crypto';
const sha=x=>typeof x==='string'&&/^[0-9a-f]{40}$/.test(x);
const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const token=x=>typeof x==='string'&&/^SYN_[A-Z0-9]{4,40}$/.test(x);
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const keys=(x,k)=>obj(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
export const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
// Supplemental partial requirement probes, not new business grants or route definitions.
// BEN01/JAI-SCOPE-01 use the existing M4 native proof semantics. PM05/SS18 are
// proposed normalized read/deny observations only, pending configured fixture and adapter.
const specs=Object.freeze({
 BEN01:[['SUBSTITUTE_READ','SUBSTITUTE','A','P1','GET',200,null],['SUBSTITUTE_APPROVE','SUBSTITUTE','A','P1','POST',403,'APPROVAL_ROLE_DENIED'],['BEN_APPROVE','BEN','A','P1','POST',201,null]],
 'JAI-SCOPE-01':[['JAI_HOME_READ','JAI','A','P1','GET',200,null],['JAI_OTHER_READ','JAI','A','P2','GET',200,null],['JAI_FOREIGN_READ','FOREIGN_JAI','B','P1','GET',404,'PURCHASE_ORDER_NOT_FOUND'],['JAI_FOREIGN_REVISE','FOREIGN_JAI','B','P1','POST',404,'PURCHASE_ORDER_NOT_FOUND']],
 PM05:[['PM_EXTRA_READ','KHAIMOOK','A','P2','GET',200,null],['PM_EXTRA_WRITE','KHAIMOOK','A','P2','POST',403,null]],
 SS18:[['STORE_COVER_BEFORE','STORE','A','P2','GET',403,null],['STORE_COVER_ACTIVE','STORE','A','P2','GET',200,null],['STORE_COVER_UNRELATED','STORE','A','P3','GET',403,null],['STORE_COVER_REVOKED','STORE','A','P2','GET',403,null]]
});
const rowKeys=['id','actor','company','project','method','status','errorCode','actorKey','requestKey','resourceKey','sequence','beforeState','afterState','authorityBefore','authorityAfter'];
export function verifyScopeReceipts(bytes,trust){
 const gaps=[],bad=(code,requirement)=>gaps.push(requirement?{code,requirement}:{code});
 const report=(linked=[])=>({status:gaps.length?'BLOCKED':'PARTIAL_SYNTHETIC_RECEIPTS_REVIEW_PENDING',gaps,linked,verifiedRequirements:0,acceptedRequirements:0,realGrantsVerified:false,humanUatCompleted:false,productionAuthorized:false,networkRequests:0});
 if(!keys(trust,['candidateSha','treeSha','fixtureKey','sha256'])||!sha(trust.candidateSha)||!sha(trust.treeSha)||!token(trust.fixtureKey)||!digest(trust.sha256)||!Buffer.isBuffer(bytes)||bytes.length>96*1024||hash(bytes)!==trust.sha256){bad('EXTERNAL_PIN_OR_BYTES_INVALID');return report();}
 let p;try{p=JSON.parse(bytes.toString('utf8'));}catch{bad('MALFORMED_JSON');return report();}
 // Reject duplicate keys, alternate encodings and ambiguous representations; normalized receipt format is compact JSON.
 if(!Buffer.from(JSON.stringify(p),'utf8').equals(bytes)||!keys(p,['schemaVersion','candidateSha','treeSha','fixtureKey','environment','actors','groups'])||p.schemaVersion!==1||p.candidateSha!==trust.candidateSha||p.treeSha!==trust.treeSha||p.fixtureKey!==trust.fixtureKey||p.environment!=='ISOLATED_SYNTHETIC'||!obj(p.actors)||!Array.isArray(p.groups)||p.groups.length>4){bad('PACKET_IDENTITY_INVALID');return report();}
 const actorNames=['BEN','SUBSTITUTE','JAI','FOREIGN_JAI','KHAIMOOK','STORE'];
 if(!keys(p.actors,actorNames)||!actorNames.every(k=>token(p.actors[k]))||new Set(Object.values(p.actors)).size!==actorNames.length){bad('ACTOR_BINDINGS_INVALID');return report();}
 const seen=new Set(),requests=new Set(),resources=new Set(),linked=[];
 for(const group of p.groups){
  if(!keys(group,['requirement','rows'])||!Object.hasOwn(specs,group.requirement)||seen.has(group.requirement)||!Array.isArray(group.rows)){bad('UNKNOWN_DUPLICATE_OR_INVALID_GROUP');continue;}
  const id=group.requirement;seen.add(id);const expected=specs[id],rows=group.rows;
  if(rows.length!==expected.length){bad('INCOMPLETE_PROBE_SEQUENCE',id);continue;}
  let valid=true;
  for(let i=0;i<rows.length;i++){
   const r=rows[i],[probe,actor,company,project,method,status,code]=expected[i];
   if(!keys(r,rowKeys)||r.id!==probe||r.actor!==actor||r.company!==company||r.project!==project||r.method!==method||r.status!==status||r.errorCode!==(code??(status===403?'SCOPE_DENIED':null))||r.actorKey!==p.actors[actor]||!token(r.requestKey)||requests.has(r.requestKey)||!token(r.resourceKey)||r.sequence!==i+1||!digest(r.beforeState)||!digest(r.afterState)||!digest(r.authorityBefore)||!digest(r.authorityAfter)){valid=false;break;}
   requests.add(r.requestKey);
   // Read/denied operation must leave the captured business snapshot unchanged.
   if((method==='GET'||status>=400)&&r.beforeState!==r.afterState){valid=false;break;}
   if(r.authorityBefore!==r.authorityAfter){valid=false;break;}
  }
  if(!valid){bad('PROBE_OR_NO_WRITE_MISMATCH',id);continue;}
  const same=(a,b)=>rows[a].resourceKey===rows[b].resourceKey;
  const sameState=(a,b)=>rows[a].afterState===rows[b].beforeState;
  const sameAuthority=(a,b)=>rows[a].authorityAfter===rows[b].authorityBefore;
  // Require same target for cross-actor denial and later approval, and distinct other targets.
  const chain=id==='BEN01'?same(0,1)&&same(1,2)&&sameState(0,1)&&sameState(1,2)&&sameAuthority(0,1)&&sameAuthority(1,2)&&rows[2].beforeState!==rows[2].afterState:
   id==='JAI-SCOPE-01'?same(0,2)&&same(2,3)&&!same(0,1)&&sameState(0,2)&&sameState(2,3)&&sameAuthority(0,1)&&sameAuthority(1,2)&&sameAuthority(2,3):
   id==='PM05'?same(0,1)&&sameState(0,1)&&sameAuthority(0,1):
   same(0,1)&&same(1,3)&&!same(1,2)&&sameState(0,1)&&sameState(1,3)&&!sameAuthority(0,1)&&sameAuthority(1,2)&&!sameAuthority(2,3)&&rows[0].authorityBefore===rows[3].authorityAfter;
  if(!chain){bad('RESOURCE_STATE_OR_AUTHORITY_CHAIN_MISMATCH',id);continue;}
  const distinct=new Set(rows.map(r=>r.resourceKey));
  if([...distinct].some(x=>resources.has(x))){bad('CROSS_GROUP_RESOURCE_ALIAS',id);continue;}
  for(const x of distinct)resources.add(x);
  linked.push({requirement:id,probes:rows.length,status:'PARTIAL_NORMALIZED_RECEIPT_ONLY'});
 }
 for(const id of Object.keys(specs))if(!seen.has(id))bad('REQUIREMENT_NOT_OBSERVED',id);
 return report(gaps.length?[]:linked);
}
