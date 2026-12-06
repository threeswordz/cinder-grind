/** Local preflight only: the API still resolves linked people, other projects and current grants. */
export type CorrectionInterval = { employeeId:string; workDate:string; startMinute:number; endMinute:number };
export function hasLocalAttendanceOverlap(lines: readonly CorrectionInterval[]): boolean {
  const ordered = [...lines].sort((a,b)=>a.employeeId.localeCompare(b.employeeId)||a.workDate.localeCompare(b.workDate)||a.startMinute-b.startMinute||a.endMinute-b.endMinute);
  let prior:CorrectionInterval|undefined;
  for(const line of ordered){
    if(prior&&line.employeeId===prior.employeeId&&line.workDate===prior.workDate&&line.startMinute<prior.endMinute)return true;
    prior=line;
  }
  return false;
}

/** Office source reads must be current before revealing confidential lines
 * or allowing a new preview/save. An offline-paused refetch can retain success. */
export function officeAttendanceReadReady(query:{isSuccess:boolean;isError:boolean;isFetching:boolean;isPaused:boolean}):boolean {
 return query.isSuccess&&!query.isError&&!query.isFetching&&!query.isPaused;
}
