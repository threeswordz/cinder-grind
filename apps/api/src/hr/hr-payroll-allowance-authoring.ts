// DEC-049 bounded disposable authoring: preserve one explicit earned-month
// source, not a payable payroll run, an entitlement default or a new grant.
// Correction/supersession and retained runtime admission remain separate.
import type { Prisma, PrismaClient } from '@prisma/client';
import type { ApprovalService } from '../approval/approval.service';
import type { HrPrivateCrypto } from './hr-private-crypto';
import type { PayrollRosterEmployee } from './hr-payroll-roster';
import type { CensusScope, PayrollCompanyScope } from './hr-payroll-census';
import { randomUUID } from 'node:crypto';
import { confirmedPayrollPeriod, isCanonicalPayrollId as id } from './hr-payroll-canonical-input';

const positions = ['MANAGER','HEAD_FOREMAN','FOREMAN','STOREKEEPER','PICKUP_DRIVER','SIX_WHEEL_DRIVER','EXCAVATOR_OPERATOR'] as const;
type Position = typeof positions[number];
type Payout = { earnedMonth:string; kind:'TELEPHONE'|'VEHICLE_CARE'; payoutId:string };
type Payload = {position:Position;historyEvidenceReference:string;historyCompleteForEarnedMonth:true;priorPayouts:Payout[]};
const plain=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const exact=(v:Record<string,unknown>,keys:readonly string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const day=(v:unknown):v is string=>{if(typeof v!=='string')return false;try{confirmedPayrollPeriod(v);return true;}catch{return false;}};
const month=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}$/.test(v)&&day(v+'-16');
const flags={calculationAdmission:false,exportAuthorized:false,postingAuthorized:false} as const;
const fail=(reason:string):never=>{throw Error(reason);};

/** The exact private schema also governs authenticated retained readback. */
export function decodeAllowancePayload(v:unknown,earnedMonth:string):Payload {
 if(!month(earnedMonth)||!plain(v)||!exact(v,['position','historyEvidenceReference','historyCompleteForEarnedMonth','priorPayouts'])||
   typeof v.position!=='string'||!positions.some(p=>p===v.position)||
   typeof v.historyEvidenceReference!=='string'||!v.historyEvidenceReference.trim()||v.historyEvidenceReference.length>200||
   v.historyCompleteForEarnedMonth!==true||!Array.isArray(v.priorPayouts)||v.priorPayouts.length>10000)
  throw Error('MONTHLY_ALLOWANCE_SOURCE_PAYLOAD_HOLD');
 const seen=new Set<string>(),priorPayouts:Payout[]=[];
 for(const p of v.priorPayouts){
  if(!plain(p)||!exact(p,['earnedMonth','kind','payoutId'])||p.earnedMonth!==earnedMonth||
     (p.kind!=='TELEPHONE'&&p.kind!=='VEHICLE_CARE')||!id(p.payoutId)||seen.has(p.kind))
    throw Error('MONTHLY_ALLOWANCE_SOURCE_PAYLOAD_HOLD');
  seen.add(p.kind);priorPayouts.push({earnedMonth,kind:p.kind,payoutId:p.payoutId});
 }
 return {position:v.position as Position,historyEvidenceReference:v.historyEvidenceReference,historyCompleteForEarnedMonth:true,priorPayouts};
}

type Command = {fixture:'DISPOSABLE_HR_ALLOWANCE_AUTHORING_ONLY';actorId:string;companyId:string;employeeId:string;employmentRevisionId:string;
 earnedMonth:string;scheduledPayDate:string;effectiveFrom:string;effectiveThrough:string|null;payload:Payload};
export function decodeAllowanceAuthoringCommand(v:unknown):Command {
 if(!plain(v)||!exact(v,['fixture','actorId','companyId','employeeId','employmentRevisionId','earnedMonth','scheduledPayDate','effectiveFrom','effectiveThrough','payload'])||
   v.fixture!=='DISPOSABLE_HR_ALLOWANCE_AUTHORING_ONLY'||!id(v.actorId)||!id(v.companyId)||!id(v.employeeId)||!id(v.employmentRevisionId)||
   !month(v.earnedMonth)||!day(v.scheduledPayDate)||!day(v.effectiveFrom)||(v.effectiveThrough!==null&&!day(v.effectiveThrough)))
   throw Error('HR_ALLOWANCE_AUTHORING_COMMAND_HOLD');
 const period=confirmedPayrollPeriod(v.earnedMonth+'-16');
 if(v.scheduledPayDate!==period.scheduledPayDate||v.effectiveFrom>v.earnedMonth+'-01'||
   (v.effectiveThrough!==null&&v.effectiveThrough<period.end))throw Error('HR_ALLOWANCE_AUTHORING_PERIOD_HOLD');
 return {fixture:v.fixture,actorId:v.actorId,companyId:v.companyId,employeeId:v.employeeId,employmentRevisionId:v.employmentRevisionId,
   earnedMonth:v.earnedMonth,scheduledPayDate:v.scheduledPayDate,effectiveFrom:v.effectiveFrom,effectiveThrough:v.effectiveThrough,
   payload:decodeAllowancePayload(v.payload,v.earnedMonth)};
}

