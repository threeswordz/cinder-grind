import { readConfirmedMonthlyAllowanceSource } from './hr-payroll-monthly-allowance-source';
import type { HrPrivateCrypto } from './hr-private-crypto';
import {createPayrollReadinessWorkflow,createCompanyPayrollReadinessWorkflow,createCompanyRosterPayrollReadinessWorkflow,createCompanyAttendancePayrollReadinessWorkflow,createCompanyPeriodPayrollReadinessWorkflow} from './hr-payroll-readiness-workflow';
import type {SyntheticPayrollReviewPair} from './hr-payroll-readiness-workflow';
import {readPayrollOvertimeCensus,readPayrollCompanyOvertimeCensus,type PayrollCompanyScope,type CensusScope} from './hr-payroll-census';
import {prepareSelectedPayrollSources,type SourceSelection} from './hr-payroll-source-set';
import {readCompanyPayrollRoster,type PayrollRosterEmployee} from './hr-payroll-roster';
import {readCompanyPayrollAttendance,readCompanyPayrollAttendanceHoldReview} from './hr-payroll-attendance-input';
import {readCompanyPayrollPeriodInputs} from './hr-payroll-period-input';
import {readSyntheticTcjCalendar,type SyntheticTcjCalendarRevision} from './hr-payroll-tcj-calendar';
import type {Prisma,PrismaClient} from '@prisma/client';
import {readCurrentAttendanceEvidence} from './attendance-evidence';
import {confirmedPayrollPeriod,decodePayrollEvidence,isCanonicalPayrollId} from './hr-payroll-canonical-input';
import {preparePayrollOvertimeSource,type CapturedOvertime} from './hr-payroll-source-readiness';
import {assertHrCaptureReadback} from './requests/hr-capture-readback';
import {createHash} from 'node:crypto';
import type {PrismaService} from '../prisma/prisma.service';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {saveReviewedJournalDrafts,readReviewedJournalDrafts} from '../accounting/reviewed-journal-draft-save';
import type {DraftTarget,ReviewedLine} from '../accounting/reviewed-journal-draft-command';
import {reconcileSyntheticPayrollLedgerReview,reconcileSyntheticPayrollStatementTotals,reconcileSyntheticPayrollOutputControls,type SyntheticPayrollStatementFixture,type SyntheticPayrollOutputControlFixture} from './hr-payroll-cost-rehearsal';
import {readSyntheticPayrollGlReviewSource,type SyntheticPayrollGlSelection} from './hr-payroll-ledger-review-source';

const held=(reason:string)=>({state:'HOLD' as const,reason,calculationAuthorized:false as const,exportAuthorized:false as const});
const validScope=(scope:CensusScope)=>isCanonicalPayrollId(scope.companyId)&&isCanonicalPayrollId(scope.employeeId)&&(scope.projectId===null||isCanonicalPayrollId(scope.projectId));
/** Internal synthetic-only same-snapshot adapter. Caller must independently
 * authorize this exact persisted scope. No controller, grant, payroll posting,
 * bank export, wages or entitlement calculation. Never accept client pins. */
