import { Controller, Get, Header, Query, Req, StreamableFile, UnprocessableEntityException, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { stepContext as context } from '../finance/finance-step';
import { TAX_LEDGER_RIGHTS, TaxLedgerReconciliationService } from './tax-ledger-reconciliation.service';

const chosen = (value: unknown, pattern: RegExp, detail: string) => {
  if (typeof value !== 'string' || !pattern.test(value)) throw new UnprocessableEntityException({ code: 'TAX_LEDGER_REQUEST_INVALID', detail });
  return value;
};
const monthOf = (value: unknown) => chosen(value, /^2\d{3}-(0[1-9]|1[0-2])$/, 'Choose a month.');

// Held with the rest of Accounting: this controller is not part of AppModule. It only reads.
@Controller('accounting/tax-reconciliation')
@UseGuards(AuthGuard, PermissionGuard)
export class TaxLedgerReconciliationController {
  constructor(private readonly service: TaxLedgerReconciliationService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions(...TAX_LEDGER_RIGHTS)
  async month(@Req() r: AuthenticatedRequest, @Query('month') month: unknown) {
    return { data: await this.service.month(context(r).auth, monthOf(month)) };
  }
  @Get('workbook')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions(...TAX_LEDGER_RIGHTS)
  async workbook(@Req() r: AuthenticatedRequest, @Query('month') month: unknown, @Query('digest') digest: unknown) {
    const picked = monthOf(month), bytes = await this.service.workbook(context(r), picked, chosen(digest, /^[0-9a-f]{64}$/, 'Reload the figures and download again.'));
    return new StreamableFile(bytes, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', disposition: 'attachment; filename="tax-ledger-' + picked + '.xlsx"' });
  }
}