type Transaction=Prisma.TransactionClient;
type Employment={revisionId:string;version:number;currentVersion:number;projectId:string|null;employmentStart:string;employmentEnd:string|null};
type Authority={
 company:(tx:Transaction,actorId:string,scope:PayrollCompanyScope)=>Promise<boolean>;
 employee:(tx:Transaction,actorId:string,scope:PayrollRosterEmployee)=>Promise<boolean>;
 member:(tx:Transaction,actorId:string,scope:CensusScope)=>Promise<boolean>;
};
const admitted=()=>process.env.NODE_ENV==='test'&&process.env.HR_PAYROLL_NATIVE_TEST==='YES';
/** Same owned R15 fixture boundary, intentionally not injectable or disableable. */
async function assertAuthoringIdentity(tx:Transaction,identity:string) {
 const rows=await tx.$queryRaw<{name:string;role:string;identity:string|null;version:string;host:string|null;port:number|null;isolation:string;readOnly:string}[]>`
 SELECT current_database() AS name,current_user AS role,current_setting('erp_ci.identity',true) AS identity,
 current_setting('server_version_num') AS version,host(inet_server_addr()) AS host,inet_server_port() AS port,
 current_setting('transaction_isolation') AS isolation,current_setting('transaction_read_only') AS "readOnly"`;
 const r=rows[0];
 if(!admitted()||rows.length!==1||!r||r.name!=='erp_hr_payroll_r15_'+identity||r.role!=='erp_ci'||r.identity!==identity||
    r.version!=='170011'||r.host!=='127.0.0.1'||r.port!==55432||r.isolation!=='serializable'||r.readOnly!=='off')
   fail('HR_PAYROLL_NATIVE_IDENTITY_HOLD');
}

/** Submit only an explicit first-month source and its actual ApprovalService
 * instance in one owned transaction. A prior row, including a pending/rejected
 * row, prevents a replacement until a correction policy has been authorized.
 * No role setup or business approval is performed by this writer. */
