import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { stepContext as context } from '../finance/finance-step';
import { financeObject } from '../finance/finance-validation';
import { answerInput, checkInput, startInput, stepInput } from './hr-departure-contract';
import { HrDepartureService } from './hr-departure.service';

const uuid = () => new ParseUUIDPipe({ version: '4' });

// The service checks the Company grant, the exact right of each step and that a second person decides.
@Controller('hr')
@UseGuards(AuthGuard, PermissionGuard)
export class HrDepartureController {
  constructor(private readonly departures: HrDepartureService) {}

  @Get('companies/:companyId/departures') @Header('Cache-Control', 'private, no-store') @RequirePermissions('hr.employment.view')
  async list(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) companyId: string) { return { data: await this.departures.list(context(r).auth, companyId) }; }
  @Post('companies/:companyId/departures') @UseGuards(CsrfGuard) @RequirePermissions('hr.employment.view', 'hr.employment.manage')
  async start(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) companyId: string, @Body() body: unknown) { return { data: await this.departures.start(context(r), companyId, startInput(financeObject(body))) }; }
  @Post('companies/:companyId/departures/:id/checks') @UseGuards(CsrfGuard) @RequirePermissions('hr.employment.view', 'hr.employment.manage')
  async addCheck(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) companyId: string, @Param('id', uuid()) id: string, @Body() body: unknown) { return { data: await this.departures.addCheck(context(r), companyId, id, checkInput(financeObject(body))) }; }
  @Post('companies/:companyId/departure-checks/:id') @UseGuards(CsrfGuard) @HttpCode(200) @RequirePermissions('hr.employment.view', 'hr.employment.manage')
  async removeCheck(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) companyId: string, @Param('id', uuid()) id: string, @Body() body: unknown) { return { data: await this.departures.removeCheck(context(r), companyId, id, answerInput(financeObject(body))) }; }
  @Post('companies/:companyId/departures/:id/step') @UseGuards(CsrfGuard) @HttpCode(200) @RequirePermissions('hr.employment.view')
  async step(@Req() r: AuthenticatedRequest, @Param('companyId', uuid()) companyId: string, @Param('id', uuid()) id: string, @Body() body: unknown) { return { data: await this.departures.step(context(r), companyId, id, stepInput(financeObject(body))) }; }
  @Get('departure-checks') @Header('Cache-Control', 'private, no-store') @RequirePermissions('hr.request.view')
  async mine(@Req() r: AuthenticatedRequest) { return { data: await this.departures.mine(context(r).auth) }; }
  @Post('departure-checks/:id') @UseGuards(CsrfGuard) @HttpCode(200) @RequirePermissions('hr.request.view')
  async check(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string, @Body() body: unknown) { return { data: await this.departures.check(context(r), id, answerInput(financeObject(body))) }; }
}
