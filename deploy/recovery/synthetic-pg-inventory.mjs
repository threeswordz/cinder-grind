// Exact logical table/row evidence for a newly owned synthetic PostgreSQL fixture.
// No connection, writes, credentials, or production restore authorization.
import {createHash} from 'node:crypto';
const identifier=/^[a-z_][a-z0-9_]{0,62}$/u;
const SHA=/^[a-f0-9]{64}$/u;
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const need=v=>{if(!v)throw Error('SYNTHETIC_PG_INVENTORY_HOLD');};
const byteOrder=(a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b));
export const quoteInventoryIdentifier=name=>{need(typeof name==='string'&&identifier.test(name));return '"'+name+'"';};
export function fingerprintSyntheticPgInventory(tables){
 try{
  need(Array.isArray(tables)&&tables.length>0&&tables.length<=512);
  const seen=new Set();let totalRows=0,bytes=0;
  const entries=tables.map(t=>{
   need(t&&typeof t.schema==='string'&&identifier.test(t.schema)&&typeof t.table==='string'&&identifier.test(t.table));
   const name=t.schema+'.'+t.table;need(!seen.has(name));seen.add(name);
   need(Array.isArray(t.columns)&&t.columns.length>0&&t.columns.length<=256&&Array.isArray(t.rows)&&t.rows.length<=5000);
   // Column strings are ordered by physical column position. Row JSON strings
   // are exact server text: never parse through JS Number or deduplicate.
   for(const value of [...t.columns,...t.rows]){need(typeof value==='string'&&value.length>0);const n=Buffer.byteLength(value);need(n<=1024*1024);bytes+=n;need(bytes<=32*1024*1024);}
   if(name==='xp_check_private.signing_keys')need(t.rows.length===0);
   totalRows+=t.rows.length;
   return {name,rowCount:t.rows.length,columnsSha256:hash(t.columns),rowsSha256:hash([...t.rows].sort(byteOrder))};
  }).sort((a,b)=>byteOrder(a.name,b.name));
  return {status:'SYNTHETIC_PG_INVENTORY_PINNED',tableCount:entries.length,totalRows,entries,fingerprint:hash(['SYNTHETIC_PG_INVENTORY_V1',entries]),productionAuthorized:false};
 }catch{return {status:'HOLD',code:'SYNTHETIC_PG_INVENTORY_HOLD',productionAuthorized:false};}
}
export function reconcileSyntheticPgInventory(before,after,expectedFingerprint){
 try{
  need(typeof expectedFingerprint==='string'&&SHA.test(expectedFingerprint));
  const valid=p=>p?.status==='SYNTHETIC_PG_INVENTORY_PINNED'&&p.productionAuthorized===false&&Array.isArray(p.entries)&&p.entries.length>0&&p.entries.length===p.tableCount&&p.entries.reduce((n,e)=>n+e.rowCount,0)===p.totalRows&&p.entries.every(e=>typeof e.name==='string'&&Number.isSafeInteger(e.rowCount)&&e.rowCount>=0&&SHA.test(e.columnsSha256)&&SHA.test(e.rowsSha256))&&hash(['SYNTHETIC_PG_INVENTORY_V1',p.entries])===p.fingerprint;
  need(valid(before)&&valid(after)&&before.fingerprint===expectedFingerprint&&after.fingerprint===expectedFingerprint);
  return {status:'SYNTHETIC_PG_INVENTORY_RECONCILED',fingerprint:expectedFingerprint,tableCount:after.tableCount,totalRows:after.totalRows,productionAuthorized:false};
 }catch{return {status:'HOLD',code:'SYNTHETIC_PG_RECONCILIATION_HOLD',productionAuthorized:false};}
}
