import { Prisma } from '@prisma/client';

// On the caller's scoped transaction, prove only the selected immutable confirmation.
// Do not expose snapshot/audit payloads or require present-day historical actor authority.
export async function verifiedBillingConfirmationIds(db: Prisma.TransactionClient, companyId: string,
  projectId: string, ids: readonly string[]): Promise<ReadonlySet<string>> {
  const verified = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += 500) {
    const batch = ids.slice(offset, offset + 500);
    if (new Set(batch).size !== batch.length || batch.some(id => verified.has(id))) return new Set();
    const rows = await db.$queryRaw<Array<{id: string}>>`
      SELECT x.client_invoice_id AS id
      FROM public.client_billing_issuances x
      JOIN public.client_billing_confirmations c ON c.id=x.confirmation_id
        AND c.company_id=x.company_id AND c.project_id=x.project_id AND c.client_invoice_id=x.client_invoice_id
      WHERE x.company_id=${companyId}::uuid AND x.project_id=${projectId}::uuid
        AND x.client_invoice_id IN (${Prisma.join(batch.map(id=>Prisma.sql`${id}::uuid`))})
        AND c.snapshot_hash=x.snapshot_hash AND c.confirmed_by_user_id<>x.issued_by_user_id
        AND c.snapshot_hash=encode(sha256(convert_to(c.snapshot::text,'UTF8')),'hex')
            AND (SELECT count(*)=1 AND COALESCE(bool_and(
                  a.actor_user_id=c.confirmed_by_user_id
                  AND a.new_values=jsonb_build_object('confirmationId',c.id::text,'snapshotHash',c.snapshot_hash,'arRecognized',false,'issued',false)
                ),false)
                FROM public.audit_logs a
                WHERE a.company_id=c.company_id AND a.entity_type='CLIENT_INVOICE'
                  AND a.entity_id=c.client_invoice_id AND a.action='BILLING_CONFIRMATION_EVIDENCE'
                  AND a.new_values->>'confirmationId'=c.id::text)
    `;
    for (const row of rows) {
      if (!batch.includes(row.id) || verified.has(row.id)) return new Set();
      verified.add(row.id);
    }
    if (rows.length !== batch.length) return new Set();
  }
  return verified;
}
