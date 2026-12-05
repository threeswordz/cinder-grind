// DATA01/02: immutable synthetic master import rehearsal, never a database writer.
import {createHash} from 'node:crypto';
const keys={company:['companyCode'],uom:['companyCode','uomCode'],supplier:['companyCode','supplierCode'],employee:['companyCode','employeeCode'],material:['companyCode','materialCode'],documentType:['companyCode','documentTypeCode'],customer:['companyCode','customerCode'],status:['companyCode','entityType','statusCode'],project:['companyCode','projectCode'],warehouse:['companyCode','warehouseCode'],wbs:['companyCode','projectCode','wbsCode'],costCode:['companyCode','costCode'],boq:['companyCode','projectCode'],boqSection:['companyCode','projectCode','sectionCode'],boqItem:['companyCode','projectCode','itemCode']};
const kinds=Object.keys(keys),sha=/^[a-f0-9]{64}$/u,company=/^SYN_[A-Z0-9_]{1,46}$/u;
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const hold=code=>({status:'HOLD',code,writeCount:0,actualImport:false,productionAuthorized:false});
const need=v=>{if(!v)throw Error('BATCH_INVALID');};
const token=(kind,row)=>JSON.stringify(keys[kind].map(k=>row[k]));
function canonical(snapshot,scope){
 need(typeof scope==='string'&&company.test(scope)&&snapshot&&Object.keys(snapshot).length===kinds.length&&kinds.every(k=>Object.hasOwn(snapshot,k)));
 return Object.fromEntries(kinds.map(kind=>{
  const rows=snapshot[kind];need(Array.isArray(rows)&&rows.length<=5000);
  const seen=new Set();const values=rows.map(row=>{
   need(row&&Object.getPrototypeOf(row)===Object.prototype);
   const sorted=Object.fromEntries(Object.keys(row).sort().map(k=>{const d=Object.getOwnPropertyDescriptor(row,k);need(d&&Object.hasOwn(d,'value'));const v=d.value;need(v===null||typeof v==='boolean'||typeof v==='string'||Number.isSafeInteger(v));return [k,v];}));
   need(sorted.companyCode===scope&&keys[kind].every(k=>typeof sorted[k]==='string'&&sorted[k].length));const key=token(kind,sorted);need(!seen.has(key));seen.add(key);return sorted;
  });values.sort((a,b)=>token(kind,a)<token(kind,b)?-1:token(kind,a)>token(kind,b)?1:0);return [kind,values];
 }));
}
const fingerprint=(scope,snapshot)=>hash(['SYNTHETIC_MASTER_BATCH_V1',scope,snapshot]);
function checkedPlan(validate,source,target){
 const plan=validate(source,target);need(plan?.status==='SYNTHETIC_INSERT_PLAN_ONLY'&&plan.actualImport===false&&plan.productionAuthorized===false&&plan.writeCount===0&&Array.isArray(plan.issues)&&plan.issues.length===0);
 return plan;
}
function derive(scope,source,target,validate,rawSourceFingerprint){
 need(rawSourceFingerprint===undefined||(typeof rawSourceFingerprint==='string'&&sha.test(rawSourceFingerprint)));
 const a=canonical(source,scope),b=canonical(target,scope);need(b.company.length===1&&b.company[0].isActive===true);
 const plan=checkedPlan(validate,a,b);const inserted={};const next={};
 for(const kind of kinds){
  const existing=new Set(b[kind].map(row=>token(kind,row)));const additions=a[kind].filter(row=>!existing.has(token(kind,row)));
  const count=plan.counts?.[kind];need(count&&count.source===a[kind].length&&count.target===b[kind].length&&count.new===additions.length&&count.unchanged===a[kind].length-additions.length&&count.conflict===0&&count.targetOnly===b[kind].length-count.unchanged);
  need((kind!=='company'&&kind!=='status')||additions.length===0);inserted[kind]=additions.length;next[kind]=[...b[kind],...additions];
 }
 const result=canonical(next,scope);const post=checkedPlan(validate,a,result);need(kinds.every(k=>post.counts?.[k]?.new===0&&post.counts[k].unchanged===a[k].length&&post.counts[k].conflict===0));
 const pins={sourceFingerprint:fingerprint(scope,a),beforeFingerprint:fingerprint(scope,b),afterFingerprint:fingerprint(scope,result),...(rawSourceFingerprint===undefined?{}:{rawSourceFingerprint})};
 return {pins,inserted,result};
}
// Validator must be the canonical master planner in the repository adapter.
export function prepareSyntheticMasterBatch({companyCode,source,target,rawSourceFingerprint},validate){
 try{const {pins,inserted}=derive(companyCode,source,target,validate,rawSourceFingerprint);return {status:'SYNTHETIC_BATCH_PREPARED',...pins,planFingerprint:hash(['SYNTHETIC_MASTER_BATCH_PLAN_V1',pins,inserted]),inserted,writeCount:0,actualImport:false,productionAuthorized:false};}catch{return hold('BATCH_PREFLIGHT_HOLD');}
}
export function rehearseSyntheticMasterBatch({companyCode,source,target,receipt,expectedPlanFingerprint,rawSourceFingerprint},validate){
 try{
  need(receipt?.status==='SYNTHETIC_BATCH_PREPARED'&&receipt.actualImport===false&&receipt.productionAuthorized===false&&receipt.writeCount===0&&typeof expectedPlanFingerprint==='string'&&sha.test(expectedPlanFingerprint));
  const pins=Object.fromEntries(['sourceFingerprint','beforeFingerprint','afterFingerprint'].map(k=>{need(typeof receipt[k]==='string'&&sha.test(receipt[k]));return [k,receipt[k]];}));
  need(receipt.rawSourceFingerprint===rawSourceFingerprint);
  if(rawSourceFingerprint!==undefined){need(typeof rawSourceFingerprint==='string'&&sha.test(rawSourceFingerprint));pins.rawSourceFingerprint=rawSourceFingerprint;}
  need(receipt.inserted&&Object.keys(receipt.inserted).length===kinds.length&&kinds.every(k=>Number.isSafeInteger(receipt.inserted[k])&&receipt.inserted[k]>=0));
  const counts=Object.fromEntries(kinds.map(k=>[k,receipt.inserted[k]]));need(expectedPlanFingerprint===receipt.planFingerprint&&hash(['SYNTHETIC_MASTER_BATCH_PLAN_V1',pins,counts])===expectedPlanFingerprint);
  const d=derive(companyCode,source,target,validate,rawSourceFingerprint);need(d.pins.sourceFingerprint===pins.sourceFingerprint);
  const replay=d.pins.beforeFingerprint===pins.afterFingerprint&&d.pins.afterFingerprint===pins.afterFingerprint&&Object.values(d.inserted).every(n=>n===0);
  if(!replay)need(d.pins.beforeFingerprint===pins.beforeFingerprint&&d.pins.afterFingerprint===pins.afterFingerprint&&JSON.stringify(d.inserted)===JSON.stringify(counts));
  return {status:replay?'SYNTHETIC_BATCH_REPLAY_NOOP':'SYNTHETIC_BATCH_REHEARSED',planFingerprint:expectedPlanFingerprint,afterFingerprint:pins.afterFingerprint,simulatedInsertCount:Object.values(d.inserted).reduce((a,b)=>a+b,0),snapshot:d.result,writeCount:0,actualImport:false,productionAuthorized:false};
 }catch{return hold('BATCH_EXECUTION_HOLD');}
}
