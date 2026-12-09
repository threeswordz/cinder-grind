type Read<T>={isSuccess:boolean;isFetching:boolean;isPaused:boolean;data?:{data:T}|undefined};
type Identity={id:string;companyId:string;projectId:string;supplierId:string;supplier:{id:string};state:string};
type Detail=Identity&{reviewPin?:string;project:{id:string};items:readonly {id:string;companyId:string;projectId:string;supplierInvoiceId:string}[]};
const fresh=<T>(q:Read<T>)=>q.isSuccess&&!q.isFetching&&!q.isPaused?q.data?.data:undefined;
const id=(v:unknown):v is string=>typeof v==='string'&&v.length>0;
export function currentSupplierInvoiceRegister<T extends Identity>(q:Read<T[]>,allowed:boolean,projectId:string):T[]|undefined{
 const rows=fresh(q);
 if(!allowed||!id(projectId)||!Array.isArray(rows))return undefined;
 const seen=new Set<string>();let company:string|undefined;
 for(const row of rows){
  if(!row||!id(row.id)||!id(row.companyId)||row.projectId!==projectId||!id(row.supplierId)||row.supplier?.id!==row.supplierId||seen.has(row.id)||(company!==undefined&&company!==row.companyId))return undefined;
  seen.add(row.id);company=row.companyId;
 }
 return rows;
}
export function currentSupplierInvoice<T extends Detail>(q:Read<T>,allowed:boolean,projectId:string,invoiceId:string,listed:Identity|undefined):T|undefined{
 const row=fresh(q);
 if(!allowed||!row||!listed||!id(projectId)||!id(invoiceId)||!id(row.companyId)||!id(row.supplierId)||row.id!==invoiceId||listed.id!==invoiceId||row.projectId!==projectId||listed.projectId!==projectId||row.companyId!==listed.companyId||row.supplierId!==listed.supplierId||row.supplier?.id!==row.supplierId||listed.supplier?.id!==listed.supplierId||row.project?.id!==projectId||!Array.isArray(row.items))return undefined;
 const seen=new Set<string>();
 for(const line of row.items){if(!line||!id(line.id)||seen.has(line.id)||line.companyId!==row.companyId||line.projectId!==projectId||line.supplierInvoiceId!==invoiceId)return undefined;seen.add(line.id);}
 return row;
}
export function sameSupplierInvoiceReview(previous:Detail|null|undefined,current:Detail|null|undefined):boolean{
 return !!previous&&!!current&&typeof current.reviewPin==='string'&&/^[a-f0-9]{64}$/.test(current.reviewPin)&&previous.reviewPin===current.reviewPin&&previous.id===current.id&&previous.companyId===current.companyId&&previous.projectId===current.projectId&&previous.supplierId===current.supplierId&&previous.state===current.state;
}
