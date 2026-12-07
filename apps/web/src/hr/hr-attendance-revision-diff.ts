import type {AttendanceReadbackLine,AttendanceReadbackSnapshot} from './hr-attendance-readback';
const day=(s:string)=>s.endsWith('T00:00:00.000Z')?s.slice(0,10):s;
const key=(r:AttendanceReadbackLine)=>JSON.stringify([r.employeeId,r.allocationId,day(r.workDate),r.startMinute,r.endMinute,r.workType]);
export function sameAttendanceBatch(older:AttendanceReadbackSnapshot,current:AttendanceReadbackSnapshot):boolean{
 return older.id===current.id&&older.projectId===current.projectId&&day(older.periodStart)===day(current.periodStart)&&older.version<=current.version;
}
/** Exact multiset difference. Allocation changes are source changes; raw minutes are not payable time. */
export function attendanceRevisionDiff(before:readonly AttendanceReadbackLine[],after:readonly AttendanceReadbackLine[]){
 const remaining=new Map<string,number>();
 for(const row of before){const k=key(row);remaining.set(k,(remaining.get(k)??0)+1);}
 let unchanged=0;
 for(const row of after){const k=key(row),count=remaining.get(k)??0;if(count>0){unchanged++;remaining.set(k,count-1);}}
 const minutes=(rows:readonly AttendanceReadbackLine[])=>rows.reduce((sum,r)=>sum+r.endMinute-r.startMinute,0);
 return {added:after.length-unchanged,removed:before.length-unchanged,unchanged,beforeMinutes:minutes(before),afterMinutes:minutes(after)};
}