export async function readSyntheticPayrollOvertimeSource(tx:Prisma.TransactionClient,scope:CensusScope,revisionId:string,workDate:string){
  if(process.env.NODE_ENV!=='test')return held('PAYROLL_ACTIVATION_HOLD');
  const pinned=Object.freeze({...scope});
  if(!validScope(pinned)||!isCanonicalPayrollId(revisionId))return held('PAYROLL_SOURCE_SCOPE_INVALID');
  const {companyId,employeeId,projectId}=pinned,id=revisionId;
  let period:ReturnType<typeof confirmedPayrollPeriod>;
  try{period=confirmedPayrollPeriod(workDate);}catch{return held('PAYROLL_SOURCE_PERIOD_INVALID');}
  const date=new Date(workDate+'T00:00:00.000Z');
  const isolation=await tx.$queryRaw<{level:string}[]>`SELECT current_setting('transaction_isolation') AS level`;
  if(isolation.length!==1||isolation[0]?.level!=='serializable')return held('PAYROLL_SOURCE_TRANSACTION_HOLD');
  const row=await tx.hrWorkRequestRevision.findFirst({where:{id,companyId,projectId,request:{companyId,employeeId,kind:'OVERTIME'}},
    select:{id:true,companyId:true,projectId:true,makerUserId:true,version:true,operation:true,employmentRevisionId:true,
      request:{select:{companyId:true,employeeId:true,kind:true,currentVersion:true}},
      employmentRevision:{select:{id:true,companyId:true,employment:{select:{companyId:true,employeeId:true}}}},
      approvalInstance:{select:{companyId:true,entityType:true,entityId:true,approvalState:true}},
      days:{where:{workDate:date},select:{companyId:true,revisionId:true,workDate:true,requestedOvertimeMinutes:true}}}});
  if(!row||row.version!==row.request.currentVersion||row.approvalInstance.approvalState!=='APPROVED'||!['REQUEST','CORRECTION'].includes(row.operation))return held('REQUEST_NOT_CURRENT_APPROVED');
  if(row.id!==id||row.companyId!==companyId||row.projectId!==projectId||!isCanonicalPayrollId(row.makerUserId)||row.request.companyId!==companyId||row.request.employeeId!==employeeId||row.request.kind!=='OVERTIME'||row.approvalInstance.companyId!==companyId||row.approvalInstance.entityType!=='HR_WORK_REQUEST_REVISION'||row.approvalInstance.entityId!==id||row.employmentRevision.id!==row.employmentRevisionId||row.employmentRevision.companyId!==companyId||row.employmentRevision.employment.companyId!==companyId||row.employmentRevision.employment.employeeId!==employeeId)return held('PAYROLL_REQUEST_SCOPE_MISMATCH');
  const day=row.days[0],requestedMinutes=day?.requestedOvertimeMinutes;
  if(row.days.length!==1||requestedMinutes==null||!day||day.companyId!==companyId||day.revisionId!==id||day.workDate.getTime()!==date.getTime())return held('REQUEST_DAY_MISSING');
  const saved=await tx.hrActualOvertimeEvidence.findUnique({where:{revisionId_workDate:{revisionId:id,workDate:date}},select:{id:true,revisionId:true,companyId:true,workDate:true,actorUserId:true,requestedMinutes:true,actualMinutes:true,excessReason:true,attendancePins:true,selectedIntervals:true}});
  if(!saved)return held('ACTUAL_EVIDENCE_MISSING');
  let capture:CapturedOvertime;
  try{
    const decoded=decodePayrollEvidence(saved.attendancePins,saved.selectedIntervals);
    assertHrCaptureReadback(saved,{companyId,revisionId:id,actorUserId:row.makerUserId,workDate:date,requestedMinutes},()=>decoded);
    capture={id:saved.id,revisionId:saved.revisionId,companyId:saved.companyId,workDate:saved.workDate.toISOString().slice(0,10),
      requestedMinutes:saved.requestedMinutes,actualMinutes:saved.actualMinutes,excessReason:saved.excessReason,...decoded};
  }catch{return held('ACTUAL_EVIDENCE_MISMATCH');}
  const current=await readCurrentAttendanceEvidence(tx,{companyId,employeeId,sourceProjectId:projectId,workDate});
  const prepared=preparePayrollOvertimeSource({revisionId:id,version:row.version,currentVersion:row.request.currentVersion,approvalState:row.approvalInstance.approvalState,
    operation:row.operation,companyId,employeeId,employmentRevisionId:row.employmentRevisionId,projectId,workDate,requestedMinutes},
    capture,current.map(line=>({...line,projectId:line.sourceProjectId})));
  return prepared.state==='SOURCE_ONLY'?{...prepared,period}:prepared;
}

/** Selected readback only: no inferred population completeness or payroll run.
 * Reuse the exact same caller-owned serializable transaction for every pin. */
export async function readSyntheticPayrollOvertimeSourceSet(tx:Prisma.TransactionClient,scope:CensusScope,periodStart:string,selections:readonly SourceSelection[]){
  if(process.env.NODE_ENV!=='test')return held('PAYROLL_ACTIVATION_HOLD');
  const pinned=Object.freeze({...scope});
  if(!validScope(pinned))return held('PAYROLL_SOURCE_SCOPE_INVALID');
  let period:ReturnType<typeof confirmedPayrollPeriod>;
  try{period=confirmedPayrollPeriod(periodStart);}catch{return held('PAYROLL_SOURCE_SET_INVALID');}
  if(period.start!==periodStart)return held('PAYROLL_SOURCE_SET_INVALID');
  return prepareSelectedPayrollSources(selections,period,selection=>readSyntheticPayrollOvertimeSource(tx,pinned,selection.requestRevisionId,selection.workDate));
}

/** No caller-selected request IDs; enumerate the persisted scoped population.
 * Remains internal test-only; caller must authorize exact scope first. */
export async function readSyntheticPayrollOvertimeCensus(tx:Prisma.TransactionClient,scope:CensusScope,periodStart:string){
  if(process.env.NODE_ENV!=='test')return held('PAYROLL_ACTIVATION_HOLD');
  return readPayrollOvertimeCensus(tx,scope,periodStart,(pinned,selection)=>readSyntheticPayrollOvertimeSource(tx,pinned,selection.requestRevisionId,selection.workDate));
}

/** Synthetic source-custody entry; no Nest route, live grants or payroll state.
 * The transaction runner must use an owned disposable Serializable fixture. */
export function createSyntheticPayrollReadinessWorkflow(
  run:<T>(work:(tx:Prisma.TransactionClient)=>Promise<T>)=>Promise<T>,
  authorize:(tx:Prisma.TransactionClient,actorId:string,scope:CensusScope)=>Promise<boolean>,
){
  return createPayrollReadinessWorkflow(run,authorize,readSyntheticPayrollOvertimeCensus);
}

