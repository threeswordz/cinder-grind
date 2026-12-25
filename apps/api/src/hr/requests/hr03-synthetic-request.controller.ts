import { Body, Controller, Get, Header, Inject, NotFoundException, Param, Post, Query, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../../auth/auth.guard';
import { CsrfGuard } from '../../auth/csrf.guard';
import type { AuthenticatedRequest } from '../../auth/auth.types';
import { PermissionGuard } from '../../authorization/permission.guard';
import { RequirePermissions } from '../../authorization/permissions.decorator';
import * as input from '../hr-input';
import { SyntheticSiteLeaveService } from './synthetic-site-leave.service';

/** Coordinator supplies the immutable server-owned mapping in a disposable composition only.
 * No module registration, provider, grants or client-supplied scope configuration here. */
export const HR03_SYNTHETIC_SCOPES = Symbol('HR03_SYNTHETIC_SCOPES');
export type Hr03SyntheticScopes = ReadonlyMap<string, SyntheticSiteLeaveService>;
function auth(request: AuthenticatedRequest) {
  if (!request.auth) throw new UnauthorizedException();
  return request.auth;
}
@Controller('hr/request-scopes')
@UseGuards(AuthGuard, PermissionGuard)
export class Hr03SyntheticRequestController {
  constructor(@Inject(HR03_SYNTHETIC_SCOPES) private readonly scopes: Hr03SyntheticScopes) {}
  private scope(id: string) {
    const service = this.scopes.get(input.uuid(id));
    if (process.env.NODE_ENV !== 'test' || !service) throw new NotFoundException({code:'HR_REQUEST_NOT_FOUND'});
    return service;
  }
  @Get(':scopeId/requests')
  @Header('Cache-Control','private, no-store')
  async list(@Req() req:AuthenticatedRequest,@Param('scopeId') scopeId:string,@Query() query:unknown) {
    return {data:await this.scope(scopeId).list(auth(req),query)};
  }
  @Get(':scopeId/leave-year')
  @RequirePermissions('hr.request.synthetic.review')
  @Header('Cache-Control','private, no-store')
  async leaveYear(@Req() req:AuthenticatedRequest,@Param('scopeId') scopeId:string,@Query() query:unknown) {
    return {data:await this.scope(scopeId).leaveYear(auth(req),query)};
  }
  @Post(':scopeId/requests')
  @RequirePermissions('hr.request.synthetic.make')
  @UseGuards(CsrfGuard)
  @Header('Cache-Control','private, no-store')
  async submit(@Req() req:AuthenticatedRequest,@Param('scopeId') scopeId:string,@Body() body:unknown) {
    return {data:await this.scope(scopeId).submit(auth(req),body)};
  }
  @Post(':scopeId/revisions/:revisionId/actual-overtime-evidence')
  @RequirePermissions('hr.request.synthetic.make')
  @UseGuards(CsrfGuard)
  @Header('Cache-Control','private, no-store')
  async captureActualOvertime(@Req() req:AuthenticatedRequest,@Param('scopeId') scopeId:string,@Param('revisionId') revisionId:string,@Body() body:unknown) {
    return {data:await this.scope(scopeId).captureActualOvertime(auth(req),revisionId,body)};
  }
  @Post(':scopeId/revisions/:revisionId/decisions')
  @RequirePermissions('hr.request.synthetic.review')
  @UseGuards(CsrfGuard)
  @Header('Cache-Control','private, no-store')
  async decide(@Req() req:AuthenticatedRequest,@Param('scopeId') scopeId:string,@Param('revisionId') revisionId:string,@Body() body:unknown) {
    return {data:await this.scope(scopeId).decide(auth(req),revisionId,body)};
  }
}
