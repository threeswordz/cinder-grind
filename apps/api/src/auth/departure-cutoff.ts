import type { Prisma } from '@prisma/client';

/** The earliest confirmed, not cancelled end of access for one employee in one Company. Final approval and clearance are not needed. */
export function confirmedDeparture(companyId: string) {
  return { where: { companyId, accessAt: { not: null }, state: { not: 'CANCELLED' } }, orderBy: { endsAt: 'asc' }, take: 1, select: { endsAt: true } } satisfies Prisma.Employee$hrDeparturesArgs;
}

/** A session stops at its own expiry or at the departure cutoff, whichever is first, even if the stored expiry was never shortened. */
export function effectiveExpiry(expiresAt: Date, departures: readonly { endsAt: Date }[] | undefined): Date {
  const cutoff = departures?.[0]?.endsAt;
  return cutoff && cutoff < expiresAt ? cutoff : expiresAt;
}
