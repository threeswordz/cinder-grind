import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {confirmedPayrollPeriod,isCanonicalPayrollId} from './hr-payroll-canonical-input';
import type {CensusScope} from './hr-payroll-census';
import type {SourceOnly,SourcePeriod} from './hr-payroll-source-set';

type Command=Readonly<{requestId:string;actorId:string;scope:CensusScope;periodStart:string}>;
type Census={state:string;reason?:string;period?:SourcePeriod;rows?:readonly SourceOnly[];observedRequestDays?:number;currentApprovedRequestDayCoverage?:boolean;sourceCompletenessConfirmed?:boolean;calculationAuthorized:false;exportAuthorized:false};
type Snapshot={binding:Buffer;source:Buffer};
const flags={sourceCompletenessConfirmed:false,calculationAuthorized:false,exportAuthorized:false,postingAuthorized:false} as const;
const hold=(reason:string)=>({state:'HOLD' as const,reason,...flags});
const receipt=(requestId:string,verifyOnly:boolean)=>Object.freeze({state:verifyOnly?'SYNTHETIC_SOURCE_VERIFIED' as const:'SYNTHETIC_SOURCE_SNAPSHOT' as const,requestId,...flags});
const equal=(a:Buffer,b:Buffer)=>a.length===b.length&&timingSafeEqual(a,b);
const validScope=(s:CensusScope)=>isCanonicalPayrollId(s.companyId)&&isCanonicalPayrollId(s.employeeId)&&(s.projectId===null||isCanonicalPayrollId(s.projectId));

/** Test-only source commitment workflow. The caller supplies a disposable
 * transaction runner and independently scoped synthetic authority. No payroll
 * record is created: only keyed commitments survive in this process. */
export function createPayrollReadinessWorkflow<Tx>(
 run:<T>(work:(tx:Tx)=>Promise<T>)=>Promise<T>,
 authorize:(tx:Tx,actorId:string,scope:CensusScope)=>Promise<boolean>,
 read:(tx:Tx,scope:CensusScope,periodStart:string)=>Promise<Census>,
){
 if(process.env.NODE_ENV!=='test')throw Error('PAYROLL_ACTIVATION_HOLD');
 const secret=randomBytes(32),saved=new Map<string,Snapshot>();let closed=false;
 const available=()=>!closed&&process.env.NODE_ENV==='test';
 const digest=(domain:string,value:unknown)=>{const bytes=Buffer.from(JSON.stringify(value),'utf8');try{return createHmac('sha256',secret).update(domain).update('\0').update(bytes).digest();}finally{bytes.fill(0);}};
 const close=()=>{closed=true;secret.fill(0);for(const row of saved.values()){row.binding.fill(0);row.source.fill(0);}saved.clear();};
 async function resolve(command:Command,verifyOnly:boolean){
  if(!available())return hold('PAYROLL_ACTIVATION_HOLD');
  const {requestId,actorId,periodStart}=command,scope=Object.freeze({companyId:command.scope.companyId,employeeId:command.scope.employeeId,projectId:command.scope.projectId});
  if(!isCanonicalPayrollId(requestId)||!isCanonicalPayrollId(actorId)||!validScope(scope))return hold('PAYROLL_READINESS_SCOPE_INVALID');
  let period:SourcePeriod;
  try{period=confirmedPayrollPeriod(periodStart);}catch{return hold('PAYROLL_READINESS_PERIOD_INVALID');}
  if(period.start!==periodStart)return hold('PAYROLL_READINESS_PERIOD_INVALID');
  const binding=digest('synthetic-readiness-binding-v1',[requestId,actorId,scope.companyId,scope.employeeId,scope.projectId,period.start,period.end,period.scheduledPayDate]);
  let source:Buffer|undefined;
  try{
   // Re-authorize even a known receipt; no unauthorized existence oracle.
   const outcome=await run(async tx=>{
    if(!available()||!await authorize(tx,actorId,scope)||!available())return hold('PAYROLL_READINESS_DENIED');
    const prior=saved.get(requestId);
    if(prior&&!equal(prior.binding,binding))return hold('PAYROLL_READINESS_REPLAY_MISMATCH');
    if(verifyOnly&&!prior)return hold('PAYROLL_READINESS_RECEIPT_UNAVAILABLE');
    if(!prior&&saved.size>=128)return hold('PAYROLL_READINESS_CAPACITY_HOLD');
    const result=await read(tx,scope,period.start);
    if(!available())return hold('PAYROLL_ACTIVATION_HOLD');
    if(result.state!=='CURRENT_APPROVED_OVERTIME_CENSUS_ONLY'||result.calculationAuthorized!==false||result.exportAuthorized!==false||result.sourceCompletenessConfirmed!==false||result.currentApprovedRequestDayCoverage!==true||!result.rows?.length||result.rows.length!==result.observedRequestDays||result.rows.length>1000||result.period?.start!==period.start||result.period.end!==period.end||result.period.scheduledPayDate!==period.scheduledPayDate)return hold('PAYROLL_READINESS_SOURCE_HOLD');
    // Explicit allowlist: no bank, compensation, private reason or actor data.
    // Digest includes all admitted source IDs, exact raw minutes and pins, not
    // payable totals. No source rows or digest are returned to the caller.
    if(result.rows.reduce((n,row)=>n+row.attendancePins.length,0)>10000)return hold('PAYROLL_READINESS_CAPACITY_HOLD');
    const rows=result.rows.map(row=>[row.requestRevisionId,row.employmentRevisionId,row.actualEvidenceId,row.workDate,row.recordedActualMinutes,row.attendancePins.map(pin=>[pin.batchId,pin.revisionId,pin.version,pin.lineId])]);
    source?.fill(0);source=digest('synthetic-readiness-source-v1',rows);
    if(!await authorize(tx,actorId,scope)||!available())return hold('PAYROLL_READINESS_DENIED');
    return receipt(requestId,verifyOnly);
   });
   // Never publish before successful transaction completion. A retry can race
   // another capture while the transaction awaits: compare synchronously here.
   if(outcome.state==='HOLD')return outcome;
   if(!available()||!source)return hold('PAYROLL_ACTIVATION_HOLD');
   const prior=saved.get(requestId);
   if(prior){if(!equal(prior.binding,binding))return hold('PAYROLL_READINESS_REPLAY_MISMATCH');if(!equal(prior.source,source))return hold('PAYROLL_READINESS_SOURCE_CHANGED');return receipt(requestId,verifyOnly);}
   if(verifyOnly)return hold('PAYROLL_READINESS_RECEIPT_UNAVAILABLE');
   if(saved.size>=128)return hold('PAYROLL_READINESS_CAPACITY_HOLD');
   saved.set(requestId,{binding:Buffer.from(binding),source:Buffer.from(source)});
   return receipt(requestId,verifyOnly);
  }catch{return hold('PAYROLL_READINESS_TRANSACTION_HOLD');}finally{binding.fill(0);source?.fill(0);}
 }
 return Object.freeze({capture:(command:Command)=>resolve(command,false),verify:(command:Command)=>resolve(command,true),close});
}
