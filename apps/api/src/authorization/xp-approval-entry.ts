import { ForbiddenException } from '@nestjs/common';
import { XpAuthorityReadTransaction } from './xp-authority-transaction';
import { ProjectAccessService } from '../projects/project-access.service';

// Internal, dormant XP shared entry guard. This is NOT an HTTP input contract.
// Source values must be derived from the locked persisted order/receipt, exact
// approval instance and affected revision union, in this SAME fenced transaction.
// The future domain adapter must bind those canonical pins before calling it.
export type XpApprovalSource = Readonly<{
  entityType: 'PURCHASE_ORDER' | 'GOODS_RECEIPT';
  entityId: string;
  approvalInstanceId: string;
  makerUserIds: readonly string[];
  projectIds: readonly string[];
}>;
export type XpApprovalAction = 'APPROVE' | 'REJECT';

const permission = {
  PURCHASE_ORDER: { APPROVE: 'procurement.po.approve', REJECT: 'procurement.po.reject' },
  GOODS_RECEIPT: { APPROVE: 'inventory.receipt.approve', REJECT: 'inventory.receipt.approve' },
} as const;

function deny(): never {
  // Do not distinguish a foreign ID, missing Project, hidden count or stale role.
  throw new ForbiddenException({code:'XP_APPROVAL_ENTRY_DENIED',detail:'Current authority does not permit this operation.'});
}

export async function assertXpApprovalEntry(
  context: XpAuthorityReadTransaction,
  projectAccess: ProjectAccessService,
  source: XpApprovalSource,
  action: XpApprovalAction,
): Promise<void> {
  const {tx,auth}=context;
  const capability=permission[source.entityType]?.[action];
  if (!capability || !auth.permissions.includes(capability) ||
      !source.entityId || !source.approvalInstanceId ||
      !source.makerUserIds.length || source.makerUserIds.some(id=>!id || id===auth.userId) ||
      !source.projectIds.length || source.projectIds.some(id=>!id)) deny();

  // scopeWhere rechecks the active same-Company Employee even for access_all.
  // Never fall back to root Prisma, an anchor Project or the original request.
  const expected=[...new Set(source.projectIds)].sort();
  const scope=await projectAccess.scopeWhere(auth,tx);
  const visible=await tx.project.findMany({
    where:{AND:[scope,{companyId:auth.companyId,isActive:true,id:{in:expected}}]},
    select:{id:true},
  });
  const actual=visible.map(row=>row.id).sort();
  if(actual.length!==expected.length || actual.some((id,i)=>id!==expected[i])) deny();

  const instance=await tx.approvalInstance.findFirst({
    where:{id:source.approvalInstanceId,companyId:auth.companyId,entityType:source.entityType,
      entityId:source.entityId,approvalState:'SUBMITTED'},
    select:{currentStepNo:true,workflow:{select:{companyId:true,entityType:true,isActive:true,
      steps:{select:{stepNo:true,stepRoles:{select:{role:{select:{companyId:true,roleCode:true,isActive:true}}}}}}}}},
  });
  if(!instance || !instance.workflow.isActive ||
     instance.workflow.companyId!==auth.companyId || instance.workflow.entityType!==source.entityType) deny();
  const steps=instance.workflow.steps.filter(step=>step.stepNo===instance.currentStepNo);
  if(steps.length!==1) deny();
  const roles=steps[0]!.stepRoles.map(assignment=>assignment.role);
  if(roles.some(role=>role.companyId!==auth.companyId) ||
     !roles.some(role=>role.isActive&&auth.roleCodes.includes(role.roleCode))) deny();
  // Precondition only. The caller must execute the existing approval service,
  // prior-action/independent decision and domain effects on this same tx with
  // effective auth. No new route, grant, receipt, posting or DEC-054 exception.
}
