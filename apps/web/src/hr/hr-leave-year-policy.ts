import {z} from 'zod';
const count=z.number().int().min(0).max(1000);
export const leaveHolds=['EMPLOYMENT_START_UNRESOLVED','NOT_EMPLOYED_IN_YEAR','LEAVING_YEAR_RULE_MISSING',
 'LEAVE_TYPE_UNCLASSIFIED','LEAVE_DAY_CONFLICT','LEAVE_OUTSIDE_EMPLOYMENT'] as const;
export type LeaveHold=(typeof leaveHolds)[number];
const balance=z.strictObject({kind:z.enum(['ANNUAL','PERSONAL']),year:z.number().int(),eligibleFrom:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
 countedMonths:z.number().int().min(0).max(12),halfDays:count,usedHalfDays:count,remainingHalfDays:count,excessHalfDays:count,excessNeedsUnpaidRequest:z.boolean()});
const common={employeeId:z.string().uuid(),employeeCode:z.string(),employeeName:z.string(),year:z.number().int(),
 pendingRequests:count,approvedAdjustmentsIncluded:z.literal(false),payrollEffect:z.literal(false)};
const leaveYear=z.discriminatedUnion('status',[
 z.strictObject({...common,status:z.literal('HELD'),holds:z.array(z.enum(leaveHolds)).min(1),balances:z.null()}),
 z.strictObject({...common,status:z.literal('REVIEW_ONLY'),holds:z.array(z.never()).length(0),balances:z.array(balance).length(2)}),
]);
export type LeaveYear=z.infer<typeof leaveYear>;
/** Refuse a receipt for another employee or year, or one whose figures do not add up. */
export function readLeaveYear(raw:unknown,expected:{employeeId:string;year:number}):LeaveYear{
 const result=z.strictObject({data:leaveYear}).parse(raw).data;
 const consistent=result.employeeId===expected.employeeId&&result.year===expected.year&&(result.balances===null||
  result.balances[0]?.kind==='ANNUAL'&&result.balances[1]?.kind==='PERSONAL'&&result.balances.every(b=>b.year===expected.year&&
   b.halfDays+b.excessHalfDays===b.usedHalfDays+b.remainingHalfDays&&b.excessNeedsUnpaidRequest===(b.excessHalfDays>0)));
 if(!consistent)throw new Error('HR_LEAVE_YEAR_RECEIPT_MISMATCH');
 return result;
}
/** Exact display: every amount is a whole number of half-days. */
export const leaveDays=(halfDays:number)=>Math.floor(halfDays/2)+(halfDays%2?'.5':'');
export const bangkokYear=(now=new Date())=>Number(new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Bangkok',year:'numeric',calendar:'gregory'}).format(now));
