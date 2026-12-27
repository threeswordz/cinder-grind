import { Body, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { stepContext as context } from './finance-step';
import { financeObject } from './finance-validation';
import { invoiceHoldActions, invoiceHoldCommand, type InvoiceHoldAction } from './supplier-invoice-hold-contract';
import { SupplierInvoiceHoldService } from './supplier-invoice-hold.service';

const uuid = () => new ParseUUIDPipe({ version: '4' });

// The service enforces the exact permission for each step.
@Controller('finance')
export class SupplierInvoiceHoldController {
  constructor(private readonly service: SupplierInvoiceHoldService) {}

  @Get('invoice-holds/projects')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.supplier_invoice.view')
  async projects(@Req() r: AuthenticatedRequest) {
    return { data: await this.service.projects(context(r).auth) };
  }
  @Get('projects/:projectId/invoice-holds')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.supplier_invoice.view')
  async list(@Req() r: AuthenticatedRequest, @Param('projectId', uuid()) projectId: string) {
    return { data: await this.service.list(context(r).auth, projectId) };
  }
  @Post('invoice-holds/:invoiceId/:action')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.supplier_invoice.view')
  async command(@Req() r: AuthenticatedRequest, @Param('invoiceId', uuid()) invoiceId: string, @Param('action') name: string, @Body() body: unknown) {
    const action = name.toUpperCase();
    if (!/^[a-z]+$/.test(name) || !Object.hasOwn(invoiceHoldActions, action)) throw new NotFoundException();
    return { data: await this.service.command(context(r), invoiceId, action as InvoiceHoldAction, invoiceHoldCommand(action as InvoiceHoldAction, financeObject(body))) };
  }
}
