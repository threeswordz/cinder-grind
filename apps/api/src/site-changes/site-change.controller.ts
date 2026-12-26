import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import {
  nullableProjectString, projectInvalid, requireProjectObject, requiredProjectString, validateProjectUuid,
} from '../projects/project-validation';
import { parseSiteChange, SiteChangeInputError } from './site-change-contract';
import { SiteChangeService } from './site-change.service';

const uuid = () => new ParseUUIDPipe({ version: '4' });
const contextOf = (request: AuthenticatedRequest) => ({
  auth: request.auth!, ...(request.correlationId ? { correlationId: request.correlationId } : {}),
});
function exact(body: unknown, allowed: readonly string[]) {
  const input = requireProjectObject(body);
  const unknown = Object.keys(input).find((key) => !allowed.includes(key));
  if (unknown) throw projectInvalid(unknown, 'Is not accepted.');
  return input;
}
const idOf = (input: Record<string, unknown>, field: string) =>
  validateProjectUuid(requiredProjectString(input, field, 36), field).toLowerCase();
function changeOf(value: unknown) {
  try { return parseSiteChange(value); }
  catch (error) {
    if (error instanceof SiteChangeInputError) throw projectInvalid(error.field, error.message);
    throw error;
  }
}

/** PM13: propose and review a material or work-method change. */
@Controller('site-changes')
@UseGuards(AuthGuard, PermissionGuard)
@RequirePermissions('projects.project.view', 'documents.document.view')
export class SiteChangeController {
  constructor(private readonly changes: SiteChangeService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Req() request: AuthenticatedRequest, @Query('projectId') projectId?: string) {
    return { data: await this.changes.list(contextOf(request).auth,
      projectId === undefined ? undefined : validateProjectUuid(String(projectId), 'projectId')) };
  }

  @Post()
  @UseGuards(CsrfGuard)
  async submit(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    const input = exact(body, ['requestId', 'projectId', 'change']);
    return { data: await this.changes.submit(
      contextOf(request), idOf(input, 'projectId'), idOf(input, 'requestId'), changeOf(input.change)) };
  }

  @Post(':id/revise')
  @UseGuards(CsrfGuard)
  async revise(@Req() request: AuthenticatedRequest, @Param('id', uuid()) id: string, @Body() body: unknown) {
    const input = exact(body, ['expectedEventId', 'change']);
    return { data: await this.changes.revise(contextOf(request), id, idOf(input, 'expectedEventId'), changeOf(input.change)) };
  }

  @Post(':id/decide')
  @UseGuards(CsrfGuard)
  async decide(@Req() request: AuthenticatedRequest, @Param('id', uuid()) id: string, @Body() body: unknown) {
    const input = exact(body, ['expectedEventId', 'decision', 'note']);
    if (input.decision !== 'APPROVE' && input.decision !== 'RETURN') throw projectInvalid('decision', 'Use APPROVE or RETURN.');
    const note = input.decision === 'RETURN'
      ? requiredProjectString(input, 'note', 1000) : nullableProjectString(input, 'note', 1000) ?? null;
    return { data: await this.changes.decide(contextOf(request), id, idOf(input, 'expectedEventId'), input.decision, note) };
  }

  @Post(':id/withdraw')
  @UseGuards(CsrfGuard)
  async withdraw(@Req() request: AuthenticatedRequest, @Param('id', uuid()) id: string, @Body() body: unknown) {
    const input = exact(body, ['expectedEventId', 'note']);
    return { data: await this.changes.withdraw(
      contextOf(request), id, idOf(input, 'expectedEventId'), requiredProjectString(input, 'note', 1000)) };
  }
}
