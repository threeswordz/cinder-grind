// Held ACC03 issuance boundary. No database state, grant, posting or route activation.
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const hash = /^[a-f0-9]{64}$/u;
const key = /^[A-Za-z0-9._:-]{1,120}$/u;
const fields = ['projectId','invoiceId','confirmationId','expectedSnapshotHash','requestKey'] as const;
export type BillingIssuanceRequest = Readonly<Record<(typeof fields)[number], string>>;
export type BillingIssuanceScope = Readonly<{companyId:string; userId:string}>;
export type BillingConfirmationPin = Readonly<{id:string;companyId:string;projectId:string;clientInvoiceId:string;confirmedByUserId:string;snapshotHash:string}>;
export type BillingIssuanceReplay = Readonly<{companyId:string;projectId:string;clientInvoiceId:string;confirmationId:string;issuedByUserId:string;requestKey:string;snapshotHash:string}>;
function invalid():never { throw Error('BILLING_ISSUANCE_INVALID'); }
export function parseBillingIssuanceRequest(value:unknown):BillingIssuanceRequest {
  if(!value || typeof value!=='object' || Object.getPrototypeOf(value)!==Object.prototype) invalid();
  const x=value as Record<string,unknown>;
  if(Reflect.ownKeys(x).length!==fields.length || fields.some(f=>!Object.hasOwn(x,f))) invalid();
  for(const f of fields){
    const d=Object.getOwnPropertyDescriptor(x,f);
    if(!d || !('value' in d) || typeof d.value!=='string') invalid();
    const pattern=f==='requestKey'?key:f==='expectedSnapshotHash'?hash:uuid;
    if(!pattern.test(d.value)) invalid();
  }
  return Object.freeze({projectId:x.projectId as string,invoiceId:x.invoiceId as string,confirmationId:x.confirmationId as string,expectedSnapshotHash:x.expectedSnapshotHash as string,requestKey:x.requestKey as string});
}
// Inputs must be read from the canonical transaction after live scope/authority checks.
// A matching pin is necessary but not sufficient to authorize or execute issuance.
export function matchesBillingIssuanceConfirmation(scope:BillingIssuanceScope,req:BillingIssuanceRequest,pin:BillingConfirmationPin,currentSnapshotHash:string|null):boolean {
  return pin.id===req.confirmationId && pin.companyId===scope.companyId && pin.projectId===req.projectId &&
    pin.clientInvoiceId===req.invoiceId && pin.confirmedByUserId!==scope.userId &&
    pin.snapshotHash===req.expectedSnapshotHash && currentSnapshotHash===pin.snapshotHash;
}
// Replay is checked against immutable issuance evidence, not current DRAFT snapshot.
// The caller must still revalidate current live authority and Project access.
export function matchesBillingIssuanceReplay(scope:BillingIssuanceScope,req:BillingIssuanceRequest,row:BillingIssuanceReplay):boolean {
  return row.companyId===scope.companyId && row.projectId===req.projectId && row.clientInvoiceId===req.invoiceId &&
    row.confirmationId===req.confirmationId && row.issuedByUserId===scope.userId && row.requestKey===req.requestKey &&
    row.snapshotHash===req.expectedSnapshotHash;
}
// Re-read the durable confirmation in the same scoped transaction on replay.
// The issuance hash is an immutable historical pin, not a recomputed draft hash.
export function matchesBillingIssuanceReplayConfirmation(scope:BillingIssuanceScope,req:BillingIssuanceRequest,row:BillingIssuanceReplay,pin:BillingConfirmationPin|null):boolean {
  return matchesBillingIssuanceReplay(scope,req,row) && pin!==null && !!pin.confirmedByUserId &&
    matchesBillingIssuanceConfirmation(scope,req,pin,row.snapshotHash);
}
