// Existing synthetic lock receipt contract; no additional close eligibility rule.
type Period = {id:string;companyId:string;startDate:string;endDate:string;closedAt:string|null};
function periodDay(value:unknown):string|null{
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}(?:T00:00:00\.000Z)?$/.test(value))return null;
 const day=value.slice(0,10),date=new Date(day+'T00:00:00.000Z');
 return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===day?day:null;
}
function lockInstant(value:unknown):boolean{
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))return false;
 const date=new Date(value);return Number.isFinite(date.getTime())&&date.toISOString()===value;
}
export async function submitSyntheticLock(period:Readonly<Period>,pin:string|undefined,send:(id:string,pin?:string)=>Promise<Period>):Promise<void>{
 const expected={...period};
 const start=periodDay(expected.startDate),end=periodDay(expected.endDate);
 if(!start||!end||start>end)throw Error('ACC08_LOCK_RECEIPT_MISMATCH');
 const receipt=await send(expected.id,pin);
 if(!receipt||receipt.id!==expected.id||receipt.companyId!==expected.companyId||
    periodDay(receipt.startDate)!==start||periodDay(receipt.endDate)!==end||
    !lockInstant(receipt.closedAt))throw Error('ACC08_LOCK_RECEIPT_MISMATCH');
}
