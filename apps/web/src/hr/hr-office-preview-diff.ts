type AttendanceLine={employeeId:string;workDate:string;startMinute:number;endMinute:number;workType:string};
const key=(line:AttendanceLine)=>JSON.stringify([line.employeeId,line.workDate.endsWith('T00:00:00.000Z')?line.workDate.slice(0,10):line.workDate,line.startMinute,line.endMinute,line.workType]);
/** Compare full source intervals, not payroll or entitlement. Changed intervals count as one removal and one addition. */
export function officePreviewDiff(recorded:readonly AttendanceLine[],preview:readonly AttendanceLine[]){
 const remaining=new Map<string,number>();
 for(const line of recorded){const k=key(line);remaining.set(k,(remaining.get(k)??0)+1);}
 let unchanged=0,added=0;
 for(const line of preview){const k=key(line),count=remaining.get(k)??0;if(count>0){unchanged++;remaining.set(k,count-1);}else added++;}
 return {unchanged,added,removed:recorded.length-unchanged};
}
