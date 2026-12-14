import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {confirmedPayrollPeriod,isCanonicalPayrollId} from './hr-payroll-canonical-input';
import type {CensusScope,PayrollCompanyScope,readPayrollCompanyOvertimeCensus} from './hr-payroll-census';
import type {SourceOnly,SourcePeriod} from './hr-payroll-source-set';
import {reconcileSyntheticDraftCalendar} from './hr-payroll-draft-inputs';
import {prepareSyntheticPayrollCostSources} from './hr-payroll-cost-source';
import type {readSyntheticTcjCalendar} from './hr-payroll-tcj-calendar';

type Census={state:string;reason?:string;period?:SourcePeriod;rows?:readonly SourceOnly[];observedRequestDays?:number;currentApprovedRequestDayCoverage?:boolean;sourceCompletenessConfirmed?:boolean;calculationAuthorized:false;exportAuthorized:false};
type Snapshot={binding:Buffer;source:Buffer;lineageScope:Buffer|undefined};
const flags={sourceCompletenessConfirmed:false,calculationAuthorized:false,exportAuthorized:false,postingAuthorized:false} as const;
const hold=(reason:string)=>({state:'HOLD' as const,reason,...flags});
const receiptStates = {
 capture: 'SYNTHETIC_SOURCE_SNAPSHOT',
 verify: 'SYNTHETIC_SOURCE_VERIFIED',
 lock: 'SYNTHETIC_SOURCE_LOCKED',
} as const;
type ReadinessOperation = keyof typeof receiptStates;
const receipt=(requestId:string,operation:ReadinessOperation,supersedesRequestId?:string)=>Object.freeze({
 state:receiptStates[operation],
 requestId,...(supersedesRequestId===undefined?{}:{supersedesRequestId}),...flags,
});
const equal=(a:Buffer,b:Buffer)=>a.length===b.length&&timingSafeEqual(a,b);
const validScope=(s:CensusScope)=>isCanonicalPayrollId(s.companyId)&&isCanonicalPayrollId(s.employeeId)&&(s.projectId===null||isCanonicalPayrollId(s.projectId));

