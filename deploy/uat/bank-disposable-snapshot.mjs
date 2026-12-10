// ACC04: bounded read-only synthetic Payment snapshot; explicit selected IDs, never infer bank assignment.
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {requireFixtureUrl,isDataIntakeFixture} from './data-intake-disposable-target.mjs';
import {reconcileMappedBankStatement,parseMappedBankCsv} from './bank-statement-intake.mjs';
import {reconcileMappedBankStatementSeries} from './bank-statement-continuity.mjs';
import {readSyntheticBankEnvelope} from './bank-reconciliation.mjs';
import {prepareSyntheticBankExceptionHandoff} from './bank-exception-handoff.mjs';
import {bindSnapshotHandoff} from './bank-snapshot-handoff-binding.mjs';
const hold=code=>({status:'HOLD',issues:[{code,side:'snapshot',row:0}],writeCount:0,actualReconciliation:false,postingAuthorized:false,productionAuthorized:false});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const synthetic=/^SYN_[A-Z0-9_]{1,46}$/u;
const sha=/^[0-9a-f]{64}$/u;
function validInput(p,pin){
 const keys=['companyCode','accountCode','currency','projectId','fromDate','toDate','bankCsv','paymentIds'];
 if(p!=null&&Object.hasOwn(p,'statementBalances'))keys.push('statementBalances');
 if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).length!==keys.length||!keys.every(k=>Object.hasOwn(p,k)))return false;
 if(typeof p.companyCode!=='string'||!synthetic.test(p.companyCode)||typeof p.accountCode!=='string'||!synthetic.test(p.accountCode)||typeof p.projectId!=='string'||!uuid.test(p.projectId))return false;
 if(!Array.isArray(p.paymentIds)||p.paymentIds.length>10000||!p.paymentIds.every(x=>typeof x==='string'&&uuid.test(x))||new Set(p.paymentIds).size!==p.paymentIds.length)return false;
 if(pin!==undefined&&(typeof pin!=='string'||!sha.test(pin)))return false;
 const {projectId,paymentIds,...statement}=p;
 return reconcileMappedBankStatement({...statement,payments:[]}).status!=='HOLD';
}
function satang(decimal){
 const s=decimal.toFixed();if(!/^(?:0|[1-9][0-9]{0,15})(?:\.[0-9]{1,2})?$/u.test(s))return null;
 const [whole,frac='']=s.split('.');return (BigInt(whole)*100n+BigInt(frac.padEnd(2,'0'))).toString();
}
async function readSelectedPaymentRows(tx,p){
 const company=await tx.company.findFirst({where:{companyCode:p.companyCode,isActive:true,baseCurrencyCode:'THB'},select:{id:true}});
 if(!company)return hold('BANK_SNAPSHOT_SCOPE_UNAVAILABLE');
 const project=await tx.project.findFirst({where:{id:p.projectId,companyId:company.id},select:{id:true}});
 if(!project)return hold('BANK_SNAPSHOT_SCOPE_UNAVAILABLE');
 const rows=await tx.payment.findMany({where:{companyId:company.id,projectId:project.id,id:{in:p.paymentIds}},select:{id:true,companyId:true,projectId:true,paymentDate:true,paymentDirection:true,amount:true,currencyCode:true,reference:true,state:true,cancelledAt:true},orderBy:{id:'asc'},take:p.paymentIds.length+1});
 const selected=new Set(p.paymentIds);
 if(rows.length!==selected.size)return hold('BANK_SNAPSHOT_SELECTION_MISMATCH');
 const payments=[];
 for(const row of rows){
  if(!selected.delete(row.id)||row.companyId!==company.id||row.projectId!==project.id||!(row.paymentDate instanceof Date)||!Number.isFinite(row.paymentDate.getTime()))return hold('BANK_SNAPSHOT_SELECTION_MISMATCH');
  const amount=satang(row.amount);
  if(amount===null)return hold('BANK_SNAPSHOT_AMOUNT_INVALID');
  payments.push({id:row.id.toUpperCase(),companyCode:p.companyCode,accountCode:p.accountCode,currency:row.currencyCode,date:row.paymentDate.toISOString().slice(0,10),direction:row.paymentDirection,satang:amount,reference:row.reference,state:row.state,cancelled:row.cancelledAt!==null});
 }
 return payments;
}
// Internal test seam: only invoked in a read-only repeatable-read transaction after fixture proof.
export async function readSelectedPaymentSnapshot(tx,p,identity,expectedFingerprint,handoff){
 if(handoff!==undefined&&(typeof expectedFingerprint!=='string'||!sha.test(expectedFingerprint)))return hold('BANK_HANDOFF_PIN_REQUIRED');
 await tx.$executeRaw`SET TRANSACTION READ ONLY`;
 if(!await isDataIntakeFixture(tx,identity))return hold('DISPOSABLE_DATABASE_REQUIRED');
 const payments=await readSelectedPaymentRows(tx,p);
 if(!Array.isArray(payments))return payments;
 const {projectId,paymentIds,...statement}=p;
 const result=reconcileMappedBankStatement({...statement,payments});
 if(result.status==='HOLD')return result;
 const snapshotFingerprint=createHash('sha256').update(JSON.stringify(['SYNTHETIC_SELECTED_PAYMENT_SNAPSHOT_V1',projectId,result.statementFingerprint])).digest('hex');
 if(expectedFingerprint!==undefined&&snapshotFingerprint!==expectedFingerprint)return hold('BANK_SNAPSHOT_PIN_MISMATCH');
 const snapshot={...result,snapshotFingerprint,pinStatus:expectedFingerprint===undefined?'CREATED':'MATCHED',snapshotScope:'EXPLICIT_SELECTED_PAYMENT_IDS_ONLY',accountAssignmentVerified:false,statementCompletenessVerified:false};
 if(handoff!==undefined){
  const {companyCode,accountCode,currency,fromDate,toDate,bankCsv}=statement;
  const bank=parseMappedBankCsv(bankCsv,{companyCode,accountCode,currency});
  if(bank.status==='HOLD')return bank;
  return bindSnapshotHandoff(snapshot,expectedFingerprint,{companyCode,accountCode,currency,fromDate,toDate,bank:bank.rows,payments},handoff.review,prepareSyntheticBankExceptionHandoff);
 }
 return snapshot;
}
export async function reconcileDisposableBankStatement(input){return runDisposableSnapshot(input);}
export async function prepareDisposableBankExceptionHandoff(input){
 if(typeof input.expectedFingerprint!=='string'||!sha.test(input.expectedFingerprint))return hold('BANK_HANDOFF_PIN_REQUIRED');
 return runDisposableSnapshot(input,{review:input.review});
}
async function runDisposableSnapshot({url,identity,payload,expectedFingerprint},handoff){
 if(!validInput(payload,expectedFingerprint))return hold('BANK_SNAPSHOT_INPUT_INVALID');
 return withFixtureSnapshot(url,identity,tx=>readSelectedPaymentSnapshot(tx,payload,identity,expectedFingerprint,handoff));
}

