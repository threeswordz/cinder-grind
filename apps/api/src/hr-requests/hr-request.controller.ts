import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';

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
  @Post() @UseGuards(CsrfGuard)
  async submit(@Req() r: AuthenticatedRequest, @Body() body: unknown) { return { data: await this.requests.submit(context(r), body) }; }
  @Post(':id/decision') @UseGuards(CsrfGuard)
  async decide(@Req() r: AuthenticatedRequest, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() body: unknown) { return { data: await this.requests.decide(context(r), id, body) }; }
}
