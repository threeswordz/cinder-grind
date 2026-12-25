// Owner-approved XP-04 basis, 25 December 2026 (#471): budget consumption is
// the order's full cost. Shared discount and freight follow item value, VAT is
// added after them, and leftover satang go to the largest item. The accountant
// has not confirmed this split; it stays in the held, non-routed lane.
// Additional charges were never put to the Owner, so any such amount is held.
type Money = {toFixed():string};
type Charges = Readonly<{discountAmount:Money|null;freightAmount:Money|null;additionalChargeAmount:Money|null;vatRatePercent:Money|null}>;
type Item = Readonly<{id:string;lineage:string;amount:Money}>;
type Allocation = Readonly<{shares:ReadonlyMap<string,string>}|{hold:string}>;
function units(value:Money|null,scale:number):bigint|null {
 const text=value?.toFixed();
 if(typeof text!=='string'||!new RegExp('^[0-9]+(?:\\.[0-9]{1,'+scale+'})?$').test(text))return null;
 const [whole,fraction='']=text.split('.');
 return BigInt(whole!)*10n**BigInt(scale)+BigInt(fraction.padEnd(scale,'0'));
}
const satangText=(n:bigint)=>`${n/100n}.${String(n%100n).padStart(2,'0')}`;
// Every item of the order is required, including other Projects' items on a
// consolidated order; a partial list would misstate each share.
export function allocateXpOrderCost(order:Charges,items:readonly Item[]):Allocation {
 const discount=units(order.discountAmount,2),freight=units(order.freightAmount,2),
  extra=units(order.additionalChargeAmount,2),vat=units(order.vatRatePercent,2);
 if(discount===null||freight===null||extra===null||vat===null||vat>10_000n)
  return {hold:'Unknown or invalid VAT, freight, discount or extra charge prevents cost allocation.'};
 if(extra!==0n)return {hold:'Extra charge requires approved accounting allocation.'};
 const rows=items.map(i=>({...i,value:units(i.amount,8)}));
 if(!rows.length||rows.some(r=>r.value===null)||new Set(rows.map(r=>r.id)).size!==rows.length||
  new Set(rows.map(r=>r.lineage)).size!==rows.length)return {hold:'Invalid order items prevent cost allocation.'};
 if(discount===0n&&freight===0n&&vat===0n)return {shares:new Map(rows.map(r=>[r.id,r.amount.toFixed()]))};
 const satang=10n**6n,subtotal=rows.reduce((sum,r)=>sum+r.value!,0n);
 const net=subtotal-discount*satang+freight*satang;
 if(subtotal<=0n||discount*satang>subtotal||net<=0n)return {hold:'Order charges leave no positive cost for allocation.'};
 // Same total as the approved order PDF: VAT on the net, rounded half up once.
 const divisor=10_000n*satang,total=(net*(10_000n+vat)*2n+divisor)/(divisor*2n);
 const shares=new Map(rows.map(r=>[r.id,r.value!*total/subtotal]));
 // The quotation award is stable across order revisions, unlike the line id.
 const largest=rows.reduce((a,b)=>b.value!>a.value!||(b.value===a.value&&b.lineage<a.lineage)?b:a);
 const leftover=total-[...shares.values()].reduce((sum,n)=>sum+n,0n);
 shares.set(largest.id,shares.get(largest.id)!+leftover);
 return {shares:new Map([...shares].map(([id,n])=>[id,satangText(n)]))};
}