/** Read every explicit statement selection from the same owned PostgreSQL snapshot. */
export async function reconcileDisposableBankStatementSeries({url,identity,payload,expectedFingerprint}){
 const keys=['companyCode','accountCode','currency','projectId','fromDate','toDate','statements'];
 const statementKeys=['fromDate','toDate','bankCsv','paymentIds','statementBalances','expectedFingerprint'];
 const shaped=(value,fields)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Reflect.ownKeys(value).length===fields.length&&fields.every(key=>Object.hasOwn(value,key));
 if(!shaped(payload,keys)||typeof payload.fromDate!=='string'||typeof payload.toDate!=='string'||
    !Array.isArray(payload.statements)||!payload.statements.length||
    (expectedFingerprint!==undefined&&(typeof expectedFingerprint!=='string'||!sha.test(expectedFingerprint))))return hold('BANK_SERIES_SNAPSHOT_INPUT_INVALID');
 const {companyCode,accountCode,currency,projectId,fromDate,toDate,statements}=payload;
 const scope={companyCode,accountCode,currency,projectId};
 const selections=[];
 for(const entry of statements){
  if(!shaped(entry,statementKeys)||typeof entry.expectedFingerprint!=='string'||!sha.test(entry.expectedFingerprint))return hold('BANK_SERIES_SNAPSHOT_INPUT_INVALID');
  const {expectedFingerprint:statementPin,...statement}=entry;
  const selection={...scope,...statement};
  if(!validInput(selection))return hold('BANK_SERIES_SNAPSHOT_INPUT_INVALID');
  selections.push({selection,statementPin});
 }
 return withFixtureSnapshot(url,identity,async tx=>{
  await tx.$executeRaw`SET TRANSACTION READ ONLY`;
  if(!await isDataIntakeFixture(tx,identity))return hold('DISPOSABLE_DATABASE_REQUIRED');
  const canonical=[];
  for(const {selection,statementPin} of selections){
   const payments=await readSelectedPaymentRows(tx,selection);
   if(!Array.isArray(payments))return payments;
   canonical.push({fromDate:selection.fromDate,toDate:selection.toDate,bankCsv:selection.bankCsv,
    statementBalances:selection.statementBalances,payments,expectedFingerprint:statementPin});
  }
  const result=reconcileMappedBankStatementSeries({companyCode,accountCode,currency,fromDate,toDate,statements:canonical});
  if(result.status==='HOLD')return result;
  const snapshotFingerprint=createHash('sha256').update(JSON.stringify(['SYNTHETIC_SELECTED_PAYMENT_SERIES_V1',projectId,result.seriesFingerprint])).digest('hex');
  if(expectedFingerprint!==undefined&&snapshotFingerprint!==expectedFingerprint)return hold('BANK_SERIES_SNAPSHOT_PIN_MISMATCH');
  return {...result,snapshotFingerprint,pinStatus:expectedFingerprint===undefined?'CREATED':'MATCHED',snapshotScope:'EXPLICIT_SELECTED_PAYMENT_IDS_ONLY'};
 });
}

