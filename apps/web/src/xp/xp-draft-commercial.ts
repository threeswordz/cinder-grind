// Mirror only the existing XP draft input contract; the server remains authoritative.
import type {XpHeader} from '../api/xp';
type Line={lineId:string;quantity:string;unitPrice:string;wbsId:string|null;costCodeId:string|null;remarks:string|null;remove?:true};
export const xpHeaderKeys=['remarks','deliveryLocation','deliveryContact','deliveryTerms','paymentTerms','creditTerms','discountAmount','freightAmount','additionalChargeAmount','vatRatePercent'] as const;
const moneyKeys=['discountAmount','freightAmount','additionalChargeAmount','vatRatePercent'] as const;
const textLimits={remarks:10000,deliveryLocation:500,deliveryContact:200,deliveryTerms:5000,paymentTerms:5000,creditTerms:5000} as const;
function decimal(value:string,scale:2|4,positive=false){
 return new RegExp('^[0-9]{1,'+(18-scale)+'}(?:\\.[0-9]{1,'+scale+'})?$').test(value)&&(!positive||/[1-9]/.test(value));
}
export function xpDraftCommercial(header:XpHeader,exception:string,lines:readonly Line[],addedCount:number){
 const invalidHeader=xpHeaderKeys.filter(key=>{
  const value=header[key];if(value===null)return false;
  if((moneyKeys as readonly string[]).includes(key))return !decimal(value,2)||(key==='vatRatePercent'&&Number(value)>100);
  return value.length>textLimits[key as keyof typeof textLimits];
 });
 const invalidLines=lines.filter(l=>!l.remove&&(!decimal(l.quantity,4,true)||!decimal(l.unitPrice,4)||(l.remarks!==null&&l.remarks.length>10000))).map(l=>l.lineId);
 const empty=lines.every(l=>l.remove)&&addedCount===0;
 const valid=!invalidHeader.length&&!invalidLines.length&&!empty&&exception.length<=2000&&addedCount<=200;
 return {invalidHeader,invalidLines,empty,valid};
}
export function xpDraftChanged(header:XpHeader,exception:string,lines:readonly Line[],addedCount:number,originalHeader:XpHeader,originalException:string,originalLines:readonly Line[]){
 return addedCount>0||xpHeaderKeys.some(k=>header[k]!==originalHeader[k])||exception!==originalException||
  lines.length!==originalLines.length||lines.some((l,i)=>{const o=originalLines[i];return !o||Boolean(l.remove)||l.lineId!==o.lineId||l.quantity!==o.quantity||l.unitPrice!==o.unitPrice||l.wbsId!==o.wbsId||l.costCodeId!==o.costCodeId||l.remarks!==o.remarks;});
}
