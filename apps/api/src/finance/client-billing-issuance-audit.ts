// Held issuance readback: bind the durable issuance to the existing service audit.
// No AR eligibility, accounting recognition, or route activation is implied.
type Issuance = Readonly<{id:string;companyId:string;clientInvoiceId:string;confirmationId:string;issuedByUserId:string;snapshotHash:string}>;
type AuditRow = Readonly<{companyId:string;entityType:string;entityId:string;action:string;actorUserId:string;newValues:unknown}>;
export function matchesBillingIssuanceAudit(row:Issuance,audits:readonly AuditRow[]):boolean {
  if(audits.length!==1)return false;
  const a=audits[0];
  if(!a||a.companyId!==row.companyId||a.entityType!=='CLIENT_INVOICE'||a.entityId!==row.clientInvoiceId||a.action!=='BILLING_ISSUED'||a.actorUserId!==row.issuedByUserId)return false;
  const v=a.newValues;
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.getPrototypeOf(v)!==Object.prototype)return false;
  const expected:Record<string,unknown>={issuanceId:row.id,confirmationId:row.confirmationId,snapshotHash:row.snapshotHash,glPosted:false};
  return Reflect.ownKeys(v).length===Object.keys(expected).length && Object.entries(expected).every(([k,value])=>{
    const d=Object.getOwnPropertyDescriptor(v,k);
    return !!d&&'value' in d&&d.value===value;
  });
}
