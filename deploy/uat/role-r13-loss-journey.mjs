// SS13: execute the real role handoff via a caller-owned disposable HTTP fixture.
import assert from 'node:assert/strict';
const root='/inventory/stock-loss-cases';
export async function runLossJourney({call,actors,input,auditRows,physicalSnapshot,mutateEvidence}){
 const {store,pm,ben,nancy,foreman,unassigned,foreign,dual}=actors;
 assert.equal(new Set(Object.values(actors).map(a=>a.id)).size,8);
 const before=await physicalSnapshot();
 const open=async(a,body=input)=>call(a,root,{method:'POST',body,status:201});
 const denyOpen=(a,body,status,code)=>call(a,root,{method:'POST',body,status,code});
 const auditBefore=await auditRows();assert.deepEqual(auditBefore,[]);
 await denyOpen(pm,input,403,'SS13_CURRENT_ACTOR_PERMISSION_DENIED');
 await denyOpen(store,{...input,quantity:'0'},422,'SS13_REPORT_FIELDS_INVALID');
 assert.deepEqual(await auditRows(),auditBefore);
 const {caseId,status,stockDisposalExecuted,financialWriteOffPosted}=await open(store);
 assert.match(caseId,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
 assert.equal(status,'OPEN');assert.equal(stockDisposalExecuted,false);assert.equal(financialWriteOffPosted,false);
 const path=root+'/'+caseId,read=a=>call(a,path),post=(a,step,body,status=201,code,csrf=true)=>call(a,path+'/'+step,{method:'POST',body,status,code,csrf});
 let state=await read(store);assert.equal(state.makerUserId,store.id);assert.equal(state.version,1);assert.equal(state.status,'OPEN');assert.deepEqual(await read(pm),state);
 assert.deepEqual(state.evidenceDocumentIds,input.evidenceDocumentIds);
 const screen={expectedPreviousEventId:state.latestEventId,decision:'FORWARD_DISPOSAL',escalateToBen:true,note:'Synthetic severity review'};
 const unchanged=async(action)=>{const old=await auditRows();const previous=await read(store);await action();assert.deepEqual(await auditRows(),old);assert.deepEqual(await read(store),previous);assert.deepEqual(await physicalSnapshot(),before);};
 await unchanged(async()=>{
  await call(foreman,path,{status:403,code:'SS13_CURRENT_ACTOR_PERMISSION_DENIED'});
  await call(unassigned,path,{status:403,code:'PROJECT_ACCESS_DENIED'});
  await call(foreign,path,{status:404,code:'SS13_CASE_NOT_FOUND'});
  await post(store,'pm-screen',screen,403,'SS13_CURRENT_ACTOR_PERMISSION_DENIED');
  await post(nancy,'nancy-decision',{expectedPreviousEventId:state.latestEventId,decision:'APPROVE_PROPOSAL',note:'Premature'},403,'SS13_INDEPENDENT_NANCY_DISPOSAL_REQUIRED');
  await post(pm,'pm-screen',screen,403,'CSRF_TOKEN_INVALID',false);
  await post(pm,'pm-screen',{...screen,decision:'NONDISPOSAL_REVIEW'},422,'SS13_PROPOSED_DECISION_INVALID');
 });
 await post(pm,'pm-screen',screen);state=await read(ben);assert.equal(state.status,'BEN_PENDING');assert.equal(state.pmUserId,pm.id);assert.equal(state.version,2);
 await unchanged(()=>post(pm,'pm-screen',screen,409,'SS13_STALE_EVENT_VERSION'));
 const benBody={expectedPreviousEventId:state.latestEventId,note:'Synthetic management review'};
 await post(ben,'ben-review',benBody);state=await read(nancy);assert.equal(state.status,'NANCY_PENDING');assert.equal(state.benUserId,ben.id);assert.equal(state.version,3);
 const decision={expectedPreviousEventId:state.latestEventId,decision:'APPROVE_PROPOSAL',note:'Proposal only; no execution'};
 await post(nancy,'nancy-decision',decision);state=await read(store);assert.equal(state.status,'NANCY_APPROVED_PENDING_EXECUTION');assert.equal(state.nancyUserId,nancy.id);assert.equal(state.version,4);assert.equal(state.stockDisposalExecuted,false);assert.equal(state.financeWriteOffPosted,false);
 const rows=(await auditRows()).filter(row=>row.entityId===caseId).sort((a,b)=>a.newValues.version-b.newValues.version);
 assert.deepEqual(rows.map(r=>r.action),['OPEN','SCREEN','BEN_REVIEW','NANCY_DECIDE']);assert.deepEqual(rows.map(r=>r.actorUserId),[store.id,pm.id,ben.id,nancy.id]);
 for(let i=0;i<rows.length;i++){assert.equal(rows[i].newValues.version,i+1);assert.equal(rows[i].newValues.previousEventId,i?rows[i-1].id:null);}
 assert.equal(state.latestEventId,rows[3].id);
 await unchanged(()=>post(nancy,'nancy-decision',decision,409,'SS13_STALE_EVENT_VERSION'));
 const second=await open(dual);const secondPath=root+'/'+second.caseId;
 const secondState=await call(dual,secondPath);const old=await auditRows();
 await call(dual,secondPath+'/pm-screen',{method:'POST',body:{...screen,expectedPreviousEventId:secondState.latestEventId},status:403,code:'SS13_INDEPENDENT_PM_REQUIRED'});
 assert.deepEqual(await auditRows(),old);
 await mutateEvidence(); // disposable fixture only: invalidate the pinned metadata after both cases exist
 await call(store,path,{status:409,code:'SS13_DOCUMENT_EVIDENCE_CHANGED'});
 await call(pm,secondPath+'/pm-screen',{method:'POST',body:{...screen,expectedPreviousEventId:secondState.latestEventId},status:409,code:'SS13_DOCUMENT_EVIDENCE_CHANGED'});
 assert.deepEqual(await auditRows(),old);assert.deepEqual(await physicalSnapshot(),before);
 return {caseId,completedTransitions:3,physicalEffects:false};
}