type ScopedCommand<S>=Readonly<{requestId:string;actorId:string;scope:S;periodStart:string;supersedesRequestId?:string}>;
export type SyntheticPayrollReviewPair<Tx,S>=Readonly<{
 makerId:string;
 checkerId:string;
 authorizeChecker:(tx:Tx,actorId:string,scope:S)=>Promise<boolean>;
}>;
type Projection={state:'HOLD';reason:string}|{state:'SOURCE';value:unknown};
const projectRow=(row:SourceOnly)=>[row.requestRevisionId,row.employmentRevisionId,row.actualEvidenceId,row.workDate,row.recordedActualMinutes,row.attendancePins.map(pin=>[pin.batchId,pin.revisionId,pin.version,pin.lineId])];
/** Shared test-only custody; no payroll record or real role is created. */
function createReadinessCustody<Tx,S>(
 run:<T>(work:(tx:Tx)=>Promise<T>)=>Promise<T>,
 authorize:(tx:Tx,actorId:string,scope:S)=>Promise<boolean>,
 pin:(scope:S)=>S,valid:(scope:S)=>boolean,bindingParts:(scope:S)=>unknown[],
 read:(tx:Tx,actorId:string,scope:S,period:SourcePeriod)=>Promise<Projection>,
 deferReceiptLookup=false,
 reviewPair?:SyntheticPayrollReviewPair<Tx,S>,
){
 if(process.env.NODE_ENV!=='test')throw Error('PAYROLL_ACTIVATION_HOLD');
 const pair=reviewPair&&Object.freeze({...reviewPair});
 if(pair&&(!isCanonicalPayrollId(pair.makerId)||!isCanonicalPayrollId(pair.checkerId)||pair.makerId===pair.checkerId))throw Error('PAYROLL_READINESS_REVIEW_PAIR_INVALID');
 const secret=randomBytes(32),saved=new Map<string,Snapshot>(),correctedReceipts=new Set<string>();let closed=false;
 const periodLocks = new Map<string, string>();
 const available=()=>!closed&&process.env.NODE_ENV==='test';
 const digest=(domain:string,value:unknown)=>{const bytes=Buffer.from(JSON.stringify(value),'utf8');try{return createHmac('sha256',secret).update(domain).update('\0').update(bytes).digest();}finally{bytes.fill(0);}};
 const close=()=>{
  closed=true;
  secret.fill(0);
  for(const row of saved.values()){row.binding.fill(0);row.source.fill(0);row.lineageScope?.fill(0);}
  saved.clear();
  correctedReceipts.clear();
  periodLocks.clear();
 };
 async function resolve(command:ScopedCommand<S>,operation:ReadinessOperation){
  if(!available())return hold('PAYROLL_ACTIVATION_HOLD');
  const verifyOnly = operation !== 'capture';
  const {requestId,actorId,periodStart,supersedesRequestId}=command,scope=pin(command.scope);
  if(!isCanonicalPayrollId(requestId)||!isCanonicalPayrollId(actorId)||!valid(scope))return hold('PAYROLL_READINESS_SCOPE_INVALID');
  if(operation === 'lock' && !pair)return hold('PAYROLL_READINESS_DENIED');
  if(pair&&actorId!==(verifyOnly?pair.checkerId:pair.makerId))return hold('PAYROLL_READINESS_DENIED');
  if(supersedesRequestId!==undefined&&(!pair||!isCanonicalPayrollId(supersedesRequestId)||supersedesRequestId===requestId))return hold('PAYROLL_READINESS_CORRECTION_INVALID');
  let period:SourcePeriod;
  try{period=confirmedPayrollPeriod(periodStart);}catch{return hold('PAYROLL_READINESS_PERIOD_INVALID');}
  if(period.start!==periodStart)return hold('PAYROLL_READINESS_PERIOD_INVALID');
  const actorBinding=pair?[pair.makerId,pair.checkerId]:actorId;
  const scopedPeriod=[actorBinding,...bindingParts(scope),period.start,period.end,period.scheduledPayDate];
  const lineageScope=pair?digest('synthetic-readiness-lineage-v1',scopedPeriod):undefined;
  const binding=digest('synthetic-readiness-binding-v1',[requestId,...scopedPeriod,supersedesRequestId??null]);
  const authorized=async(tx:Tx)=>{
   if(!available()||!await authorize(tx,pair?.makerId??actorId,scope)||!available())return false;
   return !pair||!verifyOnly||await pair.authorizeChecker(tx,actorId,scope)&&available();
  };
  let source:Buffer|undefined;
  try{
   // Re-authorize even a known receipt; no unauthorized existence oracle.
   const outcome=await run(async tx=>{
    if(!await authorized(tx))return hold('PAYROLL_READINESS_DENIED');
    // Company authorization alone does not grant access to every member.
    // Defer receipt existence checks until population authorization/readback.
    if(!deferReceiptLookup){
     const prior=saved.get(requestId);
     if(prior&&!equal(prior.binding,binding))return hold('PAYROLL_READINESS_REPLAY_MISMATCH');
     if(verifyOnly&&!prior)return hold('PAYROLL_READINESS_RECEIPT_UNAVAILABLE');
     if(!prior&&saved.size>=128)return hold('PAYROLL_READINESS_CAPACITY_HOLD');
    }
    const result=await read(tx,actorId,scope,period);
    if(!available())return hold('PAYROLL_ACTIVATION_HOLD');
    if(result.state==='HOLD')return hold(result.reason);
    source?.fill(0);source=digest('synthetic-readiness-source-v1',result.value);
    if(!await authorized(tx))return hold('PAYROLL_READINESS_DENIED');
    return receipt(requestId,operation,supersedesRequestId);
   });
   // Never publish before successful transaction completion. A retry can race
   // another capture while the transaction awaits: compare synchronously here.
   if(outcome.state==='HOLD')return outcome;
   if(!available()||!source)return hold('PAYROLL_ACTIVATION_HOLD');
   // A synthetic period lock is published only after a committed checker read.
   // Check and set without awaiting so competing calls cannot choose two receipts.
   const periodKey = lineageScope?.toString('hex');
   const lockedRequestId = periodKey === undefined ? undefined : periodLocks.get(periodKey);
   if(lockedRequestId !== undefined && lockedRequestId !== requestId)return hold('PAYROLL_READINESS_PERIOD_LOCKED');
   const prior=saved.get(requestId);
   if(prior){
    if(!equal(prior.binding,binding))return hold('PAYROLL_READINESS_REPLAY_MISMATCH');
    if(correctedReceipts.has(requestId))return hold('PAYROLL_READINESS_SUPERSEDED');
    if(!equal(prior.source,source))return hold('PAYROLL_READINESS_SOURCE_CHANGED');
    if(operation === 'lock' && periodKey !== undefined)periodLocks.set(periodKey, requestId);
    return outcome;
   }
   if(verifyOnly)return hold('PAYROLL_READINESS_RECEIPT_UNAVAILABLE');
   if(saved.size>=128)return hold('PAYROLL_READINESS_CAPACITY_HOLD');
   // Publish a correction only after reauthorization, full source readback
   // and successful transaction completion. Each receipt has at most one successor.
   if(supersedesRequestId!==undefined){
    const predecessor=saved.get(supersedesRequestId);
    if(!lineageScope||!predecessor?.lineageScope||!equal(lineageScope,predecessor.lineageScope))return hold('PAYROLL_READINESS_PREDECESSOR_UNAVAILABLE');
    if(correctedReceipts.has(supersedesRequestId))return hold('PAYROLL_READINESS_CORRECTION_CONFLICT');
    if(equal(predecessor.source,source))return hold('PAYROLL_READINESS_CORRECTION_UNCHANGED');
   }
   saved.set(requestId,{binding:Buffer.from(binding),source:Buffer.from(source),lineageScope:lineageScope&&Buffer.from(lineageScope)});
   if(supersedesRequestId!==undefined)correctedReceipts.add(supersedesRequestId);
   return outcome;
  }catch{return hold('PAYROLL_READINESS_TRANSACTION_HOLD');}finally{binding.fill(0);source?.fill(0);lineageScope?.fill(0);}
 }
 return Object.freeze({
  capture: (command: ScopedCommand<S>) => resolve(command, 'capture'),
  verify: (command: ScopedCommand<S>) => resolve(command, 'verify'),
  lock: (command: ScopedCommand<S>) => resolve(command, 'lock'),
  close,
 });
}

