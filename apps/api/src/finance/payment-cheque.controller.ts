import { Body, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { financeObject, financeUuid } from './finance-validation';
import { chequeActions, chequeCommandInput, chequePrepareInput, type ChequeAction } from './payment-cheque-contract';
import { PaymentChequeService } from './payment-cheque.service';

const uuid = () => new ParseUUIDPipe({ version: '4' });
function context(r: AuthenticatedRequest) {
  if (!r.auth) throw new Error('Authentication context is missing.');
  return { auth: r.auth, ...(r.correlationId ? { correlationId: r.correlationId } : {}) };
}

@Controller('finance')
export class PaymentChequeController {
  constructor(private readonly cheques: PaymentChequeService) {}

  @Get('projects/:projectId/cheques')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.payment.view', 'finance.cheque.view')
  async list(@Req() r: AuthenticatedRequest, @Param('projectId', uuid()) projectId: string, @Query('after') after?: string) {
    return { data: await this.cheques.list(context(r).auth, projectId, after === undefined ? undefined : financeUuid({ after }, 'after')!) };
  }
  @Get('payments/:paymentId/cheques')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.payment.view', 'finance.cheque.view')
  async forPayment(@Req() r: AuthenticatedRequest, @Param('paymentId', uuid()) paymentId: string) {
    return { data: await this.cheques.forPayment(context(r).auth, paymentId) };
  }
  @Post('payments/:paymentId/cheques')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.payment.view', 'finance.cheque.view', 'finance.cheque.track')
  async prepare(@Req() r: AuthenticatedRequest, @Param('paymentId', uuid()) paymentId: string, @Body() body: unknown) {
    return { data: await this.cheques.prepare(context(r), paymentId, chequePrepareInput(financeObject(body))) };
  }
  // The service enforces the exact permission for each action.
  @Post('cheques/:chequeId/:action')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.payment.view', 'finance.cheque.view')
  async command(@Req() r: AuthenticatedRequest, @Param('chequeId', uuid()) id: string, @Param('action') name: string, @Body() body: unknown) {
    const action = name.toUpperCase();
    if (name !== name.toLowerCase() || !Object.hasOwn(chequeActions, action)) throw new NotFoundException();
    return { data: await this.cheques.command(context(r), id, action as ChequeAction, chequeCommandInput(action as ChequeAction, financeObject(body))) };
  }
}
