import { Body, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { stepContext as context } from './finance-step';
import { financeObject } from './finance-validation';
import { incomeActions, incomeCommand, incomeInput, type IncomeAction } from './other-income-contract';
import { OtherIncomeService } from './other-income.service';

const uuid = () => new ParseUUIDPipe({ version: '4' });

// The service enforces the exact permission for each step.
@Controller('finance')
export class OtherIncomeController {
  constructor(private readonly service: OtherIncomeService) {}

  @Get('other-income/projects')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.other_income.view')
  async projects(@Req() r: AuthenticatedRequest) {
    return { data: await this.service.projects(context(r).auth) };
  }
  @Get('projects/:projectId/other-income')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.other_income.view')
  async list(@Req() r: AuthenticatedRequest, @Param('projectId', uuid()) projectId: string) {
    return { data: await this.service.list(context(r).auth, projectId) };
  }
  @Post('projects/:projectId/other-income')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.other_income.view')
  async create(@Req() r: AuthenticatedRequest, @Param('projectId', uuid()) projectId: string, @Body() body: unknown) {
    return { data: await this.service.create(context(r), projectId, incomeInput(financeObject(body))) };
  }
  @Post('other-income/:id/:action')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.other_income.view')
  async command(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string, @Param('action') name: string, @Body() body: unknown) {
    const action = name.toUpperCase();
    if (!/^[a-z]+$/.test(name) || !Object.hasOwn(incomeActions, action)) throw new NotFoundException();
    return { data: await this.service.command(context(r), id, action as IncomeAction, incomeCommand(action as IncomeAction, financeObject(body))) };
  }
}
