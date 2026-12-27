import { Controller, Get, Header, Query, Req, StreamableFile, UnprocessableEntityException, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { AccountantFileService } from './accountant-file.service';
import { stepContext as context } from './finance-step';

const refuse = (detail: string): never => { throw new UnprocessableEntityException({ code: 'ACCOUNTANT_FILE_INPUT_INVALID', detail }); };
const monthOf = (value: unknown) => typeof value === 'string' && /^2\d{3}-(0[1-9]|1[0-2])$/.test(value) ? value : refuse('Choose a month.');
const digestOf = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : refuse('Open the month again before downloading.');

@Controller('finance/accountant-file')
@UseGuards(AuthGuard, PermissionGuard)
export class AccountantFileController {
  constructor(private readonly service: AccountantFileService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions('finance.supplier_invoice.view', 'finance.client_invoice.view', 'finance.payment.view', 'finance.bank_reconciliation.view', 'documents.document.view', 'projects.access_all')
  async read(@Req() r: AuthenticatedRequest, @Query('month') month: unknown) {
    return { data: await this.service.read(context(r).auth, monthOf(month)) };
  }

  @Get('workbook')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions('finance.supplier_invoice.view', 'finance.client_invoice.view', 'finance.payment.view', 'finance.bank_reconciliation.view', 'documents.document.view', 'projects.access_all')
  async workbook(@Req() r: AuthenticatedRequest, @Query('month') month: unknown, @Query('digest') digest: unknown) {
    const chosen = monthOf(month);
    return new StreamableFile(await this.service.workbook(context(r), chosen, digestOf(digest)), { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', disposition: 'attachment; filename="accountant-' + chosen + '.xlsx"' });
  }

  @Get('papers')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions('finance.supplier_invoice.view', 'finance.client_invoice.view', 'finance.payment.view', 'finance.bank_reconciliation.view', 'documents.document.view', 'projects.access_all')
  async papers(@Req() r: AuthenticatedRequest, @Query('month') month: unknown, @Query('part') part: unknown, @Query('digest') digest: unknown) {
    const chosen = monthOf(month), number = typeof part === 'string' && /^[1-9]\d{0,3}$/.test(part) ? Number(part) : refuse('Choose a part.');
    return new StreamableFile(await this.service.papers(context(r), chosen, number, digestOf(digest)), { type: 'application/zip', disposition: 'attachment; filename="accountant-' + chosen + '-papers-' + number + '.zip"' });
  }
}
