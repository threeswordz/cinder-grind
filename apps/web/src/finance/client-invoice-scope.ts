type Read<T>={isSuccess:boolean;isFetching:boolean;isPaused:boolean;data?:{data:T}|undefined};
type Identity={id:string;companyId:string;projectId:string;customerId:string;customer:{id:string};state:string};
type Detail=Identity & {project:{id:string};items:readonly {id:string;companyId:string;projectId:string;clientInvoiceId:string}[]};
const id=(v:unknown):v is string=>typeof v==='string'&&v.length>0;
const fresh=<T>(q:Read<T>,allowed:boolean)=>allowed&&q.isSuccess&&!q.isFetching&&!q.isPaused?q.data?.data:undefined;
function valid(row:Identity,projectId:string){return !!row&&id(row.id)&&id(row.companyId)&&row.projectId===projectId&&id(row.customerId)&&row.customer?.id===row.customerId;}
export function currentClientInvoiceRegister<T extends Identity>(q:Read<T[]>,allowed:boolean,projectId:string):T[]|undefined{
 const rows=fresh(q,allowed),seen=new Set<string>();let company:string|undefined;
 if(!projectId||!Array.isArray(rows))return undefined;
 for(const row of rows){if(!valid(row,projectId)||seen.has(row.id)||(company!==undefined&&row.companyId!==company))return undefined;seen.add(row.id);company=row.companyId;}
 return rows;
}
function validDetail(row:Detail,expected:Identity){
 if(!valid(row,expected.projectId)||row.id!==expected.id||row.companyId!==expected.companyId||row.customerId!==expected.customerId||row.project?.id!==expected.projectId||!Array.isArray(row.items))return false;
 const seen=new Set<string>();for(const line of row.items){if(!line||!id(line.id)||seen.has(line.id)||line.clientInvoiceId!==row.id||line.companyId!==row.companyId||line.projectId!==row.projectId)return false;seen.add(line.id);}
 return true;
}
export function currentClientInvoiceDetail<T extends Detail>(q:Read<T>,allowed:boolean,projectId:string,invoiceId:string,listed:Identity|undefined):T|undefined{
 const row=fresh(q,allowed);return row&&listed&&listed.id===invoiceId&&listed.projectId===projectId&&validDetail(row,listed)?row:undefined;
}
export function clientInvoiceAction(row:Identity|undefined,permissions:readonly string[],action:'edit'|'submit'|'approve'|'reject'){
 return !!row&&permissions.includes('finance.client_invoice.view')&&permissions.includes('finance.client_invoice.'+action)&&row.state===(action==='edit'||action==='submit'?'DRAFT':'SUBMITTED');
}
export function requireClientInvoiceReceipt<T extends {data:Detail}>(result:T,expected:Identity):T{
 if(!result?.data||!validDetail(result.data,expected))throw Error('CLIENT_INVOICE_RECEIPT_SCOPE_MISMATCH');return result;
}

/** A background read can temporarily withhold current evidence; only a valid,
 * identical persisted review version may preserve an existing editable draft.
 * The caller must still require a fresh current row for every action. */
export function sameClientInvoiceReview(previous:(Identity&{reviewPin?:string|null})|null|undefined,current:(Identity&{reviewPin?:string|null})|null|undefined):boolean{
 return !!previous&&!!current&&typeof current.reviewPin==='string'&&/^[a-f0-9]{64}$/.test(current.reviewPin)&&previous.reviewPin===current.reviewPin&&previous.id===current.id&&previous.companyId===current.companyId&&previous.projectId===current.projectId&&previous.customerId===current.customerId&&previous.state===current.state;
}
