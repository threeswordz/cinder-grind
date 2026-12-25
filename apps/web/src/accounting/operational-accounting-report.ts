import {apiRequest} from '../api/client';
import type {CloseCommand} from './operational-close-workbench';
import type {BankCommand} from './operational-bank-workbench';
import type {SettlementCommand} from './operational-settlement-workbench';
export type CloseReport='AP_AR_CANDIDATES'|'LEDGER_MOVEMENTS'|'PAYMENT_DATE_COVERAGE'|'OPENING_MOVEMENTS'|'VAT_POSTED_ALLOCATIONS';
export type SettlementReport='PAYMENT_ALLOCATIONS'|'AP_AR_CURRENT_BALANCES';
export type BankReport='BANK_CANDIDATES';
import type {FinancialPeriod,pinWhtBatch,pinAssetBatch,pinPayroll} from './operational-financial-workbench';
export type FinancialReport='STATUTORY_DECLARED'|'ASSET_PROPOSAL'|'PAYROLL_AGGREGATE';
type Report=CloseReport|SettlementReport|BankReport;
type FinancialCommand=ReturnType<typeof pinWhtBatch>|ReturnType<typeof pinAssetBatch>|ReturnType<typeof pinPayroll>;
const hold=():never=>{throw Error('OPERATIONAL_ACCOUNTING_REPORT_HOLD');};
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const shape=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export async function fetchAccountingReport(command:CloseCommand|SettlementCommand|BankCommand,report:Report){
 const project='projectId' in command?command.projectId:null;
 if(!uuid(command.companyId)||!uuid(command.periodId)||!hash(command.expectedReviewPin)||(project!==null&&(!uuid(project)||!('expectedHandoffPin' in command)||!hash(command.expectedHandoffPin))))return hold();
 const bank=report==='BANK_CANDIDATES',allocation=report==='PAYMENT_ALLOCATIONS'||report==='AP_AR_CURRENT_BALANCES';
 if((bank||allocation)!==(project!==null)||bank!==('bankCsv' in command))return hold();
 const endpoint=bank?'bank/export':allocation?'allocations/export':'report/export';
 const raw=await apiRequest<unknown>('/accounting/operational/close/'+endpoint,{method:'POST',cache:'no-store',body:JSON.stringify({...command,report})});
 return checkedReport(raw,command,project,report);
}
export async function fetchFinancialReport(period:FinancialPeriod,command:FinancialCommand,report:FinancialReport){
 const project='projectId' in command?command.projectId:null;
 if(!uuid(period.periodId)||!uuid(command.companyId)||period.companyId!==command.companyId||!hash(command.expectedReviewPin)||(project!==null&&!uuid(project)))return hold();
 const endpoint=report==='STATUTORY_DECLARED'?'tax':report==='ASSET_PROPOSAL'?'asset':'payroll';
 if((endpoint==='payroll')!==(project===null)||(endpoint==='asset')!==('periodId' in command)||('periodId' in command&&command.periodId!==period.periodId))return hold();
 const raw=await apiRequest<unknown>('/accounting/operational/reviews/'+endpoint+'/export',{method:'POST',cache:'no-store',body:JSON.stringify({report,period,command})});
 return checkedReport(raw,{...command,periodId:period.periodId},project,report);
}
async function checkedReport(raw:unknown,command:{companyId:string;periodId:string;expectedReviewPin:string|null},project:string|null,report:Report|FinancialReport){
 if(!shape(raw,['data']))return hold();
 const d=raw.data;
 const filename='accounting-'+report.toLowerCase().replace(/_/g,'-')+'-'+command.periodId+(project?'-'+project:'')+'.csv';
 if(!shape(d,['report','companyId','periodId','projectId','reviewPin','filename','contentType','rowCount','sha256','csv'])||
  d.report!==report||d.companyId!==command.companyId||d.periodId!==command.periodId||d.projectId!==project||d.reviewPin!==command.expectedReviewPin||
  d.filename!==filename||d.contentType!=='text/csv;charset=utf-8'||typeof d.rowCount!=='number'||!Number.isSafeInteger(d.rowCount)||d.rowCount<1||d.rowCount>11000||
  !hash(d.sha256)||typeof d.csv!=='string'||d.csv.length>8*1024*1024||!d.csv.endsWith('\r\n')||d.csv.split('\r\n').length!==d.rowCount+2)return hold();
 const bytes=new TextEncoder().encode(d.csv);
 if(bytes.length>8*1024*1024)return hold();
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
 if(digest!==d.sha256)return hold();
 return {filename,blob:new Blob([bytes],{type:d.contentType})};
}
export function downloadAccountingReport(report:Awaited<ReturnType<typeof fetchAccountingReport>>){
 const url=URL.createObjectURL(report.blob),a=document.createElement('a');
 try{a.href=url;a.download=report.filename;document.body.append(a);a.click();}
 finally{a.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
