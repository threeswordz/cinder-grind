// Strict bounded inventory for the flat synthetic LOCAL Documents rehearsal.
// This is NOT a general-purpose tar parser or a production restore authority.
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
const NAME=/^(?:\.construction-erp-storage-ready|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/u;
const SHA=/^[a-f0-9]{64}$/u,zero=b=>b.every(x=>x===0),round=n=>Math.ceil(n/512)*512;
const hash=b=>createHash('sha256').update(b).digest('hex');
const need=v=>{if(!v)throw Error('SYNTHETIC_TAR_INVENTORY_HOLD');};
function asciiField(b){const i=b.indexOf(0);const value=i<0?b:b.subarray(0,i);need(i<0||zero(b.subarray(i)));need(value.every(x=>x>=32&&x<=126));return value.toString('ascii');}
function octal(b){const v=b.toString('latin1');need(/^[ ]*[0-7]+[\0 ]*$/u.test(v));const n=Number.parseInt(v,8);need(Number.isSafeInteger(n)&&n>=0);return n;}
function expectedInventory(expected){
 need(Array.isArray(expected)&&expected.length>0&&expected.length<=100);const entries=new Map();let limit=65536+512;
 for(const d of expected){need(d&&typeof d.name==='string'&&NAME.test(d.name)&&!entries.has(d.name)&&Number.isSafeInteger(d.bytes)&&d.bytes>=0&&d.bytes<=1024*1024&&typeof d.sha256==='string'&&SHA.test(d.sha256));entries.set(d.name,d);limit+=512+round(d.bytes);}
 return {entries,limit};
}
export function syntheticTarByteLimit(expected){try{return expectedInventory(expected).limit+65536;}catch{return null;}}
export function verifySyntheticRestoreTarInventory(compressed,expected){
 try{
  const {entries,limit}=expectedInventory(expected);need(Buffer.isBuffer(compressed)&&compressed.length>0&&compressed.length<=limit+65536);
  const tar=gunzipSync(compressed,{maxOutputLength:limit});need(tar.length>=1024&&tar.length%512===0);
  const seen=new Set();let root=false,ended=false;
  for(let offset=0;offset<tar.length;){
   const h=tar.subarray(offset,offset+512);offset+=512;
   if(zero(h)){need(offset+512<=tar.length&&zero(tar.subarray(offset)));ended=true;break;}
   let sum=0;for(let i=0;i<512;i++)sum+=i>=148&&i<156?32:h[i];need(octal(h.subarray(148,156))===sum);
   const magic=h.subarray(257,265).toString('latin1');need(magic==='ustar\0'+'00'||magic==='ustar  \0');
   // No links, GNU long names, PAX, sparse metadata or path prefixes. GNU
   // regular-file headers use this region for zero/legacy timestamps only.
   need(zero(h.subarray(157,257)));if(magic==='ustar\0'+'00')need(zero(h.subarray(345,500)));
   let name=asciiField(h.subarray(0,100));const type=h[156],size=octal(h.subarray(124,136));need(octal(h.subarray(100,108))<=0o777);
   if(type===53){need(!root&&(name==='.'||name==='./')&&size===0);root=true;continue;}
   need(type===48||type===0);if(name.startsWith('./'))name=name.slice(2);need(NAME.test(name)&&entries.has(name)&&!seen.has(name));
   const wanted=entries.get(name);need(size===wanted.bytes&&offset+round(size)<=tar.length);
   const body=tar.subarray(offset,offset+size);need(hash(body)===wanted.sha256&&zero(tar.subarray(offset+size,offset+round(size))));seen.add(name);offset+=round(size);
  }
  need(ended&&seen.size===entries.size);return {status:'SYNTHETIC_TAR_INVENTORY_VERIFIED',documentObjectsVerified:seen.size,productionAuthorized:false};
 }catch{return {status:'HOLD',code:'SYNTHETIC_TAR_INVENTORY_HOLD',productionAuthorized:false};}
}
