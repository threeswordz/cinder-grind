// DEC-049 retained encrypted source, owned disposable payroll lane only.
// The approval links employee-effective eligibility and reviewed prior payout
// evidence to immutable content. No salary inference, live grant or payout.
import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { HrPrivateCrypto } from './hr-private-crypto';
import { confirmedPayrollPeriod, isCanonicalPayrollId as id } from './hr-payroll-canonical-input';
import { calculateConfirmedMonthlyAllowances } from './hr-payroll-confirmed-monthly-allowances';
import type { PayrollRosterEmployee } from './hr-payroll-roster';
import type { CensusScope } from './hr-payroll-census';

type Entitlement = Parameters<typeof calculateConfirmedMonthlyAllowances>[3][number];
type PriorPayout = Parameters<typeof calculateConfirmedMonthlyAllowances>[4][number];
type Raw = {id:string;version:number;employeeId:string;employmentRevisionId:string;approvalInstanceId:string;
 earnedMonth:string;scheduledPayDate:string;effectiveFrom:string;effectiveThrough:string|null;ciphertext:string;
 projectId:string|null;employmentStart:string;employmentEnd:string|null;currentVersion:number;employmentVersion:number;
 approvalState:string;approvalCompleted:boolean;independentApproval:boolean};
const flags={calculationAdmission:false,exportAuthorized:false,postingAuthorized:false} as const;
const held=(reason:string)=>({state:'MONTHLY_ALLOWANCE_HOLD' as const,reason,...flags});
const positions=new Set(['MANAGER','HEAD_FOREMAN','FOREMAN','STOREKEEPER','PICKUP_DRIVER','SIX_WHEEL_DRIVER','EXCAVATOR_OPERATOR']);
const plain=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));

/** Internal owned read-only transaction; caller must authorize Company and
 * employee, and actual persisted Project/office scope before decryption. */
