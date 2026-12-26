import { Body, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { stepContext as context } from './finance-step';
import { financeObject } from './finance-validation';
import { reimbursementActions, reimbursementCommand, reimbursementInput, type ReimbursementAction } from './reimbursement-contract';
import { ReimbursementService } from './reimbursement.service';

const uuid = () => new ParseUUIDPipe({ version: '4' });

// The service enforces the exact permission for each step.
@Controller('finance')
export class ReimbursementController {
  constructor(private readonly service: ReimbursementService) {}

  @Get('reimbursements/projects')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.reimbursement.view')
  async projects(@Req() r: AuthenticatedRequest) {
    return { data: await this.service.projects(context(r).auth) };
  }
  @Get('projects/:projectId/reimbursements')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.reimbursement.view')
  async list(@Req() r: AuthenticatedRequest, @Param('projectId', uuid()) projectId: string) {
    return { data: await this.service.list(context(r).auth, projectId) };
  }
  @Post('projects/:projectId/reimbursements')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.reimbursement.view')
  async create(@Req() r: AuthenticatedRequest, @Param('projectId', uuid()) projectId: string, @Body() body: unknown) {
    return { data: await this.service.create(context(r), projectId, reimbursementInput(financeObject(body))) };
  }
  @Post('reimbursements/:id/:action')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.reimbursement.view')
  async command(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string, @Param('action') name: string, @Body() body: unknown) {
    const action = name.toUpperCase();
    if (!/^[a-z]+$/.test(name) || !Object.hasOwn(reimbursementActions, action)) throw new NotFoundException();
    return { data: await this.service.command(context(r), id, action as ReimbursementAction, reimbursementCommand(action as ReimbursementAction, financeObject(body))) };
  }
}
