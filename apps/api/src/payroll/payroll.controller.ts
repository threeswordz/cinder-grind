import { Body, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { runActions, type RunAction } from './payroll-contract';
import { PayrollService } from './payroll.service';

const uuid = () => new ParseUUIDPipe({ version: '4' });
function context(r: AuthenticatedRequest) {
  if (!r.auth) throw new Error('Authentication context is missing.');
  return { auth: r.auth, ...(r.correlationId ? { correlationId: r.correlationId } : {}) };
}

// The service also requires the payroll grant for the target Company and the exact right for each step.
@Controller('hr/payroll')
@UseGuards(AuthGuard, PermissionGuard)
export class PayrollController {
  constructor(private readonly payroll: PayrollService) {}

  @Get('companies') @Header('Cache-Control', 'private, no-store') @RequirePermissions('hr.payroll.view')
  async companies(@Req() r: AuthenticatedRequest) { return { data: await this.payroll.companies(context(r).auth) }; }
  @Get('companies/:companyId') @Header('Cache-Control', 'private, no-store') @RequirePermissions('hr.payroll.view')
  async overview(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) c: string) { return { data: await this.payroll.overview(context(r).auth, c) }; }
  @Post('companies/:companyId/employees/:employeeId/rates') @UseGuards(CsrfGuard) @RequirePermissions('hr.payroll.view', 'hr.payroll.prepare')
  async rates(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) c: string, @Param('employeeId', uuid()) e: string, @Body() body: unknown) { return { data: await this.payroll.addRates(context(r), c, e, body) }; }
  @Post('companies/:companyId/rates/:id/decision') @UseGuards(CsrfGuard) @RequirePermissions('hr.payroll.view')
  async decideRates(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) c: string, @Param('id', uuid()) id: string, @Body() body: unknown) { return { data: await this.payroll.decideRates(context(r), c, id, body) }; }
  @Post('companies/:companyId/settings') @UseGuards(CsrfGuard) @RequirePermissions('hr.payroll.view', 'hr.payroll.prepare')
  async setting(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) c: string, @Body() body: unknown) { return { data: await this.payroll.addSetting(context(r), c, body) }; }
  @Post('companies/:companyId/settings/:id/decision') @UseGuards(CsrfGuard) @RequirePermissions('hr.payroll.view', 'hr.payroll.approve')
  async decideSetting(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) c: string, @Param('id', uuid()) id: string, @Body() body: unknown) { return { data: await this.payroll.decideSetting(context(r), c, id, body) }; }
  @Post('companies/:companyId/runs') @UseGuards(CsrfGuard) @RequirePermissions('hr.payroll.view', 'hr.payroll.prepare')
  async start(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) c: string, @Body() body: unknown) { return { data: await this.payroll.start(context(r), c, body) }; }
  @Get('companies/:companyId/runs/:id') @Header('Cache-Control', 'private, no-store') @RequirePermissions('hr.payroll.view')
  async detail(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) c: string, @Param('id', uuid()) id: string) { return { data: await this.payroll.detail(context(r).auth, c, id) }; }
  @Get('companies/:companyId/runs/:id/transfer-list') @Header('Cache-Control', 'private, no-store') @RequirePermissions('hr.payroll.view', 'hr.payroll.transfer')
  async transfers(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) c: string, @Param('id', uuid()) id: string) { return { data: await this.payroll.transferList(context(r), c, id) }; }
  @Get('companies/:companyId/runs/:id/payslips') @Header('Cache-Control', 'private, no-store') @RequirePermissions('hr.payroll.view')
  async payslips(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) c: string, @Param('id', uuid()) id: string) { return { data: await this.payroll.payslips(context(r), c, id) }; }
  @Get('companies/:companyId/runs/:id/summary') @Header('Cache-Control', 'private, no-store') @RequirePermissions('hr.payroll.view')
  async summary(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) c: string, @Param('id', uuid()) id: string) { return { data: await this.payroll.summary(context(r), c, id) }; }
  @Post('companies/:companyId/runs/:id/:action') @UseGuards(CsrfGuard) @RequirePermissions('hr.payroll.view')
  async command(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) c: string, @Param('id', uuid()) id: string, @Param('action') name: string, @Body() body: unknown) {
    const action = name.toUpperCase();
    if (name !== name.toLowerCase() || !Object.hasOwn(runActions, action)) throw new NotFoundException();
    return { data: await this.payroll.command(context(r), c, id, action as RunAction, body) };
  }
}