export async function readConfirmedMonthlyAllowanceSource(
 tx:Prisma.TransactionClient, scope:PayrollRosterEmployee,periodStart:string,
 authorizeEmployee:(s:PayrollRosterEmployee)=>Promise<boolean>,
 authorizeMember:(s:CensusScope)=>Promise<boolean>,
 crypto:HrPrivateCrypto,
) {
 if(process.env.NODE_ENV!=='test'||process.env.HR_PAYROLL_NATIVE_TEST!=='YES'||!id(scope.companyId)||!id(scope.employeeId))return held('MONTHLY_ALLOWANCE_SOURCE_ACTIVATION_HOLD');
 const {companyId,employeeId}=scope;
 let period:ReturnType<typeof confirmedPayrollPeriod>;
 try{period=confirmedPayrollPeriod(periodStart);}catch{return held('MONTHLY_ALLOWANCE_PERIOD_HOLD');}
 if(period.start!==periodStart)return held('MONTHLY_ALLOWANCE_PERIOD_HOLD');
 if(!await authorizeEmployee({companyId,employeeId}))return held('MONTHLY_ALLOWANCE_SOURCE_DENIED');
 const mode=await tx.$queryRaw<{level:string;readOnly:string}[]>`
  SELECT current_setting('transaction_isolation') AS level,current_setting('transaction_read_only') AS "readOnly"
 `;
 if(mode.length!==1||mode[0]?.level!=='serializable'||mode[0]?.readOnly!=='on')return held('MONTHLY_ALLOWANCE_SOURCE_TRANSACTION_HOLD');
 if(period.scheduledPayDate.endsWith('-20'))return {state:'MONTHLY_ALLOWANCE_NOT_DUE_THIS_PERIOD' as const,period,lines:[],...flags};
 const rows=await tx.$queryRaw<Raw[]>`
  SELECT s.id,s.version,s.employee_id AS "employeeId",s.employment_revision_id AS "employmentRevisionId",
    s.approval_instance_id AS "approvalInstanceId",to_char(s.earned_month,'YYYY-MM') AS "earnedMonth",
    s.scheduled_pay_date::text AS "scheduledPayDate",s.effective_from::text AS "effectiveFrom",
    s.effective_through::text AS "effectiveThrough",s.ciphertext,r.project_id AS "projectId",
    r.start_date::text AS "employmentStart",r.end_date::text AS "employmentEnd",
    h.current_version AS "currentVersion",r.version AS "employmentVersion",
    a.approval_state AS "approvalState",a.completed_at IS NOT NULL AS "approvalCompleted",
    EXISTS(SELECT 1 FROM public.approval_actions d JOIN public.approval_steps st ON st.id=d.approval_step_id
      JOIN public.users u ON u.id=d.action_by_user_id
      WHERE d.approval_instance_id=a.id AND d.action='APPROVE' AND d.action_by_user_id<>s.maker_user_id
      AND u.company_id=s.company_id AND st.approval_workflow_id=a.approval_workflow_id
      AND st.step_no=a.current_step_no AND d.action_at<=a.completed_at) AS "independentApproval"
  FROM public.hr_payroll_allowance_sources s
  JOIN public.hr_employment_revisions r ON r.id=s.employment_revision_id AND r.company_id=s.company_id
  JOIN public.hr_employments h ON h.id=r.employment_id AND h.company_id=s.company_id AND h.employee_id=s.employee_id
  JOIN public.approval_instances a ON a.id=s.approval_instance_id AND a.company_id=s.company_id
    AND a.entity_type='HR_PAYROLL_ALLOWANCE_SOURCE' AND a.entity_id=s.id
  JOIN public.approval_workflows w ON w.id=a.approval_workflow_id AND w.company_id=s.company_id AND w.entity_type=a.entity_type
  WHERE s.company_id=${companyId}::uuid AND s.employee_id=${employeeId}::uuid
    AND s.scheduled_pay_date=${period.scheduledPayDate}::date
  ORDER BY s.id LIMIT 2
 `;
 if(rows.length!==1)return held('MONTHLY_ALLOWANCE_EXACT_RETAINED_SOURCE_REQUIRED');
 const row=rows[0]!;
 if(row.employeeId!==employeeId||row.scheduledPayDate!==period.scheduledPayDate||
    !id(row.id)||!id(row.employmentRevisionId)||!id(row.approvalInstanceId)||row.currentVersion!==row.employmentVersion||
    row.approvalState!=='APPROVED'||!row.approvalCompleted||!row.independentApproval)return held('MONTHLY_ALLOWANCE_SOURCE_APPROVAL_HOLD');
 let monthEnd:string;
 try{monthEnd=confirmedPayrollPeriod(row.earnedMonth+'-16').end;}catch{return held('MONTHLY_ALLOWANCE_SOURCE_PERIOD_HOLD');}
 if(row.employmentStart>row.earnedMonth+'-01'||(row.employmentEnd!==null&&row.employmentEnd<monthEnd))return held('MONTHLY_ALLOWANCE_SOURCE_EMPLOYMENT_HOLD');
 if((row.projectId!==null&&!id(row.projectId))||!await authorizeMember({companyId,employeeId,projectId:row.projectId}))return held('MONTHLY_ALLOWANCE_SOURCE_DENIED');
 let bytes:Buffer|undefined;
 try {
  bytes=crypto.open(row.ciphertext,{companyId,employeeId,category:'payroll-allowance',recordId:row.id,version:row.version});
  const raw:unknown=JSON.parse(bytes.toString('utf8'));
  // Complete explicit historical evidence is mandatory; empty/unknown is not
  // zero. The component is a rehearsal, not a certified payroll/bank ledger.
  if(!plain(raw)||!exact(raw,['position','historyEvidenceReference','historyCompleteForEarnedMonth','priorPayouts'])||
    typeof raw.position!=='string'||!positions.has(raw.position)||
    typeof raw.historyEvidenceReference!=='string'||raw.historyEvidenceReference.length<1||raw.historyEvidenceReference.length>200||
    raw.historyCompleteForEarnedMonth!==true||!Array.isArray(raw.priorPayouts)||raw.priorPayouts.length>10000)return held('MONTHLY_ALLOWANCE_SOURCE_PAYLOAD_HOLD');
  const payouts:PriorPayout[]=[];
  for(const p of raw.priorPayouts){
   if(!plain(p)||!exact(p,['earnedMonth','kind','payoutId'])||p.earnedMonth!==row.earnedMonth||
      (p.kind!=='TELEPHONE'&&p.kind!=='VEHICLE_CARE')||!id(p.payoutId))return held('MONTHLY_ALLOWANCE_SOURCE_PAYLOAD_HOLD');
   payouts.push({companyId,employeeId,earnedMonth:row.earnedMonth,kind:p.kind,payoutId:p.payoutId});
  }
  const calculated=calculateConfirmedMonthlyAllowances(companyId,employeeId,periodStart,[{
    companyId,employeeId,employmentRevisionId:row.employmentRevisionId,entitlementRevisionId:row.id,
    approvalInstanceId:row.approvalInstanceId,position:raw.position as Entitlement['position'],effectiveFrom:row.effectiveFrom,
    effectiveThrough:row.effectiveThrough,earnedMonth:row.earnedMonth,scheduledPayDate:row.scheduledPayDate,
    approvalState:'APPROVED',policySource:'DEC-049-2026-11-17-SECTION-1',
  }],payouts);
  if(calculated.state!=='CONFIRMED_FIXED_MONTHLY_ALLOWANCES_CALCULATED')return calculated;
  // Bind immutable ciphertext rather than leak the reviewer reference.
  const sourcePin=createHash('sha256').update(JSON.stringify(['HR04_RETAINED_ALLOWANCE_V1',calculated.evidencePin,row.id,row.version,row.approvalInstanceId,row.ciphertext])).digest('hex');
  return {...calculated,sourcePin,retainedSourceVerified:true as const,operationalPayoutHistoryVerified:false as const};
 }catch{return held('MONTHLY_ALLOWANCE_SOURCE_PAYLOAD_HOLD');}
 finally{bytes?.fill(0);}
}