/** Existing single-scope workflow, same admitted projection and receipt. */
export function createPayrollReadinessWorkflow<Tx>(
 run:<T>(work:(tx:Tx)=>Promise<T>)=>Promise<T>,
 authorize:(tx:Tx,actorId:string,scope:CensusScope)=>Promise<boolean>,
 read:(tx:Tx,scope:CensusScope,periodStart:string)=>Promise<Census>,
){
 return createReadinessCustody<Tx,CensusScope>(run,authorize,
  s=>Object.freeze({companyId:s.companyId,employeeId:s.employeeId,projectId:s.projectId}),validScope,
  s=>[s.companyId,s.employeeId,s.projectId],async(tx,_actor,scope,period)=>{
   const result=await read(tx,scope,period.start);
   if(result.state!=='CURRENT_APPROVED_OVERTIME_CENSUS_ONLY'||result.calculationAuthorized!==false||result.exportAuthorized!==false||result.sourceCompletenessConfirmed!==false||result.currentApprovedRequestDayCoverage!==true||!result.rows?.length||result.rows.length!==result.observedRequestDays||result.rows.length>1000||result.period?.start!==period.start||result.period.end!==period.end||result.period.scheduledPayDate!==period.scheduledPayDate)return hold('PAYROLL_READINESS_SOURCE_HOLD');
   if(result.rows.reduce((n,row)=>n+row.attendancePins.length,0)>10000)return hold('PAYROLL_READINESS_CAPACITY_HOLD');
   return {state:'SOURCE',value:result.rows.map(projectRow)};
  });
}
/** Company population custody reuses the same transaction/replay engine.
 * Only the explicitly authorized persisted overtime population is committed. */