/** One authorized Company-period population; member authority is distinct.
 * No actual payroll role is implied by either synthetic callback. */
export function createSyntheticCompanyPayrollReadinessWorkflow(
 run:<T>(work:(tx:Prisma.TransactionClient)=>Promise<T>)=>Promise<T>,
 authorizeCompany:(tx:Prisma.TransactionClient,actorId:string,scope:PayrollCompanyScope)=>Promise<boolean>,
 authorizeMember:(tx:Prisma.TransactionClient,actorId:string,scope:CensusScope)=>Promise<boolean>,
){
 return createCompanyPayrollReadinessWorkflow(run,authorizeCompany,(tx,actorId,scope,periodStart)=>
  readPayrollCompanyOvertimeCensus(tx,scope,periodStart,
   member=>authorizeMember(tx,actorId,member),member=>readSyntheticPayrollOvertimeCensus(tx,member,periodStart)));
}

/** Explicit synthetic Company roster custody. Employee-master authority is
 * distinct from Company and individual Project/office OT source authority. */
export function createSyntheticCompanyRosterPayrollReadinessWorkflow(
 run:<T>(work:(tx:Prisma.TransactionClient)=>Promise<T>)=>Promise<T>,
 authorizeCompany:(tx:Prisma.TransactionClient,actorId:string,scope:PayrollCompanyScope)=>Promise<boolean>,
 authorizeEmployee:(tx:Prisma.TransactionClient,actorId:string,employee:PayrollRosterEmployee)=>Promise<boolean>,
 authorizeMember:(tx:Prisma.TransactionClient,actorId:string,scope:CensusScope)=>Promise<boolean>,
){
 return createCompanyRosterPayrollReadinessWorkflow(run,authorizeCompany,(tx,actorId,scope,periodStart)=>
  readCompanyPayrollRoster(tx,scope,periodStart,employee=>authorizeEmployee(tx,actorId,employee),
   belongs=>readPayrollCompanyOvertimeCensus(tx,scope,periodStart,
    member=>belongs(member)?authorizeMember(tx,actorId,member):Promise.resolve(false),
    member=>readSyntheticPayrollOvertimeCensus(tx,member,periodStart))));
}

/** Same-transaction synthetic Company roster, overtime and attendance journey.
 * No new route, real actor grant or payroll execution is authorized. */
export function createSyntheticCompanyAttendancePayrollReadinessWorkflow(
 run:<T>(work:(tx:Prisma.TransactionClient)=>Promise<T>)=>Promise<T>,
 authorizeCompany:(tx:Prisma.TransactionClient,actorId:string,scope:PayrollCompanyScope)=>Promise<boolean>,
 authorizeEmployee:(tx:Prisma.TransactionClient,actorId:string,employee:PayrollRosterEmployee)=>Promise<boolean>,
 authorizeMember:(tx:Prisma.TransactionClient,actorId:string,scope:CensusScope)=>Promise<boolean>,
){
 return createCompanyAttendancePayrollReadinessWorkflow(run,authorizeCompany,async(tx,actorId,scope,periodStart)=>{
  const employee=(s:PayrollRosterEmployee)=>authorizeEmployee(tx,actorId,s),member=(s:CensusScope)=>authorizeMember(tx,actorId,s);
  const roster=await readCompanyPayrollRoster(tx,scope,periodStart,employee,
   belongs=>readPayrollCompanyOvertimeCensus(tx,scope,periodStart,
    s=>belongs(s)?member(s):Promise.resolve(false),s=>readSyntheticPayrollOvertimeCensus(tx,s,periodStart)));
  return readCompanyPayrollAttendance(tx,scope,periodStart,roster,employee,member,s=>readCurrentAttendanceEvidence(tx,s));
 });
}

/** Caller authorizes the Company before reading within the same synthetic transaction. */
export async function readSyntheticCompanyPayrollPeriodSources(
 tx:Prisma.TransactionClient,
 scope:PayrollCompanyScope,
 periodStart:string,
 authorizeEmployee:(employee:PayrollRosterEmployee)=>Promise<boolean>,
 authorizeMember:(member:CensusScope)=>Promise<boolean>,
){
 if(process.env.NODE_ENV!=='test')return {...held('PAYROLL_ACTIVATION_HOLD'),sourceCompletenessConfirmed:false as const};
 const roster=await readCompanyPayrollRoster(tx,scope,periodStart,authorizeEmployee,
  belongs=>readPayrollCompanyOvertimeCensus(tx,scope,periodStart,
   member=>belongs(member)?authorizeMember(member):Promise.resolve(false),member=>readSyntheticPayrollOvertimeCensus(tx,member,periodStart)));
 const attendance=await readCompanyPayrollAttendance(tx,scope,periodStart,roster,authorizeEmployee,authorizeMember,member=>readCurrentAttendanceEvidence(tx,member));
 return readCompanyPayrollPeriodInputs(tx,scope,periodStart,attendance,authorizeEmployee,authorizeMember);
}

