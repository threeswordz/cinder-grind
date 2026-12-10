// Bind the existing reference-only correction matcher to both original CSV byte
// fingerprints and normalized statement/payment snapshots. Synthetic evidence only.
import {parseMappedBankCsv,reconcileMappedBankStatement} from './bank-statement-intake.mjs';
import {reviewSyntheticCorrection} from './bank-correction-review.mjs';
import {createHash} from 'node:crypto';
const flags={writeCount:0,actualReconciliation:false,postingAuthorized:false,closeAuthorized:false,productionAuthorized:false};
const hold=code=>({status:'HOLD',issues:[{code}],...flags});
const sha=/^[a-f0-9]{64}$/;
const shape=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Reflect.ownKeys(v).length===keys.length&&keys.every(k=>{const d=Object.getOwnPropertyDescriptor(v,k);return d?.enumerable&&Object.hasOwn(d,'value');});
export function reviewMappedBankCorrection(input){
 if(!shape(input,['before','after','statementPins'])||!shape(input.statementPins,['before','after'])||!Object.values(input.statementPins).every(v=>typeof v==='string'&&sha.test(v)))return hold('BANK_MAPPED_CORRECTION_INPUT_INVALID');
 const before=reconcileMappedBankStatement(input.before,{expectedFingerprint:input.statementPins.before});
 const after=reconcileMappedBankStatement(input.after,{expectedFingerprint:input.statementPins.after});
 if(before.status==='HOLD'||after.status==='HOLD')return hold('BANK_MAPPED_CORRECTION_STATEMENT_INVALID');
 // Balance declarations are monetary source facts, not reference corrections.
 const priorBalance=input.before.statementBalances, revisedBalance=input.after.statementBalances;
 if((priorBalance===undefined)!==(revisedBalance===undefined)||
    (priorBalance!==undefined&&(priorBalance.openingSatang!==revisedBalance.openingSatang||priorBalance.closingSatang!==revisedBalance.closingSatang)))
  return hold('BANK_MAPPED_CORRECTION_BALANCES_CHANGED');
 const normalize=({companyCode,accountCode,currency,fromDate,toDate,bankCsv,payments})=>({companyCode,accountCode,currency,fromDate,toDate,bank:parseMappedBankCsv(bankCsv,{companyCode,accountCode,currency}).rows,payments});
 const correction=reviewSyntheticCorrection({before:normalize(input.before),after:normalize(input.after),pins:{before:before.sourceFingerprint,after:after.sourceFingerprint}});
 if(correction.status==='HOLD')return correction;
 if(!correction.newExactCandidates.length)return hold('BANK_MAPPED_CORRECTION_NO_NEW_CANDIDATE');
 const statementEvidence={before:{csvFingerprint:before.csvFingerprint,statementFingerprint:before.statementFingerprint},after:{csvFingerprint:after.csvFingerprint,statementFingerprint:after.statementFingerprint}};
 const evidenceFingerprint=createHash('sha256').update(JSON.stringify(['SYNTHETIC_MAPPED_CORRECTION_V1',statementEvidence,correction])).digest('hex');
 return {status:'SYNTHETIC_MAPPED_CORRECTION_EVIDENCE',statementEvidence,evidenceFingerprint,correction,...flags};
}
