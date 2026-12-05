// Readback of the existing revision clone, not a new spending or pricing rule.
// Compare every copied scalar; generated line ID/timestamps are not copied.
type DecimalValue<D>={eq(other:D):boolean};
type Line<D extends DecimalValue<D>>=Readonly<{
 id:string;purchaseOrderId:string;lineNo:number;allocationCompanyId:string|null;allocationProjectId:string|null;
 quotationAwardId:string;purchaseRequestLineId:string;rfqId:string;rfqLineId:string;supplierQuotationId:string;supplierQuotationLineId:string;
 lineType:string;materialId:string|null;materialCodeSnapshot:string|null;description:string;uomId:string;uomCodeSnapshot:string;
 quantity:D;unitPrice:D;amount:D;wbsId:string|null;costCodeId:string|null;
 requiredOnSite:Date|null;expectedDelivery:Date|null;remarks:string|null;
}>;
const scalars=['lineNo','allocationCompanyId','allocationProjectId','quotationAwardId','purchaseRequestLineId','rfqId','rfqLineId','supplierQuotationId','supplierQuotationLineId','lineType','materialId','materialCodeSnapshot','description','uomId','uomCodeSnapshot','wbsId','costCodeId','remarks'] as const;
const decimals=['quantity','unitPrice','amount'] as const;
const dates=['requiredOnSite','expectedDelivery'] as const;
const sameDate=(a:Date|null,b:Date|null)=>a===null?b===null:b instanceof Date&&Number.isFinite(a.getTime())&&a.getTime()===b.getTime();
export function matchesXpPoRevisionCopy<D extends DecimalValue<D>>(source:readonly Line<D>[],observed:readonly Line<D>[],predecessorId:string,successorId:string):boolean{
 if(predecessorId===successorId||source.length!==observed.length)return false;
 const originalIds=new Set(source.map(r=>r.id)),byLine=new Map(source.map(r=>[r.lineNo,r]));
 if(originalIds.size!==source.length||byLine.size!==source.length||source.some(r=>r.purchaseOrderId!==predecessorId))return false;
 const seen=new Set<string>();
 for(const row of observed){
  const before=byLine.get(row.lineNo);
  if(!before||!row.id||row.purchaseOrderId!==successorId||originalIds.has(row.id)||seen.has(row.id)||
   !scalars.every(k=>row[k]===before[k])||!decimals.every(k=>before[k].eq(row[k]))||!dates.every(k=>sameDate(before[k],row[k])))return false;
  seen.add(row.id);byLine.delete(row.lineNo);
 }
 return byLine.size===0;
}

// Draft edits retain existing line IDs, add fresh ones and remove only the
// selected lines. No successful operation receipt before exact readback.
type DraftLine<D extends DecimalValue<D>>=Omit<Line<D>,'id'>&{id:string|null};
export function matchesXpPoDraftLines<D extends DecimalValue<D>>(expected:readonly DraftLine<D>[],observed:readonly Line<D>[],original:readonly Line<D>[],orderId:string):boolean{
 if(!expected.length||expected.length!==observed.length)return false;
 const originalIds=new Set(original.map(r=>r.id)),byLine=new Map(expected.map(r=>[r.lineNo,r]));
 if(originalIds.size!==original.length||original.some(r=>r.purchaseOrderId!==orderId)||byLine.size!==expected.length||expected.some(r=>r.purchaseOrderId!==orderId||(r.id!==null&&!originalIds.has(r.id))))return false;
 const retained=expected.flatMap(r=>r.id===null?[]:[r.id]);
 if(new Set(retained).size!==retained.length)return false;
 const seen=new Set<string>();
 for(const row of observed){
  const before=byLine.get(row.lineNo);
  if(!before||!row.id||row.purchaseOrderId!==orderId||seen.has(row.id)||
   (before.id===null?originalIds.has(row.id):row.id!==before.id)||
   !scalars.every(k=>row[k]===before[k])||!decimals.every(k=>before[k].eq(row[k]))||!dates.every(k=>sameDate(before[k],row[k])))return false;
  seen.add(row.id);byLine.delete(row.lineNo);
 }
 return byLine.size===0;
}
