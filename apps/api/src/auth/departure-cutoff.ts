import type { Prisma } from '@prisma/client';

/**
 * Until when this verified session may act: its own expiry or the confirmed departure cutoff, whichever is first,
 * even if the stored expiry was never shortened. Null when the identity is no longer current. A database function
 * answers, so a restricted login learns that moment without reading any HR record.
 * Call inside the transaction that already holds the Company authority fence.
 */
export async function effectiveSessionExpiry(tx: Prisma.TransactionClient, companyId: string, userId: string, sessionId: string): Promise<Date | null> {
  const rows = await tx.$queryRaw<{ expiresAt: Date | null }[]>`
    SELECT public.xp_session_effective_expiry(${companyId}::uuid, ${userId}::uuid, ${sessionId}::uuid) AS "expiresAt"`;
  return rows[0]?.expiresAt ?? null;
}
