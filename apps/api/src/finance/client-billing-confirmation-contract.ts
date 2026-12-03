// ACC03 explicit request/receipt boundary. No recognition or posting state.
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const hash = /^[a-f0-9]{64}$/u;
const key = /^[A-Za-z0-9._:-]{1,120}$/u;
export type BillingConfirmationRequest = Readonly<{
  projectId:string; invoiceId:string; sourceDocumentIds:readonly string[]; expectedSnapshotHash:string; requestKey:string;
}>;
export function parseBillingConfirmationRequest(value:unknown): BillingConfirmationRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('BILLING_CONFIRMATION_INVALID');
  const x=value as Record<string,unknown>;
  const fields=['projectId','invoiceId','sourceDocumentIds','expectedSnapshotHash','requestKey'];
  if (Object.keys(x).length!==fields.length||fields.some(k=>!Object.hasOwn(x,k))||
    typeof x.projectId!=='string'||!uuid.test(x.projectId)||typeof x.invoiceId!=='string'||!uuid.test(x.invoiceId)||
    typeof x.expectedSnapshotHash!=='string'||!hash.test(x.expectedSnapshotHash)||
    typeof x.requestKey!=='string'||!key.test(x.requestKey)||
    !Array.isArray(x.sourceDocumentIds)||x.sourceDocumentIds.length<1||x.sourceDocumentIds.length>50||
    !x.sourceDocumentIds.every(v=>typeof v==='string'&&uuid.test(v))||
    new Set(x.sourceDocumentIds).size!==x.sourceDocumentIds.length) throw Error('BILLING_CONFIRMATION_INVALID');
  return Object.freeze({projectId:x.projectId,invoiceId:x.invoiceId,expectedSnapshotHash:x.expectedSnapshotHash,
    requestKey:x.requestKey,sourceDocumentIds:Object.freeze([...x.sourceDocumentIds as string[]].sort())});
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
