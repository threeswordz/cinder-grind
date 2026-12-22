// Read-only retained source proof for the bounded DEC-055 writer. An
// allocation identity alone does not prove the award, demand or cost category.
// No runtime admission, historic row rewrite or commercial allocation basis.
type Decimal = {toFixed():string};
type DemandAward={id:string;rfqLineId:string;rfqId:string;uomId:string;quantity:Decimal};
type DemandRfqLine={id:string;rfqId:string;uomId:string;quantity:Decimal;rfq:{id:string;companyId:string;projectId:string};award:DemandAward|null};
type Source = Readonly<{
 allocationCompanyId:string|null;allocationProjectId:string|null;
 purchaseRequestLineId:string;rfqId:string;rfqLineId:string;
 supplierQuotationId:string;supplierQuotationLineId:string;
 quotationAwardId:string;uomId:string;quantity:Decimal;unitPrice:Decimal;amount:Decimal;
 wbsId:string|null;costCodeId:string|null;
 purchaseRequestLine:{id:string;uomId:string;quantity:Decimal;purchaseRequest:{companyId:string;projectId:string};rfqLines:readonly DemandRfqLine[]};
 rfq:{id:string;companyId:string;projectId:string};
 rfqLine:{id:string;rfqId:string;purchaseRequestLineId:string;uomId:string;quantity:Decimal};
 supplierQuotation:{id:string;companyId:string;rfqId:string;supplierId:string;currencyCode:string|null};
 supplierQuotationLine:{id:string;supplierQuotationId:string;rfqLineId:string;uomId:string;quantity:Decimal};
 quotationAward:{id:string;supplierId:string;rfqId:string;rfqLineId:string;supplierQuotationId:string;supplierQuotationLineId:string;uomId:string;quantity:Decimal};
 wbs:{projectId:string}|null;costCode:{companyId:string}|null;
}>;
function units(value:Decimal,scale:number):bigint|null {
 const text=value?.toFixed();
 if(typeof text!=='string'||!new RegExp('^[0-9]+(?:\\.[0-9]{1,'+scale+'})?$').test(text))return null;
 const [whole,fraction='']=text.split('.');
 return BigInt(whole!)*10n**BigInt(scale)+BigInt(fraction.padEnd(scale,'0'));
}
export function validRetainedXpAllocation(companyId:string,supplierId:string,l:Source):boolean {
 const p=l.allocationProjectId,r=l.purchaseRequestLine,q=l.supplierQuotation,
  a=l.quotationAward,offer=l.supplierQuotationLine,rfq=l.rfq,rl=l.rfqLine;
 if(!p||l.allocationCompanyId!==companyId||!r||!q||!a||!offer||!rfq||!rl||
    !l.wbsId||!l.costCodeId||l.wbs?.projectId!==p||l.costCode?.companyId!==companyId||
    r.id!==l.purchaseRequestLineId||r.purchaseRequest.companyId!==companyId||r.purchaseRequest.projectId!==p||
    rfq.id!==l.rfqId||rfq.companyId!==companyId||rfq.projectId!==p||
    rl.id!==l.rfqLineId||rl.rfqId!==l.rfqId||rl.purchaseRequestLineId!==r.id||
    q.id!==l.supplierQuotationId||q.companyId!==companyId||q.rfqId!==rfq.id||q.supplierId!==supplierId||q.currencyCode!=='THB'||
    offer.id!==l.supplierQuotationLineId||offer.supplierQuotationId!==q.id||offer.rfqLineId!==rl.id||
    a.id!==l.quotationAwardId||a.supplierId!==supplierId||a.rfqId!==rfq.id||a.rfqLineId!==rl.id||
    a.supplierQuotationId!==q.id||a.supplierQuotationLineId!==offer.id||
    [r.uomId,rl.uomId,offer.uomId,a.uomId].some(id=>id!==l.uomId))return false;
 // Reconcile all retained awards for the same approved demand, not merely
 // the chosen RFQ line. The quote-award service already enforces this cap;
 // re-admission must not trust a single surviving row in a retained image.
 const demand=units(r.quantity,4),rfqRows=new Set<string>(),awards=new Set<string>();
 if(demand===null||demand<=0n||!Array.isArray(r.rfqLines)||r.rfqLines.length>1000)return false;
 let awarded=0n,selected=false;
 for(const row of r.rfqLines){
  if(!row||rfqRows.has(row.id)||row.rfqId!==row.rfq.id||row.rfq.companyId!==companyId||
     row.rfq.projectId!==p||row.uomId!==l.uomId)return false;
  rfqRows.add(row.id);
  const cap=units(row.quantity,4);if(cap===null||cap<=0n||cap>demand)return false;
  if(!row.award)continue;
  const award=row.award,n=units(award.quantity,4);
  if(awards.has(award.id)||award.rfqLineId!==row.id||award.rfqId!==row.rfqId||award.uomId!==l.uomId||
     n===null||n<=0n||n>cap)return false;
  awards.add(award.id);awarded+=n;
  if(row.id===l.rfqLineId){
   if(award.id!==a.id||n!==units(a.quantity,4)||cap!==units(rl.quantity,4))return false;
   selected=true;
  }
 }
 if(!selected||awarded>demand)return false;
 const quantity=units(l.quantity,4),price=units(l.unitPrice,4),amount=units(l.amount,8);
 return quantity!==null&&quantity>0n&&price!==null&&amount!==null&&quantity*price===amount&&
  [r.quantity,rl.quantity,offer.quantity,a.quantity].every(v=>{const n=units(v,4);return n!==null&&quantity<=n;});
}
