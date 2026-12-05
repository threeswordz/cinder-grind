import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const sha=/^[0-9a-f]{40}$/;
const pathPattern=/^apps\/api\/src\/[a-z0-9-]+\/[a-z0-9-]+(?:\.service)?\.ts$/;
const hold=()=>{throw Error('XP_BUDGET_WRITER_INVENTORY_HOLD');};
export const gitBlob=bytes=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
// Detect drift in the reviewed minimum inventory, not fence adoption or an
// exhaustive source scan. New files, raw SQL, indirect callbacks, jobs and
// policy-dependent writers require separate Coordinator review.
export function checkXpWriterInventory(manifest,read){
 if(!sha.test(manifest?.reviewedBase)||manifest.coverageComplete!==false||!Array.isArray(manifest.entries)||!manifest.entries.length)hold();
 const seen=new Set(),results=[];
 for(const entry of manifest.entries){
  if(!pathPattern.test(entry.path)||seen.has(entry.path)||!sha.test(entry.blob)||!['core','policy-dependent'].includes(entry.category)||!Array.isArray(entry.anchors)||!entry.anchors.length||entry.anchors.some(a=>typeof a!=='string'||!a.trim())||new Set(entry.anchors).size!==entry.anchors.length)hold();
  seen.add(entry.path);let status='MATCH';
  try{
   const bytes=read(entry.path);if(!Buffer.isBuffer(bytes))hold();
   if(gitBlob(bytes)!==entry.blob)status='SOURCE_DRIFT';
   else if(entry.anchors.some(a=>!bytes.toString('utf8').includes(a)))status='ANCHOR_MISSING';
  }catch{status='SOURCE_UNAVAILABLE';}
  results.push({path:entry.path,category:entry.category,status});
 }
 return {reviewedBase:manifest.reviewedBase,results,reviewedSourceMatch:results.every(r=>r.status==='MATCH'),coverageComplete:false,runtimeAdmission:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const manifest=JSON.parse(readFileSync(new URL('./xp-budget-writer-inventory.json',import.meta.url),'utf8'));
  const ref=process.argv[2];if(!sha.test(ref??'')||process.argv.length!==3)hold();
  const result=checkXpWriterInventory(manifest,path=>execFileSync('git',['show',ref+':'+path],{maxBuffer:16*1024*1024,stdio:['ignore','pipe','ignore']}));
  console.log(JSON.stringify(result,null,2));if(!result.reviewedSourceMatch)process.exitCode=2;
 }catch{console.error('XP_BUDGET_WRITER_INVENTORY_HOLD');process.exitCode=2;}
}
