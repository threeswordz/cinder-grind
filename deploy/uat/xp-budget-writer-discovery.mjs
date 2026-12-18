// XP-04 discovery aid, not all-writer coverage or permission to spend.
// Inspect the exact tracked source tree, including historical DDL, scripts,
// seed/fixture code and generic approval mutation paths. Lexical signals are
// intentionally over-inclusive; a Coordinator must disposition every candidate,
// indirect caller, raw SQL and bypass independently before runtime admission.
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {gitBlob} from './xp-budget-writer-inventory.mjs';

const sha=/^[0-9a-f]{40}$/;
const sourceExt=/\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|sql|psql|prisma|sh|bash|py|ya?ml)$/i;
const models=[
 [
  "approvalInstance",
  "approval_instances"
 ],
 [
  "approvalAction",
  "approval_actions"
 ],
 [
  "budgetRevision",
  "budget_revisions"
 ],
 [
  "budgetRevisionLine",
  "budget_revision_lines"
 ],
 [
  "purchaseOrder",
  "purchase_orders"
 ],
 [
  "purchaseOrderLine",
  "purchase_order_lines"
 ],
 [
  "subcontractAgreement",
  "subcontract_agreements"
 ],
 [
  "subcontractAgreementVersion",
  "subcontract_agreement_versions"
 ],
 [
  "subcontractWorkOrder",
  "subcontract_work_orders"
 ],
 [
  "subcontractVariation",
  "subcontract_variations"
 ],
 [
  "subcontractCertification",
  "subcontract_certifications"
 ],
 [
  "directCostPosting",
  "direct_cost_postings"
 ],
 [
  "costForecast",
  "cost_forecasts"
 ],
 [
  "costForecastLine",
  "cost_forecast_lines"
 ],
 [
  "projectVariation",
  "project_variations"
 ],
 [
  "supplierInvoice",
  "supplier_invoices"
 ],
 [
  "supplierInvoiceItem",
  "supplier_invoice_items"
 ],
 [
  "clientInvoice",
  "client_invoices"
 ],
 [
  "clientInvoiceItem",
  "client_invoice_items"
 ],
 [
  "payment",
  "payments"
 ],
 [
  "supplierPaymentAllocation",
  "supplier_payment_allocations"
 ],
 [
  "clientReceiptAllocation",
  "client_receipt_allocations"
 ],
 [
  "subcontractPaymentAllocation",
  "subcontract_payment_allocations"
 ]
];
const hold=()=>{throw Error('XP_BUDGET_WRITER_DISCOVERY_HOLD');};
const mutation='(?:create(?:Many(?:AndReturn)?)?|update(?:Many(?:AndReturn)?)?|upsert|delete(?:Many)?|connect(?:OrCreate)?|disconnect|set)';
const mutate=new RegExp('\\b'+mutation+'\\s*(?:\\(|:)','i');
const sqlWrite=/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE|MERGE\s+INTO|ALTER\s+TABLE|CREATE\s+TRIGGER|DROP\s+TABLE|GRANT|REVOKE)\b/i;
const raw=/\$(?:executeRaw|queryRaw)(?:Unsafe)?\b|\b(?:psql|EXECUTE\s+IMMEDIATE)\b|\b(?:client|pool|connection|db|tx)\s*\.\s*query\s*\(/i;
const approvalCall=/\b(?:approvals?|approvalService)\s*(?:\?\.)?\s*\.\s*(?:approve|reject|cancel|start|returnHrRequest)\s*\(|\b(?:approvals?|approvalService)\s*\?\.\s*(?:approve|reject|cancel|start|returnHrRequest)\s*\(/i;
const hasWord=(text,word)=>new RegExp('\\b'+word+'\\b','i').test(text);
const directFor=(name)=>new RegExp('(?:\\.\\s*'+name+'\\b|\\[\\s*[\'"]'+name+'[\'"]\\s*\\])\\s*(?:\\?\\.)?\\s*\\.?\\s*'+mutation+'\\s*\\(','i');
function scope(path){
 if(/(^|\/)(?:__tests__|fixtures?|test(?:s)?)(\/|$)|\.(?:spec|test)\./i.test(path))return 'TEST_OR_FIXTURE';
 if(/(^|\/)migrations(\/|$)|\.sql$/i.test(path))return 'DDL_OR_SQL';
 return 'SOURCE_OR_SCRIPT';
}
export function detectXpBudgetWriterSignals(source){
 if(typeof source!=='string')hold();
 const direct=[],references=[];
 for(const [model,table] of models){
  if(directFor(model).test(source))direct.push(model);
  if(hasWord(source,model)||hasWord(source,table))references.push(model);
 }
 const signals=[];
 if(direct.length)signals.push('DIRECT_MODEL_MUTATION');
 if(references.length&&mutate.test(source))signals.push('MODEL_REFERENCE_WITH_MUTATION');
 if(references.length&&sqlWrite.test(source))signals.push('POSSIBLE_SQL_MUTATION_OR_DDL');
 if(raw.test(source))signals.push('RAW_EXECUTION_CHANNEL');
 if(approvalCall.test(source))signals.push('SHARED_APPROVAL_CALL');
 return {signals,directModels:direct,referencedModels:references};
}
// A source match says only that the selected bytes were inspected. A lexical
// negative cannot prove a file is safe; dynamic names, aliases, generated code,
// external writers, database permissions and callback chains need separate review.
export function discoverXpBudgetWriterCandidates(ref,entries,read){
 if(!sha.test(ref)||!Array.isArray(entries)||!entries.length||typeof read!=='function')hold();
 const seen=new Set(), candidates=[];
 let scanned=0,excludedNonSource=0;
 for(const entry of entries){
  const {path,mode,type,blob}=entry??{};
  if(typeof path!=='string'||!path||path.startsWith('/')||path.split('/').some(p=>!p||p==='.'||p==='..')||
     /[\u0000-\u001f]/.test(path)||seen.has(path)||!sha.test(blob??''))hold();
  seen.add(path);
  // Gitlinks and symlinks are not silently accepted as complete source coverage.
  if(type!=='blob'||!['100644','100755'].includes(mode))hold();
  if(!sourceExt.test(path)){excludedNonSource++;continue;}
  const bytes=read(entry);
  if(!Buffer.isBuffer(bytes)||gitBlob(bytes)!==blob)hold();
  const source=bytes.toString('utf8');
  if(!Buffer.from(source,'utf8').equals(bytes))hold();
  scanned++;
  const result=detectXpBudgetWriterSignals(source);
  if(result.signals.length)candidates.push({path,blob,kind:scope(path),...result});
 }
 if(!scanned)hold();
 return {ref,treeEntries:entries.length,sourceFilesScanned:scanned,excludedNonSource,
   candidateCount:candidates.length,candidates:candidates.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0),
   coverageComplete:false,runtimeAdmission:false};
}
export function readXpBudgetTrackedTree(ref,cwd=process.cwd()){
 if(!sha.test(ref))hold();
 const git=(args)=>execFileSync('git',args,{cwd,maxBuffer:64*1024*1024,stdio:['ignore','pipe','ignore']});
 // Resolve the caller's exact commit, not a moving branch or an untrusted ref.
 if(git(['rev-parse','--verify',ref+'^{commit}']).toString().trim()!==ref)hold();
 const treeBytes=git(['ls-tree','-r','-z','--full-tree',ref]);
 const raw=treeBytes.toString('utf8');
 if(!Buffer.from(raw,'utf8').equals(treeBytes))hold();
 const entries=raw.split('\0').filter(Boolean).map(line=>{
  const tab=line.indexOf('\t'),meta=line.slice(0,tab).split(' ');
  if(tab<0||meta.length!==3)hold();
  return {mode:meta[0],type:meta[1],blob:meta[2],path:line.slice(tab+1)};
 });
 return discoverXpBudgetWriterCandidates(ref,entries,entry=>git(['cat-file','blob',entry.blob]));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  if(process.argv.length!==3)hold();
  console.log(JSON.stringify(readXpBudgetTrackedTree(process.argv[2]),null,2));
 }catch{console.error('XP_BUDGET_WRITER_DISCOVERY_HOLD');process.exitCode=2;}
}