/** Same-snapshot employment dates, leave, roster, OT and attendance evidence.
 * Source observation only; no operational payroll role or route is implied. */
export function createSyntheticCompanyPeriodPayrollReadinessWorkflow(
 run:<T>(work:(tx:Prisma.TransactionClient)=>Promise<T>)=>Promise<T>,
 authorizeCompany:(tx:Prisma.TransactionClient,actorId:string,scope:PayrollCompanyScope)=>Promise<boolean>,
 authorizeEmployee:(tx:Prisma.TransactionClient,actorId:string,employee:PayrollRosterEmployee)=>Promise<boolean>,
 authorizeMember:(tx:Prisma.TransactionClient,actorId:string,scope:CensusScope)=>Promise<boolean>,
 calendarSource?:(tx:Prisma.TransactionClient,scope:PayrollCompanyScope)=>Promise<readonly SyntheticTcjCalendarRevision[]>,
 reviewPair?:SyntheticPayrollReviewPair<Prisma.TransactionClient,PayrollCompanyScope>,
){
 return createCompanyPeriodPayrollReadinessWorkflow(run,authorizeCompany,(tx,actorId,scope,periodStart)=>
  readSyntheticCompanyPayrollPeriodSources(tx,scope,periodStart,
   employee=>authorizeEmployee(tx,actorId,employee),member=>authorizeMember(tx,actorId,member)),
  calendarSource?(tx,scope,inputs)=>readSyntheticTcjCalendar(tx,scope.companyId,inputs,()=>calendarSource(tx,scope)):undefined,reviewPair);
}

/** R15 owned disposable PostgreSQL entry to the existing canonical source
 * workflow. No actual HR role/route is admitted. The Coordinator's native
 * runner must own the database and independently verify its identity. */
export function createOwnedCompanyPeriodPayrollReadinessWorkflow(
 client:Pick<PrismaClient,'$transaction'>,identity:string,
 authorizeCompany:(tx:Prisma.TransactionClient,actorId:string,scope:PayrollCompanyScope)=>Promise<boolean>,
 authorizeEmployee:(tx:Prisma.TransactionClient,actorId:string,employee:PayrollRosterEmployee)=>Promise<boolean>,
 authorizeMember:(tx:Prisma.TransactionClient,actorId:string,scope:CensusScope)=>Promise<boolean>,
 calendarSource?:(tx:Prisma.TransactionClient,scope:PayrollCompanyScope)=>Promise<readonly SyntheticTcjCalendarRevision[]>,
 reviewPair?:SyntheticPayrollReviewPair<Prisma.TransactionClient,PayrollCompanyScope>,
){
 return createSyntheticCompanyPeriodPayrollReadinessWorkflow(
  ownedPayrollReadTransaction(client,identity),authorizeCompany,authorizeEmployee,authorizeMember,calendarSource,reviewPair,
 );
}

function ownedPayrollReadTransaction(client:Pick<PrismaClient,'$transaction'>,identity:string) {
 if(process.env.NODE_ENV!=='test'||process.env.HR_PAYROLL_NATIVE_TEST!=='YES'||!(/^[a-f0-9]{32}$/.test(identity)))throw Error('HR_PAYROLL_NATIVE_NOT_ADMITTED');
 return <T>(work:(tx:Prisma.TransactionClient)=>Promise<T>)=>client.$transaction(async tx=>{
  if(process.env.NODE_ENV!=='test'||process.env.HR_PAYROLL_NATIVE_TEST!=='YES')throw Error('HR_PAYROLL_NATIVE_NOT_ADMITTED');
  await tx.$executeRaw`SET TRANSACTION READ ONLY`;
  await assertOwnedPayrollIdentity(tx,identity,'on');
  return work(tx);
 },{isolationLevel:'Serializable',maxWait:5000,timeout:30000});
}

async function assertOwnedPayrollIdentity(tx:Prisma.TransactionClient,identity:string,readOnly:'on'|'off'){
 if(process.env.NODE_ENV!=='test'||process.env.HR_PAYROLL_NATIVE_TEST!=='YES'||!(/^[a-f0-9]{32}$/.test(identity)))throw Error('HR_PAYROLL_NATIVE_NOT_ADMITTED');
  const rows=await tx.$queryRaw<{name:string;role:string;identity:string|null;version:string;host:string|null;port:number|null;isolation:string;readOnly:string}[]>`
   SELECT current_database() AS name,current_user AS role,current_setting('erp_ci.identity',true) AS identity,
   current_setting('server_version_num') AS version,host(inet_server_addr()) AS host,inet_server_port() AS port,
   current_setting('transaction_isolation') AS isolation,current_setting('transaction_read_only') AS "readOnly"`;
  const r=rows[0];
  if(rows.length!==1||!r||r.name!=='erp_hr_payroll_r15_'+identity||r.role!=='erp_ci'||r.identity!==identity||r.version!=='170011'||r.host!=='127.0.0.1'||r.port!==55432||r.isolation!=='serializable'||r.readOnly!==readOnly)throw Error('HR_PAYROLL_NATIVE_IDENTITY_HOLD');
}

