// Logical structure evidence for same-version, same-host synthetic PG restore.
// ACLs and ownership intentionally excluded by the caller's pg_dump flags.
import {createHash} from 'node:crypto';
import {quoteInventoryIdentifier} from './synthetic-pg-inventory.mjs';
const need=v=>{if(!v)throw Error('SYNTHETIC_PG_STRUCTURE_HOLD');};
const SHA=/^[a-f0-9]{64}$/u;
const sha=v=>createHash('sha256').update(v).digest('hex');
export function pinSyntheticPgSchema(dump){
 try{
  need(typeof dump==='string'&&Buffer.byteLength(dump)<=32*1024*1024&&dump.endsWith('\n')&&!dump.includes('\0'));
  const lines=dump.split('\n');need(lines[0]==='--'&&lines[1]==='-- PostgreSQL database dump'&&lines.includes('-- PostgreSQL database dump complete'));
  const commands=lines.map((line,i)=>({line,i})).filter(x=>/^\\(?:restrict|unrestrict)(?:\s|$)/u.test(x.line));
  // PG17's nonce varies between pg_dump processes; only the exact outer
  // matching psql safety wrapper is removed. Never remove arbitrary SQL lines.
  need(commands.length===2);
  const start=/^\\restrict ([A-Za-z0-9]{16,128})$/u.exec(commands[0].line),end=/^\\unrestrict ([A-Za-z0-9]{16,128})$/u.exec(commands[1].line);
  need(start&&end&&start[1]===end[1]&&commands[0].i<lines.indexOf('-- PostgreSQL database dump complete')&&commands[1].i>lines.indexOf('-- PostgreSQL database dump complete'));
  need(lines.slice(0,commands[0].i).every(line=>line===''||line.startsWith('--'))&&lines.slice(commands[1].i+1).every(line=>line===''||line.startsWith('--')));
  const canonical=lines.filter((_,i)=>i!==commands[0].i&&i!==commands[1].i).join('\n');
  need(canonical.includes('SET search_path')||canonical.includes('pg_catalog.set_config'));
  return {status:'SYNTHETIC_PG_SCHEMA_PINNED',fingerprint:sha(canonical),productionAuthorized:false};
 }catch{return {status:'HOLD',productionAuthorized:false};}
}
export function pinSyntheticPgSequences(rows){
 try{
  need(Array.isArray(rows)&&rows.length<=512);const seen=new Set();const values=rows.map(r=>{
   quoteInventoryIdentifier(r.schema);quoteInventoryIdentifier(r.sequence);const name=r.schema+'.'+r.sequence;
   need(!seen.has(name)&&typeof r.lastValue==='string'&&/^-?(?:0|[1-9][0-9]{0,18})$/u.test(r.lastValue)&&typeof r.isCalled==='boolean');seen.add(name);
   const v=BigInt(r.lastValue);need(v>=-(2n**63n)&&v<2n**63n&&v.toString()===r.lastValue);return [name,r.lastValue,r.isCalled];
  }).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  return {status:'SYNTHETIC_PG_SEQUENCES_PINNED',sequenceCount:values.length,fingerprint:sha(JSON.stringify(['SYNTHETIC_PG_SEQUENCE_V1',values])),productionAuthorized:false};
 }catch{return {status:'HOLD',productionAuthorized:false};}
}
export function compareSyntheticPgStructure(before,after,expected){
 try{
  for(const r of [before,after])need(r?.schema?.status==='SYNTHETIC_PG_SCHEMA_PINNED'&&r.sequences?.status==='SYNTHETIC_PG_SEQUENCES_PINNED'&&r.schema.productionAuthorized===false&&r.sequences.productionAuthorized===false&&Number.isSafeInteger(r.sequences.sequenceCount)&&r.sequences.sequenceCount>=0);
  need(expected&&SHA.test(expected.schemaFingerprint)&&SHA.test(expected.sequenceFingerprint)&&before.schema.fingerprint===expected.schemaFingerprint&&after.schema.fingerprint===expected.schemaFingerprint&&before.sequences.fingerprint===expected.sequenceFingerprint&&after.sequences.fingerprint===expected.sequenceFingerprint&&before.sequences.sequenceCount===after.sequences.sequenceCount);
  return {status:'SYNTHETIC_PG_STRUCTURE_RECONCILED',schemaFingerprint:expected.schemaFingerprint,sequenceFingerprint:expected.sequenceFingerprint,sequenceCount:after.sequences.sequenceCount,productionAuthorized:false};
 }catch{return {status:'HOLD',productionAuthorized:false};}
}
