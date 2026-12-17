// Internal, non-routed XP-04 execution lane. This uses the actual domain command
// transaction, not a separate simulation. Only the independently marked
// migrated disposable DB and the dedicated executor can enter the lane.
import { ForbiddenException } from '@nestjs/common';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead, type XpAuthorityReadTransaction } from '../authorization/xp-authority-transaction';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { readXpBudgetSources } from './xp-budget-source-reader';
import { summarizeXpBudgetSources } from './xp-budget-source-totals';
import { openHeldBudgetWriterScope } from './xp-budget-writer-scope';

type Command = 'finance.client_invoice.submit' | 'procurement.po.submit';
function hold(): never {
  throw new ForbiddenException({ code: 'XP_BUDGET_PROTECTED_SUBMISSION_HOLD', detail: 'Protected submission not available.' });
}

// No caller-supplied IDs or callback from HTTP. Service-owned discovery and
// command bodies are deliberately restricted to internal draft submission.
// The first Company fence and live actor/role/session read precede all scope
// discovery; a failed budget/evidence/ACL/domain check rolls back EVERYTHING.
export async function withHeldXpBudgetSubmission<T>(
  prisma: PrismaService, access: ProjectAccessService, request: AuthenticatedUserContext,
  identity: string, command: Command,
  discover: (scope: XpAuthorityReadTransaction) => Promise<readonly string[]>,
  submit: (scope: XpAuthorityReadTransaction) => Promise<T>,
) {
  if (process.env.NODE_ENV !== 'test' || !/^[a-f0-9]{32}$/.test(identity)) hold();
  return withXpAuthorityRead(prisma, request, async scope => {
    const { tx, auth } = scope;
    const target = await tx.$queryRaw<{db:string;role:string;session:string;marker:string;version:string;safe:boolean}[]>`
      SELECT current_database() AS db, current_user AS role, session_user AS session,
        current_setting('xp_budget_fixture.identity', true) AS marker,
        current_setting('server_version_num') AS version,
        NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR r.rolreplication OR r.rolinherit)
          AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid)
          AND NOT pg_has_role(session_user,d.datdba,'MEMBER') AS safe
      FROM pg_roles r CROSS JOIN pg_database d
      WHERE r.rolname=current_user AND d.datname=current_database()
    `;
    const row = target[0];
    if (target.length !== 1 || !row || row.db !== 'erp_xp_budget_'+identity ||
      row.role !== 'xp_budget_executor' || row.session !== row.role || row.marker !== identity ||
      row.version !== '170011' || row.safe !== true ||
      !auth.permissions.includes(command) || !auth.permissions.includes('budget.cost.full_view')) hold();
    const ids = Object.freeze([...(await discover(scope))].sort());
    const checkScope = async (_tx: typeof tx, projects: readonly string[]) => {
      if (_tx !== tx || !projects.length) return false;
      for (const id of projects) {
        await access.assertAccess(auth, id, tx);
        if (!await tx.project.findFirst({where:{id,companyId:auth.companyId,isActive:true},select:{id:true}})) return false;
      }
      return true;
    };
    const receipt = await openHeldBudgetWriterScope(scope, ids, checkScope, async (_tx, locked) => {
      if (_tx !== tx) hold();
      const snapshot = await readXpBudgetSources(scope, locked, checkScope);
      const affected = [...new Set([...locked, ...snapshot.affectedProjectIds])].sort();
      // THB source evidence is required, but these totals are NOT spendable
      // headroom. Do not infer limits or grant spend from this receipt.
      const totals = summarizeXpBudgetSources(snapshot);
      if (totals.projects.length !== locked.length ||
          totals.projects.some(p => p.currencyCode !== 'THB' || !locked.includes(p.projectId))) hold();
      return { affectedProjectIds: affected, value: totals };
    });
    const result = await submit(scope);
    return { result, budgetEvidence: receipt.evidence, transactionId: receipt.transactionId,
      writerFenceOpened: true as const, completeBudgetAvailability: false as const, runtimeAdmission: false as const };
  });
}
