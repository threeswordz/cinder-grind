import test from 'node:test';
import assert from 'node:assert/strict';
import {runLossJourney} from './role-r13-loss-journey.mjs';
// Contract-shaped transport seam: no ERP service, native DB or auth claim.
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
function fixture(fault){
 const actors=Object.fromEntries(['store','pm','ben','nancy','foreman','unassigned','foreign','dual'].map((k,i)=>[k,{id:id(i+1)}]));
 const input={evidenceDocumentIds:[id(20)]},physical={stock:[],finance:[]},rows=[],cases=new Map(),calls=[];let drift=false;
 const clone=x=>structuredClone(x);
 const root='/inventory/stock-loss-cases';
 const append=(caseId,actor,action,status)=>{const s=cases.get(caseId),previousEventId=s.latestEventId??null,version=s.version+1;const row={id:id(100+rows.length),entityId:caseId,actorUserId:actor.id,action,newValues:{version,previousEventId}};rows.push(row);Object.assign(s,{status,version,latestEventId:row.id});if(action==='SCREEN')s.pmUserId=actor.id;if(action==='BEN_REVIEW')s.benUserId=actor.id;if(action==='NANCY_DECIDE')s.nancyUserId=actor.id;};
 async function call(a,path,options={}){
  calls.push({actor:a.id,path,...options});const {method='GET',body,status=200,code}=options;
  if(status>=400){if(fault==='denied-write'&&code==='PROJECT_ACCESS_DENIED')rows.push({id:id(900)});return;}
  if(path===root&&method==='POST'){const caseId=id(50+cases.size);cases.set(caseId,{makerUserId:a.id,version:0,evidenceDocumentIds:input.evidenceDocumentIds,stockDisposalExecuted:false,financeWriteOffPosted:false});append(caseId,a,'OPEN','OPEN');return {caseId,status:'OPEN',stockDisposalExecuted:false,financialWriteOffPosted:false};}
  const [caseId,step]=path.slice(root.length+1).split('/');const s=cases.get(caseId);assert.ok(s);assert.equal(drift,false,'successful read after evidence drift');
  if(method==='GET')return clone(s);
  assert.equal(body.expectedPreviousEventId,s.latestEventId);
  if(step==='pm-screen')append(caseId,a,'SCREEN','BEN_PENDING');
  else if(step==='ben-review')append(caseId,a,'BEN_REVIEW','NANCY_PENDING');
  else if(step==='nancy-decision'){append(caseId,a,'NANCY_DECIDE','NANCY_APPROVED_PENDING_EXECUTION');if(fault==='stock-write')physical.stock.push('forbidden');if(fault==='audit-actor')rows.at(-1).actorUserId=actors.store.id;}
  else assert.fail('unexpected route');
 }
 return {args:{actors,input,call,auditRows:async()=>clone(rows),physicalSnapshot:async()=>clone(physical),mutateEvidence:async()=>{drift=true;}},calls,rows};
}
test('journey drives four distinct actors, checks denial routes, audit chain, dual-role and evidence drift',async()=>{const f=fixture();const result=await runLossJourney(f.args);assert.equal(result.completedTransitions,3);assert.equal(f.rows.length,5);assert.ok(f.calls.some(x=>x.code==='SS13_INDEPENDENT_PM_REQUIRED'));assert.ok(f.calls.some(x=>x.code==='SS13_DOCUMENT_EVIDENCE_CHANGED'));assert.ok(f.calls.some(x=>x.csrf===false));});
for(const fault of ['denied-write','stock-write','audit-actor'])test('journey rejects '+fault,async()=>{await assert.rejects(()=>runLossJourney(fixture(fault).args));});
test('aliased actor identities fail before any HTTP call',async()=>{const f=fixture();f.args.actors.pm=f.args.actors.store;await assert.rejects(()=>runLossJourney(f.args));assert.equal(f.calls.length,0);});
