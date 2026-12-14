// Held Coordinator composition: caller already owns the first Company authority
// fence in a Serializable transaction. Never admit a domain write from this result.
import { heldXpBudgetVersionStore } from '../authorization/xp-budget-version-store';
import { withXpBudgetConsumptionLocks } from './xp-budget-consumption-lock';
import { prepareXpBudgetWriter } from './xp-budget-writer-boundary';

type Tx = { $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T> };
type Context<T extends Tx> = Readonly<{ tx: T; auth: { companyId: string; permissions: readonly string[] }; epoch: bigint }>;

export async function prepareHeldProtectedBudget<T extends Tx, E>(
  context: Context<T>,
  completeProjectIds: readonly string[],
  checkScope: (tx: T, ids: readonly string[]) => Promise<boolean>,
  readEvidence: (tx: T, ids: readonly string[]) => Promise<{ affectedProjectIds: readonly string[]; value: E }>,
) {
  const locked = await withXpBudgetConsumptionLocks(context, completeProjectIds, checkScope, async (tx, ids, assertUnchanged) => {
    // The version store can await several queries inside a single adapter call.
    // Recheck the original authority and complete locked set around each query.
    const guardedQueries: Tx = {
      async $queryRaw<Result>(query: TemplateStringsArray, ...values: unknown[]): Promise<Result> {
        assertUnchanged();
        const result = await tx.$queryRaw<Result>(query, ...values);
        assertUnchanged();
        return result;
      },
    };
    const prepared = await prepareXpBudgetWriter({ tx: guardedQueries, auth: context.auth, epoch: context.epoch }, ids, {
      ...heldXpBudgetVersionStore,
      readEvidence: async (_queries, projects) => {
        assertUnchanged();
        const evidence = await readEvidence(tx, projects);
        assertUnchanged();
        return evidence;
      },
    });
    return { affectedProjectIds: ids, evidence: prepared };
  });
  return Object.freeze({ ...locked.evidence, lockedProjectIds: locked.lockedProjectIds });
}
