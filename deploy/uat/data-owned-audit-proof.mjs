// Additional synthetic canonical batch evidence, never an authorization grant.
import {createHash} from 'node:crypto';
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u,SHA=/^[a-f0-9]{64}$/u;
const kinds={customer:{entity:'CUSTOMER',key:'customerCode',fields:['customerCode','customerName']},supplier:{entity:'SUPPLIER',key:'supplierCode',fields:['supplierCode','supplierName','shortName']},uom:{entity:'UNIT_OF_MEASURE',key:'uomCode',fields:['uomCode','uomName','decimalPlaces']},material:{entity:'MATERIAL',key:'materialCode',fields:['materialCode','materialName','description','materialCategory','defaultUomCode']}};
const need=v=>{if(!v)throw Error('SYNTHETIC_OWNED_AUDIT_HOLD');};
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const uuid=v=>typeof v==='string'&&UUID.test(v);
const sha=v=>typeof v==='string'&&SHA.test(v);
function canonical(v){
 if(v===null||typeof v==='string'||typeof v==='boolean'||Number.isSafeInteger(v))return v;
 if(v instanceof Date){need(Number.isFinite(v.getTime()));return v.toISOString();}
 if(Array.isArray(v))return v.map(canonical);
 need(v&&Object.getPrototypeOf(v)===Object.prototype);
 return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));
}
const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const byEntity=Object.fromEntries(Object.entries(kinds).map(([kind,d])=>[d.entity,kind]));
export const canonicalAuditKind=entity=>Object.hasOwn(byEntity,entity)?byEntity[entity]:null;
export function ownedCanonicalAuditCount(inserted){
 if(!inserted||typeof inserted!=='object')return null;
 let n=0;for(const [k,v] of Object.entries(inserted)){if(!Number.isSafeInteger(v)||v<0||(!Object.hasOwn(kinds,k)&&v!==0))return null;n+=v;}
 return Object.keys(kinds).every(k=>Object.hasOwn(inserted,k))&&n>0&&n<=20000?n:null;
}
export function sealOwnedCanonicalAudit({planFingerprint,companyId,actorId,correlationId,inserted,events,persisted,actions,expectedAuditFingerprint}={}){
 try{
  need(sha(planFingerprint)&&uuid(companyId)&&uuid(actorId)&&uuid(correlationId));
  const count=ownedCanonicalAuditCount(inserted);need(count!==null&&Array.isArray(events)&&events.length===count&&Array.isArray(persisted)&&persisted.length===count);
  const replay=actions===undefined;need(replay?sha(expectedAuditFingerprint):expectedAuditFingerprint===undefined&&Array.isArray(actions)&&actions.length===count);
  const actionKeys=new Map();if(!replay)for(const a of actions){const def=kinds[a.kind];need(def&&a.row?.isActive===true&&typeof a.row[def.key]==='string');const k=a.kind+'\0'+a.row[def.key];need(!actionKeys.has(k));actionKeys.set(k,a.row);}
  const records=new Map();for(const p of persisted){need(p&&uuid(p.auditId)&&!records.has(p.auditId));records.set(p.auditId,p.row);}
  const ids=new Set(),entities=new Set(),counts=Object.fromEntries(Object.keys(kinds).map(k=>[k,0]));
  const evidence=[];
  for(const e of events){
   const kind=canonicalAuditKind(e?.entityType),def=kinds[kind];need(def&&uuid(e.id)&&uuid(e.entityId)&&e.companyId===companyId&&e.actorUserId===actorId&&e.correlationId===correlationId&&e.action==='CREATE'&&(e.oldValues===null||e.oldValues===undefined));
   need(!ids.has(e.id)&&!entities.has(e.entityType+'\0'+e.entityId));ids.add(e.id);entities.add(e.entityType+'\0'+e.entityId);counts[kind]++;
   const row=records.get(e.id);need(row?.id===e.entityId&&row.companyId===companyId&&row.isActive===true&&same(row,e.newValues));
   const key=kind+'\0'+row[def.key];need(typeof row[def.key]==='string');
   if(kind==='material')need(row.defaultUom?.id===row.defaultUomId&&row.defaultUom.companyId===companyId&&row.defaultUom.isActive===true);
   if(!replay){const wanted=actionKeys.get(key);need(wanted);for(const f of def.fields)need((f==='defaultUomCode'?row.defaultUom.uomCode:row[f])===wanted[f]);actionKeys.delete(key);}
   evidence.push([e.id,e.entityType,e.entityId,canonical(e.occurredAt),canonical(e.newValues)]);
  }
  need(actionKeys.size===0&&Object.keys(kinds).every(k=>counts[k]===inserted[k]));
  evidence.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  const auditFingerprint=hash(['SYNTHETIC_CANONICAL_AUDIT_V1',planFingerprint,companyId,actorId,correlationId,evidence]);need(!replay||auditFingerprint===expectedAuditFingerprint);
  return {status:'SYNTHETIC_CANONICAL_AUDIT_VERIFIED',auditFingerprint,auditCount:count,productionAuthorized:false};
 }catch{return {status:'HOLD',code:'SYNTHETIC_OWNED_AUDIT_HOLD',productionAuthorized:false};}
}
