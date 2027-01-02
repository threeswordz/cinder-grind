import { Body, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { stepContext as context } from './finance-step';
import { financeObject } from './finance-validation';
import { paymentProofActions, paymentProofCommand, type PaymentProofAction } from './payment-proof-contract';
import { PaymentProofService } from './payment-proof.service';

const uuid = () => new ParseUUIDPipe({ version: '4' });

// The service enforces the exact permission for each step.
@Controller('finance')
export class PaymentProofController {
  constructor(private readonly service: PaymentProofService) {}

  @Get('payments/:paymentId/proof')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.payment.view')
  async read(@Req() r: AuthenticatedRequest, @Param('paymentId', uuid()) paymentId: string) {
    return { data: await this.service.read(context(r).auth, paymentId) };
  }
  @Post('payments/:paymentId/proof/:action')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.payment.view', 'finance.payment.submit')
  async command(@Req() r: AuthenticatedRequest, @Param('paymentId', uuid()) paymentId: string, @Param('action') name: string, @Body() body: unknown) {
    const action = name.toUpperCase();
    if (!/^[a-z]+$/.test(name) || !Object.hasOwn(paymentProofActions, action)) throw new NotFoundException();
    return { data: await this.service.command(context(r), paymentId, action as PaymentProofAction, paymentProofCommand(action as PaymentProofAction, financeObject(body))) };
  }
}
