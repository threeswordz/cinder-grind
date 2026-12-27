/** Confirmed annual and personal leave rules only: HR-PAYROLL-REQUIREMENTS-TH sections
 * 13.3 and 14. Held calculation: no payroll effect, approval, grant or stored balance.
 * Whatever the recorded answers leave open is returned as a hold, never assumed.
 * Amounts are whole half-days, the smallest unit those leave types allow. */
export type EntitledLeave='ANNUAL'|'PERSONAL';
export const leaveTypes=['SICK','PERSONAL','ANNUAL','MATERNITY','UNPAID'] as const;
export type LeavePortion='FULL_DAY'|'HALF_AM'|'HALF_PM';
export type ApprovedLeaveDay=Readonly<{workDate:string;leaveType:string|null;portion:string|null}>;
export type LeaveHold='EMPLOYMENT_START_UNRESOLVED'|'NOT_EMPLOYED_IN_YEAR'|'LEAVING_YEAR_RULE_MISSING'|
 'LEAVE_TYPE_UNCLASSIFIED'|'LEAVE_DAY_CONFLICT'|'LEAVE_OUTSIDE_EMPLOYMENT';

const fullYear:Record<EntitledLeave,number>={ANNUAL:12,PERSONAL:6};
const parts=(value:string)=>{
 const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value),date=new Date(value+'T00:00:00.000Z');
 if(!m||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==value)throw new Error('HR_LEAVE_DATE_INVALID');
 return {year:Number(m[1]),month:Number(m[2]),day:Number(m[3])};
};
/** Day 1-15 counts that month in full; day 16 onward counts from the next month. */
const monthsToYearEnd=({month,day}:{month:number;day:number})=>12-month+(day<=15?1:0);
export const oneYearAfter=(startDate:string)=>{
 const {year,month,day}=parts(startDate);
 return new Date(Date.UTC(year+1,month-1,day)).toISOString().slice(0,10);
};

export function leaveEntitlement(kind:EntitledLeave,startDate:string,year:number){
 if(!Number.isInteger(year)||year<2000||year>9998)throw new Error('HR_LEAVE_YEAR_INVALID');
 // Annual leave starts at one year of service; personal leave at the start date.
 const eligibleFrom=kind==='ANNUAL'?oneYearAfter(startDate):startDate,first=parts(eligibleFrom);
 const countedMonths=year<first.year?0:year>first.year?12:monthsToYearEnd(first);
 // ANNUAL 6/12 x months is always a half-day multiple; PERSONAL 3/12 x months rounds up to one.
 const halfDays=Math.ceil(fullYear[kind]*countedMonths/12);
 return {kind,year,eligibleFrom,countedMonths,halfDays};
}

export function reviewLeaveYear(source:Readonly<{startDates:readonly string[];endDate:string|null;year:number;approved:readonly ApprovedLeaveDay[]}>){
 const {year}=source,starts=[...new Set(source.startDates)],holds=new Set<LeaveHold>();
 const startDate=starts[0];
 if(starts.length!==1||startDate===undefined){
  return {year,status:'HELD' as const,holds:['EMPLOYMENT_START_UNRESOLVED'] as LeaveHold[],balances:null};
 }
 const start=parts(startDate),end=source.endDate===null?null:parts(source.endDate);
 if(end&&source.endDate!<startDate)throw new Error('HR_LEAVE_DATE_INVALID');
 if(start.year>year||(end&&end.year<year))holds.add('NOT_EMPLOYED_IN_YEAR');
 // No recorded answer says how entitlement is reduced in the year someone leaves.
 else if(end&&end.year===year)holds.add('LEAVING_YEAR_RULE_MISSING');
 const taken=new Map<string,number>(),used:Record<EntitledLeave,number>={ANNUAL:0,PERSONAL:0};
 let beforeEligibility=0;
 const annualFrom=oneYearAfter(startDate);
 for(const day of source.approved){
  if(parts(day.workDate).year!==year)continue;
  // Bit 1 is the morning, bit 2 the afternoon: any shared bit is the same time taken twice.
  const slot=day.portion==='FULL_DAY'?3:day.portion==='HALF_AM'?1:day.portion==='HALF_PM'?2:0;
  const prior=taken.get(day.workDate)??0;
  if(slot===0||(prior&slot)!==0)holds.add('LEAVE_DAY_CONFLICT');
  taken.set(day.workDate,prior|slot);
  if(day.workDate<startDate||(source.endDate!==null&&day.workDate>source.endDate))holds.add('LEAVE_OUTSIDE_EMPLOYMENT');
  if(!leaveTypes.some(type=>type===day.leaveType)){holds.add('LEAVE_TYPE_UNCLASSIFIED');continue;}
  if(day.leaveType!=='ANNUAL'&&day.leaveType!=='PERSONAL')continue;
  const halfDays=slot===3?2:1;
  used[day.leaveType]+=halfDays;
  if(day.leaveType==='ANNUAL'&&day.workDate<annualFrom)beforeEligibility+=halfDays;
 }
 if(holds.size)return {year,status:'HELD' as const,holds:[...holds].sort(),balances:null};
 const balances=(['ANNUAL','PERSONAL'] as const).map(kind=>{
  const entitlement=leaveEntitlement(kind,startDate,year),early=kind==='ANNUAL'?beforeEligibility:0;
  // Leave taken before eligibility never uses up the entitlement that starts later.
  const eligibleUse=used[kind]-early,excess=Math.max(0,eligibleUse-entitlement.halfDays)+early;
  return {...entitlement,usedHalfDays:used[kind],remainingHalfDays:Math.max(0,entitlement.halfDays-eligibleUse),
   // Section 13.3: the excess needs its own request to be treated as unpaid leave.
   excessHalfDays:excess,excessNeedsUnpaidRequest:excess>0};
 });
 return {year,status:'REVIEW_ONLY' as const,holds:[] as LeaveHold[],balances};
}
