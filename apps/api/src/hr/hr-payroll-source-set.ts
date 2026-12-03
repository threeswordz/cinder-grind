/** Source-only selection manifest, never a complete pay run, approval,
 * attendance total, payable time or financial posting. The caller must
 * independently authorize exact persisted Company/employee/Project scope. */
export type SourceSelection={requestRevisionId:string;workDate:string};
export type SourcePeriod={start:string;end:string;scheduledPayDate:string};
export type SourcePin={batchId:string;revisionId:string;version:number;lineId:string};
export type SourceOnly={state:'SOURCE_ONLY';requestRevisionId:string;employmentRevisionId:string;actualEvidenceId:string;workDate:string;recordedActualMinutes:number;attendancePins:readonly SourcePin[];period:SourcePeriod;calculationAuthorized:false;exportAuthorized:false};
export type SourceHold={state:'HOLD';reason:string;calculationAuthorized:false;exportAuthorized:false};
const held=(reason:string)=>({state:'HOLD' as const,reason,calculationAuthorized:false as const,exportAuthorized:false as const});
const id=(value:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
function date(value:string){return /^\d{4}-\d{2}-\d{2}$/.test(value)&&value>='0001-01-01'&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;}
export async function prepareSelectedPayrollSources(selections:readonly SourceSelection[],period:SourcePeriod,read:(selection:SourceSelection)=>Promise<SourceOnly|SourceHold>){
 if(![period.start,period.end,period.scheduledPayDate].every(date)||period.start>period.end||period.scheduledPayDate<=period.end||!selections.length||selections.length>1000)return held('PAYROLL_SOURCE_SET_INVALID');
 const ordered=[...selections].sort((a,b)=>a.workDate.localeCompare(b.workDate)||a.requestRevisionId.localeCompare(b.requestRevisionId));
 if(ordered.some((row,i)=>!id(row.requestRevisionId)||!date(row.workDate)||row.workDate<period.start||row.workDate>period.end||(i>0&&row.requestRevisionId===ordered[i-1]!.requestRevisionId&&row.workDate===ordered[i-1]!.workDate)))return held('PAYROLL_SOURCE_SET_INVALID');
 const rows:SourceOnly[]=[],evidence=new Set<string>(),lineOwners=new Set<string>();
 for(const selection of ordered){
  const result=await read(selection);
  if(result.state==='HOLD')return held('PAYROLL_SOURCE_SET_MEMBER_HOLD');
  if(result.requestRevisionId!==selection.requestRevisionId||result.workDate!==selection.workDate||!id(result.actualEvidenceId)||!id(result.employmentRevisionId)||evidence.has(result.actualEvidenceId)||result.period.start!==period.start||result.period.end!==period.end||result.period.scheduledPayDate!==period.scheduledPayDate||result.calculationAuthorized!==false||result.exportAuthorized!==false||!Number.isSafeInteger(result.recordedActualMinutes)||result.recordedActualMinutes<0||result.recordedActualMinutes>1440||!result.attendancePins.length)return held('PAYROLL_SOURCE_SET_MEMBER_MISMATCH');
  // Shared source pins are intentionally held for reconciliation, not counted
  // twice and not interpreted as a business rule forbidding multiple requests.
  for(const pin of result.attendancePins){
   if(![pin.batchId,pin.revisionId,pin.lineId].every(id)||!Number.isSafeInteger(pin.version)||pin.version<1||lineOwners.has(pin.lineId))return held('PAYROLL_SOURCE_SET_SHARED_PIN_HOLD');
   lineOwners.add(pin.lineId);
  }
  evidence.add(result.actualEvidenceId);
  rows.push({state:'SOURCE_ONLY',requestRevisionId:result.requestRevisionId,employmentRevisionId:result.employmentRevisionId,actualEvidenceId:result.actualEvidenceId,workDate:result.workDate,recordedActualMinutes:result.recordedActualMinutes,attendancePins:result.attendancePins.map(pin=>({batchId:pin.batchId,revisionId:pin.revisionId,version:pin.version,lineId:pin.lineId})),period:{...period},calculationAuthorized:false,exportAuthorized:false});
 }
 return {state:'SELECTED_SOURCES_ONLY' as const,period:{...period},rows,sourceCompletenessConfirmed:false as const,calculationAuthorized:false as const,exportAuthorized:false as const};
}
