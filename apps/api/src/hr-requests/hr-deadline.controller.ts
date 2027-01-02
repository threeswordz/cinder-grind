import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { stepContext as context } from '../finance/finance-step';
import { financeObject } from '../finance/finance-validation';
import { closeInput, deadlineInput } from './hr-deadline-contract';
import { HrDeadlineService } from './hr-deadline.service';

const uuid = () => new ParseUUIDPipe({ version: '4' });

@Controller('hr/companies/:companyId/deadlines')
@UseGuards(AuthGuard, PermissionGuard)
export class HrDeadlineController {
  constructor(private readonly deadlines: HrDeadlineService) {}

  @Get() @Header('Cache-Control', 'private, no-store') @RequirePermissions('hr.employment.view')
  async list(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) companyId: string) {
    return { data: await this.deadlines.list(context(r).auth, companyId) };
  }
  @Post() @UseGuards(CsrfGuard) @RequirePermissions('hr.employment.view', 'hr.employment.manage')
  async record(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) companyId: string, @Body() body: unknown) {
    return { data: await this.deadlines.record(context(r), companyId, deadlineInput(financeObject(body))) };
  }
  @Post(':id/close') @UseGuards(CsrfGuard) @HttpCode(200) @RequirePermissions('hr.employment.view', 'hr.employment.manage')
  async close(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) companyId: string, @Param('id', uuid()) id: string, @Body() body: unknown) {
    return { data: await this.deadlines.close(context(r), companyId, id, closeInput(financeObject(body))) };
  }
}
