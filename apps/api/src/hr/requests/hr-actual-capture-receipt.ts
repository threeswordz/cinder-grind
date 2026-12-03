/** Existing current-source capture only. No historical admission, new approval
 * policy or authorization; the caller must check live actor/scope and canonical
 * current attendance before resolving this immutable day receipt. */
export type CaptureFacts={id:string;companyId:string;revisionId:string;workDate:Date;actorUserId:string;requestedMinutes:number;actualMinutes:number;excessReason:string|null;attendancePins:unknown;selectedIntervals:unknown};
function canonical(value:unknown):string {
 if(value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number')return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype)return '{'+Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>JSON.stringify(key)+':'+canonical(item)).join(',')+'}';
 throw Error('HR_CAPTURE_RECEIPT_INVALID');
}
export function resolveActualCapture(saved:CaptureFacts|null,command:CaptureFacts){
 if(saved===null)return 'NEW' as const;
 const scalarKeys=['id','companyId','revisionId','actorUserId','requestedMinutes','actualMinutes','excessReason'] as const;
 if(scalarKeys.some(key=>saved[key]!==command[key])||!Number.isFinite(saved.workDate.getTime())||saved.workDate.getTime()!==command.workDate.getTime())return 'CONFLICT' as const;
 try{
  if(canonical(saved.attendancePins)!==canonical(command.attendancePins)||canonical(saved.selectedIntervals)!==canonical(command.selectedIntervals))return 'CONFLICT' as const;
 }catch{return 'CONFLICT' as const;}
 return 'EXACT_REPLAY' as const;
}
