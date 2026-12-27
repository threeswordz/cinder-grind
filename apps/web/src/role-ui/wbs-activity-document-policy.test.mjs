import assert from 'node:assert/strict';
import test from 'node:test';
import {
  executeTargetActivation, executeTargetUploadBatch, filterTargetChoices, makeUploadPlan,
  scopeKey, selectedTarget, targetChoicesFor, targetWorkspaceState, visibleTargetDocuments,
} from '../documents/wbs-activity-document-policy.ts';

const scope = {projectId:'p1',entityType:'WBS',entityId:'w1'};
const options = { wbs:[{id:'w1',wbsCode:'W1',wbsName:'Foundation'},{id:'w2',wbsCode:'W2',wbsName:'Steel'}],
  activities:[{id:'a1',activityCode:'A1',activityName:'Inspect'},{id:'a2',activityCode:'A2',activityName:'Build'}] };
const types = [{id:'drawings'},{id:'reports'}];
function row(id, extra={}) {
  return {id, fileName:id+'.pdf',documentTypeId:'drawings',mimeType:'application/pdf',
    fileSizeBytes:1,uploadedAt:'2026-12-27T00:00:00Z',isActive:true,
    documentType:{id:'drawings',documentTypeCode:'DRW',documentTypeName:'Drawing'},uploadedBy:{id:'u1',displayName:'Test User'},...extra};
}
const rows = [row('d1'),row('d2',{isActive:false}),row('d3',{fileName:'report.pdf',documentTypeId:'reports',documentType:{id:'reports',documentTypeCode:'RPT',documentTypeName:'Report'},uploadedBy:{id:'u2',displayName:'Engineer'}})];
const files = [new File(['one'],'one.pdf'),new File(['two'],'two.pdf'),new File(['three'],'three.pdf')];
const plan = () => makeUploadPlan(scope, 'drawings', files);
function stub(overrides = {}) {
  const calls=[];
  const api = {
    targetOptions:async project=>{calls.push(['options',project]);return {data:options};},
    typeOptions:async()=>{calls.push(['types']);return {data:types};},
    targetDocuments:async(project,type,id)=>{calls.push(['list',project,type,id]);return {data:rows};},
    uploadTargetDocument:async(project,type,id,docType,file)=>{calls.push(['upload',project,type,id,docType,file]);return {data:{id:'document-'+file.name,documentTypeId:docType}};},
    setTargetDocumentActive:async(project,type,id,docId,active)=>{calls.push(['state',project,type,id,docId,active]);return {data:{id:docId,isActive:active}};},
    ...overrides,
  };
  return {api,calls};
}
const statuses = outcome => outcome.files.map(row=>row.status);

