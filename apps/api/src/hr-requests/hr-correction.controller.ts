import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UnprocessableEntityException, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { stepContext as context } from '../finance/finance-step';
import { chequeToday } from '../finance/payment-cheque-contract';
import { askInput, closeInput } from './hr-correction-contract';
import { HrCorrectionService } from './hr-correction.service';

@Controller('hr/corrections')
@UseGuards(AuthGuard, PermissionGuard)
@RequirePermissions('hr.request.view')
export class HrCorrectionController {
  constructor(private readonly service: HrCorrectionService) {}
  @Get() @Header('Cache-Control', 'private, no-store')
  async list(@Req() r: AuthenticatedRequest) { return { data: await this.service.list(context(r).auth) }; }
  @Get('attendance') @Header('Cache-Control', 'private, no-store')
  async attendance(@Req() r: AuthenticatedRequest, @Query('month') month: unknown) {
    if (typeof month !== 'string' || !/^2\d{3}-(0[1-9]|1[0-2])$/.test(month)) throw new UnprocessableEntityException({ code: 'HR_ATTENDANCE_MONTH_INVALID', detail: 'Choose a month.' });
    return { data: await this.service.attendance(context(r).auth, month) };
  }
  @Post() @UseGuards(CsrfGuard)
  async ask(@Req() r: AuthenticatedRequest, @Body() body: unknown) { return { data: await this.service.ask(context(r), askInput(body, chequeToday())) }; }
  @Post(':id/close') @UseGuards(CsrfGuard) @HttpCode(200)
  async close(@Req() r: AuthenticatedRequest, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() body: unknown) { return { data: await this.service.close(context(r), id, closeInput(body)) }; }
}
