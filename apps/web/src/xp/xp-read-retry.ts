// Read-only retry policy. Never pass a mutation or human decision through this.
const transientCodes=new Set([
 'XP_PO_RETRY','XP_ALLOCATION_RETRY','XP_ROOT_RETRY','XP_GR_RETRY',
 'PUR10_CONCURRENT_SOURCE_CHANGE',
]);
export function shouldRetryXpRead(failureCount:number,status:number,code:string|undefined):boolean{
 return Number.isSafeInteger(failureCount)&&failureCount>=0&&failureCount<2&&
  status===409&&typeof code==='string'&&transientCodes.has(code);
}
export function xpReadRetryDelay(attempt:number):number{
 return attempt===0?150:350;
}