test('WBS and Activity choices come only from their own option list; search retains active selection',()=>{
  const wbs=targetChoicesFor('WBS',options);
  assert.deepEqual(wbs,[{id:'w1',label:'W1 · Foundation'},{id:'w2',label:'W2 · Steel'}]);
  assert.deepEqual(targetChoicesFor('ACTIVITY',options).map(x=>x.id),['a1','a2']);
  assert.deepEqual(filterTargetChoices(wbs,' steel ','w1').map(x=>x.id),['w1','w2']);
  assert.deepEqual(filterTargetChoices(wbs,'missing',''),[]);
  assert.equal(selectedTarget(wbs,'a1'),undefined);
  assert.equal(selectedTarget([wbs[0],wbs[0]],'w1'),undefined);
});
test('scope keys separate project, entity type and target identity',()=>{
  assert.notEqual(scopeKey(scope),scopeKey({...scope,projectId:'p2'}));
  assert.notEqual(scopeKey(scope),scopeKey({...scope,entityType:'ACTIVITY'}));
  assert.notEqual(scopeKey(scope),scopeKey({...scope,entityId:'w2'}));
});
test('document list filters active/archived, category, uploader and filename without mutating source',()=>{
  assert.deepEqual(visibleTargetDocuments(rows,'','drawings','active').map(x=>x.id),['d1']);
  assert.deepEqual(visibleTargetDocuments(rows,' DRW ','','archived').map(x=>x.id),['d2']);
  assert.deepEqual(visibleTargetDocuments(rows,' engineer ','','all').map(x=>x.id),['d3']);
  assert.deepEqual(visibleTargetDocuments(rows,'REPORT.PDF','','active').map(x=>x.id),['d3']);
  assert.deepEqual(rows.map(x=>x.id),['d1','d2','d3']);
});
test('plan pins immutable scope, category and ordered File references; rejects empty selection and invalid scope',()=>{
  const input={...scope}, selected=[...files];
  const p=makeUploadPlan(input,'drawings',selected);
  input.projectId='p2'; selected.reverse();
  assert.equal(p.scope.projectId,'p1');
  assert.deepEqual(p.files,files);
  assert.throws(()=>makeUploadPlan({...scope,entityType:'PAYMENT'},'drawings',files));
  assert.throws(()=>makeUploadPlan(scope,'',files));
  assert.throws(()=>makeUploadPlan(scope,'drawings',[]));
  assert.throws(()=>makeUploadPlan(scope,'drawings',[new File([],'empty')]));
});
test('multiple uploads use fresh options and target list then sequentially send exact captured target and File objects',async()=>{
  const {api,calls}=stub();
  const progress=[];
  const result=await executeTargetUploadBatch(plan(),api,()=>true,rows=>progress.push(rows));
  assert.deepEqual(statuses(result),['uploaded','uploaded','uploaded']);
  assert.deepEqual(calls.slice(0,3),[['options','p1'],['types'],['list','p1','WBS','w1']]);
  assert.deepEqual(calls.slice(3),files.map(file=>['upload','p1','WBS','w1','drawings',file]));
  assert.equal(result.files[2].documentId,'document-three.pdf');
  assert.deepEqual(progress.map(p=>p.map(row=>row.status)),[
    ['uploaded','not-attempted','not-attempted'],['uploaded','uploaded','not-attempted'],['uploaded','uploaded','uploaded']]);
});
test('Activity uses same existing API with exact ACTIVITY target; no WBS fallback',async()=>{
  const {api,calls}=stub();
  const result=await executeTargetUploadBatch(makeUploadPlan({...scope,entityType:'ACTIVITY',entityId:'a2'},'reports',[files[0]]),api,()=>true);
  assert.deepEqual(statuses(result),['uploaded']);
  assert.deepEqual(calls.at(-1),['upload','p1','ACTIVITY','a2','reports',files[0]]);
});
test('missing or ambiguous freshly authorized target and removed type stop before upload',async()=>{
  for(const changed of [
    {targetOptions:async()=>({data:{...options,wbs:[]}})},
    {targetOptions:async()=>({data:{...options,wbs:[options.wbs[0],options.wbs[0]]}})},
    {typeOptions:async()=>({data:[types[1]]})},
  ]){
    const {api,calls}=stub(changed);
    const result=await executeTargetUploadBatch(plan(),api,()=>true);
    assert.deepEqual(statuses(result),['not-attempted','not-attempted','not-attempted']);
    assert.ok(result.reason);
    assert.equal(calls.some(x=>x[0]==='upload'),false);
  }
});
test('denied target list, options failure or initially stopped batch produces no writes',async()=>{
  for(const changed of [{targetDocuments:async()=>{throw Error('403');}},{targetOptions:async()=>{throw Error('offline');}}]){
    const {api,calls}=stub(changed);
    assert.match((await executeTargetUploadBatch(plan(),api,()=>true)).reason,/No upload was attempted/);
    assert.equal(calls.some(x=>x[0]==='upload'),false);
  }
  const {api,calls}=stub();
  assert.match((await executeTargetUploadBatch(plan(),api,()=>false)).reason,/Stopped/);
  assert.deepEqual(calls,[]);
});
test('failure after one committed file is explicitly uncertain; no retry or later upload',async()=>{
  const sent=[];
  const {api}=stub({uploadTargetDocument:async(project,type,id,docType,file)=>{
    sent.push(file.name);
    if(file===files[1])throw Error('lost response');
    return {data:{id:'ok',documentTypeId:docType}};
  }});
  const result=await executeTargetUploadBatch(plan(),api,()=>true);
  assert.deepEqual(sent,['one.pdf','two.pdf']);
  assert.deepEqual(statuses(result),['uploaded','unconfirmed','not-attempted']);
  assert.match(result.reason,/Refresh and check/);
});
test('unexpected success response is not reported as uploaded and stops remaining files',async()=>{
  const sent=[];
  const {api}=stub({uploadTargetDocument:async(_p,_t,_id,_type,file)=>{
    sent.push(file.name);return {data:{id:'unexpected',documentTypeId:'reports'}};
  }});
  assert.deepEqual(statuses(await executeTargetUploadBatch(plan(),api,()=>true)),['unconfirmed','not-attempted','not-attempted']);
  assert.deepEqual(sent,['one.pdf']);
});
test('changing target or stopping while first request is in flight never redirects or sends remaining files',async()=>{
  let active=true;
  let release;
  let started;
  const pending=new Promise(resolve=>{started=resolve;});
  const sent=[];
  const {api}=stub({uploadTargetDocument:async(project,type,id,docType,file)=>{
    sent.push([project,type,id,file.name]);started();
    await new Promise(resolve=>{release=resolve;});return {data:{id:'committed',documentTypeId:docType}};
  }});
  const work=executeTargetUploadBatch(plan(),api,()=>active);
  await pending;
  active=false;release();
  const result=await work;
  assert.deepEqual(statuses(result),['uploaded','not-attempted','not-attempted']);
  assert.deepEqual(sent,[['p1','WBS','w1','one.pdf']]);
});
test('target changes during list preflight prevent even the first upload',async()=>{
  let active=true;
  const {api,calls}=stub({targetDocuments:async()=>{active=false;return {data:rows};}});
  const result=await executeTargetUploadBatch(plan(),api,()=>active);
  assert.ok(statuses(result).every(x=>x==='not-attempted'));
  assert.equal(calls.some(x=>x[0]==='upload'),false);
});
test('archive and reactivate re-read exact target and use fresh known current state',async()=>{
  const {api,calls}=stub();
  await executeTargetActivation(scope,rows[0],api,()=>true);
  await executeTargetActivation(scope,rows[1],api,()=>true);
  assert.deepEqual(calls,[['list','p1','WBS','w1'],['state','p1','WBS','w1','d1',false],
    ['list','p1','WBS','w1'],['state','p1','WBS','w1','d2',true]]);
});
test('archive refuses stale state, missing/duplicate document or changed target before write',async()=>{
  for(const data of [[{...rows[0],isActive:false}],[],[rows[0],rows[0]]]){
    const {api,calls}=stub({targetDocuments:async()=>({data})});
    await assert.rejects(executeTargetActivation(scope,rows[0],api,()=>true),/Refresh/);
    assert.equal(calls.some(x=>x[0]==='state'),false);
  }
  let active=true;
  const {api,calls}=stub({targetDocuments:async()=>{active=false;return {data:rows};}});
  await assert.rejects(executeTargetActivation(scope,rows[0],api,()=>active),/target changed/);
  assert.equal(calls.some(x=>x[0]==='state'),false);
});