function createOwnedAllowanceSubmitter(
 client:Pick<PrismaClient,'$transaction'>,identity:string,crypto:Pick<HrPrivateCrypto,'seal'>,
 approval:Pick<ApprovalService,'start'>,authority:Authority,
) {
 if(!admitted()||!/^[a-f0-9]{32}$/.test(identity))fail('HR_PAYROLL_NATIVE_NOT_ADMITTED');
 const submitOne=async(tx:Transaction,c:Command)=>{
    const {companyId,employeeId,actorId}=c,scope=Object.freeze({companyId,employeeId});
    if(!await authority.company(tx,actorId,{companyId})||!await authority.employee(tx,actorId,scope)||
      !await tx.user.findFirst({where:{id:actorId,companyId,isActive:true},select:{id:true}}))
     fail('HR_ALLOWANCE_AUTHORING_DENIED');
    // Serialize against both employment revisions and other authoring commands
    // for this employee. The existing immutable month/version unique index is
    // also a database-backed last line of defense for concurrent version-one writers.
    const rows=await tx.$queryRaw<Employment[]>`
      SELECT r.id AS "revisionId",r.version,h.current_version AS "currentVersion",r.project_id AS "projectId",
        r.start_date::text AS "employmentStart",r.end_date::text AS "employmentEnd"
      FROM public.hr_employments h JOIN public.hr_employment_revisions r
        ON r.employment_id=h.id AND r.company_id=h.company_id AND r.version=h.current_version
      WHERE h.company_id=${companyId}::uuid AND h.employee_id=${employeeId}::uuid
      FOR UPDATE OF h`;
    const r=rows[0],period=confirmedPayrollPeriod(c.earnedMonth+'-16');
    if(rows.length!==1||!r||r.revisionId!==c.employmentRevisionId||r.currentVersion!==r.version||
      !day(r.employmentStart)||r.employmentStart>c.earnedMonth+'-01'||
      (r.employmentEnd!==null&&(!day(r.employmentEnd)||r.employmentEnd<period.end))||
      (r.projectId!==null&&!id(r.projectId)))throw Error('HR_ALLOWANCE_AUTHORING_EMPLOYMENT_HOLD');
    if(!await authority.member(tx,actorId,{...scope,projectId:r.projectId}))fail('HR_ALLOWANCE_AUTHORING_DENIED');
    const existing=await tx.$queryRaw<{id:string}[]>`
      SELECT id FROM public.hr_payroll_allowance_sources
      WHERE company_id=${companyId}::uuid AND employee_id=${employeeId}::uuid
        AND (earned_month=${c.earnedMonth+'-01'}::date OR scheduled_pay_date=${c.scheduledPayDate}::date)
      LIMIT 1`;
    if(existing.length!==0)fail('HR_ALLOWANCE_AUTHORING_DUPLICATE_HOLD');
    const sourceId=randomUUID(),version=1,plaintext=Buffer.from(JSON.stringify(c.payload),'utf8');
    let ciphertext:string;
    try { ciphertext=crypto.seal(plaintext,{companyId,employeeId,category:'payroll-allowance',recordId:sourceId,version}); }
    finally { plaintext.fill(0); }
    if(typeof ciphertext!=='string'||!ciphertext||ciphertext.length>65536)fail('HR_ALLOWANCE_AUTHORING_CIPHERTEXT_HOLD');
    const instance=await approval.start({companyId,workflowCode:'HR-R15-ALLOWANCE',entityType:'HR_PAYROLL_ALLOWANCE_SOURCE',entityId:sourceId},tx);
    const inserted=await tx.$executeRaw`
      INSERT INTO public.hr_payroll_allowance_sources
      (id,company_id,employee_id,employment_revision_id,approval_instance_id,maker_user_id,version,earned_month,scheduled_pay_date,effective_from,effective_through,ciphertext)
      VALUES(${sourceId}::uuid,${companyId}::uuid,${employeeId}::uuid,${r.revisionId}::uuid,${instance.id}::uuid,
        ${actorId}::uuid,${version},${c.earnedMonth+'-01'}::date,${c.scheduledPayDate}::date,${c.effectiveFrom}::date,${c.effectiveThrough}::date,${ciphertext})`;
    if(inserted!==1)fail('HR_ALLOWANCE_AUTHORING_INSERT_HOLD');
    return {state:'MONTHLY_ALLOWANCE_SUBMITTED' as const,sourceId,approvalInstanceId:instance.id,version,...flags};
 };
 return async (commands:readonly Command[])=>{
  try {
   return await client.$transaction(async tx=>{
    await assertAuthoringIdentity(tx,identity);
    // Stable employee lock order for overlapping batches. If any row fails,
    // all ciphertext, sources and reciprocal ApprovalService instances roll back.
    const receipts=[];
    for(const c of commands)receipts.push({employeeId:c.employeeId,...await submitOne(tx,c)});
    return receipts;
   },{isolationLevel:'Serializable',maxWait:5000,timeout:30000});
  }catch(error){
   // Never propagate database/ORM errors containing ciphertext or private
   // inputs. Known safe holds survive; conflicts fail closed without retry.
   if(error instanceof Error&&/^HR_(?:ALLOWANCE_AUTHORING_[A-Z_]+|PAYROLL_NATIVE_IDENTITY_HOLD)$/.test(error.message))throw error;
   throw Error('HR_ALLOWANCE_AUTHORING_TRANSACTION_HOLD');
  }
 };
}

/** Single-source contract remains unchanged. */
export function createOwnedMonthlyAllowanceAuthoring(
 client:Pick<PrismaClient,'$transaction'>,identity:string,crypto:Pick<HrPrivateCrypto,'seal'>,
 approval:Pick<ApprovalService,'start'>,authority:Authority,
) {
 const submit=createOwnedAllowanceSubmitter(client,identity,crypto,approval,authority);
 return async (input:unknown)=>{
  const [receipt]=await submit([decodeAllowanceAuthoringCommand(input)]);
  const {employeeId:_,...result}=receipt!;
  return result;
 };
}

/** Explicit first-month commands for one actor, Company and earned month.
 * This is not a roster inference, approval, correction or payable payroll
 * run. Batches are a bounded transactional authoring convenience only. */