export function createCompanyPayrollReadinessWorkflow<Tx>(
 run:<T>(work:(tx:Tx)=>Promise<T>)=>Promise<T>,
 authorize:(tx:Tx,actorId:string,scope:PayrollCompanyScope)=>Promise<boolean>,
 read:(tx:Tx,actorId:string,scope:PayrollCompanyScope,periodStart:string)=>ReturnType<typeof readPayrollCompanyOvertimeCensus>,
){
 return createReadinessCustody<Tx,PayrollCompanyScope>(run,authorize,
  s=>Object.freeze({companyId:s.companyId}),s=>isCanonicalPayrollId(s.companyId),s=>['company-ot-population-v1',s.companyId],
  async(tx,actor,scope,period)=>{
   const result=await read(tx,actor,scope,period.start);
   if(result.state==='HOLD')return hold(result.reason==='PAYROLL_READINESS_DENIED'?'PAYROLL_READINESS_DENIED':'PAYROLL_READINESS_SOURCE_HOLD');
   if(result.state!=='COMPANY_OVERTIME_CENSUS_ONLY'||result.sourceCompletenessConfirmed!==false||result.calculationAuthorized!==false||result.exportAuthorized!==false||result.period.start!==period.start||result.period.end!==period.end||result.period.scheduledPayDate!==period.scheduledPayDate)return hold('PAYROLL_READINESS_SOURCE_HOLD');
   return {state:'SOURCE',value:result.members.map(m=>[m.scope.employeeId,m.scope.projectId,m.rows.map(projectRow)])};
  },true);
}

/** Separate roster-bound custody. The earlier OT-only receipt remains unchanged.
 * Receipt lookups occur only after full Company/employee/member authorization. */
export function createCompanyRosterPayrollReadinessWorkflow<Tx>(
 run:<T>(work:(tx:Tx)=>Promise<T>)=>Promise<T>,
 authorize:(tx:Tx,actorId:string,scope:PayrollCompanyScope)=>Promise<boolean>,
 read:(tx:Tx,actorId:string,scope:PayrollCompanyScope,periodStart:string)=>ReturnType<typeof import('./hr-payroll-roster').readCompanyPayrollRoster>,
){
 return createReadinessCustody<Tx,PayrollCompanyScope>(run,authorize,
  s=>Object.freeze({companyId:s.companyId}),s=>isCanonicalPayrollId(s.companyId),s=>['company-roster-source-v1',s.companyId],
  async(tx,actor,scope,period)=>{
   const result=await read(tx,actor,scope,period.start);
   if(result.state==='HOLD')return hold(result.reason==='PAYROLL_READINESS_DENIED'?'PAYROLL_READINESS_DENIED':'PAYROLL_READINESS_SOURCE_HOLD');
   if(result.state!=='COMPANY_ROSTER_SOURCE_ONLY'||result.sourceCompletenessConfirmed!==false||result.calculationAuthorized!==false||result.exportAuthorized!==false||result.period.start!==period.start||result.period.end!==period.end||result.period.scheduledPayDate!==period.scheduledPayDate||!result.roster.length||result.roster.length>1000)return hold('PAYROLL_READINESS_SOURCE_HOLD');
   return {state:'SOURCE',value:[result.roster.map(r=>[r.employeeId,r.isActive,r.employmentId,r.currentVersion,r.revisionId,r.startDate,r.endDate,r.employmentInput,r.overtimeInput,r.attendanceInput,r.payableInput]),result.members.map(m=>[m.scope.employeeId,m.scope.projectId,m.rows.map(projectRow)])]};
  },true);
}

/** R13 confidential roster, OT and current attendance input commitment.
 * Source observation only; no payable completeness, durable record or grants. */
export function createCompanyAttendancePayrollReadinessWorkflow<Tx>(
 run:<T>(work:(tx:Tx)=>Promise<T>)=>Promise<T>,
 authorize:(tx:Tx,actorId:string,scope:PayrollCompanyScope)=>Promise<boolean>,
 read:(tx:Tx,actorId:string,scope:PayrollCompanyScope,periodStart:string)=>ReturnType<typeof import('./hr-payroll-attendance-input').readCompanyPayrollAttendance>,
){
 return createReadinessCustody<Tx,PayrollCompanyScope>(run,authorize,
  s=>Object.freeze({companyId:s.companyId}),s=>isCanonicalPayrollId(s.companyId),s=>['company-attendance-input-v1',s.companyId],
  async(tx,actor,scope,period)=>{
   const result=await read(tx,actor,scope,period.start);
   if(result.state==='HOLD')return hold(result.reason==='PAYROLL_READINESS_DENIED'?'PAYROLL_READINESS_DENIED':'PAYROLL_READINESS_SOURCE_HOLD');
   if(result.state!=='COMPANY_ATTENDANCE_INPUTS_ONLY'||result.sourceCompletenessConfirmed!==false||result.calculationAuthorized!==false||result.exportAuthorized!==false||result.period.start!==period.start||result.period.end!==period.end||result.period.scheduledPayDate!==period.scheduledPayDate||!result.coverage.length||result.coverage.length!==result.roster.roster.length||result.coverage.length>1000||result.submitted.length+result.pending.length>10000)return hold('PAYROLL_READINESS_SOURCE_HOLD');
   return {state:'SOURCE',value:[result.roster.roster.map(r=>[r.employeeId,r.isActive,r.employmentId,r.currentVersion,r.revisionId,r.startDate,r.endDate,r.employmentInput,r.overtimeInput,r.attendanceInput,r.payableInput]),result.roster.members.map(m=>[m.scope.employeeId,m.scope.projectId,m.rows.map(projectRow)]),result.coverage,result.submitted,result.pending]};
  },true);
}

