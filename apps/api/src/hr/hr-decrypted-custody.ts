import type {DecipherGCM} from 'node:crypto';
/** Only authenticated plaintext is returned. Wipe both GCM intermediates
 * on success or failure; the caller owns the detached returned buffer. */
export function openHrAuthenticatedBytes(decipher:Pick<DecipherGCM,'update'|'final'>,ciphertext:Buffer):Buffer {
 let first:Buffer|undefined,last:Buffer|undefined;
 try{first=decipher.update(ciphertext);last=decipher.final();return Buffer.concat([first,last]);}
 finally{first?.fill(0);last?.fill(0);}
}
export type PrivatePayloadCategory='identity'|'bank'|'employment-history';
const invalid=():never=>{throw Error('HR_PRIVATE_PAYLOAD_INVALID');};
function exactRecord(value:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==[...keys].sort().join(','))return invalid();
 return value as Record<string,unknown>;
}
/** Decode only the existing encrypted record shapes and reuse canonical
 * input validators. Never return a raw arbitrary decrypted JSON object. */
export function decodeHrPrivatePayload(bytes:Buffer,category:PrivatePayloadCategory,validateText:(value:unknown,maximum?:number)=>string,validateValues:(category:'identity'|'bank',raw:unknown)=>Record<string,string>){
 try{
  if(bytes.length<1||bytes.length>65536)return invalid();
  const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if(category==='employment-history'){
   const row=exactRecord(value,['reason','hiringApprovalReference']);
   return {reason:validateText(row.reason),hiringApprovalReference:validateText(row.hiringApprovalReference,200)};
  }
  if(category!=='identity'&&category!=='bank')return invalid();
  const row=exactRecord(value,['values','reason']);
  return {values:validateValues(category,row.values),reason:validateText(row.reason)};
 }catch{return invalid();}finally{bytes.fill(0);}
}
