/** Confirmed pay dates only. No bank settlement, holiday adjustment or wage rule. */
const dayPattern=/^\d{4}-\d{2}-\d{2}$/;
function canonicalDay(value:string){
  if(!dayPattern.test(value)||value<'0001-01-01'||value>'9999-12-31'||!Number.isFinite(Date.parse(value+'T00:00:00Z'))||new Date(value+'T00:00:00Z').toISOString().slice(0,10)!==value)throw Error('HR_PAY_PERIOD_INVALID');
  return value;
}
export function confirmedPayrollPeriod(workDate:string){
  const value=canonicalDay(workDate),month=value.slice(0,7),d=Number(value.slice(8));
  const next=new Date(month+'-01T00:00:00Z');next.setUTCMonth(next.getUTCMonth()+1);
  const end=new Date(next.getTime()-86400000).toISOString().slice(0,10);
  if(d<=15)return {start:month+'-01',end:month+'-15',scheduledPayDate:month+'-20'};
  const pay=next.toISOString().slice(0,7)+'-05';canonicalDay(pay);
  return {start:month+'-16',end,scheduledPayDate:pay};
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
function exact(v:Record<string,unknown>,keys:readonly string[]){return Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));}
function id(v:unknown):v is string{return typeof v==='string'&&uuid.test(v);}
function integer(v:unknown,min:number,max:number):v is number{return typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;}
function parsePin(value:unknown,selected:boolean){
  if(!object(value)||!exact(value,selected?['batchId','revisionId','version','lineId','startMinute','endMinute']:['batchId','revisionId','version','lineId'])||!id(value.batchId)||!id(value.revisionId)||!id(value.lineId)||!integer(value.version,1,2147483646))throw Error('HR_PAYROLL_PIN_INVALID');
  return {batchId:value.batchId,revisionId:value.revisionId,version:value.version,lineId:value.lineId};
}
/** Parse only the canonical stored JSON shape, without unsafe casts or accepting request-supplied evidence. */
export function decodePayrollEvidence(attendancePins:unknown,selectedIntervals:unknown){
  if(!Array.isArray(attendancePins)||!Array.isArray(selectedIntervals)||!attendancePins.length||attendancePins.length>1440||selectedIntervals.length>1440)throw Error('HR_PAYROLL_PIN_INVALID');
  const pins=attendancePins.map(v=>parsePin(v,false));
  if(new Set(pins.map(v=>v.lineId)).size!==pins.length)throw Error('HR_PAYROLL_PIN_INVALID');
  const selections=selectedIntervals.map(v=>{
    const pin=parsePin(v,true);
    if(!object(v)||!integer(v.startMinute,0,1439)||!integer(v.endMinute,1,1440)||v.startMinute>=v.endMinute)throw Error('HR_PAYROLL_PIN_INVALID');
    return {...pin,startMinute:v.startMinute,endMinute:v.endMinute};
  });
  return {attendancePins:pins,selectedIntervals:selections};
}

/** Same canonical identity validator used by the stored payroll pins. */
export {id as isCanonicalPayrollId};
