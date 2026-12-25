import { Body, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { financeObject, financeUuid } from './finance-validation';
import { commandInput, fundInput, pettyCashActions, requestInput, type PettyCashAction } from './petty-cash-contract';
import { PettyCashService } from './petty-cash.service';

const uuid = () => new ParseUUIDPipe({ version: '4' });
function context(r: AuthenticatedRequest) {
  if (!r.auth) throw new Error('Authentication context is missing.');
  return { auth: r.auth, ...(r.correlationId ? { correlationId: r.correlationId } : {}) };
}

// The service enforces the exact permission, custodian and approval route for each step.
@Controller('finance/petty-cash')
export class PettyCashController {
  constructor(private readonly pettyCash: PettyCashService) {}

  @Get('funds')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.petty_cash.view')
  async list(@Req() r: AuthenticatedRequest) {
    return { data: await this.pettyCash.list(context(r).auth) };
  }
  @Get('custodians')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.petty_cash.view', 'finance.petty_cash.approve')
  async custodians(@Req() r: AuthenticatedRequest, @Query('projectId') projectId?: string) {
    return { data: await this.pettyCash.custodians(context(r).auth, financeUuid({ projectId }, 'projectId', true)) };
  }
  @Get('funds/:fundId')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.petty_cash.view')
  async detail(@Req() r: AuthenticatedRequest, @Param('fundId', uuid()) fundId: string) {
    return { data: await this.pettyCash.detail(context(r).auth, fundId) };
  }
  @Post('funds')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.petty_cash.view', 'finance.petty_cash.approve')
  async open(@Req() r: AuthenticatedRequest, @Body() body: unknown) {
    return { data: await this.pettyCash.open(context(r), fundInput(financeObject(body))) };
  }
  @Post('funds/:fundId/requests')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.petty_cash.view')
  async submit(@Req() r: AuthenticatedRequest, @Param('fundId', uuid()) fundId: string, @Body() body: unknown) {
    return { data: await this.pettyCash.submit(context(r), fundId, requestInput(financeObject(body))) };
  }
  @Post('requests/:requestId/:action')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.petty_cash.view')
  async command(@Req() r: AuthenticatedRequest, @Param('requestId', uuid()) id: string, @Param('action') name: string, @Body() body: unknown) {
    const action = name.toUpperCase();
    if (name !== name.toLowerCase() || !Object.hasOwn(pettyCashActions, action)) throw new NotFoundException();
    return { data: await this.pettyCash.command(context(r), id, action as PettyCashAction, commandInput(action as PettyCashAction, financeObject(body))) };
  }
}
