import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Query, Req, UnprocessableEntityException, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { HrRequestService } from './hr-request.service';

function context(r: AuthenticatedRequest) {
  if (!r.auth) throw new Error('Authentication context is missing.');
  return { auth: r.auth, ...(r.correlationId ? { correlationId: r.correlationId } : {}) };
}

// The service checks the exact role, Project and route of each step.
@Controller('hr/requests')
@UseGuards(AuthGuard, PermissionGuard)
@RequirePermissions('hr.request.view')
export class HrRequestController {
  constructor(private readonly requests: HrRequestService) {}
  @Get() @Header('Cache-Control', 'private, no-store')
  async list(@Req() r: AuthenticatedRequest) { return { data: await this.requests.list(context(r).auth) }; }
  @Get('balances') @Header('Cache-Control', 'private, no-store')
  async balances(@Req() r: AuthenticatedRequest, @Query('year') year: unknown) {
    if (typeof year !== 'string' || !/^2\d{3}$/.test(year)) throw new UnprocessableEntityException({ code: 'HR_LEAVE_YEAR_INVALID', detail: 'Choose a year.' });
    return { data: await this.requests.balances(context(r).auth, Number(year)) };
  }
  @Get('report') @Header('Cache-Control', 'private, no-store')
  async report(@Req() r: AuthenticatedRequest, @Query('month') month: unknown) {
    if (typeof month !== 'string' || !/^2\d{3}-(0[1-9]|1[0-2])$/.test(month)) throw new UnprocessableEntityException({ code: 'HR_REPORT_MONTH_INVALID', detail: 'Choose a month.' });
    return { data: await this.requests.report(context(r).auth, month) };
  }
  @Post() @UseGuards(CsrfGuard)
  async submit(@Req() r: AuthenticatedRequest, @Body() body: unknown) { return { data: await this.requests.submit(context(r), body) }; }
  @Post(':id/decision') @UseGuards(CsrfGuard)
  async decide(@Req() r: AuthenticatedRequest, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() body: unknown) { return { data: await this.requests.decide(context(r), id, body) }; }
}
