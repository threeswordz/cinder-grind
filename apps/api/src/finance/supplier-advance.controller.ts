import { Body, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { financeObject } from './finance-validation';
import { advanceActions, advanceCommand, advanceInput, type AdvanceAction } from './supplier-advance-contract';
import { SupplierAdvanceService } from './supplier-advance.service';

const uuid = () => new ParseUUIDPipe({ version: '4' });
function context(r: AuthenticatedRequest) {
  if (!r.auth) throw new Error('Authentication context is missing.');
  return { auth: r.auth, ...(r.correlationId ? { correlationId: r.correlationId } : {}) };
}

// The service enforces the exact permission for each step.
@Controller('finance')
export class SupplierAdvanceController {
  constructor(private readonly advances: SupplierAdvanceService) {}

  @Get('advances/projects')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.advance.view')
  async projects(@Req() r: AuthenticatedRequest) {
    return { data: await this.advances.projects(context(r).auth) };
  }
  @Get('projects/:projectId/advances')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.advance.view')
  async list(@Req() r: AuthenticatedRequest, @Param('projectId', uuid()) projectId: string) {
    return { data: await this.advances.list(context(r).auth, projectId) };
  }
  @Post('projects/:projectId/advances')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.advance.view', 'finance.advance.request')
  async create(@Req() r: AuthenticatedRequest, @Param('projectId', uuid()) projectId: string, @Body() body: unknown) {
    return { data: await this.advances.create(context(r), projectId, advanceInput(financeObject(body))) };
  }
  @Post('advances/:advanceId/:action')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.advance.view')
  async command(@Req() r: AuthenticatedRequest, @Param('advanceId', uuid()) id: string, @Param('action') name: string, @Body() body: unknown) {
    const action = name.toUpperCase().replaceAll('-', '_');
    if (!/^[a-z-]+$/.test(name) || !Object.hasOwn(advanceActions, action)) throw new NotFoundException();
    return { data: await this.advances.command(context(r), id, action as AdvanceAction, advanceCommand(action as AdvanceAction, financeObject(body))) };
  }
}
