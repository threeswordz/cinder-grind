// Offline review queue. Never authorizes a mutation or executes SQL.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {gitBlob} from './xp-budget-writer-inventory.mjs';
import {detectXpBudgetWriterSignals} from './xp-budget-writer-discovery.mjs';

const local=name=>readFileSync(new URL('./xp-budget-'+name,import.meta.url));
const api=JSON.parse(local('writer-discovery-api-receipt.json'));
const inventory=JSON.parse(local('writer-inventory.json'));
const target=JSON.parse(local('targeted-sql-discovery-receipt.json'));
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const requireMatch=ok=>{if(!ok)throw Error('XP_RECONCILIATION_HOLD');};
const sortPath=(a,b)=>a.path<b.path?-1:a.path>b.path?1:0;
const sqlPath=path=>/\.p?sql$/i.test(path);
const apiPath=path=>/^apps\/api\/src\/.*\.ts$/.test(path)&&! /\.(spec|test|d)\.ts$/.test(path);
const patterns={
 ...target.lexicalReviewMethod.patterns,
 DYNAMIC_EXECUTION:'\\bEXECUTE\\b',
 POLICY_OR_RLS:'\\b(?:POLICY|ROW\\s+LEVEL\\s+SECURITY|BYPASSRLS)\\b',
 OWNERSHIP:'\\bOWNER\\s+TO\\b',
 DATA_WRITE:'\\b(?:INSERT|UPDATE|DELETE|TRUNCATE|MERGE|COPY)\\b'
};
export function sqlAnchors(source){
 const result={};
 for(const [key,pattern] of Object.entries(patterns)){
  const lines=new Set();
  for(const match of source.matchAll(new RegExp(pattern,'gi'))){
   lines.add(source.slice(0,match.index).split('\n').length);
  }
  if(lines.size)result[key]=[...lines];
 }
 return result;
}

export function reconcile(entries,read){
 const scanner=gitBlob(local('writer-discovery.mjs'));
 requireMatch(gitBlob(local('writer-discovery-api-receipt.json'))==='f1ec8c629660a7c4566092bb09a94c7c77ee90d9');
 requireMatch(scanner===api.toolBlob&&scanner===target.scannerBlob);
 requireMatch(api.reviewedCommit===target.reviewedCommit&&inventory.reviewedBase===api.reviewedCommit);
 const selected=entries.filter(e=>sqlPath(e.path)||apiPath(e.path))
  .map(({path,mode,type,blob})=>({path,mode,type,blob})).sort(sortPath);
 const index=new Map(selected.map(e=>[e.path,e.blob]));
 requireMatch(index.size===selected.length);
 for(const e of selected)requireMatch(e.type==='blob'&&/^100(644|755)$/.test(e.mode)&&/^[a-f0-9]{40}$/.test(e.blob));
 const runtime=selected.filter(e=>apiPath(e.path));
 const sql=selected.filter(e=>sqlPath(e.path));
 requireMatch(runtime.length===api.sourceFilesVerified&&digest(runtime)===api.sourceEntriesSha256);
 requireMatch(sql.length===target.totalTrackedSqlBlobs&&digest(sql)==='817c655812a67f7d1cffb5ea8fbeff401d1ac5eeb5eae83be2f7014172ce4e06');
 for(const list of [target.sourceRows,inventory.entries,api.candidates]){
  requireMatch(new Set(list.map(e=>e.path)).size===list.length);
  for(const e of list)requireMatch(index.get(e.path)===e.blob);
 }
 requireMatch(api.candidates.length===api.uniqueCandidates&&target.sourceRows.length===target.selectedFiles);
 const reviewed=new Set(inventory.entries.map(e=>e.path));
 const targeted=new Set(target.sourceRows.map(e=>e.path));
 const apiQueue=api.candidates.map(({path,blob,signals})=>{
  const checks=[];
  if(signals.includes('DIRECT_MODEL_MUTATION'))checks.push('DIRECT_WRITER');
  if(signals.includes('RAW_EXECUTION_CHANNEL'))checks.push('RAW_CALL');
  if(signals.includes('SHARED_APPROVAL_CALL'))checks.push('APPROVAL_CALLBACK');
  if(!checks.length)checks.push('INDIRECT_REFERENCE');
  return {path,blob,inInventory:reviewed.has(path),checks};
 });
 const sqlQueue=sql.map(({path,blob})=>{
  const bytes=read(blob);
  requireMatch(Buffer.isBuffer(bytes)&&gitBlob(bytes)===blob);
  const source=bytes.toString('utf8');
  requireMatch(Buffer.from(source).equals(bytes));
  return {path,blob,previouslyTargeted:targeted.has(path),anchors:sqlAnchors(source),
   ...detectXpBudgetWriterSignals(source)};
 });
 return {reviewedCommit:api.reviewedCommit,scanner,apiSelection:digest(runtime),sqlSelection:digest(sql),
  disposition:'ALL_ROWS_REQUIRE_REVIEW',coverageComplete:false,runtimeAdmission:false,apiQueue,sqlQueue};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const git=(...args)=>execFileSync('git',args,{maxBuffer:32*1024*1024});
 const entries=git('ls-tree','-rz','--full-tree',api.reviewedCommit).toString().split('\0').filter(Boolean).map(row=>{
  const tab=row.indexOf('\t');
  const [mode,type,blob]=row.slice(0,tab).split(' ');
  return {path:row.slice(tab+1),mode,type,blob};
 });
 console.log(JSON.stringify(reconcile(entries,blob=>git('cat-file','blob',blob)),null,2));
}
