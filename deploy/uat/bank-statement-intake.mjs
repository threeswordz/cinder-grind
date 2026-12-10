// ACC04 normalized synthetic bank statement intake, not a bank-specific mapping or posting interface.
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {reconcileSyntheticBankPayments,readSyntheticBankEnvelope} from './bank-reconciliation.mjs';
const MAX_BYTES=8*1024*1024,MAX_ROWS=10000;
const COLUMNS=['id','date','direction','satang','reference'];
const SHA=/^[a-f0-9]{64}$/u;
const SIGNED_SATANG=/^(?:0|-?[1-9][0-9]{0,17})$/u;
const hold=(code,row=0)=>({status:'HOLD',issues:[{code,side:'bank',row}],writeCount:0,actualReconciliation:false,postingAuthorized:false,productionAuthorized:false});
function exactKeys(value,keys){return value!==null&&typeof value==='object'&&!Array.isArray(value)&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null)&&Reflect.ownKeys(value).length===keys.length&&keys.every(k=>{const d=Object.getOwnPropertyDescriptor(value,k);return d?.enumerable&&Object.hasOwn(d,'value');});}
export function parseMappedBankCsv(input,scope){
 if(typeof input!=='string'||Buffer.byteLength(input,'utf8')>MAX_BYTES)return hold('BANK_CSV_TYPE_OR_SIZE');
 // Deliberately no guessed bank aliases, date/number conversion, or multiline fields.
 const csv=input.replace(/^\uFEFF/u,'');let header,cell='',line=[],state='start';const rows=[];
 function finishCell(){line.push(cell);cell='';state='start';}
 function finishRow(){finishCell();if(header===undefined){if(line.length!==COLUMNS.length||new Set(line).size!==COLUMNS.length||line.some(k=>!COLUMNS.includes(k)))return 'BANK_CSV_HEADER';header=line;}else{if(rows.length===MAX_ROWS)return 'BANK_CSV_ROW_LIMIT';if(line.length!==header.length)return 'BANK_CSV_ROW_WIDTH';const row=Object.fromEntries(header.map((k,i)=>[k,line[i]]));rows.push({...scope,...row,reference:row.reference===''?null:row.reference});}line=[];return null;}
 const rowNumber=()=>header===undefined?0:rows.length+1;
 for(let i=0;i<csv.length;i++){
  const ch=csv[i];
  if(state==='quoted'){
   if(ch==='\r'||ch==='\n')return hold('BANK_CSV_SYNTAX',rowNumber());
   if(ch!=='"')cell+=ch;else if(csv[i+1]==='"'){cell+='"';i++;}else state='closed';
  }else if(ch===',')finishCell();
  else if(ch==='\n'||(ch==='\r'&&csv[i+1]==='\n')){const n=rowNumber(),code=finishRow();if(code)return hold(code,n);if(ch==='\r')i++;}
  else if(ch==='"'&&state==='start')state='quoted';
  else if(ch==='"'||ch==='\r'||state==='closed')return hold('BANK_CSV_SYNTAX',rowNumber());
  else{cell+=ch;state='unquoted';}
  if(cell.length>200)return hold('BANK_CSV_FIELD_LIMIT',rowNumber());
  if(line.length>COLUMNS.length)return hold('BANK_CSV_ROW_WIDTH',rowNumber());
 }
 if(state==='quoted')return hold('BANK_CSV_SYNTAX',rowNumber());
 if(line.length||state!=='start'){const n=rowNumber(),code=finishRow();if(code)return hold(code,n);}
 return header===undefined?hold('BANK_CSV_HEADER'):{rows};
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
