import { Body, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, UnprocessableEntityException, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { stepContext as context } from './finance-step';
import { financeObject } from './finance-validation';
import { taxActions, taxCommand, type TaxAction, type TaxKind } from './tax-record-contract';
import { TaxRecordService } from './tax-record.service';

const uuid = () => new ParseUUIDPipe({ version: '4' });
function monthOf(month: unknown): string {
  if (typeof month !== 'string' || !/^2\d{3}-(0[1-9]|1[0-2])$/.test(month)) throw new UnprocessableEntityException({ code: 'TAX_REPORT_MONTH_INVALID', detail: 'Choose a month.' });
  return month;
}
const withholding = (kind: string): TaxKind => { if (kind !== 'wht-paid' && kind !== 'wht-received') throw new NotFoundException(); return kind; };

@Controller('finance')
export class TaxRecordController {
  constructor(private readonly service: TaxRecordService) {}

  private async write(r: AuthenticatedRequest, kind: TaxKind, id: string, step: string, body: unknown) {
    const action = step.toUpperCase();
    if (!/^[a-z]+$/.test(step) || !Object.hasOwn(taxActions, action)) throw new NotFoundException();
    return { data: await this.service.command(context(r), kind, id, action as TaxAction, taxCommand(kind, action as TaxAction, financeObject(body))) };
  }

  @Get('tax-report/input-vat')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.supplier_invoice.view')
  async purchaseReport(@Req() r: AuthenticatedRequest, @Query('month') month: unknown) {
    return { data: await this.service.report(context(r).auth, ['input-vat'], monthOf(month)) };
  }
  @Get('tax-records/input-vat/:sourceId')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.supplier_invoice.view')
  async purchaseRead(@Req() r: AuthenticatedRequest, @Param('sourceId', uuid()) id: string) {
    return { data: await this.service.read(context(r).auth, 'input-vat', id) };
  }
  @Post('tax-records/input-vat/:sourceId/:action')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.supplier_invoice.view', 'finance.supplier_invoice.edit')
  async purchaseWrite(@Req() r: AuthenticatedRequest, @Param('sourceId', uuid()) id: string, @Param('action') step: string, @Body() body: unknown) {
    return this.write(r, 'input-vat', id, step, body);
  }

  @Get('tax-report/output-vat')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.client_invoice.view')
  async salesReport(@Req() r: AuthenticatedRequest, @Query('month') month: unknown) {
    return { data: await this.service.report(context(r).auth, ['output-vat'], monthOf(month)) };
  }
  @Get('tax-records/output-vat/:sourceId')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.client_invoice.view')
  async salesRead(@Req() r: AuthenticatedRequest, @Param('sourceId', uuid()) id: string) {
    return { data: await this.service.read(context(r).auth, 'output-vat', id) };
  }
  @Post('tax-records/output-vat/:sourceId/:action')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.client_invoice.view', 'finance.client_invoice.edit')
  async salesWrite(@Req() r: AuthenticatedRequest, @Param('sourceId', uuid()) id: string, @Param('action') step: string, @Body() body: unknown) {
    return this.write(r, 'output-vat', id, step, body);
  }
  // Last, so the two VAT routes above are matched first.
  @Get('tax-report/withholding')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.payment.view')
  async withholdingReport(@Req() r: AuthenticatedRequest, @Query('month') month: unknown) {
    return { data: await this.service.report(context(r).auth, ['wht-paid', 'wht-received'], monthOf(month)) };
  }
  @Get('tax-records/:kind/:sourceId')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.payment.view')
  async withholdingRead(@Req() r: AuthenticatedRequest, @Param('kind') kind: string, @Param('sourceId', uuid()) id: string) {
    return { data: await this.service.read(context(r).auth, withholding(kind), id) };
  }
  @Post('tax-records/:kind/:sourceId/:action')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.payment.view', 'finance.payment.submit')
  async withholdingWrite(@Req() r: AuthenticatedRequest, @Param('kind') kind: string, @Param('sourceId', uuid()) id: string, @Param('action') step: string, @Body() body: unknown) {
    return this.write(r, withholding(kind), id, step, body);
  }
}
