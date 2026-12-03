// Offline synthetic role journey evidence reconciliation. Never grants, runs HTTP or accepts UAT.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assessRoleMatrix, SCENARIOS} from '../release-candidate/gl04-synthetic-role-matrix-preflight.mjs';

export const INVENTORY_BLOB = '16d79f61fe3a6b035380b0acab606e29ab80448b';
const roles = Object.freeze({ben:12,nancy:12,khaimook:18,jai:15,store:21,foreman:6,porn:20,koh:8});
const journeys = Object.freeze({
  PO: Object.freeze(['JAI_PO_CREATE','BEN_PO_APPROVE']),
  GR: Object.freeze(['STORE_GR_CREATE','KHAIMOOK_GR_APPROVE']),
  COUNT: Object.freeze(['STORE_COUNT_CREATE','KHAIMOOK_COUNT_APPROVE']),
  REQUEST: Object.freeze(['STORE_REQUEST_CAPTURE','STORE_RECEIPT_CONFIRM'])
});
// Deliberately partial links from the existing GL04 plan and original role workflows.
// Neither a probe nor a linked pair covers the complete requirement.
const links = Object.freeze({
  'BEN-BASE-01':['JAI_PO_CREATE','BEN_PO_APPROVE','JAI_PO_SELF_APPROVE'],
  'BEN-BASE-04':['NANCY_CUSTOMER_BOQ_APPROVE','BEN_CUSTOMER_BOQ_SELF_APPROVE'],
  'NANCY-01':['NANCY_CUSTOMER_BOQ_APPROVE','BEN_CUSTOMER_BOQ_SELF_APPROVE'],
  PM06:['STORE_GR_CREATE','KHAIMOOK_GR_APPROVE'],
  PM08:['STORE_COUNT_CREATE','KHAIMOOK_COUNT_APPROVE','STORE_COUNT_SELF_APPROVE','FOREMAN_COUNT_DENIED','SYSADMIN_COUNT_APPROVE_DENIED'],
  PUR04:['JAI_PO_CREATE','BEN_PO_APPROVE','JAI_PO_SELF_APPROVE'],
  PUR09:['STORE_GR_CREATE','KHAIMOOK_GR_APPROVE'],
  SS04:['STORE_GR_CREATE','KHAIMOOK_GR_APPROVE'],
  SS07:['STORE_REQUEST_CAPTURE','STORE_RECEIPT_CONFIRM','FOREMAN_PR_DENIED'],
  SS12:['STORE_COUNT_CREATE','KHAIMOOK_COUNT_APPROVE','STORE_COUNT_SELF_APPROVE','FOREMAN_COUNT_DENIED','STORE_OTHER_PROJECT_DENIED','STORE_OTHER_COMPANY_DENIED','SYSADMIN_COUNT_APPROVE_DENIED'],
  FM01:['FOREMAN_DAILY_SUBMIT','FOREMAN_WEEKLY_VIEW'],
  FM04:['STORE_REQUEST_CAPTURE','STORE_RECEIPT_CONFIRM','FOREMAN_PR_DENIED'],
  FM05:['FOREMAN_COUNT_DENIED'],
  'KOH-01':['KOH_EMPLOYEE_VIEW'],
  'KOH-02':['KOH_EMPLOYEE_VIEW','KOH_DOCUMENT_VIEW','JAI_HR_DOC_DENIED','PORN_HR_IDENTITY_DENIED'],
  'PORN-HR-01':['PORN_HR_IDENTITY_DENIED']
});
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const keys = (x, list) => obj(x) && Object.keys(x).length === list.length && list.every(k=>Object.hasOwn(x,k));
const token = x => typeof x === 'string' && /^SYN_[A-Z0-9]{4,40}$/.test(x);
const sha = x => typeof x === 'string' && /^[a-f0-9]{40}$/.test(x);

function census(inventory) {
  if (!obj(inventory) || inventory.schema !== 'execution-baseline-v2' ||
      inventory.original_records !== 112 || inventory.governing_issue !== 288 ||
      !Array.isArray(inventory.records) || inventory.records.length !== 112)
    throw Error('ROLE_R6_BASELINE_INVALID');
  const seen=new Set(), counts=Object.fromEntries(Object.keys(roles).map(k=>[k,0]));
  for (const row of inventory.records) {
    if (!obj(row) || typeof row.id !== 'string' || !/^[A-Z][A-Z0-9-]+$/.test(row.id) ||
        seen.has(row.id) || !Object.hasOwn(roles,row.role) ||
        typeof row.execution_lane !== 'string' || !/^[A-Z_]+[A-Z0-9_]*$/.test(row.execution_lane))
      throw Error('ROLE_R6_BASELINE_ROW_INVALID');
    seen.add(row.id); counts[row.role]++;
  }
  if (Object.keys(roles).some(k=>roles[k]!==counts[k]) ||
      Object.keys(links).some(k=>!seen.has(k)) ||
      Object.values(links).flat().some(id=>!SCENARIOS.some(s=>s.id===id)))
    throw Error('ROLE_R6_CROSSWALK_DRIFT');
  return inventory.records;
}

