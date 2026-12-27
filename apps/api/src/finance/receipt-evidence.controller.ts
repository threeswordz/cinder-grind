import { Body, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { stepContext as context } from './finance-step';
import { financeObject } from './finance-validation';
import { receiptActions, receiptCommand, type ReceiptAction } from './receipt-evidence-contract';
import { ReceiptEvidenceService } from './receipt-evidence.service';

const uuid = () => new ParseUUIDPipe({ version: '4' });

@Controller('finance/receipt-evidence')
@UseGuards(AuthGuard, PermissionGuard)
@RequirePermissions('finance.payment.view')
export class ReceiptEvidenceController {
  constructor(private readonly service: ReceiptEvidenceService) {}
  @Get() @Header('Cache-Control', 'private, no-store')
  async list(@Req() r: AuthenticatedRequest) { return { data: await this.service.list(context(r).auth) }; }
  @Get(':id') @Header('Cache-Control', 'private, no-store')
  async read(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string) { return { data: await this.service.read(context(r).auth, id) }; }
  @Post(':id/:action') @UseGuards(CsrfGuard) @RequirePermissions('finance.payment.view', 'finance.payment.submit')
  async write(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string, @Param('action') step: string, @Body() body: unknown) {
    const action = step.toUpperCase();
    if (!/^[a-z]+$/.test(step) || !Object.hasOwn(receiptActions, action)) throw new NotFoundException();
    return { data: await this.service.command(context(r), id, action as ReceiptAction, receiptCommand(action as ReceiptAction, financeObject(body))) };
  }
}
