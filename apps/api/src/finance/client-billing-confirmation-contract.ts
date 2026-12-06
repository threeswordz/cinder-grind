// ACC03 explicit request/receipt boundary. No recognition or posting state.
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const hash = /^[a-f0-9]{64}$/u;
const key = /^[A-Za-z0-9._:-]{1,120}$/u;
export type BillingConfirmationSelection = Readonly<{
  projectId:string; invoiceId:string; sourceDocumentIds:readonly string[];
}>;
export type BillingConfirmationRequest = BillingConfirmationSelection & Readonly<{
  expectedSnapshotHash:string; requestKey:string;
}>;
function invalid():never {throw Error('BILLING_CONFIRMATION_INVALID');}
function exactObject(value:unknown,fields:readonly string[]):Record<string,unknown>{
  if(!value||typeof value!=='object'||Object.getPrototypeOf(value)!==Object.prototype)invalid();
  const x=value as Record<string,unknown>;
  if(Object.keys(x).length!==fields.length||fields.some(k=>!Object.hasOwn(x,k)))invalid();
  return x;
}
const selectionFields=['projectId','invoiceId','sourceDocumentIds'] as const;
function selection(x:Record<string,unknown>):BillingConfirmationSelection {
  if(typeof x.projectId!=='string'||!uuid.test(x.projectId)||typeof x.invoiceId!=='string'||!uuid.test(x.invoiceId)||
    !Array.isArray(x.sourceDocumentIds)||x.sourceDocumentIds.length<1||x.sourceDocumentIds.length>50)invalid();
  const docs=Array.from(x.sourceDocumentIds as unknown[]);
  if(!docs.every(v=>typeof v==='string'&&uuid.test(v))||new Set(docs).size!==docs.length)invalid();
  return Object.freeze({projectId:x.projectId,invoiceId:x.invoiceId,
    sourceDocumentIds:Object.freeze((docs as string[]).sort())});
}
export function parseBillingConfirmationSelection(value:unknown):BillingConfirmationSelection {
  return selection(exactObject(value,selectionFields));
}
export function parseBillingConfirmationRequest(value:unknown):BillingConfirmationRequest {
  const x=exactObject(value,[...selectionFields,'expectedSnapshotHash','requestKey']);
  if(typeof x.expectedSnapshotHash!=='string'||!hash.test(x.expectedSnapshotHash)||
    typeof x.requestKey!=='string'||!key.test(x.requestKey))invalid();
  return Object.freeze({...selection(x),expectedSnapshotHash:x.expectedSnapshotHash,requestKey:x.requestKey});
}
export type BillingConfirmationReplay = Readonly<{projectId:string;clientInvoiceId:string;snapshotHash:string;sourceDocumentIds:readonly string[]}>;
export function matchesBillingConfirmationReplay(row:BillingConfirmationReplay,req:BillingConfirmationRequest):boolean {
  return row.projectId===req.projectId&&row.clientInvoiceId===req.invoiceId&&row.snapshotHash===req.expectedSnapshotHash&&
    row.sourceDocumentIds.length===req.sourceDocumentIds.length&&[...row.sourceDocumentIds].sort().every((v,i)=>v===req.sourceDocumentIds[i]);
}
export function billingConfirmationReceipt(row:{id:string;clientInvoiceId:string;snapshotHash:string;confirmedAt:Date}) {
  return {id:row.id,invoiceId:row.clientInvoiceId,snapshotHash:row.snapshotHash,confirmedAt:row.confirmedAt.toISOString(),
    status:'CONFIRMATION_EVIDENCE_ONLY' as const,arRecognized:false as const,issued:false as const};
}
