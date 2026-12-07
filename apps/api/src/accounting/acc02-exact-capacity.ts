type CapacityLine={invoiceLineId:string;poLineId:string;receiptItemId:string;quantity:bigint;orderedQuantity:bigint;receiptQuantity:bigint};
type QuantityGroup={capacity:bigint;matched:bigint;lineCount:number};
const format=(v:bigint)=>`${v/10000n}.${(v%10000n).toString().padStart(4,'0')}`;
/** Exact quantities in the current synthetic invoice only. Observed differences
 * are not available inventory, reserved capacity, or permission to invoice. */
export function reconcileExactInvoiceCapacity(lines:readonly CapacityLine[]){
 if(!Array.isArray(lines)||!lines.length||lines.length>1000)return null;
 const seen=new Set<string>(),po=new Map<string,QuantityGroup>(),receipts=new Map<string,QuantityGroup>(),receiptParents=new Map<string,string>();
 const add=(groups:Map<string,QuantityGroup>,id:string,capacity:bigint,quantity:bigint)=>{
  const g=groups.get(id)??{capacity,matched:0n,lineCount:0};
  if(g.capacity!==capacity||g.matched+quantity>capacity)return false;
  g.matched+=quantity;g.lineCount++;groups.set(id,g);return true;
 };
 for(const l of lines){
  if(!l||!l.invoiceLineId||seen.has(l.invoiceLineId)||!l.poLineId||!l.receiptItemId||typeof l.quantity!=='bigint'||typeof l.orderedQuantity!=='bigint'||typeof l.receiptQuantity!=='bigint'||l.quantity<=0n||l.orderedQuantity<=0n||l.receiptQuantity<=0n)return null;
  const parent=receiptParents.get(l.receiptItemId);if(parent!==undefined&&parent!==l.poLineId)return null;
  seen.add(l.invoiceLineId);receiptParents.set(l.receiptItemId,l.poLineId);
  if(!add(po,l.poLineId,l.orderedQuantity,l.quantity)||!add(receipts,l.receiptItemId,l.receiptQuantity,l.quantity))return null;
 }
 const rows=(groups:Map<string,QuantityGroup>)=>[...groups.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([id,g])=>({id,sourceQuantity:format(g.capacity),currentInvoiceQuantity:format(g.matched),sourceMinusCurrentInvoiceQuantity:format(g.capacity-g.matched),invoiceLineCount:g.lineCount}));
 return {poLines:rows(po),receiptItems:rows(receipts).map(r=>({...r,poLineId:receiptParents.get(r.id)!})),capacityReserved:false as const,availableToInvoiceDetermined:false as const};
}
