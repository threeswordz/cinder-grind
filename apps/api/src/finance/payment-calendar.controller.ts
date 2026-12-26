import { Controller, Get, Header, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { stepContext as context } from './finance-step';
import { PaymentCalendarService } from './payment-calendar.service';

@Controller('finance/payment-calendar')
export class PaymentCalendarController {
  constructor(private readonly service: PaymentCalendarService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.payment.view', 'finance.supplier_invoice.view')
  async calendar(@Req() r: AuthenticatedRequest) {
    return { data: await this.service.calendar(context(r).auth) };
  }
}
