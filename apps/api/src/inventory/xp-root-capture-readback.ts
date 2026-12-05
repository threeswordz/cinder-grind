// Fresh capture only: verify physical evidence and logical allocations before success.
// No new quantity, commitment, or receiving policy.
type Quantity={eq(value:string):boolean};
type Physical<Q>=Readonly<{id:string;companyId:string;rootId:string;physicalLineNo:number;materialId:string;uomId:string;observedQuantity:Q;goodQuantity:Q}>;
type Allocation<Q>=Readonly<{deliveryId:string;lineNo:number;xpRootId:string|null;xpRootLineId:string|null;purchaseOrderLineId:string|null;materialId:string;uomId:string;observedQuantity:Q;goodQuantity:Q;condition:string;note:string}>;
type Child=Readonly<{id:string;companyId:string;xpRootId:string|null;projectId:string;purchaseOrderId:string|null;warehouseId:string;supplierId:string;createdByUserId:string;receivedAt:Date;poLinkDueAt:Date;linkedAt:Date|null;receiverName:string;reason:string;qualityRequired:boolean}>;
type Root=Readonly<{id:string;companyId:string;purchaseOrderId:string;supplierId:string;warehouseId:string;createdByUserId:string;receivedAt:Date;poLinkDueAt:Date;receiverName:string;externalReference:string|null;captureDigest:string;captureRequestKey:string;captureSessionId:string;supersedesId:string|null}>;
type Fresh=Readonly<{status:string;version:number}>;
type ExpectedChild=Child&Readonly<{lines:readonly Allocation<string>[]} >;
type ObservedChild=Child&Fresh&Readonly<{lines:readonly (Allocation<Quantity>&{id:string})[];checkedAt:Date|null;checkedByUserId:string|null;checkNote:string|null;voidReason:string|null;supersedesId:string|null}>;
type Expected=Root&Readonly<{lines:readonly Physical<string>[];children:readonly ExpectedChild[]}>;
type Observed=Root&Fresh&Readonly<{lines:readonly Physical<Quantity>[];children:readonly ObservedChild[]}>;
const rootKeys=['id','companyId','purchaseOrderId','supplierId','warehouseId','createdByUserId','receiverName','externalReference','captureDigest','captureRequestKey','captureSessionId','supersedesId'] as const;
const childKeys=['id','companyId','xpRootId','projectId','purchaseOrderId','warehouseId','supplierId','createdByUserId','receiverName','reason','qualityRequired'] as const;
const physicalKeys=['id','companyId','rootId','physicalLineNo','materialId','uomId'] as const;
const allocationKeys=['deliveryId','lineNo','xpRootId','xpRootLineId','purchaseOrderLineId','materialId','uomId','condition','note'] as const;
const date=(a:Date|null,b:Date|null)=>a===null?b===null:a instanceof Date&&b instanceof Date&&Number.isFinite(a.getTime())&&a.getTime()===b.getTime();
const quantities=(a:{observedQuantity:string;goodQuantity:string},b:{observedQuantity:Quantity;goodQuantity:Quantity})=>b.observedQuantity.eq(a.observedQuantity)&&b.goodQuantity.eq(a.goodQuantity);
const fresh=(r:Fresh)=>r.status==='HELD'&&r.version===1;
function exact<E,O,K>(expected:readonly E[],observed:readonly O[],expectedKey:(r:E)=>K,observedKey:(r:O)=>K,matches:(a:E,b:O)=>boolean):boolean{
 if(!expected.length||expected.length!==observed.length)return false;
 const pending=new Map(expected.map(r=>[expectedKey(r),r]));
 if(pending.size!==expected.length)return false;
 for(const row of observed){const key=observedKey(row),before=pending.get(key);if(before===undefined||!matches(before,row))return false;pending.delete(key);}
 return pending.size===0;
}
export function matchesXpRootCapture(expected:Expected,row:Observed|null):boolean{
 if(!row||!fresh(row)||!rootKeys.every(k=>row[k]===expected[k])||!date(expected.receivedAt,row.receivedAt)||!date(expected.poLinkDueAt,row.poLinkDueAt))return false;
 if(!exact(expected.lines,row.lines,r=>r.id,r=>r.id,(a,b)=>physicalKeys.every(k=>a[k]===b[k])&&quantities(a,b)))return false;
 const lineIds=new Set<string>();
 return exact(expected.children,row.children,r=>r.id,r=>r.id,(a,b)=>fresh(b)&&childKeys.every(k=>a[k]===b[k])&&date(a.receivedAt,b.receivedAt)&&date(a.poLinkDueAt,b.poLinkDueAt)&&date(a.linkedAt,b.linkedAt)&&b.checkedAt===null&&b.checkedByUserId===null&&b.checkNote===null&&b.voidReason===null&&b.supersedesId===null&&exact(a.lines,b.lines,l=>l.lineNo,l=>l.lineNo,(x,y)=>{
  if(!y.id||lineIds.has(y.id)||!allocationKeys.every(k=>x[k]===y[k])||!quantities(x,y))return false;
  lineIds.add(y.id);return true;
 }));
}
