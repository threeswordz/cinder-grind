import { Controller, Get, Header, Query, Req, UnprocessableEntityException, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequireAnyPermissions } from '../authorization/permissions.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { stepContext as context, stepDenied } from './finance-step';
import { TAX_IDENTITY_SETTING } from './tax-record.service';

// Each of these opens a screen that prints vouchers. The heading carries the Company tax number.
const voucherScreens = ['finance.payment.view', 'finance.petty_cash.view', 'finance.reimbursement.view'];

/** The heading of a printed internal document: the signed-in Company and, when asked, one of its own Projects. */
@Controller('finance/document-heading')
@UseGuards(AuthGuard, PermissionGuard)
export class CompanyIdentityController {
  constructor(private readonly prisma: PrismaService, private readonly access: ProjectAccessService) {}

  @Get()
  @RequireAnyPermissions('finance.payment.view', 'finance.petty_cash.view', 'finance.reimbursement.view')
  @Header('Cache-Control', 'private, no-store')
  async heading(@Req() r: AuthenticatedRequest, @Query('projectId') projectId: unknown) {
    const auth = context(r).auth;
    if (!voucherScreens.some(code => auth.permissions.includes(code))) stepDenied('PERMISSION_DENIED', 'You do not have permission to perform this action.');
    if (projectId !== undefined && (typeof projectId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId))) throw new UnprocessableEntityException({ code: 'DOCUMENT_HEADING_REQUEST_INVALID', detail: 'Choose a project.' });
    if (projectId) await this.access.assertAccess(auth, projectId);
    const [company, setting, project] = await Promise.all([
      this.prisma.company.findUniqueOrThrow({ where: { id: auth.companyId }, select: { companyName: true } }),
      this.prisma.systemSetting.findUnique({ where: { companyId_settingKey: { companyId: auth.companyId, settingKey: TAX_IDENTITY_SETTING } }, select: { settingValue: true } }),
      projectId ? this.prisma.project.findFirstOrThrow({ where: { id: projectId, companyId: auth.companyId }, select: { projectCode: true, projectName: true } }) : null]);
    const identity = (setting?.settingValue && typeof setting.settingValue === 'object' && !Array.isArray(setting.settingValue) ? setting.settingValue : {}) as Record<string, unknown>;
    const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null;
    return { data: { company: { name: company.companyName, taxId: text(identity.taxId), address: text(identity.address) }, project } };
  }
}