/** Retained employee-specific DEC-049 allowance calculation in the same
 * owned payroll source custody. Never exposes a production permission or
 * makes the resulting component a payable payroll run. */
export function createOwnedMonthlyAllowanceCalculation(
 client:Pick<PrismaClient,'$transaction'>,identity:string,crypto:HrPrivateCrypto,
 authorizeCompany:(tx:Prisma.TransactionClient,actorId:string,scope:PayrollCompanyScope)=>Promise<boolean>,
 authorizeEmployee:(tx:Prisma.TransactionClient,actorId:string,employee:PayrollRosterEmployee)=>Promise<boolean>,
 authorizeMember:(tx:Prisma.TransactionClient,actorId:string,scope:CensusScope)=>Promise<boolean>,
){
 const run=ownedPayrollReadTransaction(client,identity);
 return (actorId:string,scope:PayrollRosterEmployee,periodStart:string)=>run(async tx=>{
  const pinned=Object.freeze({...scope});
  if(!isCanonicalPayrollId(actorId)||!isCanonicalPayrollId(pinned.companyId)||!isCanonicalPayrollId(pinned.employeeId)||
     !await authorizeCompany(tx,actorId,{companyId:pinned.companyId}))return {state:'MONTHLY_ALLOWANCE_HOLD' as const,
       reason:'MONTHLY_ALLOWANCE_SOURCE_DENIED',calculationAdmission:false as const,exportAuthorized:false as const,postingAuthorized:false as const};
  return readConfirmedMonthlyAllowanceSource(tx,pinned,periodStart,s=>authorizeEmployee(tx,actorId,s),
    s=>authorizeMember(tx,actorId,s),crypto);
 });
}

/** Review only an explicit employee selection using one owned read-only
 * snapshot. No roster completeness claim, payslip, payroll admission or
 * transfer. A held/denied employee withholds the WHOLE aggregate. */
export function createOwnedMonthlyAllowanceBatchCalculation(
 client:Pick<PrismaClient,'$transaction'>,identity:string,crypto:HrPrivateCrypto,
 authorizeCompany:(tx:Prisma.TransactionClient,actorId:string,scope:PayrollCompanyScope)=>Promise<boolean>,
 authorizeEmployee:(tx:Prisma.TransactionClient,actorId:string,employee:PayrollRosterEmployee)=>Promise<boolean>,
 authorizeMember:(tx:Prisma.TransactionClient,actorId:string,scope:CensusScope)=>Promise<boolean>,
){
 const run=ownedPayrollReadTransaction(client,identity);
 const flags={calculationAdmission:false,exportAuthorized:false,postingAuthorized:false,operationalPayoutHistoryVerified:false,rosterCompletenessProven:false} as const;
 const hold=()=>({state:'MONTHLY_ALLOWANCE_BATCH_HOLD' as const,reason:'MONTHLY_ALLOWANCE_BATCH_SELECTION_OR_SOURCE_HOLD',...flags});
 return async(actorId:string,scope:PayrollCompanyScope,periodStart:string,employeeIds:readonly string[],expectedBatchPin?:string)=>{
  if(expectedBatchPin!==undefined&&(typeof expectedBatchPin!=='string'||!/^[a-f0-9]{64}$/.test(expectedBatchPin)))return hold();
  if(!isCanonicalPayrollId(actorId)||!isCanonicalPayrollId(scope?.companyId)||!Array.isArray(employeeIds)||employeeIds.length<1||employeeIds.length>50)return hold();
  const companyId=scope.companyId,ids=[...employeeIds];
  if(!ids.every(isCanonicalPayrollId)||new Set(ids).size!==ids.length)return hold();
  ids.sort();
  let period:ReturnType<typeof confirmedPayrollPeriod>;
  try{period=confirmedPayrollPeriod(periodStart);}catch{return hold();}
  if(period.start!==periodStart||!period.scheduledPayDate.endsWith('-05'))return hold();
  return run(async tx=>{
   if(!await authorizeCompany(tx,actorId,{companyId}))return hold();
   let total=0n;
   const pins:string[][]=[];
   for(const employeeId of ids){
    const result=await readConfirmedMonthlyAllowanceSource(tx,{companyId,employeeId},periodStart,
     member=>authorizeEmployee(tx,actorId,member),member=>authorizeMember(tx,actorId,member),crypto);
    if(result.state!=='CONFIRMED_FIXED_MONTHLY_ALLOWANCES_CALCULATED'||!('sourcePin' in result)||
       typeof result.sourcePin!=='string'||!/^[a-f0-9]{64}$/.test(result.sourcePin))return hold();
    total+=BigInt(result.totalTHB.replace('.',''));
    pins.push([employeeId,result.sourcePin]);
   }
   const batchPin=createHash('sha256').update(JSON.stringify(['HR04_ALLOWANCE_BATCH_REVIEW_V1',companyId,period,pins])).digest('hex');
   if(expectedBatchPin!==undefined&&batchPin!==expectedBatchPin)return hold();
   return {state:'MONTHLY_ALLOWANCE_BATCH_REVIEWED' as const,period,selectedEmployeeCount:ids.length,
    totalTHB:(total/100n).toString()+'.'+(total%100n).toString().padStart(2,'0'),batchPin,...flags};
  });
 };
}