test('refresh and reconnect keep the same workspace key but lock new actions until confirmed', () => {
  const choices = targetChoicesFor('WBS', options);
  const initial = targetWorkspaceState('p1', 'WBS', 'w1', choices, true);
  assert.equal(initial.confirmed, true);
  for (const during of [choices, []]) {
    const waiting = targetWorkspaceState('p1', 'WBS', 'w1', during, false);
    assert.equal(scopeKey(waiting.scope), scopeKey(initial.scope));
    assert.equal(waiting.confirmed, false);
    assert.equal(waiting.unavailable, false);
    assert.equal(waiting.target, undefined);
  }
  const removed = targetWorkspaceState('p1', 'WBS', 'w1', [], true);
  assert.equal(scopeKey(removed.scope), scopeKey(initial.scope));
  assert.equal(removed.unavailable, true);
  assert.equal(removed.confirmed, false);
  assert.equal(targetWorkspaceState('p1', 'WBS', '', choices, true).scope, undefined);
});

test('background target refresh during a three-file batch preserves all outcomes; confirmed removal stops remaining files', async () => {
  for (const removed of [false, true]) {
    const choices = targetChoicesFor('WBS', options);
    let view = targetWorkspaceState('p1', 'WBS', 'w1', choices, true);
    const originalKey = scopeKey(view.scope);
    const sent = [];
    const progress = [];
    const {api} = stub({uploadTargetDocument: async (_p, _t, _id, docType, file) => {
      sent.push(file.name);
      if (file === files[0]) {
        view = targetWorkspaceState('p1', 'WBS', 'w1', [], false);
        assert.equal(scopeKey(view.scope), originalKey);
        assert.equal(view.confirmed, false);
        if (removed) view = targetWorkspaceState('p1', 'WBS', 'w1', [], true);
      }
      return {data:{id:'ok-'+file.name, documentTypeId:docType}};
    }});
    const result = await executeTargetUploadBatch(plan(), api,
      () => !view.unavailable, outcomes => progress.push(outcomes));
    assert.equal(scopeKey(view.scope), originalKey);
    assert.deepEqual(sent, removed ? ['one.pdf'] : files.map(file=>file.name));
    assert.deepEqual(statuses(result), removed ? ['uploaded','not-attempted','not-attempted'] : ['uploaded','uploaded','uploaded']);
    assert.equal(progress.at(-1)[0].documentId, 'ok-one.pdf');
    view = targetWorkspaceState('p1', 'WBS', 'w1', choices, true);
    assert.equal(scopeKey(view.scope), originalKey);
    assert.equal(result.files[0].status, 'uploaded');
  }
});