/** R14 source-only receipt includes recorded employment windows and leave facts. */
export function createCompanyPeriodPayrollReadinessWorkflow<Tx>(
 run:<T>(work:(tx:Tx)=>Promise<T>)=>Promise<T>,
 authorize:(tx:Tx,actorId:string,scope:PayrollCompanyScope)=>Promise<boolean>,
 read:(tx:Tx,actorId:string,scope:PayrollCompanyScope,periodStart:string)=>ReturnType<typeof import('./hr-payroll-period-input').readCompanyPayrollPeriodInputs>,
 readCalendar?:(tx:Tx,scope:PayrollCompanyScope,result:Extract<Awaited<ReturnType<typeof read>>, {state:'COMPANY_PERIOD_INPUTS_ONLY'}>)=>ReturnType<typeof readSyntheticTcjCalendar>,
 reviewPair?:SyntheticPayrollReviewPair<Tx,PayrollCompanyScope>,
){
 return createReadinessCustody<Tx,PayrollCompanyScope>(run,authorize,
  s=>Object.freeze({companyId:s.companyId}),s=>isCanonicalPayrollId(s.companyId),s=>['company-period-input-v1',s.companyId],
  async(tx,actor,scope,period)=>{
   const result=await read(tx,actor,scope,period.start);
   if(result.state==='HOLD')return hold(result.reason==='PAYROLL_READINESS_DENIED'?'PAYROLL_READINESS_DENIED':'PAYROLL_READINESS_SOURCE_HOLD');
   if(result.state!=='COMPANY_PERIOD_INPUTS_ONLY'||result.sourceCompletenessConfirmed!==false||result.calculationAuthorized!==false||result.exportAuthorized!==false||result.period.start!==period.start||result.period.end!==period.end||result.period.scheduledPayDate!==period.scheduledPayDate||!result.coverage.length||result.coverage.length!==result.inputs.roster.roster.length||result.coverage.length>1000||result.windows.length>10000||result.leave.length>10000)return hold('PAYROLL_READINESS_SOURCE_HOLD');
   const costSources=prepareSyntheticPayrollCostSources(result.draftInputs,result.projectSources);
   if(costSources===null)return hold('PAYROLL_COST_SOURCE_RECONCILIATION_HOLD');
   const i=result.inputs;
   const sources = [i.roster.roster.map(r=>[r.employeeId,r.isActive,r.employmentId,r.currentVersion,r.revisionId,r.startDate,r.endDate,r.employmentInput,r.overtimeInput,r.attendanceInput,r.payableInput]),i.roster.members.map(m=>[m.scope.employeeId,m.scope.projectId,m.rows.map(projectRow)]),i.coverage,i.submitted,i.pending,result.windows,result.leave,result.coverage,result.daySources,result.projectSources,result.draftInputs,costSources];
   const calendar = await readCalendar?.(tx,scope,result);
   if(calendar?.state==='HOLD')return hold(calendar.reason);
   if(calendar?.state==='TCJ_DATED_CALENDAR_SOURCE_ONLY'){
    const draftCalendar=reconcileSyntheticDraftCalendar(result.draftInputs,calendar.observed);
    if(draftCalendar===null)return hold('PAYROLL_DRAFT_CALENDAR_RECONCILIATION_HOLD');
    return {state:'SOURCE',value:[...sources,calendar,draftCalendar]};
   }
   return {state:'SOURCE',value:sources};
  },true,reviewPair);
}
