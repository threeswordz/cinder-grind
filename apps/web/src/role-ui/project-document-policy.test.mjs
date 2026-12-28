import test from 'node:test';
import assert from 'node:assert/strict';
import * as policy from '../documents/project-document-policy.ts';
const rows=[
 {id:'a',fileName:'รายงาน Site A.pdf',mimeType:'application/pdf',documentType:{id:'reports',documentTypeCode:'RPT',documentTypeName:'Site Report'},uploadedBy:{displayName:'Koh'},isActive:true},
 {id:'b',fileName:'施工圖 Ａ-01.pdf',mimeType:'application/pdf',documentType:{id:'drawings',documentTypeCode:'DRW',documentTypeName:'Drawings'},uploadedBy:{displayName:'Jai'},isActive:true},
 {id:'c',fileName:'Site A old.pdf',mimeType:'application/pdf',documentType:{id:'reports',documentTypeCode:'RPT',documentTypeName:'Site Report'},uploadedBy:{displayName:'Ben'},isActive:false},
];
const filter=(keyword='',category='',status='ALL')=>({keyword,category,status});
const ids=xs=>xs.map(r=>r.id);
test('search combines filename, document category, uploader and MIME text without regex interpretation',()=>{
  assert.deepEqual(ids(policy.filterProjectDocuments(rows,filter('site koh'))),['a']);
  assert.deepEqual(ids(policy.filterProjectDocuments(rows,filter('施工圖 a-01'))),['b']);
  assert.deepEqual(ids(policy.filterProjectDocuments(rows,filter('รายงาน rpt'))),['a']);
  assert.deepEqual(ids(policy.filterProjectDocuments(rows,filter('application/pdf drw'))),['b']);
  assert.deepEqual(ids(policy.filterProjectDocuments(rows,filter('['))),[]);
});
test('category and state filters intersect search and preserve archive visibility',()=>{
  assert.deepEqual(ids(policy.filterProjectDocuments(rows,filter('', 'reports','ARCHIVED'))),['c']);
  assert.deepEqual(ids(policy.filterProjectDocuments(rows,filter('site','reports','ACTIVE'))),['a']);
  assert.deepEqual(ids(policy.filterProjectDocuments(rows,filter('site','drawings','ALL'))),[]);
  assert.deepEqual(ids(policy.filterProjectDocuments(rows,filter('','missing','ALL'))),[]);
  assert.deepEqual(ids(policy.filterProjectDocuments(rows,filter())),['a','b','c']);
});
test('only a current, authorized selected project response can populate the register',()=>{
  const result={projectId:'P1',rows};
  assert.deepEqual(policy.currentProjectRows('P1',true,true,result),rows);
  for(const args of [['P2',true,true,result],['P1',false,true,result],['P1',true,false,result],['',true,true,result],['P1',true,true,undefined]])
    assert.deepEqual(policy.currentProjectRows(...args),[]);
});
test('an open project closes only when a list leaves it out or the server refuses',()=>{
  const listed=[{id:'P1'}],open=(id,rows,error=null)=>policy.projectWorkspaceOpen(id,rows,error);
  assert.equal(open('P1',listed),true);
  for(const error of [new TypeError('Failed to fetch'),{status:500},{status:429}])assert.equal(open('P1',listed,error),true);
  for(const status of [401,403,404])assert.equal(open('P1',listed,{status}),false);
  for(const args of [['P2',listed],['',listed],['P1',[]],['P1',undefined]])assert.equal(open(...args),false);
});
test('changing project or starting a new download cancels the previous ticket; no stale completion can act',()=>{
  const a=policy.beginProjectDownload(null,'P1');
  assert.equal(policy.isCurrentProjectDownload(a,a,'P1'),true);
  const b=policy.beginProjectDownload(a,'P2');
  assert.equal(a.controller.signal.aborted,true);
  assert.equal(policy.isCurrentProjectDownload(a,b,'P2'),false);
  assert.equal(policy.isCurrentProjectDownload(b,b,'P1'),false);
  b.controller.abort();
  assert.equal(policy.isCurrentProjectDownload(b,b,'P2'),false);
});
