// The login API carries only an email, not a Company selector. Never select
// an arbitrary Company when the active identity lookup is ambiguous.
export type LoginIdentity = { id: string; companyId: string; email: string; passwordHash: string };

export async function resolveLoginIdentity<T extends LoginIdentity>(
  email: string,
  password: string,
  lookup: (normalizedEmail: string) => Promise<readonly T[]>,
  verify: (password: string, hash: string) => Promise<boolean>,
  consumeVerificationCost: (password: string) => Promise<unknown>,
): Promise<T | null> {
  const normalizedEmail = email.trim().toLowerCase();
  const matches = await lookup(normalizedEmail);
  const identity = matches.length === 1 ? matches[0] : undefined;
  if (!identity || identity.email !== normalizedEmail) {
    await consumeVerificationCost(password);
    return null;
  }
  // Snapshot before verification awaits. Issuance still rechecks the exact
  // credential and active Company under the existing SessionService fence.
  const snapshot = { ...identity };
  return await verify(password, snapshot.passwordHash) ? snapshot : null;
}
