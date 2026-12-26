import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { stepContext as context } from '../finance/finance-step';
import { financeObject } from '../finance/finance-validation';
import { bookInput } from './ledger-book-contract';
import { BOOK_APPROVE, BOOK_PREPARE, LedgerBookService } from './ledger-book.service';
import { decisionInput } from './ledger-entry-contract';
import { LEDGER_VIEW } from './ledger-entry.service';

const uuid = () => new ParseUUIDPipe({ version: '4' });

// Held with the rest of Accounting: this controller is not part of AppModule.
@Controller('accounting/books')
@UseGuards(AuthGuard, PermissionGuard)
export class LedgerBookController {
  constructor(private readonly service: LedgerBookService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions(...LEDGER_VIEW)
  async books(@Req() r: AuthenticatedRequest) {
    return { data: await this.service.books(context(r).auth) };
  }
  @Get('periods/:id')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions(...LEDGER_VIEW)
  async period(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string) {
    return { data: await this.service.period(context(r).auth, id) };
  }
  @Post('requests')
  @UseGuards(CsrfGuard)
  @RequirePermissions(...LEDGER_VIEW, BOOK_PREPARE)
  async prepare(@Req() r: AuthenticatedRequest, @Body() body: unknown) {
    return { data: await this.service.prepare(context(r), bookInput(financeObject(body))) };
  }
  @Post('requests/:id/decision')
  @UseGuards(CsrfGuard)
  @HttpCode(200)
  @RequirePermissions(...LEDGER_VIEW, BOOK_APPROVE)
  async decide(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string, @Body() body: unknown) {
    return { data: await this.service.decide(context(r), id, decisionInput(financeObject(body), true)) };
  }
}