async function withFixtureSnapshot(url,identity,work){
 try{requireFixtureUrl(url,identity);}catch{return hold('DISPOSABLE_DATABASE_REQUIRED');}
 let db;
 try{
  const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
  const {PrismaClient}=require('@prisma/client');db=new PrismaClient({datasourceUrl:url,log:[]});
  return await db.$transaction(work,{isolationLevel:'RepeatableRead'});
 }catch{return hold('BANK_SNAPSHOT_UNAVAILABLE');}finally{await db?.$disconnect().catch(()=>{});}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 let result=hold('BANK_SNAPSHOT_INPUT_INVALID');try{
  const connection={url:process.env.DATA_INTAKE_FIXTURE_DATABASE_URL,identity:process.env.DATA_INTAKE_FIXTURE_IDENTITY};
  if(process.argv.length===3&&process.argv[2]==='--handoff'){
   const input=await readSyntheticBankEnvelope(process.stdin);
   if(input&&typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).length===3&&['payload','expectedFingerprint','review'].every(k=>Object.hasOwn(input,k)))result=await prepareDisposableBankExceptionHandoff({...connection,payload:input.payload,expectedFingerprint:input.expectedFingerprint,review:input.review});
  }else if(process.argv.length<=3)result=await reconcileDisposableBankStatement({...connection,payload:await readSyntheticBankEnvelope(process.stdin),expectedFingerprint:process.argv[2]});
 }catch{}
 console.log(JSON.stringify(result));if(result.status==='HOLD')process.exitCode=1;else if(result.status==='SYNTHETIC_CANDIDATE_EXCEPTIONS'||result.status==='REFERRAL_INCOMPLETE')process.exitCode=2;
}
