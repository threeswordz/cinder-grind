// Existing synthetic lock receipt contract; no additional close eligibility rule.
type Period = {id:string;companyId:string;startDate:string;endDate:string;closedAt:string|null};
export async function submitSyntheticLock(period:Readonly<Period>,pin:string|undefined,send:(id:string,pin?:string)=>Promise<Period>):Promise<void>{
 const expected={...period};
 const receipt=await send(expected.id,pin);
 if(!receipt||receipt.id!==expected.id||receipt.companyId!==expected.companyId||
    receipt.startDate.slice(0,10)!==expected.startDate.slice(0,10)||receipt.endDate.slice(0,10)!==expected.endDate.slice(0,10)||
    typeof receipt.closedAt!=='string'||!Number.isFinite(Date.parse(receipt.closedAt)))throw Error('ACC08_LOCK_RECEIPT_MISMATCH');
}
