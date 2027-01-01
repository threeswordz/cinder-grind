import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { stepContext as context } from '../finance/finance-step';
import { financeObject } from '../finance/finance-validation';
import { decisionInput, ruleInput, sheetInput } from './ledger-entry-contract';
import { LEDGER_APPROVE, LEDGER_PREPARE, LEDGER_VIEW, LedgerEntryService } from './ledger-entry.service';

const uuid = () => new ParseUUIDPipe({ version: '4' });

// Held with the rest of Accounting: this controller is not part of AppModule.
@Controller('accounting/entries')
@UseGuards(AuthGuard, PermissionGuard)
export class LedgerEntryController {
  constructor(private readonly entries: LedgerEntryService) {}

  @Get('setup')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions(...LEDGER_VIEW)
  async setup(@Req() r: AuthenticatedRequest) {
    return { data: await this.entries.setup(context(r).auth) };
  }
  @Get('periods/:id')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions(...LEDGER_VIEW)
  async period(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string) {
    return { data: await this.entries.period(context(r).auth, id) };
  }
  @Post('rules')
  @UseGuards(CsrfGuard)
  @RequirePermissions(...LEDGER_VIEW, LEDGER_PREPARE)
  async propose(@Req() r: AuthenticatedRequest, @Body() body: unknown) {
    return { data: await this.entries.proposeRule(context(r), ruleInput(financeObject(body))) };
  }
  @Post('rules/:id/decision')
  @UseGuards(CsrfGuard)
  @HttpCode(200)
  @RequirePermissions(...LEDGER_VIEW, LEDGER_APPROVE)
  async decideRule(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string, @Body() body: unknown) {
    return { data: await this.entries.decideRule(context(r), id, decisionInput(financeObject(body), false)) };
  }
  @Post('periods/:id/sheets')
  @UseGuards(CsrfGuard)
  @RequirePermissions(...LEDGER_VIEW, LEDGER_PREPARE)
  async prepare(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string, @Body() body: unknown) {
    return { data: await this.entries.prepare(context(r), id, sheetInput(financeObject(body))) };
  }
  @Post('sheets/:id/decision')
  @UseGuards(CsrfGuard)
  @HttpCode(200)
  @RequirePermissions(...LEDGER_VIEW, LEDGER_APPROVE)
  async decide(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string, @Body() body: unknown) {
    return { data: await this.entries.decide(context(r), id, decisionInput(financeObject(body), true)) };
  }
}
