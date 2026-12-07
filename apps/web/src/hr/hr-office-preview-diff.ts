type AttendanceLine={employeeId:string;workDate:string;startMinute:number;endMinute:number;workType:string};
const key=(line:AttendanceLine)=>JSON.stringify([line.employeeId,line.workDate.endsWith('T00:00:00.000Z')?line.workDate.slice(0,10):line.workDate,line.startMinute,line.endMinute,line.workType]);
/** Compare full source intervals, not payroll or entitlement. Changed intervals count as one removal and one addition. */
export function officePreviewDiff(recorded:readonly AttendanceLine[],preview:readonly AttendanceLine[]){
 const changes=officePreviewChanges(recorded,preview);
 return {unchanged:recorded.length-changes.removed.length,added:changes.added.length,removed:changes.removed.length};
}
/** Exact multiset changes in original input order; never mutates either snapshot. */
export function officePreviewChanges(recorded:readonly AttendanceLine[],preview:readonly AttendanceLine[]){
 const unmatched=(source:readonly AttendanceLine[],other:readonly AttendanceLine[])=>{
  const counts=new Map<string,number>();
  for(const line of other){const k=key(line);counts.set(k,(counts.get(k)??0)+1);}
  return source.filter(line=>{const k=key(line),count=counts.get(k)??0;if(count===0)return true;counts.set(k,count-1);return false;});
 };
 return {added:unmatched(preview,recorded),removed:unmatched(recorded,preview)};
}
