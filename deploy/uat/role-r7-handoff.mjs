// Read-only, candidate-bound synthetic role handoff plan. Not an acceptance mechanism.
import {createHash} from 'node:crypto';
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const hash=b=>createHash('sha256').update(b).digest('hex');
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const keys=(x,k)=>obj(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const roles=['ben','nancy','khaimook','jai','store','foreman','porn','koh'];
// Derived from the exact 112 ID/role pairs in inventory blob 16d79f61fe3a6b035380b0acab606e29ab80448b.
const pairPin='2e84531c4f9bc5ce2b0b7b203011aecc835a5e8e0fc368d570bc741fd78cd110';
const dispositions=['HUMAN_UAT_PENDING','BLOCKED_CONFIGURATION','BLOCKED_POLICY','BLOCKED_DEPENDENCY'];
export function prepareRoleHandoff(inventory,packets,trust){
 const gaps=[],queues=[];
 const finish=()=>({status:gaps.length?'BLOCKED':'SYNTHETIC_HANDOFF_PLAN_ONLY',gaps,queues:gaps.length?[]:queues,referenceTrust:'UNVERIFIED_TECHNICAL_REFERENCES_ONLY',acceptedRequirements:0,humanUatCompleted:false,productionAuthorized:false,cutoverReady:false,realGrantsVerified:false});
 if(!Array.isArray(inventory)||inventory.length!==112||inventory.some(r=>!obj(r)||typeof r.id!=='string'||!roles.includes(r.role))||hash(JSON.stringify(inventory.map(r=>[r.id,r.role]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)))!==pairPin){gaps.push('CANONICAL_ROSTER_PIN');return finish();}
 if(!keys(trust,['candidateSha','treeSha','roleDigests'])||!sha(trust.candidateSha)||!sha(trust.treeSha)||!keys(trust.roleDigests,roles)||!roles.every(r=>digest(trust.roleDigests[r]))||new Set(Object.values(trust.roleDigests)).size!==8||!Array.isArray(packets)||packets.length!==8){gaps.push('ROLE_DIGEST_MANIFEST');return finish();}
 const seen=new Set(),actors=new Set();
 for(const bytes of packets){
  if(!Buffer.isBuffer(bytes)||bytes.length>48*1024){gaps.push('ROLE_PACKET_BYTES');continue;}
  let p;try{p=JSON.parse(bytes.toString('utf8'));}catch{gaps.push('ROLE_PACKET_BYTES');continue;}
  if(!Buffer.from(JSON.stringify(p)).equals(bytes)||!keys(p,['schemaVersion','role','candidateSha','treeSha','actorKey','purpose','rows'])||p.schemaVersion!==1||!roles.includes(p.role)||seen.has(p.role)||p.candidateSha!==trust.candidateSha||p.treeSha!==trust.treeSha||hash(bytes)!==trust.roleDigests[p.role]||p.purpose!=='SYNTHETIC_UAT_HANDOFF_PLAN'||typeof p.actorKey!=='string'||!/^SYN_ROLE_[A-Z0-9]{3,30}$/.test(p.actorKey)||actors.has(p.actorKey)){gaps.push('ROLE_PACKET_IDENTITY');continue;}
  seen.add(p.role);actors.add(p.actorKey);
  const required=new Set(inventory.filter(r=>r.role===p.role).map(r=>r.id)),checked=new Set(),rows=[];
  if(!Array.isArray(p.rows)||p.rows.length!==required.size){gaps.push('ROLE_REQUIREMENT_COVERAGE');continue;}
  for(const r of p.rows){
   if(!keys(r,['id','disposition','reference'])||!required.has(r.id)||checked.has(r.id)||!dispositions.includes(r.disposition)){gaps.push('ROLE_REQUIREMENT_COVERAGE');continue;}
   checked.add(r.id);
   const ref=r.reference;
   if(ref!==null&&(!keys(ref,['kind','sourceSha','sha256'])||!sha(ref.sourceSha)||!digest(ref.sha256)||!['CURRENT_TECHNICAL','HISTORICAL_TECHNICAL'].includes(ref.kind)||(ref.kind==='CURRENT_TECHNICAL')!==(ref.sourceSha===trust.candidateSha))){gaps.push('TECHNICAL_REFERENCE_PIN');continue;}
   rows.push({id:r.id,disposition:r.disposition,reference:ref===null?null:{kind:ref.kind,sourceSha:ref.sourceSha,sha256:ref.sha256},humanAcceptance:'NOT_PERFORMED'});
  }
  if(checked.size!==required.size)gaps.push('ROLE_REQUIREMENT_COVERAGE');
  queues.push({role:p.role,rows:rows.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)});
 }
 if(seen.size!==8)gaps.push('ROLE_PACKET_COVERAGE');
 queues.sort((a,b)=>roles.indexOf(a.role)-roles.indexOf(b.role));
 return finish();
}
