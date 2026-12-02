// Recompute both candidate receipts; never accept caller-provided matches.
import {reconcileSyntheticBankPayments,readSyntheticBankEnvelope} from './bank-reconciliation.mjs';
import {compareCorrectedEvidence} from './bank-correction-evidence.mjs';
import {pathToFileURL} from 'node:url';
const hold=code=>({status:'HOLD',issues:[{code}],writeCount:0,actualReconciliation:false,postingAuthorized:false,closeAuthorized:false,productionAuthorized:false});
const shape=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Reflect.ownKeys(v).length===keys.length&&keys.every(k=>{const d=Object.getOwnPropertyDescriptor(v,k);return d?.enumerable&&Object.hasOwn(d,'value');});
export function reviewSyntheticCorrection(input){
 if(!shape(input,['before','after','pins'])||!shape(input.pins,['before','after'])||![input.pins.before,input.pins.after].every(p=>typeof p==='string'&&/^[a-f0-9]{64}$/u.test(p)))return hold('INPUT_INVALID');
 return compareCorrectedEvidence(input.before,input.after,reconcileSyntheticBankPayments(input.before),reconcileSyntheticBankPayments(input.after),input.pins);
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 let r=hold('INPUT_INVALID');try{if(process.argv.length===2)r=reviewSyntheticCorrection(await readSyntheticBankEnvelope(process.stdin));}catch{}
 console.log(JSON.stringify(r));if(r.status==='HOLD')process.exitCode=1;else if(r.remainingExceptions.bank.length||r.remainingExceptions.payments.length)process.exitCode=2;
}