type LedgerReview = Parameters<typeof reconcileSyntheticPayrollLedgerReview>;
type LedgerReviewCommand = Readonly<{
 fixture: 'DISPOSABLE_PAYROLL_LEDGER_CUSTODY_ONLY';
 actorId: string;
 scope: PayrollCompanyScope;
 periodStart: string;
 gl: SyntheticPayrollGlSelection;
 choices: LedgerReview[2];
 costs: LedgerReview[3];
 ledger: LedgerReview[4];
 debitMappings?: LedgerReview[6];
 statement?: SyntheticPayrollStatementFixture;
 outputControls?: SyntheticPayrollOutputControlFixture;
}>;

const orderedPins = (rows: readonly unknown[][]) => rows.map(row => JSON.stringify(row)).sort();

/** Re-read payroll and ledger inputs in one owned snapshot. Return only an
 * aggregate fixture receipt. Current business roles and posting are separate. */
export function createOwnedCompanyPayrollLedgerReview(
 client: Pick<PrismaClient, '$transaction'>, identity: string,
 authorizeCompany: (tx: Prisma.TransactionClient, actorId: string, scope: PayrollCompanyScope) => Promise<boolean>,
 authorizeEmployee: (tx: Prisma.TransactionClient, actorId: string, employee: PayrollRosterEmployee) => Promise<boolean>,
 authorizeMember: (tx: Prisma.TransactionClient, actorId: string, scope: CensusScope) => Promise<boolean>,
) {
 const run = ownedPayrollReadTransaction(client, identity);
 return async (input: LedgerReviewCommand, expectedPin?: string) => {
  const pinned=structuredClone(input);
  return run(tx=>readCurrentPayrollLedgerReview(tx,pinned,expectedPin,authorizeCompany,authorizeEmployee,authorizeMember));
 };
}

type CompanyAuthorization=(tx:Prisma.TransactionClient,actorId:string,scope:PayrollCompanyScope)=>Promise<boolean>;
type EmployeeAuthorization=(tx:Prisma.TransactionClient,actorId:string,employee:PayrollRosterEmployee)=>Promise<boolean>;
type MemberAuthorization=(tx:Prisma.TransactionClient,actorId:string,scope:CensusScope)=>Promise<boolean>;
async function readCurrentPayrollLedgerReview(tx:Prisma.TransactionClient,input:LedgerReviewCommand,expectedPin:string|undefined,
 authorizeCompany:CompanyAuthorization,authorizeEmployee:EmployeeAuthorization,authorizeMember:MemberAuthorization){
  if (input?.fixture !== 'DISPOSABLE_PAYROLL_LEDGER_CUSTODY_ONLY' ||
      !isCanonicalPayrollId(input.actorId) || !isCanonicalPayrollId(input.scope?.companyId) ||
      (expectedPin !== undefined && (typeof expectedPin !== 'string' || !/^[a-f0-9]{64}$/.test(expectedPin)))) return null;
  const { actorId, scope, periodStart, gl, choices, costs, ledger, debitMappings, statement, outputControls } = structuredClone(input);
  Object.freeze(scope);
   if (!await authorizeCompany(tx, actorId, scope)) return null;
   const payroll = await readSyntheticCompanyPayrollPeriodSources(tx, scope, periodStart,
    employee => authorizeEmployee(tx, actorId, employee), member => authorizeMember(tx, actorId, member));
   if (payroll.state !== 'COMPANY_PERIOD_INPUTS_ONLY') return null;
   const glSource = await readSyntheticPayrollGlReviewSource(tx, scope.companyId, gl);
   if (!glSource) return null;
   const receipt = reconcileSyntheticPayrollLedgerReview(
    payroll.draftInputs, payroll.projectSources, choices, costs, ledger, glSource.rule, debitMappings,
   );
   if (receipt?.state !== 'SYNTHETIC_PAYROLL_LEDGER_REVIEW_RECONCILED') return null;

   const statementTotals = statement === undefined ? undefined : reconcileSyntheticPayrollStatementTotals(costs, statement);
   if (statementTotals === null || (statementTotals && statementTotals.employerCostSatang !== receipt.debitSatang)) return null;
   if (outputControls !== undefined && statement === undefined) return null;
   const outputTotals = outputControls === undefined || statement === undefined ? undefined :
    reconcileSyntheticPayrollOutputControls(costs, statement, outputControls);
   if (outputTotals === null) return null;
   const outputPins = outputControls === undefined ? undefined : [
    orderedPins(outputControls.componentRows.map(row => [row.employeeId, row.evidenceId, row.kind, row.amountTHB])),
    orderedPins(outputControls.paymentRows.map(row => [row.employeeId, row.evidenceId, row.amountTHB])),
   ];
   const statementPins = statement === undefined ? undefined : orderedPins(statement.rows.map(row => [
    row.employeeId, row.grossTHB, row.employeeDeductionsTHB, row.netTHB, row.employerChargesTHB,
   ]));
   const sourceDecisions = orderedPins(choices.map(row => [
    row.employeeId, row.workDate, row.projectId, row.kind, row.sourceId, row.decision,
   ]));
   const suppliedCosts = orderedPins(costs.costs.map(row => [row.employeeId, row.suppliedTHB, row.unassignedTHB]));
   const attributions = orderedPins(costs.attributions.map(row => [
    row.employeeId, row.workDate, row.projectId, row.kind, row.sourceId, row.suppliedTHB,
   ]));
   const debits = orderedPins(ledger.debitLines.map(row => [row.kind, row.projectId, row.accountId, row.amountTHB]));
   const mappingPins = debitMappings?.map(row => [row.kind, row.projectId, row.accountId]);
   const reviewPin = createHash('sha256').update(JSON.stringify([
    outputPins ? 'HR05_OWNED_LEDGER_OUTPUT_CONTROL_REVIEW_V4' : statementPins ? 'ACC07_OWNED_LEDGER_STATEMENT_REVIEW_V3' : mappingPins ? 'ACC07_OWNED_LEDGER_REVIEW_V2' : 'ACC07_OWNED_LEDGER_REVIEW_V1',
    scope.companyId, actorId, payroll.draftInputs,
    sourceDecisions, suppliedCosts, attributions, debits, ledger.balancingCredit.amountTHB, glSource.pin,
    ...(mappingPins ? [orderedPins(mappingPins)] : []),
    ...(statementPins ? [statementPins, statementTotals] : []),
    ...(outputPins ? [outputPins, outputTotals] : []),
   ])).digest('hex');
   if (expectedPin !== undefined && expectedPin !== reviewPin) return null;
   return await authorizeCompany(tx, actorId, scope) ? {
    ...receipt, reviewPin, ...(statementTotals ? {statementTotals} : {}),
    ...(outputTotals ? {outputTotals} : {}),
   } : null;
}

