// DATA02: independent pin of the exact matched, sealed synthetic journal.
import {createHash} from 'node:crypto';
import {batchLimit,canonicalJournalSatangLimit} from './data-opening-balance-source.mjs';
const SHA=/^[a-f0-9]{64}$/u;
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const CODE=/^[A-Z0-9][A-Z0-9._-]{0,49}$/u;
const hold=code=>({status:'HOLD',code,writeCount:0,actualImport:false,productionAuthorized:false});
const validHash=v=>typeof v==='string'&&SHA.test(v);
export function checkOpeningTargetPinMode(mode,sourcePin,targetPin){
 if(mode===undefined&&targetPin===undefined)return null;
 if(!validHash(sourcePin)||!['fingerprint','compare'].includes(mode)||
    (mode==='fingerprint'?targetPin!==undefined:!validHash(targetPin)))return hold('OPENING_BALANCE_TARGET_PIN_INVALID');
 return null;
}
export function bindOpeningTargetPin({mode,sourcePin,targetPin,journalId,lines}){
 const invalid=checkOpeningTargetPinMode(mode,sourcePin,targetPin);
 if(invalid)return invalid;
 if(!mode)return {};
 if(typeof journalId!=='string'||!UUID.test(journalId)||!Array.isArray(lines)||lines.length<2||lines.length>batchLimit)return hold('OPENING_BALANCE_TARGET_EVIDENCE_INVALID');
 const records=[];const numbers=new Set();let debit=0n,credit=0n;
 for(const line of lines){
  if(!line||!Number.isSafeInteger(line.lineNo)||line.lineNo<1||line.lineNo>batchLimit||numbers.has(line.lineNo)||
     typeof line.account?.code!=='string'||!CODE.test(line.account.code)||
     (line.project!==null&&(typeof line.project?.projectCode!=='string'||!CODE.test(line.project.projectCode)))||
     !['DEBIT','CREDIT'].includes(line.side)||typeof line.amountSatang!=='bigint'||line.amountSatang<1n||line.amountSatang>canonicalJournalSatangLimit)return hold('OPENING_BALANCE_TARGET_EVIDENCE_INVALID');
  if(line.side==='DEBIT')debit+=line.amountSatang;else credit+=line.amountSatang;
  if(debit>canonicalJournalSatangLimit||credit>canonicalJournalSatangLimit)return hold('OPENING_BALANCE_TARGET_EVIDENCE_INVALID');
  numbers.add(line.lineNo);
  records.push([line.lineNo,line.account.code,line.project?.projectCode??null,line.side,line.amountSatang.toString()]);
 }
 if(debit===0n||debit!==credit)return hold('OPENING_BALANCE_TARGET_EVIDENCE_INVALID');
 records.sort((a,b)=>a[0]-b[0]);
 const targetFingerprint=createHash('sha256').update(JSON.stringify(['OPENING_BALANCE_TARGET_V1',sourcePin,journalId,records])).digest('hex');
 if(mode==='compare'&&targetFingerprint!==targetPin)return hold('OPENING_BALANCE_TARGET_PIN_MISMATCH');
 return {targetFingerprint,targetPinStatus:mode==='compare'?'MATCHED':'CREATED'};
}
