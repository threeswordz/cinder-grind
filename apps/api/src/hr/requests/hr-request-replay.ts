/** Existing immutable request receipt may be returned only after current actor,
 * Company, workflow and scope checks. Current employment eligibility is a
 * creation-only precondition, not a reason to lose an already committed receipt. */
type Day = { workDate: Date; leavePortion: string | null; requestedOvertimeMinutes: number | null };
export type RequestReplayFacts = {
  requestId: string; employeeId: string; kind: string; projectId: string | null;
  makerUserId: string; version: number; operation: string; resubmittedFromRevisionId: string | null;
  leaveType: string | null; reason: string; workflowId: string; days: readonly Day[];
};
export function matchesCommittedHrRequest(existing: RequestReplayFacts, command: RequestReplayFacts): boolean {
  return existing.requestId===command.requestId && existing.employeeId===command.employeeId && existing.kind===command.kind &&
    existing.projectId===command.projectId && existing.makerUserId===command.makerUserId && existing.version===command.version &&
    existing.operation===command.operation && existing.resubmittedFromRevisionId===command.resubmittedFromRevisionId &&
    existing.leaveType===command.leaveType && existing.reason===command.reason && existing.workflowId===command.workflowId &&
    existing.days.length===command.days.length && existing.days.every((d,i)=>{
      const other=command.days[i];
      return !!other&&d.workDate.getTime()===other.workDate.getTime()&&d.leavePortion===other.leavePortion&&d.requestedOvertimeMinutes===other.requestedOvertimeMinutes;
    });
}
/** Keep creation eligibility lazy: never evaluate current employment for a
 * committed replay, and never proceed to new writes for a mismatched key. */
export async function resolveHrRequestReplay<T,E>(
  existing: T | null, matches: (row: T) => boolean, receipt: (row:T)=>E,
  conflict:()=>never, admitNew:()=>Promise<E>,
):Promise<E> {
  if(existing!==null){if(!matches(existing))return conflict();return receipt(existing);}
  return admitNew();
}
