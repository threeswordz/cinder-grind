/** Registrations whose result is still unknown, per user and Company. It lives
 * outside the form because a failed Company refresh, a Company switch or leaving
 * HR removes the form while the employee may already exist. Memory only, and no
 * employee data: the draft itself is still discarded with the form.
 */
const unresolved = new Map<string, number>(); // value: requests still in flight

export function registrationLock(userId: string, companyId: string) {
  const key = JSON.stringify([userId, companyId]);
  return {
    held: () => unresolved.has(key),
    /** An employee list read while a request is in flight proves nothing. */
    idle: () => !unresolved.get(key),
    begin: () => { unresolved.set(key, (unresolved.get(key) ?? 0) + 1); },
    settle: () => { const sending = unresolved.get(key); if (sending) unresolved.set(key, sending - 1); },
    /** Only after a confirmed receipt, a definite refusal of the first attempt, or a fresh employee list. */
    release: () => { if (unresolved.get(key) === 0) unresolved.delete(key); },
  };
}
