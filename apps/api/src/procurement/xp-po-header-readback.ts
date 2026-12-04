// Exact scalar header readback inside the existing lifecycle transaction.
// No pricing, commitment or approval policy is introduced here.
type DecimalValue<D>={eq(other:D):boolean};
export type PoHeader<D extends DecimalValue<D>>=Readonly<{
 id:string;companyId:string;projectId:string|null;scopeKind:string;supplierId:string;poNumber:string;
 displayNumber:string|null;supplierShortNameSnapshot:string|null;currencyCode:string|null;
 revisionNo:number;previousRevisionId:string|null;revisionReason:string|null;
 remarks:string|null;deliveryLocation:string|null;deliveryContact:string|null;deliveryTerms:string|null;
 paymentTerms:string|null;creditTerms:string|null;discountAmount:D|null;freightAmount:D|null;
 additionalChargeAmount:D|null;vatRatePercent:D|null;supplierQuoteExceptionReason:string|null;
 approvalInstanceId:string|null;createdByUserId:string;submittedByUserId:string|null;cancelledByUserId:string|null;
 createdAt:Date;updatedAt:Date;submittedAt:Date|null;cancelledAt:Date|null;cancellationReason:string|null;
}>;
export type PoHeaderPatch<D extends DecimalValue<D>>=Partial<Pick<PoHeader<D>,
 'remarks'|'deliveryLocation'|'deliveryContact'|'deliveryTerms'|'paymentTerms'|'creditTerms'|
 'discountAmount'|'freightAmount'|'additionalChargeAmount'|'vatRatePercent'|'supplierQuoteExceptionReason'>>;
const scalars=['id','companyId','projectId','scopeKind','supplierId','poNumber','displayNumber',
 'supplierShortNameSnapshot','currencyCode','revisionNo','previousRevisionId','revisionReason',
 'remarks','deliveryLocation','deliveryContact','deliveryTerms','paymentTerms','creditTerms',
 'supplierQuoteExceptionReason','approvalInstanceId','createdByUserId','submittedByUserId',
 'cancelledByUserId','cancellationReason'] as const;
const decimals=['discountAmount','freightAmount','additionalChargeAmount','vatRatePercent'] as const;
const validDate=(d:unknown):d is Date=>d instanceof Date&&Number.isFinite(d.getTime());
const sameDate=(a:Date|null,b:Date|null)=>a===null?b===null:validDate(a)&&validDate(b)&&a.getTime()===b.getTime();
function sameFields<D extends DecimalValue<D>>(expected:PoHeader<D>,row:PoHeader<D>):boolean{
 return scalars.every(k=>row[k]===expected[k])&&decimals.every(k=>{
  const a=expected[k],b=row[k];return a===null?b===null:b!=null&&a.eq(b);
 })&&sameDate(expected.submittedAt,row.submittedAt)&&sameDate(expected.cancelledAt,row.cancelledAt);
}
export function matchesXpPoDraftHeader<D extends DecimalValue<D>>(source:PoHeader<D>,patch:PoHeaderPatch<D>,row:PoHeader<D>|null,updatedAt:Date):boolean{
 return !!row&&validDate(updatedAt)&&validDate(source.updatedAt)&&updatedAt.getTime()>source.updatedAt.getTime()&&
  sameFields<D>({...source,...patch},row)&&sameDate(source.createdAt,row.createdAt)&&sameDate(updatedAt,row.updatedAt);
}
export function matchesXpPoRevisionHeader<D extends DecimalValue<D>>(source:PoHeader<D>,row:PoHeader<D>|null,id:string,actorUserId:string,reason:string):boolean{
 if(!row||!id||id===source.id||!validDate(row.createdAt)||!validDate(row.updatedAt))return false;
 const expected:PoHeader<D>={...source,id,revisionNo:source.revisionNo+1,previousRevisionId:source.id,revisionReason:reason,
  createdByUserId:actorUserId,approvalInstanceId:null,submittedByUserId:null,submittedAt:null,
  cancelledByUserId:null,cancelledAt:null,cancellationReason:null};
 return sameFields<D>(expected,row);
}