export function decodeAllowanceBatchCommand(input:unknown):Command[]{
 if(!plain(input)||!exact(input,['fixture','commands'])||input.fixture!=='DISPOSABLE_HR_ALLOWANCE_BATCH_AUTHORING_ONLY'||
    !Array.isArray(input.commands)||input.commands.length<1||input.commands.length>50)fail('HR_ALLOWANCE_AUTHORING_BATCH_HOLD');
 const commands=Array.from((input as {commands:unknown[]}).commands,decodeAllowanceAuthoringCommand),first=commands[0]!;
 if(commands.some(c=>c.actorId!==first.actorId||c.companyId!==first.companyId||c.earnedMonth!==first.earnedMonth)||
    new Set(commands.map(c=>c.employeeId)).size!==commands.length)fail('HR_ALLOWANCE_AUTHORING_BATCH_HOLD');
 return commands.sort((a,b)=>a.employeeId.localeCompare(b.employeeId));
}
export function createOwnedMonthlyAllowanceBatchAuthoring(
 client:Pick<PrismaClient,'$transaction'>,identity:string,crypto:Pick<HrPrivateCrypto,'seal'>,
 approval:Pick<ApprovalService,'start'>,authority:Authority,
) {
 const submit=createOwnedAllowanceSubmitter(client,identity,crypto,approval,authority);
 return async (input:unknown)=>{
  const commands=decodeAllowanceBatchCommand(input);
  const sources=await submit(commands);
  return {state:'MONTHLY_ALLOWANCE_BATCH_SUBMITTED' as const,sources,...flags};
 };
}

type CheckerSelection={employeeId:string;sourceId:string;approvalInstanceId:string;version:number};
type CheckerCommand={checkerId:string;companyId:string;earnedMonth:string;selections:CheckerSelection[]};
export function decodeAllowanceCheckerBatch(input:unknown):CheckerCommand {
 if(!plain(input)||!exact(input,['fixture','checkerId','companyId','earnedMonth','selections'])||
   input.fixture!=='DISPOSABLE_HR_ALLOWANCE_BATCH_CHECKER_ONLY'||!id(input.checkerId)||!id(input.companyId)||!month(input.earnedMonth)||
   !Array.isArray(input.selections)||input.selections.length<1||input.selections.length>50)
  throw Error('HR_ALLOWANCE_CHECKER_BATCH_HOLD');
 const selections=Array.from(input.selections,(s:unknown):CheckerSelection=>{
  if(!plain(s)||!exact(s,['employeeId','sourceId','approvalInstanceId','version'])||
     !id(s.employeeId)||!id(s.sourceId)||!id(s.approvalInstanceId)||s.version!==1)
   throw Error('HR_ALLOWANCE_CHECKER_BATCH_HOLD');
  return {employeeId:s.employeeId,sourceId:s.sourceId,approvalInstanceId:s.approvalInstanceId,version:s.version};
 });
 for(const key of ['employeeId','sourceId','approvalInstanceId'] as const)
  if(new Set(selections.map(s=>s[key])).size!==selections.length)throw Error('HR_ALLOWANCE_CHECKER_BATCH_HOLD');
 return {checkerId:input.checkerId,companyId:input.companyId,earnedMonth:input.earnedMonth,
  selections:selections.sort((a,b)=>a.employeeId.localeCompare(b.employeeId))};
}

/** The existing owned one-step approval workflow, now as an exact selected
 * all-or-none checker command. Rehydrate the checker and lock the retained
 * employment and reciprocal approval; never accept a caller's maker/roles.
 * No replacement, multi-step policy, operational grant or payroll issuance. */
