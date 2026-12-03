/** Date facts only: never infer legal employment, account/Project access,
 * entitlement, payroll eligibility or a termination action. */
export type RecordedRevision={id:string;version:number;startDate:string;endDate:string|null};
export type RecordedSnapshot={currentVersion:number;revisions:readonly RecordedRevision[]}|null|undefined;
function day(value:string){
  const date=value.slice(0,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<'0001-01-01'||!Number.isFinite(Date.parse(date+'T00:00:00Z'))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date)return null;
  // Canonical API serializes DATE as UTC midnight; accept date-only too.
  if(value!==date&&value!==date+'T00:00:00.000Z')return null;
  return date;
}
export function recordedEmploymentFacts(snapshot:RecordedSnapshot,asOf:string){
  const unknown={state:'UNAVAILABLE' as const,start:null,end:null,version:null};
  if(day(asOf)!==asOf||snapshot===undefined)return unknown;
  if(snapshot===null)return {state:'UNRECORDED' as const,start:null,end:null,version:null};
  const revision=snapshot.revisions[0];
  if(!Number.isSafeInteger(snapshot.currentVersion)||snapshot.currentVersion<1||snapshot.revisions.length!==1||!revision||revision.version!==snapshot.currentVersion)return unknown;
  const start=day(revision.startDate),end=revision.endDate===null?null:day(revision.endDate);
  if(!start||(revision.endDate!==null&&(!end||end<start)))return unknown;
  return {state:asOf<start?'START_NOT_REACHED' as const:end!==null&&asOf>end?'END_PASSED' as const:'WITHIN_RECORDED_DATES' as const,start,end,version:revision.version};
}
export function bangkokCalendarDay(instant:Date){
  if(!Number.isFinite(instant.getTime()))throw Error('HR_RECORD_DATE_INVALID');
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(instant);
  const value=['year','month','day'].map(type=>parts.find(p=>p.type===type)?.value??'').join('-');
  if(day(value)!==value)throw Error('HR_RECORD_DATE_INVALID');return value;
}
