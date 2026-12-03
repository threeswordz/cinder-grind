/** Read-only integrity check for the existing captured evidence projection.
 * No current-source admission, payable time, replacement or approval policy. */
type Scope={companyId:string;revisionId:string;actorUserId:string;workDate:Date;requestedMinutes:number|null};
type Saved=Scope&{actualMinutes:number;excessReason:string|null;attendancePins:unknown;selectedIntervals:unknown};
type Pin={batchId:string;revisionId:string;version:number;lineId:string};
type Selection=Pin&{startMinute:number;endMinute:number};
const invalid=():never=>{throw Error('HR_CAPTURE_READBACK_INVALID');};
export function assertHrCaptureReadback(saved:Saved,scope:Scope,decode:(pins:unknown,intervals:unknown)=>{attendancePins:Pin[];selectedIntervals:Selection[]}){
 if(saved.companyId!==scope.companyId||saved.revisionId!==scope.revisionId||saved.actorUserId!==scope.actorUserId||saved.workDate.getTime()!==scope.workDate.getTime()||saved.requestedMinutes!==scope.requestedMinutes||saved.requestedMinutes===null||!Number.isSafeInteger(saved.requestedMinutes)||saved.requestedMinutes<1||saved.requestedMinutes>1440||!Number.isSafeInteger(saved.actualMinutes)||saved.actualMinutes<0||saved.actualMinutes>1440)return invalid();
 if(saved.excessReason!==null&&(typeof saved.excessReason!=='string'||!saved.excessReason.trim()||saved.excessReason.length>1000)||saved.actualMinutes>saved.requestedMinutes&&saved.excessReason===null)return invalid();
 let decoded:ReturnType<typeof decode>;
 try{decoded=decode(saved.attendancePins,saved.selectedIntervals);}catch{return invalid();}
 const pins=new Map(decoded.attendancePins.map(pin=>[pin.lineId,pin]));
 let total=0,end=-1;
 for(const selected of decoded.selectedIntervals){
  const source=pins.get(selected.lineId);
  if(!source||source.batchId!==selected.batchId||source.revisionId!==selected.revisionId||source.version!==selected.version||selected.startMinute<end)return invalid();
  total+=selected.endMinute-selected.startMinute;end=selected.endMinute;
 }
 if(total!==saved.actualMinutes)return invalid();
}
