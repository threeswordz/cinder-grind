// ACC04 normalized synthetic bank statement intake, not a bank-specific mapping or posting interface.
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {reconcileSyntheticBankPayments,readSyntheticBankEnvelope} from './bank-reconciliation.mjs';
const MAX_BYTES=8*1024*1024,MAX_ROWS=10000;
import {parseNormalizedBankCsv} from '../../apps/api/src/accounting/bank-normalized-csv.ts';
const SHA=/^[a-f0-9]{64}$/u;
const SIGNED_SATANG=/^(?:0|-?[1-9][0-9]{0,17})$/u;
const hold=(code,row=0)=>({status:'HOLD',issues:[{code,side:'bank',row}],writeCount:0,actualReconciliation:false,postingAuthorized:false,productionAuthorized:false});
function exactKeys(value,keys){return value!==null&&typeof value==='object'&&!Array.isArray(value)&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null)&&Reflect.ownKeys(value).length===keys.length&&keys.every(k=>{const d=Object.getOwnPropertyDescriptor(value,k);return d?.enumerable&&Object.hasOwn(d,'value');});}
export function parseMappedBankCsv(input,scope){
 const parsed=parseNormalizedBankCsv(input,MAX_BYTES,MAX_ROWS);
 return parsed.status==='HOLD'?parsed:{rows:parsed.rows.map(row=>({...scope,...row}))};
}
export function reconcileMappedBankStatement(payload,{expectedFingerprint}={}){
 const keys=['companyCode','accountCode','currency','fromDate','toDate','bankCsv','payments'];
 const hasBalances=payload!=null&&Object.hasOwn(payload,'statementBalances');
 if(hasBalances)keys.push('statementBalances');
 if(!exactKeys(payload,keys))return hold('BANK_CSV_ENVELOPE_INVALID');
 const {companyCode,accountCode,currency,fromDate,toDate,bankCsv,payments,statementBalances}=payload;
 if(expectedFingerprint!==undefined&&(typeof expectedFingerprint!=='string'||!SHA.test(expectedFingerprint)))return hold('BANK_STATEMENT_PIN_INVALID');
 let balancePin;
 if(hasBalances){
  if(!exactKeys(statementBalances,['openingSatang','closingSatang']))return hold('BANK_BALANCE_CONTROL_INVALID');
  const {openingSatang,closingSatang}=statementBalances;
  if(![openingSatang,closingSatang].every(value=>typeof value==='string'&&SIGNED_SATANG.test(value)))return hold('BANK_BALANCE_CONTROL_INVALID');
  balancePin=[openingSatang,closingSatang];
 }
 const parsed=parseMappedBankCsv(bankCsv,{companyCode,accountCode,currency});if(parsed.status==='HOLD')return parsed;
 const result=reconcileSyntheticBankPayments({companyCode,accountCode,currency,fromDate,toDate,bank:parsed.rows,payments});if(result.status==='HOLD')return result;
 if(balancePin){
  const [opening,closing]=balancePin.map(BigInt);
  if(opening+BigInt(result.totals.bank.netSatang)!==closing)return hold('BANK_BALANCE_CONTROL_MISMATCH');
 }
 const csvFingerprint=createHash('sha256').update(bankCsv,'utf8').digest('hex');
 const fingerprintInput=balancePin
  ? ['SYNTHETIC_MAPPED_BANK_BALANCE_V1',csvFingerprint,result.sourceFingerprint,...balancePin]
  : ['SYNTHETIC_MAPPED_BANK_V1',csvFingerprint,result.sourceFingerprint];
 const statementFingerprint=createHash('sha256').update(JSON.stringify(fingerprintInput)).digest('hex');
 if(expectedFingerprint!==undefined&&statementFingerprint!==expectedFingerprint)return hold('BANK_STATEMENT_PIN_MISMATCH');
 return {...result,csvFingerprint,statementFingerprint,pinStatus:expectedFingerprint===undefined?'CREATED':'MATCHED',
  ...(balancePin?{balanceControlStatus:'MATCHED'}:{})};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 let result=hold('BANK_CSV_ENVELOPE_INVALID');try{if(process.argv.length===2||process.argv.length===3)result=reconcileMappedBankStatement(await readSyntheticBankEnvelope(process.stdin),{expectedFingerprint:process.argv[2]});}catch{}
 console.log(JSON.stringify(result));if(result.status==='HOLD')process.exitCode=1;else if(result.status==='SYNTHETIC_CANDIDATE_EXCEPTIONS')process.exitCode=2;
}
