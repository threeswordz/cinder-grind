// DEC-049 / Owner-confirmed 17 November 2026 allowances, THB.
// docs/ROLE-REQUIREMENTS-2026-10-30/16-owner-decisions-2026-11-17.md §1.
// This is the bounded calculation component, not a payroll admission or
// configuration store. Only authenticated, retained, approved employee
// entitlement and payout evidence may eventually feed the internal caller.
import { createHash } from 'node:crypto';
import { confirmedPayrollPeriod, isCanonicalPayrollId } from './hr-payroll-canonical-input';

const rates = Object.freeze({
  MANAGER: Object.freeze({telephone: 2000, vehicleCare: null}),
  HEAD_FOREMAN: Object.freeze({telephone: 1000, vehicleCare: null}),
  FOREMAN: Object.freeze({telephone: 300, vehicleCare: null}),
  STOREKEEPER: Object.freeze({telephone: 500, vehicleCare: null}),
  PICKUP_DRIVER: Object.freeze({telephone: 300, vehicleCare: 600}),
  SIX_WHEEL_DRIVER: Object.freeze({telephone: 300, vehicleCare: 1000}),
  EXCAVATOR_OPERATOR: Object.freeze({telephone: null, vehicleCare: 1000}),
});
type Position = keyof typeof rates;
type AllowanceKind = 'TELEPHONE' | 'VEHICLE_CARE';
type ApprovedEntitlement = Readonly<{
  companyId:string; employeeId:string; employmentRevisionId:string;
  entitlementRevisionId:string; approvalInstanceId:string; position:Position;
  effectiveFrom:string; effectiveThrough:string|null;
  // Explicit approved earned-month and payout date. Neither is inferred from
  // the 17 November publication date or from an employee's display role.
  earnedMonth:string; scheduledPayDate:string; approvalState:'APPROVED';
  policySource:'DEC-049-2026-11-17-SECTION-1';
}>;
type PriorPayout = Readonly<{companyId:string;employeeId:string;earnedMonth:string;kind:AllowanceKind;payoutId:string}>;
const flags={calculationAdmission:false,exportAuthorized:false,postingAuthorized:false} as const;
const hold=(reason:string)=>({state:'MONTHLY_ALLOWANCE_HOLD' as const,reason,...flags});
// Strict Gregorian day parsing reuses the confirmed period input guard.
function day(v:string){try{confirmedPayrollPeriod(v);return true;}catch{return false;}}

// No rate/eligibility default, holiday shift, proration, role stacking,
// subsistence, attendance bonus, transfer or tax assumptions. This computes
// only the full, explicitly approved fixed monthly allowances. More complex
// cases are visible holds, not zero and not an implicit business rejection.
export function calculateConfirmedMonthlyAllowances(
  companyId:string,employeeId:string,periodStart:string,
  entitlements:readonly ApprovedEntitlement[],priorPayouts:readonly PriorPayout[],
) {
  if(!isCanonicalPayrollId(companyId)||!isCanonicalPayrollId(employeeId)||!day(periodStart))return hold('MONTHLY_ALLOWANCE_SCOPE_HOLD');
  const period=confirmedPayrollPeriod(periodStart);
  if(period.start!==periodStart)return hold('MONTHLY_ALLOWANCE_PERIOD_HOLD');
  if(entitlements.length!==1)return hold('MONTHLY_ALLOWANCE_EXACT_ENTITLEMENT_REQUIRED');
  const e=entitlements[0]!;
  if(e.companyId!==companyId||e.employeeId!==employeeId||!isCanonicalPayrollId(e.employmentRevisionId)||
    !isCanonicalPayrollId(e.entitlementRevisionId)||!isCanonicalPayrollId(e.approvalInstanceId)||
    e.approvalState!=='APPROVED'||e.policySource!=='DEC-049-2026-11-17-SECTION-1'||
    !Object.hasOwn(rates,e.position)||!day(e.effectiveFrom)||
    (e.effectiveThrough!==null&&(!day(e.effectiveThrough)||e.effectiveThrough<e.effectiveFrom))||
    !/^\d{4}-\d{2}$/.test(e.earnedMonth)||!day(e.earnedMonth+'-01')||
    !day(e.scheduledPayDate)||!e.scheduledPayDate.endsWith('-05'))
    return hold('MONTHLY_ALLOWANCE_ENTITLEMENT_HOLD');
  const earnedStart=e.earnedMonth+'-01';
  let earnedEnd:string;
  try{earnedEnd=confirmedPayrollPeriod(e.earnedMonth+'-16').end;}catch{return hold('MONTHLY_ALLOWANCE_ENTITLEMENT_HOLD');}
  // The explicit effective dates must cover the entire earning month; this
  // purposely makes partial months and ambiguous changes await a decision.
  if(e.effectiveFrom>earnedStart||(e.effectiveThrough!==null&&e.effectiveThrough<earnedEnd))
    return hold('MONTHLY_ALLOWANCE_PARTIAL_EFFECTIVITY_HOLD');
  if(priorPayouts.length>10000)return hold('MONTHLY_ALLOWANCE_PAYOUT_BOUND_HOLD');
  const seen=new Set<string>();
  for(const p of priorPayouts){
    if(p.companyId!==companyId||p.employeeId!==employeeId||!isCanonicalPayrollId(p.payoutId)||
      !/^\d{4}-\d{2}$/.test(p.earnedMonth)||!day(p.earnedMonth+'-01')||
      !['TELEPHONE','VEHICLE_CARE'].includes(p.kind))return hold('MONTHLY_ALLOWANCE_PAYOUT_SCOPE_HOLD');
    const key=p.earnedMonth+'/'+p.kind;
    if(seen.has(key))return hold('MONTHLY_ALLOWANCE_DUPLICATE_PAYOUT_HOLD');
    seen.add(key);
  }
  // The 20th is never an allowance payout; only the explicitly selected
  // matching 5th period can compute one. No bank settlement date is implied.
  if(e.scheduledPayDate!==period.scheduledPayDate)
    return {state:'MONTHLY_ALLOWANCE_NOT_DUE_THIS_PERIOD' as const,period,lines:[],...flags};
  const r=rates[e.position];
  const rows:readonly [AllowanceKind,number|null][]=[['TELEPHONE',r.telephone],['VEHICLE_CARE',r.vehicleCare]];
  const lines=[];
  for(const [kind,thb] of rows){
    if(thb===null)continue; // Owner's dash: not a selected entitlement.
    if(seen.has(e.earnedMonth+'/'+kind))return hold('MONTHLY_ALLOWANCE_ALREADY_PAID_HOLD');
    lines.push({kind,amountTHB:thb.toFixed(2),earnedMonth:e.earnedMonth,scheduledPayDate:e.scheduledPayDate,
      employmentRevisionId:e.employmentRevisionId,entitlementRevisionId:e.entitlementRevisionId,
      approvalInstanceId:e.approvalInstanceId,policySource:e.policySource});
  }
  const totalTHB=lines.reduce((n,l)=>n+BigInt(l.amountTHB.replace('.','')),0n);
  const evidencePin=createHash('sha256').update(JSON.stringify(['HR04_DEC049_FIXED_MONTHLY_ALLOWANCES_V1',companyId,employeeId,period,e.position,e.effectiveFrom,e.effectiveThrough,lines])).digest('hex');
  return {state:'CONFIRMED_FIXED_MONTHLY_ALLOWANCES_CALCULATED' as const,period,lines,
    totalTHB:(totalTHB/100n).toString()+'.'+(totalTHB%100n).toString().padStart(2,'0'),evidencePin,...flags};
}