export function assessJourneyCoverage(inventory, packet, {expectedSha,now=Date.now()}={}) {
  if (!sha(expectedSha) || !Number.isFinite(now)) throw Error('ROLE_R6_INVALID_PIN_OR_CLOCK');
  const records=census(inventory), gaps=[];
  const gap=(code,journey)=>gaps.push(journey?{code,journey}:{code});
  const validPacket=keys(packet,['schemaVersion','matrix','journeys']) && packet.schemaVersion===1 &&
    Array.isArray(packet.journeys) && packet.journeys.length<=Object.keys(journeys).length;
  if (!validPacket) gap('INVALID_JOURNEY_PACKET');
  const matrix=validPacket?packet.matrix:null;
  const prior=assessRoleMatrix(matrix,{expectedSha,now});
  if (prior.gaps.length) gap('EXISTING_GL04_MATRIX_BLOCKED');
  const matrixOK=validPacket && !prior.gaps.length;
  const rows=matrixOK?new Map(matrix.scenarios.map(r=>[r.id,r])):new Map();
  const linked=new Set(), seen=new Set(), roots=new Set(), stepAudits=new Set();
  if (matrixOK) for (const j of packet.journeys) {
    if (!keys(j,['kind','resourceKey','steps']) || !Object.hasOwn(journeys,j.kind) ||
        !token(j.resourceKey) || !Array.isArray(j.steps)) {
      gap('INVALID_JOURNEY'); continue;
    }
    const kind=j.kind, expected=journeys[kind];
    if (seen.has(kind)) {gap('DUPLICATE_JOURNEY',kind);continue;}
    seen.add(kind);
    if (roots.has(j.resourceKey)) {gap('REUSED_RESOURCE_KEY',kind);continue;}
    roots.add(j.resourceKey);
    if (j.steps.length!==expected.length) {gap('INCOMPLETE_JOURNEY',kind);continue;}
    let valid=true, previous=null;
    for (let i=0;i<expected.length;i++) {
      const step=j.steps[i], probe=rows.get(expected[i]);
      if (!keys(step,['scenarioId','resourceKey','actorKey','requestAuditId','evidenceId','previousAuditId']) ||
          step.scenarioId!==expected[i] || step.resourceKey!==j.resourceKey ||
          step.actorKey!==probe.actorKey || step.requestAuditId!==probe.requestAuditId ||
          step.evidenceId!==probe.evidenceId || step.previousAuditId!==(previous?.requestAuditId??null) ||
          stepAudits.has(step.requestAuditId) ||
          (previous && (probe.company!==previous.company || probe.project!==previous.project ||
                       Date.parse(probe.observedAt)<Date.parse(previous.observedAt)))) {
        valid=false;break;
      }
      stepAudits.add(step.requestAuditId); previous=probe;
    }
    if (!valid) gap('JOURNEY_STEP_PROVENANCE_OR_ORDER_MISMATCH',kind);
    else linked.add(kind);
  }
  for (const kind of Object.keys(journeys)) if (!linked.has(kind)) gap('JOURNEY_NOT_LINKED',kind);
  // Any contradictory declaration blocks all positive coverage; no partial success on corrupted packets.
  const invalid=gaps.some(g=>g.code!=='JOURNEY_NOT_LINKED');
  const usable=matrixOK && !invalid;
  const coverage=records.map(row=>{
    const probes=Object.hasOwn(links,row.id)?links[row.id]:[];
    const mappedJourneys=Object.keys(journeys).filter(k=>journeys[k].every(id=>probes.includes(id)));
    const declared=usable?probes.filter(id=>rows.has(id)):[];
    const chained=usable?mappedJourneys.filter(k=>linked.has(k)):[];
    return {requirementId:row.id,role:row.role,historicalLane:row.execution_lane,
      mappedProbes:[...probes],declaredProbes:declared,linkedJourneys:chained,
      status:declared.length?'PARTIAL_SYNTHETIC_DECLARATIONS':'NOT_RUN',
      humanUat:'NOT_PERFORMED',effectiveGrants:'NOT_VERIFIED'};
  });
  const usedProbes=new Set(Object.values(links).flat());
  return {schemaVersion:1,purpose:'ROLE_R6_SYNTHETIC_TRACEABILITY',
    status:invalid?'BLOCKED':gaps.length?'INCOMPLETE_JOURNEY_DECLARATIONS':'DECLARATIONS_LINKED_REVIEW_PENDING',
    expectedSha, inputTrust:'UNVERIFIED_CALLER_SUPPLIED_DECLARATIONS',
    requiredRequirements:112, mappedRequirements:coverage.filter(r=>r.mappedProbes.length).length,
    partialRequirements:coverage.filter(r=>r.declaredProbes.length).length,
    notRunRequirements:coverage.filter(r=>!r.declaredProbes.length).length,
    linkedJourneys:usable?[...linked].sort():[],
    unmappedProbes:SCENARIOS.map(s=>s.id).filter(id=>!usedProbes.has(id)),
    gaps, coverage, verifiedRequirements:0, acceptedRequirements:0,
    networkRequests:0, retainedReads:0, grantsApplied:false, humanUatCompleted:false,
    gl04GateClosed:false, productionAuthorized:false};
}

async function main(args) {
  if (args.length!==2 || !sha(args[1])) throw Error('USAGE');
  const raw=await readFile(new URL('../../docs/ROLE-REQUIREMENTS-2026-10-30/data/requirements-execution.json',import.meta.url));
  const blob=createHash('sha1').update('blob '+raw.length+'\0').update(raw).digest('hex');
  if (blob!==INVENTORY_BLOB) throw Error('BASELINE_PIN_MISMATCH');
  const input=await readFile(resolve(args[0]));
  if (input.length>160*1024) throw Error('INPUT_TOO_LARGE');
  const report=assessJourneyCoverage(JSON.parse(raw.toString('utf8')),JSON.parse(input.toString('utf8')),{expectedSha:args[1]});
  process.stdout.write(JSON.stringify(report,null,2)+'\n');
  if (report.status!=='DECLARATIONS_LINKED_REVIEW_PENDING') process.exitCode=1;
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(()=>{process.stderr.write('ROLE_R6_JOURNEY_PREFLIGHT_BLOCKED\n');process.exitCode=2;});
}