export function createOwnedMonthlyAllowanceBatchChecker(
 client:Pick<PrismaClient,'$transaction'>,identity:string,approval:Pick<ApprovalService,'approve'>,authority:Authority,
) {
 if(!admitted()||!/^[a-f0-9]{32}$/.test(identity))fail('HR_PAYROLL_NATIVE_NOT_ADMITTED');
 return async(input:unknown)=>{
  const c=decodeAllowanceCheckerBatch(input);
  try{
   return await client.$transaction(async tx=>{
    await assertAuthoringIdentity(tx,identity);
    const {companyId,checkerId}=c;
    if(!await authority.company(tx,checkerId,{companyId}))fail('HR_ALLOWANCE_CHECKER_DENIED');
    const checker=await tx.user.findFirst({where:{id:checkerId,companyId,isActive:true,company:{isActive:true}},
     select:{id:true,email:true,displayName:true,userRoles:{where:{companyId,role:{companyId,isActive:true}},select:{role:{select:{roleCode:true}}}}}});
    if(!checker||!checker.userRoles.length)throw Error('HR_ALLOWANCE_CHECKER_DENIED');
    const auth={sessionId:'',csrfTokenHash:'',userId:checker.id,companyId,email:checker.email,displayName:checker.displayName,
     roleCodes:checker.userRoles.map(r=>r.role.roleCode),permissions:[]};
    const receipts=[];
    const period=confirmedPayrollPeriod(c.earnedMonth+'-16');
    for(const s of c.selections){
     const scope={companyId,employeeId:s.employeeId};
     if(!await authority.employee(tx,checkerId,scope))fail('HR_ALLOWANCE_CHECKER_DENIED');
     const rows=await tx.$queryRaw<{makerId:string;projectId:string|null}[]>`
      SELECT s.maker_user_id AS "makerId",r.project_id AS "projectId"
      FROM public.hr_payroll_allowance_sources s
      JOIN public.hr_employment_revisions r ON r.id=s.employment_revision_id AND r.company_id=s.company_id
      JOIN public.hr_employments h ON h.id=r.employment_id AND h.company_id=s.company_id AND h.employee_id=s.employee_id AND h.current_version=r.version
      JOIN public.approval_instances a ON a.id=s.approval_instance_id AND a.company_id=s.company_id
       AND a.entity_type='HR_PAYROLL_ALLOWANCE_SOURCE' AND a.entity_id=s.id
      JOIN public.approval_workflows w ON w.id=a.approval_workflow_id AND w.company_id=s.company_id AND w.entity_type=a.entity_type
       AND w.workflow_code='HR-R15-ALLOWANCE'
      JOIN public.approval_steps st ON st.approval_workflow_id=w.id AND st.step_no=a.current_step_no AND st.required_approvals=1
      WHERE s.id=${s.sourceId}::uuid AND s.company_id=${companyId}::uuid AND s.employee_id=${s.employeeId}::uuid
       AND s.approval_instance_id=${s.approvalInstanceId}::uuid AND s.version=${s.version}
       AND s.earned_month=${c.earnedMonth+'-01'}::date AND s.scheduled_pay_date=${period.scheduledPayDate}::date
       AND r.start_date<=s.earned_month AND (r.end_date IS NULL OR r.end_date>=${period.end}::date)
       AND a.approval_state='SUBMITTED' AND a.completed_at IS NULL
       AND (SELECT count(*) FROM public.approval_steps other WHERE other.approval_workflow_id=w.id)=1
       AND NOT EXISTS(SELECT 1 FROM public.approval_actions prior WHERE prior.approval_instance_id=a.id)
       AND (SELECT count(*) FROM public.hr_payroll_allowance_sources competing WHERE competing.company_id=s.company_id
        AND competing.employee_id=s.employee_id AND (competing.earned_month=s.earned_month OR competing.scheduled_pay_date=s.scheduled_pay_date))=1
      FOR UPDATE OF a,h`;
     const row=rows[0];
     if(rows.length!==1||!row||!id(row.makerId)||row.makerId===checkerId||(row.projectId!==null&&!id(row.projectId)))
      throw Error('HR_ALLOWANCE_CHECKER_SOURCE_HOLD');
     if(!await authority.member(tx,checkerId,{...scope,projectId:row.projectId}))fail('HR_ALLOWANCE_CHECKER_DENIED');
     const result=await approval.approve(s.approvalInstanceId,auth,row.makerId,'Selected disposable allowance approval',undefined,tx);
     if(result.id!==s.approvalInstanceId||result.approvalState!=='APPROVED'||!result.completedAt)
      fail('HR_ALLOWANCE_CHECKER_DECISION_HOLD');
     receipts.push({...s,state:'APPROVED' as const});
    }
    return {state:'MONTHLY_ALLOWANCE_BATCH_APPROVED' as const,sources:receipts,...flags};
   },{isolationLevel:'Serializable',maxWait:5000,timeout:30000});
  }catch(error){
   if(error instanceof Error&&/^HR_(?:ALLOWANCE_CHECKER_[A-Z_]+|PAYROLL_NATIVE_IDENTITY_HOLD)$/.test(error.message))throw error;
   throw Error('HR_ALLOWANCE_CHECKER_TRANSACTION_HOLD');
  }
 };
}
