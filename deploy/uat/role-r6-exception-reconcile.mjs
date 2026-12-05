// Synthetic UAT exception/retest reconciliation; no acceptance, grant, repair or deployment authority.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {INVENTORY_BLOB} from './role-r6-journey-coverage.mjs';

const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const keys=(x,ks)=>object(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const opaque=x=>typeof x==='string'&&/^SYN_[A-Z0-9]{6,40}$/.test(x);
const categories=Object.freeze(['OBSERVED_SYNTHETIC_FAILURE','CONFIGURATION_HOLD','POLICY_HOLD','DEPENDENCY_HOLD','NOT_RUN']);
const roles=Object.freeze({ben:12,nancy:12,khaimook:18,jai:15,store:21,foreman:6,porn:20,koh:8});

export function reconcileRoleExceptions(inventory,packet,{expectedSha}={}) {
  if(!sha(expectedSha))throw Error('ROLE_R6_RETEST_PIN_INVALID');
  if(!object(inventory)||inventory.schema!=='execution-baseline-v2'||inventory.governing_issue!==288||
     inventory.original_records!==112||!Array.isArray(inventory.records)||inventory.records.length!==112)
    throw Error('ROLE_R6_RETEST_BASELINE_INVALID');
  const byId=new Map(), counts=Object.fromEntries(Object.keys(roles).map(k=>[k,0]));
  for(const r of inventory.records){
    if(!object(r)||typeof r.id!=='string'||! /^[A-Z][A-Z0-9-]+$/.test(r.id)||byId.has(r.id)||!Object.hasOwn(roles,r.role))
      throw Error('ROLE_R6_RETEST_BASELINE_ROW_INVALID');
    byId.set(r.id,r.role);counts[r.role]++;
  }
  if(Object.keys(roles).some(k=>roles[k]!==counts[k]))throw Error('ROLE_R6_RETEST_ROLE_CENSUS_INVALID');
  const gaps=[], add=(code,index)=>gaps.push(index===undefined?{code}:{code,index});
  const envelope=keys(packet,['schemaVersion','purpose','candidateSha','environment','cases'])&&
    packet.schemaVersion===1&&packet.purpose==='SYNTHETIC_ROLE_EXCEPTION_REHEARSAL'&&
    packet.candidateSha===expectedSha&&packet.environment==='ISOLATED_SYNTHETIC'&&
    Array.isArray(packet.cases)&&packet.cases.length<=224;
  const seen=new Set(), incidentEvidence=new Set(), repairEvidence=new Set(), accepted=[];
  if(!envelope)add('PACKET_OR_CANDIDATE_INVALID');
  else for(let i=0;i<packet.cases.length;i++){
    const c=packet.cases[i];
    if(!keys(c,['caseKey','category','requirements','observedEvidence','repair'])||
       !opaque(c.caseKey)||!categories.includes(c.category)||!Array.isArray(c.requirements)||
       !c.requirements.length||c.requirements.length>112){
      add('CASE_SHAPE_INVALID',i);continue;
    }
    if(seen.has(c.caseKey)){add('DUPLICATE_CASE',i);continue;}seen.add(c.caseKey);
    const ids=new Set();let valid=true;
    for(const r of c.requirements){
      if(!keys(r,['id','role'])||!byId.has(r.id)||byId.get(r.id)!==r.role||ids.has(r.id)){
        add('REQUIREMENT_OR_ROLE_MISMATCH',i);valid=false;break;
      }
      ids.add(r.id);
    }
    if(c.category==='OBSERVED_SYNTHETIC_FAILURE'){
      if(!keys(c.observedEvidence,['artifactKey','sourceSha'])||!opaque(c.observedEvidence.artifactKey)||
         c.observedEvidence.sourceSha!==expectedSha||incidentEvidence.has(c.observedEvidence.artifactKey)){
        add('FAILURE_EVIDENCE_PIN_OR_ALIAS_INVALID',i);valid=false;
      }else incidentEvidence.add(c.observedEvidence.artifactKey);
    }else if(c.observedEvidence!==null||c.repair!==null){
      add('HOLD_OR_NOT_RUN_CANNOT_CLAIM_FAILURE_OR_REPAIR',i);valid=false;
    }
    if(c.repair!==null){
      if(!keys(c.repair,['candidateSha','artifactKey'])||!sha(c.repair.candidateSha)||
         c.repair.candidateSha===expectedSha||!opaque(c.repair.artifactKey)||
         repairEvidence.has(c.repair.artifactKey)){
        add('REPAIR_CANDIDATE_PIN_OR_ALIAS_INVALID',i);valid=false;
      }else repairEvidence.add(c.repair.artifactKey);
    }
    if(valid)accepted.push({caseKey:c.caseKey,category:c.category,ids:[...ids],repairSha:c.repair?.candidateSha??null});
  }
  if([...repairEvidence].some(id=>incidentEvidence.has(id)))add('FAILURE_REPAIR_EVIDENCE_ALIAS');
  // On invalid input nothing is scheduled. A declaration is never an independently verified defect or a pass.
  const usable=gaps.length===0?accepted:[];
  const candidates=new Map();
  const blocking=new Set(), unresolved=new Set();
  for(const c of usable)for(const id of c.ids){
    unresolved.add(id);
    if(c.category==='OBSERVED_SYNTHETIC_FAILURE'&&c.repairSha){
      if(!candidates.has(c.repairSha))candidates.set(c.repairSha,new Map());
      const group=candidates.get(c.repairSha);
      if(!group.has(id))group.set(id,new Set());
      group.get(id).add(c.caseKey);
    }else blocking.add(id);
  }
  const proposedRetests=[...candidates.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([candidateSha,group])=>({
    candidateSha,requirements:[...group.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([id,caseKeys])=>({
      id,role:byId.get(id),caseKeys:[...caseKeys].sort(),status:blocking.has(id)?'HOLD_OTHER_UNRESOLVED_CASE':'RETEST_PROPOSED_ONLY'
    }))
  }));
  // Contradictory repair candidates must not schedule multiple retests for one requirement.
  const candidateCounts=new Map();
  for(const group of proposedRetests)for(const r of group.requirements)
    candidateCounts.set(r.id,(candidateCounts.get(r.id)??0)+1);
  for(const group of proposedRetests)for(const r of group.requirements)
    if(candidateCounts.get(r.id)>1)r.status='HOLD_MULTIPLE_REPAIR_CANDIDATES';
  const roleQueues=Object.keys(roles).map(role=>({role,totalRequirements:roles[role],
    declaredExceptionRequirements:[...unresolved].filter(id=>byId.get(id)===role).sort(),
    blockingRequirements:[...blocking].filter(id=>byId.get(id)===role).sort(),
    notAssessedRequirements:[...byId].filter(([id,r])=>r===role&&!unresolved.has(id)).map(([id])=>id).sort()}));
  return {schemaVersion:1,purpose:'ROLE_R6_EXCEPTION_RECONCILIATION',sourceSha:expectedSha,
    status:gaps.length?'BLOCKED':'SYNTHETIC_RETEST_PROPOSAL_REVIEW_PENDING',
    inputTrust:'UNVERIFIED_CALLER_SUPPLIED_DECLARATIONS',gaps,declaredCases:usable.length,
    uniqueAffectedRequirements:unresolved.size,notAssessedRequirements:112-unresolved.size,
    proposedRetests,roleQueues,verifiedDefects:0,verifiedRepairs:0,acceptedRequirements:0,
    humanUatCompleted:false,realRoleGrantsVerified:false,productionAuthorized:false,networkRequests:0,retainedReads:0};
}

async function main(args){
  if(args.length!==2||!sha(args[1]))throw Error('USAGE');
  const raw=await readFile(new URL('../../docs/ROLE-REQUIREMENTS-2026-10-30/data/requirements-execution.json',import.meta.url));
  if(createHash('sha1').update('blob '+raw.length+'\0').update(raw).digest('hex')!==INVENTORY_BLOB)
    throw Error('BASELINE_PIN_MISMATCH');
  const input=await readFile(resolve(args[0]));
  if(input.length>160*1024)throw Error('INPUT_TOO_LARGE');
  const report=reconcileRoleExceptions(JSON.parse(raw.toString('utf8')),JSON.parse(input.toString('utf8')),{expectedSha:args[1]});
  process.stdout.write(JSON.stringify(report,null,2)+'\n');
  if(report.gaps.length)process.exitCode=1;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main(process.argv.slice(2)).catch(()=>{process.stderr.write('ROLE_R6_EXCEPTION_PREFLIGHT_BLOCKED\n');process.exitCode=2;});
}