// Fixed test-only custody composition: live session/employee/GL draft
// capability plus the owned R15 DB, canonical source and selected explicit
// debit mapping are all re-admitted before any immutable draft is stored.
function currentSyntheticPayrollJournalDraft(prisma:PrismaService,identity:string,request:AuthenticatedUserContext,
 input:LedgerReviewCommand,target:DraftTarget,expectedReviewPin:string,
 authorizeCompany:CompanyAuthorization,authorizeEmployee:EmployeeAuthorization,authorizeMember:MemberAuthorization):ReturnType<typeof saveReviewedJournalDrafts>;
function currentSyntheticPayrollJournalDraft(prisma:PrismaService,identity:string,request:AuthenticatedUserContext,
 input:LedgerReviewCommand,target:DraftTarget,expectedReviewPin:string,
 authorizeCompany:CompanyAuthorization,authorizeEmployee:EmployeeAuthorization,authorizeMember:MemberAuthorization,expectedCommandPin:string):ReturnType<typeof readReviewedJournalDrafts>;
async function currentSyntheticPayrollJournalDraft(prisma:PrismaService,identity:string,request:AuthenticatedUserContext,
 input:LedgerReviewCommand,target:DraftTarget,expectedReviewPin:string,
 authorizeCompany:CompanyAuthorization,authorizeEmployee:EmployeeAuthorization,authorizeMember:MemberAuthorization,expectedCommandPin?:string){
 if(process.env.NODE_ENV!=='test'||!input||!target||!input.debitMappings||!/^[a-f0-9]{64}$/.test(expectedReviewPin))
  throw Error('ACC07_SYNTHETIC_PAYROLL_DRAFT_HOLD');
 const pinned=structuredClone({input,target});
 return withXpAuthorityRead(prisma,request,async scope=>{
  const {tx,auth}=scope,{input:command,target:selection}=pinned;
  await assertOwnedPayrollIdentity(tx,identity,'off');
  if(auth.userId!==command.actorId||auth.companyId!==command.scope.companyId||
    !auth.permissions.includes('accounting.synthetic.draft')||!auth.permissions.includes('accounting.synthetic.view')||
    selection.periodId!==command.gl.periodId||selection.ruleId!==command.gl.ruleId||
    selection.fixturePostingDate!==command.gl.fixtureDate)throw Error('ACC07_SYNTHETIC_PAYROLL_DRAFT_HOLD');
  const review=await readCurrentPayrollLedgerReview(tx,command,expectedReviewPin,authorizeCompany,authorizeEmployee,authorizeMember);
  if(!review||review.reviewPin!==expectedReviewPin)throw Error('ACC07_SYNTHETIC_PAYROLL_DRAFT_HOLD');
  const lines:ReviewedLine[]=[
   ...command.ledger.debitLines.map(l=>({periodId:selection.periodId,ruleId:selection.ruleId,accountId:l.accountId,
    projectId:l.projectId,side:'DEBIT' as const,amountTHB:l.amountTHB})),
   {periodId:selection.periodId,ruleId:selection.ruleId,accountId:command.ledger.balancingCredit.accountId,
    projectId:null,side:'CREDIT',amountTHB:command.ledger.balancingCredit.amountTHB},
  ];
  return expectedCommandPin===undefined?
   saveReviewedJournalDrafts(prisma,scope,'PAYROLL',review.reviewPin,command.periodStart,lines,[selection]):
   readReviewedJournalDrafts(prisma,scope,'PAYROLL',review.reviewPin,command.periodStart,lines,[selection],expectedCommandPin);
 });
}
export function saveCurrentSyntheticPayrollJournalDraft(prisma:PrismaService,identity:string,request:AuthenticatedUserContext,
 input:LedgerReviewCommand,target:DraftTarget,expectedReviewPin:string,
 authorizeCompany:CompanyAuthorization,authorizeEmployee:EmployeeAuthorization,authorizeMember:MemberAuthorization){
 return currentSyntheticPayrollJournalDraft(prisma,identity,request,input,target,expectedReviewPin,authorizeCompany,authorizeEmployee,authorizeMember);
}

