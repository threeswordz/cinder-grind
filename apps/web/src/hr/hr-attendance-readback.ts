export type AttendanceReadbackLine={employeeId:string;allocationId:string|null;workDate:string;startMinute:number;endMinute:number;workType:string};
export type AttendanceReadbackSnapshot={id:string;projectId:string;periodStart:string;version:number;state:string;action:string;reason:string|null;lines:readonly AttendanceReadbackLine[]};
const date=(value:string)=>value.endsWith('T00:00:00.000Z')?value.slice(0,10):value;
const keys=(lines:readonly AttendanceReadbackLine[])=>lines.map(l=>JSON.stringify([l.employeeId,l.allocationId,date(l.workDate),l.startMinute,l.endMinute,l.workType])).sort();
export function matchesAttendanceReviewScope(snapshot:AttendanceReadbackSnapshot|null,projectId:string,period:string,version?:number):boolean{
 return snapshot===null?version===undefined:snapshot.projectId===projectId&&date(snapshot.periodStart)===period&&(version===undefined||snapshot.version===version);
}
/** A write receipt is not completion until the exact recorded replacement is read back. */
export function assertAttendanceReviewReadback(prior:AttendanceReadbackSnapshot,receipt:{id:string;version:number},recorded:AttendanceReadbackSnapshot|null,action:'RETURN'|'HR_CORRECT',reason:string,expectedLines:readonly AttendanceReadbackLine[]):void{
 if(receipt.id!==prior.id||receipt.version!==prior.version+1||!recorded||recorded.id!==receipt.id||!matchesAttendanceReviewScope(recorded,prior.projectId,date(prior.periodStart),receipt.version)||recorded.action!==action||recorded.state!==(action==='RETURN'?'RETURNED':'SUBMITTED')||recorded.reason!==reason||expectedLines.length!==recorded.lines.length)throw Error('HR_ATTENDANCE_REVIEW_READBACK_MISMATCH');
 const actual=keys(recorded.lines);
 if(!keys(expectedLines).every((key,i)=>key===actual[i]))throw Error('HR_ATTENDANCE_REVIEW_READBACK_MISMATCH');
}

/** Confirm a site action without accepting a receipt alone or changing payroll rules. */
export function assertSiteAttendanceReadback(prior:AttendanceReadbackSnapshot|null,projectId:string,period:string,receipt:{id:string;version:number},recorded:AttendanceReadbackSnapshot|null,action:'CREATE'|'EDIT'|'SUBMIT'|'RESUBMIT',reason:string|null,expectedLines:readonly AttendanceReadbackLine[]):void{
 const state=action==='CREATE'?'DRAFT':action==='EDIT'?prior?.state:'SUBMITTED';
 if(receipt.version!==(prior?.version??0)+1||(prior!==null&&receipt.id!==prior.id)||!recorded||recorded.id!==receipt.id||!matchesAttendanceReviewScope(recorded,projectId,period,receipt.version)||recorded.action!==action||recorded.state!==state||recorded.reason!==reason||expectedLines.length!==recorded.lines.length)throw Error('HR_SITE_ATTENDANCE_READBACK_MISMATCH');
 const actual=keys(recorded.lines);
 if(!keys(expectedLines).every((key,i)=>key===actual[i]))throw Error('HR_SITE_ATTENDANCE_READBACK_MISMATCH');
}
