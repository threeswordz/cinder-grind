// Exact post-transition readback, not a new receiving authorization rule.
type Root=Readonly<{id:string;companyId:string;purchaseOrderId:string;supplierId:string;warehouseId:string;createdByUserId:string;version:number;status:string}>;
type Child=Readonly<{id:string;companyId:string;xpRootId:string|null;purchaseOrderId:string|null;projectId:string;supplierId:string;warehouseId:string;createdByUserId:string;version:number;status:string;checkedByUserId:string|null;checkedAt:Date|null;checkNote:string|null;voidReason:string|null}>;
type Action='RETURN'|'VOID';
const rootKeys=['id','companyId','purchaseOrderId','supplierId','warehouseId','createdByUserId'] as const;
const childKeys=['id','companyId','xpRootId','purchaseOrderId','projectId','supplierId','warehouseId','createdByUserId'] as const;
const maxVersion=2147483647;
const advanceable=(version:number)=>Number.isInteger(version)&&version>=1&&version<maxVersion;
export function matchesXpRootTransition(before:Root,children:readonly Child[],after:Root|null,observed:readonly Child[],action:Action,reason:string):boolean{
 if((action!=='RETURN'&&action!=='VOID')||!after||!advanceable(before.version)||!['HELD','CHECKED'].includes(before.status)||!children.length||children.length!==observed.length)return false;
 const status=action==='RETURN'?'HELD':'VOID';
 if(!rootKeys.every(k=>before[k]===after[k])||after.version!==before.version+1||after.status!==status)return false;
 const byId=new Map(children.map(c=>[c.id,c]));
 if(byId.size!==children.length||children.some(c=>c.companyId!==before.companyId||c.xpRootId!==before.id||c.purchaseOrderId!==before.purchaseOrderId||c.status!==before.status||!advanceable(c.version)))return false;
 for(const row of observed){
  const prior=byId.get(row.id);
  if(!prior||!childKeys.every(k=>prior[k]===row[k])||row.version!==prior.version+1||row.status!==status||row.checkedByUserId!==null||row.checkedAt!==null||row.checkNote!==null||row.voidReason!==(action==='VOID'?reason:prior.voidReason))return false;
  byId.delete(row.id);
 }
 return byId.size===0;
}
