// DATA02: bind a synthetic dry-run plan to the exact source CSV and mapped target snapshot.
import {createHash} from 'node:crypto';
const kinds=['company','uom','supplier','employee','material','documentType','customer','status','project','warehouse','wbs','costCode','boq','boqSection','boqItem'];
const sha=/^[a-f0-9]{64}$/u;
const company=/^SYN_[A-Z0-9_]{1,46}$/u;
const hold=code=>({status:'HOLD',counts:{},issues:[{side:'input',kind:'snapshot',row:0,code}],writeCount:0,actualImport:false,productionAuthorized:false});
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const exactKeys=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
export function masterSourceFingerprint(companyCode,source){
 if(typeof companyCode!=='string'||!company.test(companyCode)||!exactKeys(source,kinds))return null;
 let bytes=0;
 const tables=[];
 for(const kind of kinds){
  const csv=source[kind];if(typeof csv!=='string')return null;
  const size=Buffer.byteLength(csv,'utf8');bytes+=size;
  if(size>8*1024*1024||bytes>32*1024*1024)return null;
  tables.push([kind,size,createHash('sha256').update(csv,'utf8').digest('hex')]);
 }
 return digest(['SYNTHETIC_MASTER_SOURCE_V1',companyCode,tables]);
}
// Call only after the existing planner has validated all mapped target rows.
export function masterTargetFingerprint(companyCode,target,targetIdentity){
 if(typeof companyCode!=='string'||!company.test(companyCode)||!exactKeys(target,kinds))return null;
 const tables=[];
 for(const kind of kinds){
  const rows=target[kind];if(!Array.isArray(rows)||rows.length>5000)return null;
  const records=[];
  for(const row of rows){
   if(!row||typeof row!=='object'||Array.isArray(row)||row.companyCode!==companyCode)return null;
   const fields=[];
   for(const key of Object.keys(row).sort()){
    const v=row[key];if(v!==null&&typeof v!=='string'&&typeof v!=='boolean'&&!(typeof v==='number'&&Number.isSafeInteger(v)))return null;
    fields.push([key,v]);
   }
   records.push(JSON.stringify(fields));
  }
  tables.push([kind,records.sort()]);
 }
 // V1 stays available for unowned in-memory comparison. The DB adapter
 // always requires V2; a legacy logical-only pin must HOLD, not silently repin.
 if(targetIdentity===undefined)return digest(['SYNTHETIC_MASTER_TARGET_V1',companyCode,tables]);
 if(!exactKeys(targetIdentity,['identity','companyId'])||typeof targetIdentity.identity!=='string'||!(/^[a-f0-9]{32}$/u).test(targetIdentity.identity)||typeof targetIdentity.companyId!=='string'||!(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u).test(targetIdentity.companyId))return null;
 return digest(['SYNTHETIC_MASTER_OWNED_TARGET_V2',targetIdentity.identity,targetIdentity.companyId,companyCode,tables]);
}
export function checkMasterSourcePin(companyCode,source,mode,expectedSourceFingerprint,expectedTargetFingerprint){
 if(mode!=='fingerprint'&&mode!=='compare')return hold('MASTER_PIN_MODE_INVALID');
 if(mode==='compare'&&(!sha.test(expectedSourceFingerprint??'')||!sha.test(expectedTargetFingerprint??'')||typeof expectedSourceFingerprint!=='string'||typeof expectedTargetFingerprint!=='string'))return hold('MASTER_PIN_INVALID');
 if(mode==='fingerprint'&&(expectedSourceFingerprint!==undefined||expectedTargetFingerprint!==undefined))return hold('MASTER_PIN_INVALID');
 const sourceFingerprint=masterSourceFingerprint(companyCode,source);
 if(!sourceFingerprint)return hold('MASTER_SOURCE_FINGERPRINT_INVALID');
 if(mode==='compare'&&sourceFingerprint!==expectedSourceFingerprint)return hold('MASTER_SOURCE_PIN_MISMATCH');
 return {status:'SOURCE_PIN_CHECKED',sourceFingerprint};
}
export function bindMasterPlan({companyCode,source,target,plan,mode,expectedSourceFingerprint,expectedTargetFingerprint,targetIdentity}){
 const sourceCheck=checkMasterSourcePin(companyCode,source,mode,expectedSourceFingerprint,expectedTargetFingerprint);
 if(sourceCheck.status==='HOLD')return sourceCheck;
 if(plan?.status!=='SYNTHETIC_INSERT_PLAN_ONLY'||plan.writeCount!==0||plan.actualImport!==false||plan.productionAuthorized!==false||!Array.isArray(plan.issues)||plan.issues.length!==0)return plan?.status==='HOLD'?plan:hold('MASTER_PLAN_INVALID');
 const targetFingerprint=masterTargetFingerprint(companyCode,target,targetIdentity);
 if(!targetFingerprint)return hold('MASTER_TARGET_FINGERPRINT_INVALID');
 if(mode==='compare'&&targetFingerprint!==expectedTargetFingerprint)return hold('MASTER_TARGET_PIN_MISMATCH');
 return {...plan,sourceFingerprint:sourceCheck.sourceFingerprint,targetFingerprint,pinStatus:mode==='compare'?'MATCHED':'CREATED'};
}
