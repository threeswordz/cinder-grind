import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
export const batchLimit = 1000;
// Existing GL journal line and sealed debit/credit total constraint.
export const canonicalJournalSatangLimit = 999999999999999999n;
const label = /^[A-Z0-9][A-Z0-9._-]{0,49}$/;
const eventKey = /^SYNTHETIC:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const satang = /^(0|[1-9][0-9]{0,18})$/;
export const isSyntheticCompany = companyCode => typeof companyCode === 'string' && /^SYN_[A-Z0-9_]{1,46}$/.test(companyCode) && companyCode.trim() === companyCode;
export function dimension(accountCode, projectCode, side) {
  return JSON.stringify([accountCode, projectCode, side]);
}
export function sourceDimensions(payload) {
  if (!payload || Object.keys(payload).sort().join(',') !== 'currency,rows,sourceEventKey' ||
      payload.currency !== 'THB' || typeof payload.sourceEventKey !== 'string' ||
      payload.sourceEventKey.length !== 46 || !eventKey.test(payload.sourceEventKey) ||
      !Array.isArray(payload.rows) || payload.rows.length < 2 || payload.rows.length > batchLimit) return null;
  const rows = new Map();
  let debit = 0n, credit = 0n;
  for (const row of payload.rows) {
    if (!row || Object.keys(row).sort().join(',') !== 'accountCode,projectCode,satang,side' ||
        typeof row.accountCode !== 'string' || !label.test(row.accountCode) || row.accountCode.trim() !== row.accountCode ||
        (row.projectCode !== null && (typeof row.projectCode !== 'string' ||
          !label.test(row.projectCode) || row.projectCode.trim() !== row.projectCode)) ||
        !['DEBIT', 'CREDIT'].includes(row.side) || typeof row.satang !== 'string' || !satang.test(row.satang) ||
        row.satang.trim() !== row.satang) return null;
    const amount = BigInt(row.satang);
    const key = dimension(row.accountCode, row.projectCode, row.side);
    if (rows.has(key) || amount < 1n || amount > canonicalJournalSatangLimit) return null;
    rows.set(key, amount);
    if (row.side === 'DEBIT') debit += amount; else credit += amount;
    if (debit > canonicalJournalSatangLimit || credit > canonicalJournalSatangLimit) return null;
  }
  return debit > 0n && debit === credit ? rows : null;
}
const hold = code => ({status:'HOLD',code,writeCount:0,actualImport:false,productionAuthorized:false});
export function preflightOpeningBalanceSource(companyCode,payload) {
  if(!isSyntheticCompany(companyCode))return hold('INTAKE_SCOPE_INVALID');
  const rows=sourceDimensions(payload);
  if(!rows)return hold('OPENING_BALANCE_SOURCE_INVALID');
  const canonical=[...rows.keys()].sort().map(key=>[key,rows.get(key).toString()]);
  const sourceFingerprint=createHash('sha256').update(JSON.stringify(['OPENING_BALANCE_SOURCE_V1',companyCode,payload.currency,payload.sourceEventKey,canonical])).digest('hex');
  return {status:'SYNTHETIC_OPENING_BALANCE_SOURCE_VALID',dimensionCount:rows.size,sourceFingerprint,writeCount:0,actualImport:false,productionAuthorized:false};
}
// Compare the canonical source to an independently retained preflight pin.
export function verifyOpeningBalanceSourcePin(companyCode,payload,expectedSourceFingerprint) {
  const evidence=preflightOpeningBalanceSource(companyCode,payload);
  if(evidence.status==='HOLD')return evidence;
  if(typeof expectedSourceFingerprint!=='string'||!(/^[0-9a-f]{64}$/u.test(expectedSourceFingerprint)))return hold('OPENING_BALANCE_SOURCE_PIN_INVALID');
  if(evidence.sourceFingerprint!==expectedSourceFingerprint)return hold('OPENING_BALANCE_SOURCE_PIN_MISMATCH');
  return {...evidence,status:'SYNTHETIC_OPENING_BALANCE_SOURCE_PIN_MATCH'};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 let result=hold('OPENING_BALANCE_SOURCE_INVALID');
 try{
  if(![3,4].includes(process.argv.length))throw Error();
  const chunks=[];let bytes=0;
  for await(const chunk of process.stdin){bytes+=chunk.length;if(bytes>1024*1024)throw Error();chunks.push(chunk);}
  const payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  result=process.argv.length===4?verifyOpeningBalanceSourcePin(process.argv[2],payload,process.argv[3]):preflightOpeningBalanceSource(process.argv[2],payload);
 }catch{}
 console.log(JSON.stringify(result));if(result.status==='HOLD')process.exitCode=1;
}