/** Same-source, same-maker, no-write reconstruction of an exact payroll draft.
 * Never restart SAVE after an ambiguous response; posting remains held. */
export function recoverCurrentSyntheticPayrollJournalDraft(prisma:PrismaService,identity:string,request:AuthenticatedUserContext,
 input:LedgerReviewCommand,target:DraftTarget,expectedReviewPin:string,
 authorizeCompany:CompanyAuthorization,authorizeEmployee:EmployeeAuthorization,authorizeMember:MemberAuthorization,expectedCommandPin:string){
 if(typeof expectedCommandPin!=='string'||!/^[a-f0-9]{64}$/.test(expectedCommandPin))
  return Promise.reject(Error('SYNTHETIC_REVIEWED_DRAFT_READBACK_HOLD'));
 return currentSyntheticPayrollJournalDraft(prisma,identity,request,input,target,expectedReviewPin,authorizeCompany,authorizeEmployee,authorizeMember,expectedCommandPin);
}



/** Owned synthetic review only. This does not admit the denied attendance
 * observations into the payroll readiness or ledger workflow. */
export function createOwnedCompanyPayrollAttendanceHoldReview(
 client:Pick<PrismaClient,'$transaction'>,identity:string,
 authorizeCompany:(tx:Prisma.TransactionClient,actorId:string,scope:PayrollCompanyScope)=>Promise<boolean>,
 authorizeEmployee:(tx:Prisma.TransactionClient,actorId:string,employee:PayrollRosterEmployee)=>Promise<boolean>,
 authorizeMember:(tx:Prisma.TransactionClient,actorId:string,scope:CensusScope)=>Promise<boolean>,
){
 const run=ownedPayrollReadTransaction(client,identity);
 return async (input:Readonly<{
  fixture:'DISPOSABLE_PAYROLL_ATTENDANCE_HOLD_REVIEW_ONLY';
  actorId:string;scope:PayrollCompanyScope;periodStart:string;
  holds:Parameters<typeof readCompanyPayrollAttendanceHoldReview>[8];
 }>,expectedPin?:string)=>{
  if(input?.fixture!=='DISPOSABLE_PAYROLL_ATTENDANCE_HOLD_REVIEW_ONLY'||
     !isCanonicalPayrollId(input.actorId)||!isCanonicalPayrollId(input.scope?.companyId)||
     !Array.isArray(input.holds)||input.holds.length===0||input.holds.length>10000||
     (expectedPin!==undefined&&(typeof expectedPin!=='string'||!/^[a-f0-9]{64}$/.test(expectedPin))))return null;
  const {actorId,scope,periodStart,holds}=structuredClone(input);
  Object.freeze(scope);
  return run(async tx=>{
   if(!await authorizeCompany(tx,actorId,scope))return null;
   const employee=(member:PayrollRosterEmployee)=>authorizeEmployee(tx,actorId,member);
   const member=(source:CensusScope)=>authorizeMember(tx,actorId,source);
   const roster=await readCompanyPayrollRoster(tx,scope,periodStart,employee,
    belongs=>readPayrollCompanyOvertimeCensus(tx,scope,periodStart,
     source=>belongs(source)?member(source):Promise.resolve(false),
     source=>readSyntheticPayrollOvertimeCensus(tx,source,periodStart)));
   const receipt=await readCompanyPayrollAttendanceHoldReview(tx,scope,periodStart,roster,employee,member,
    source=>readCurrentAttendanceEvidence(tx,source),actorId,holds,expectedPin);
   return receipt&&await authorizeCompany(tx,actorId,scope)?receipt:null;
  });
 };
}
