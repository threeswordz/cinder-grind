// ACC04: bounded read-only synthetic Payment snapshot; explicit selected IDs, never infer bank assignment.
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {reconcileMappedBankStatement,parseMappedBankCsv} from './bank-statement-intake.mjs';
import {readSyntheticBankEnvelope,reconcileSyntheticBankPayments} from './bank-reconciliation.mjs';
const hold=code=>({status:'HOLD',issues:[{code,side:'snapshot',row:0}],writeCount:0,actualReconciliation:false,postingAuthorized:false,productionAuthorized:false});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const synthetic=/^SYN_[A-Z0-9_]{1,46}$/u;
const sha=/^[0-9a-f]{64}$/u;
function fixtureUrl(raw,identity){
 if(typeof identity!=='string'||!/^[0-9a-f]{32}$/u.test(identity))return false;
 try{const u=new URL(raw);return u.protocol==='postgresql:'&&u.hostname==='127.0.0.1'&&!!u.port&&!!u.username&&!!u.password&&u.pathname==='/data_intake_'+identity&&!u.hash&&['','?schema=public'].includes(u.search);}catch{return false;}
}
function validInput(p,pin){
 const keys=['companyCode','accountCode','currency','projectId','fromDate','toDate','bankCsv','paymentIds'];
 if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).length!==keys.length||!keys.every(k=>Object.hasOwn(p,k)))return false;
 if(typeof p.companyCode!=='string'||!synthetic.test(p.companyCode)||typeof p.accountCode!=='string'||!synthetic.test(p.accountCode)||typeof p.projectId!=='string'||!uuid.test(p.projectId))return false;
 if(!Array.isArray(p.paymentIds)||p.paymentIds.length>10000||!p.paymentIds.every(x=>typeof x==='string'&&uuid.test(x))||new Set(p.paymentIds).size!==p.paymentIds.length)return false;
 if(pin!==undefined&&(typeof pin!=='string'||!sha.test(pin)))return false;
 const {companyCode,accountCode,currency,fromDate,toDate,bankCsv}=p;
 const parsed=parseMappedBankCsv(bankCsv,{companyCode,accountCode,currency});
 return parsed.status!=='HOLD'&&reconcileSyntheticBankPayments({companyCode,accountCode,currency,fromDate,toDate,bank:parsed.rows,payments:[]}).status!=='HOLD';
}
function satang(decimal){
 const s=decimal.toFixed();if(!/^(?:0|[1-9][0-9]{0,15})(?:\.[0-9]{1,2})?$/u.test(s))return null;
 const [whole,frac='']=s.split('.');return (BigInt(whole)*100n+BigInt(frac.padEnd(2,'0'))).toString();
}
// Internal test seam: only invoked in a read-only repeatable-read transaction after fixture proof.
export async function readSelectedPaymentSnapshot(tx,p,identity,expectedFingerprint){
 await tx.$executeRaw`SET TRANSACTION READ ONLY`;
 const proof=await tx.$queryRaw`SELECT current_database() AS db, host(inet_server_addr()) AS address, current_setting('data_intake_fixture.identity', true) AS identity`;
 if(proof.length!==1||proof[0].db!=='data_intake_'+identity||proof[0].address!=='127.0.0.1'||proof[0].identity!==identity)return hold('DISPOSABLE_DATABASE_REQUIRED');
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
 const {projectId,paymentIds,...statement}=p;
 const result=reconcileMappedBankStatement({...statement,payments});
 if(result.status==='HOLD')return result;
 const snapshotFingerprint=createHash('sha256').update(JSON.stringify(['SYNTHETIC_SELECTED_PAYMENT_SNAPSHOT_V1',projectId,result.statementFingerprint])).digest('hex');
 if(expectedFingerprint!==undefined&&snapshotFingerprint!==expectedFingerprint)return hold('BANK_SNAPSHOT_PIN_MISMATCH');
 return {...result,snapshotFingerprint,pinStatus:expectedFingerprint===undefined?'CREATED':'MATCHED',snapshotScope:'EXPLICIT_SELECTED_PAYMENT_IDS_ONLY',accountAssignmentVerified:false,statementCompletenessVerified:false};
}
export async function reconcileDisposableBankStatement({url,identity,payload,expectedFingerprint}){
 if(!validInput(payload,expectedFingerprint))return hold('BANK_SNAPSHOT_INPUT_INVALID');
 if(!fixtureUrl(url,identity))return hold('DISPOSABLE_DATABASE_REQUIRED');
 let db;
 try{
  const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
  const {PrismaClient}=require('@prisma/client');db=new PrismaClient({datasourceUrl:url,log:[]});
  return await db.$transaction(tx=>readSelectedPaymentSnapshot(tx,payload,identity,expectedFingerprint),{isolationLevel:'RepeatableRead'});
 }catch{return hold('BANK_SNAPSHOT_UNAVAILABLE');}finally{await db?.$disconnect().catch(()=>{});}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 let result=hold('BANK_SNAPSHOT_INPUT_INVALID');try{if(process.argv.length<=3)result=await reconcileDisposableBankStatement({url:process.env.DATA_INTAKE_FIXTURE_DATABASE_URL,identity:process.env.DATA_INTAKE_FIXTURE_IDENTITY,payload:await readSyntheticBankEnvelope(process.stdin),expectedFingerprint:process.argv[2]});}catch{}
 console.log(JSON.stringify(result));if(result.status==='HOLD')process.exitCode=1;else if(result.status==='SYNTHETIC_CANDIDATE_EXCEPTIONS')process.exitCode=2;
}
