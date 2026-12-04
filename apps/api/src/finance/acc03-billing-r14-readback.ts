// ACC03 held internal readback, not an authorization, route, AR or posting decision.
// Call only inside the existing live-authority + Project-scoped transaction.
// Historical evidence uses stored JSONB, never today's mutable DRAFT snapshot.
type Scope = Readonly<{companyId:string;projectId:string;invoiceId:string;confirmationId:string;expectedSnapshotHash:string}>;
type ConfirmationReplay = Scope & Readonly<{kind:'confirmation';actorUserId:string;requestKey:string;sourceDocumentIds:readonly string[]}>;
type IssuanceReplay = Scope & Readonly<{kind:'issuance';actorUserId:string;requestKey:string;issuanceId:string}>;
export type BillingReadbackRequest = ConfirmationReplay | IssuanceReplay;
type Row = {
  confirmationId:string; confirmationActor:string; confirmationKey:string; snapshotHash:string; storedHash:string;
  sourceDocumentIds:string[]; confirmationAuditCount:number; confirmationAuditMatches:number;
  invoiceState:string; approvalInstanceId:string|null; issuanceId:string|null; issuanceActor:string|null;
  issuanceKey:string|null; issuanceHash:string|null; issuanceConfirmationId:string|null;
  issuanceAuditCount:number; issuanceAuditMatches:number;
};
type ReadTransaction = { $queryRaw<T>(query:TemplateStringsArray,...values:unknown[]):Promise<T> };
const hash=/^[a-f0-9]{64}$/;
const sameDocuments=(a:readonly string[],b:readonly string[])=>{
  const right=new Set(b);
  return a.length===b.length && new Set(a).size===a.length && right.size===b.length && a.every(v=>right.has(v));
};

// One SQL statement, exact Company/Project/invoice/pin, no snapshot or document metadata in response.
// Confirmation audits are per pin (multiple historical confirmations may be valid).
// Issuance audits are per invoice (exactly one issuance is permitted).
export async function verifyBillingSourceReadback(tx:ReadTransaction,req:BillingReadbackRequest):Promise<boolean> {
  if(!hash.test(req.expectedSnapshotHash)) return false;
  const rows=await tx.$queryRaw<Row[]>`
    SELECT c.id AS "confirmationId", c.confirmed_by_user_id AS "confirmationActor", c.request_key AS "confirmationKey",
      c.snapshot_hash AS "snapshotHash", encode(sha256(convert_to(c.snapshot::text,'UTF8')),'hex') AS "storedHash",
      c.source_document_ids AS "sourceDocumentIds", ca.total AS "confirmationAuditCount", ca.matches AS "confirmationAuditMatches",
      i.state AS "invoiceState", i.approval_instance_id AS "approvalInstanceId",
      s.id AS "issuanceId", s.issued_by_user_id AS "issuanceActor", s.request_key AS "issuanceKey",
      s.snapshot_hash AS "issuanceHash", s.confirmation_id AS "issuanceConfirmationId",
      ia.total AS "issuanceAuditCount", ia.matches AS "issuanceAuditMatches"
    FROM public.client_billing_confirmations c
    JOIN public.client_invoices i ON i.company_id=c.company_id AND i.project_id=c.project_id AND i.id=c.client_invoice_id
    LEFT JOIN public.client_billing_issuances s ON s.company_id=i.company_id AND s.project_id=i.project_id AND s.client_invoice_id=i.id
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS total, count(*) FILTER (WHERE a.actor_user_id=c.confirmed_by_user_id AND
        a.new_values=jsonb_build_object('confirmationId',c.id,'snapshotHash',c.snapshot_hash,'arRecognized',false,'issued',false))::int AS matches
      FROM public.audit_logs a WHERE a.company_id=c.company_id AND a.entity_type='CLIENT_INVOICE'
        AND a.entity_id=c.client_invoice_id AND a.action='BILLING_CONFIRMATION_EVIDENCE' AND a.new_values->>'confirmationId'=c.id::text
    ) ca
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS total, count(*) FILTER (WHERE a.actor_user_id=s.issued_by_user_id AND
        a.new_values=jsonb_build_object('issuanceId',s.id,'confirmationId',s.confirmation_id,'snapshotHash',s.snapshot_hash,'glPosted',false))::int AS matches
      FROM public.audit_logs a WHERE a.company_id=i.company_id AND a.entity_type='CLIENT_INVOICE'
        AND a.entity_id=i.id AND a.action='BILLING_ISSUED'
    ) ia
    WHERE c.company_id=${req.companyId}::uuid AND c.project_id=${req.projectId}::uuid
      AND c.client_invoice_id=${req.invoiceId}::uuid AND c.id=${req.confirmationId}::uuid
  `;
  const row=rows[0];
  if(rows.length!==1||!row||row.confirmationId!==req.confirmationId||!row.confirmationActor||
    row.snapshotHash!==req.expectedSnapshotHash||row.storedHash!==row.snapshotHash||
    row.confirmationAuditCount!==1||row.confirmationAuditMatches!==1) return false;
  if(req.kind==='confirmation') return row.confirmationActor===req.actorUserId && row.confirmationKey===req.requestKey &&
    row.sourceDocumentIds.length>0 && sameDocuments(row.sourceDocumentIds,req.sourceDocumentIds);
  if(req.kind!=='issuance') return false;
  return row.invoiceState==='ISSUED' && row.approvalInstanceId===null && !!row.issuanceId && row.issuanceId===req.issuanceId &&
    !!row.issuanceActor && row.issuanceActor===req.actorUserId && row.issuanceActor!==row.confirmationActor &&
    row.issuanceKey===req.requestKey && row.issuanceHash===row.snapshotHash && row.issuanceConfirmationId===row.confirmationId &&
    row.issuanceAuditCount===1 && row.issuanceAuditMatches===1;
}
