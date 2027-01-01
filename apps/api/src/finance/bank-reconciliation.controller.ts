import { Body, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { bankActions, bankStart, latePayment, type BankAction } from './bank-reconciliation-contract';
import { BankReconciliationService } from './bank-reconciliation.service';
import { financeObject } from './finance-validation';

const uuid = () => new ParseUUIDPipe({ version: '4' });
function context(r: AuthenticatedRequest) {
  if (!r.auth) throw new Error('Authentication context is missing.');
  return { auth: r.auth, ...(r.correlationId ? { correlationId: r.correlationId } : {}) };
}

// The service enforces the exact permission and the different-person rule for each step.
@Controller('finance/bank-reconciliations')
export class BankReconciliationController {
  constructor(private readonly bank: BankReconciliationService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.bank_reconciliation.view', 'finance.payment.view', 'projects.access_all')
  async list(@Req() r: AuthenticatedRequest) {
    return { data: await this.bank.list(context(r).auth) };
  }
  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.bank_reconciliation.view', 'finance.payment.view', 'projects.access_all')
  async detail(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string) {
    return { data: await this.bank.detail(context(r).auth, id) };
  }
  @Post()
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.bank_reconciliation.view', 'finance.bank_reconciliation.prepare', 'finance.payment.view', 'projects.access_all')
  async start(@Req() r: AuthenticatedRequest, @Body() body: unknown) {
    return { data: await this.bank.start(context(r), bankStart(financeObject(body))) };
  }
  @Post(':id/late-payments')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.bank_reconciliation.view', 'finance.bank_reconciliation.prepare', 'finance.payment.view', 'projects.access_all')
  async linkLate(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string, @Body() body: unknown) {
    return { data: await this.bank.linkLate(context(r), id, latePayment(financeObject(body))) };
  }
  @Post(':id/:action')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.bank_reconciliation.view', 'finance.payment.view', 'projects.access_all')
  async command(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string, @Param('action') name: string, @Body() body: unknown) {
    const action = name.toUpperCase();
    if (name !== name.toLowerCase() || !Object.hasOwn(bankActions, action)) throw new NotFoundException();
    return { data: await this.bank.command(context(r), id, action as BankAction, financeObject(body)) };
  }
}
