import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import {
  nullableProjectDate,
  nullableProjectString,
  projectInvalid,
  requireProjectObject,
  requiredProjectString,
  validateProjectUuid,
} from './project-validation';
import { StoreCoverService } from './store-cover.service';
import { STORE_COVER_PERMISSION } from '../authorization/store-cover';

const uuid = () => new ParseUUIDPipe({ version: '4' });

function contextOf(request: AuthenticatedRequest) {
  if (!request.auth) throw new Error('Authentication context is missing.');
  return {
    auth: request.auth,
    ...(request.correlationId ? { correlationId: request.correlationId } : {}),
  };
}

function exactInput(body: unknown, allowed: readonly string[]) {
  const input = requireProjectObject(body);
  const unknown = Object.keys(input).find((key) => !allowed.includes(key));
  if (unknown) throw projectInvalid(unknown, 'Is not accepted.');
  return input;
}

/** SS18: the Project Manager arranges temporary Store cover for one site. */
@Controller('projects/:id/store-cover')
@UseGuards(AuthGuard, PermissionGuard)
@RequirePermissions('projects.team.view')
export class StoreCoverController {
  constructor(private readonly cover: StoreCoverService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Req() request: AuthenticatedRequest, @Param('id', uuid()) id: string) {
    return { data: await this.cover.list(contextOf(request).auth, id) };
  }

  @Get('candidates')
  @RequirePermissions('projects.team.view', STORE_COVER_PERMISSION)
  @Header('Cache-Control', 'private, no-store')
  async candidates(@Req() request: AuthenticatedRequest, @Param('id', uuid()) id: string) {
    return { data: await this.cover.candidates(contextOf(request).auth, id) };
  }

  @Post()
  @UseGuards(CsrfGuard)
  @RequirePermissions('projects.team.view', STORE_COVER_PERMISSION)
  async assign(
    @Req() request: AuthenticatedRequest,
    @Param('id', uuid()) id: string,
    @Body() body: unknown,
  ) {
    const input = exactInput(body, ['employeeId', 'endDate', 'note']);
    return {
      data: await this.cover.assign(contextOf(request), id, {
        employeeId: validateProjectUuid(requiredProjectString(input, 'employeeId', 36), 'employeeId'),
        endDate: nullableProjectDate(input, 'endDate') ?? null,
        note: nullableProjectString(input, 'note', 500) ?? null,
      }),
    };
  }

  @Post(':coverId/end')
  @UseGuards(CsrfGuard)
  @RequirePermissions('projects.team.view', STORE_COVER_PERMISSION)
  async end(
    @Req() request: AuthenticatedRequest,
    @Param('id', uuid()) id: string,
    @Param('coverId', uuid()) coverId: string,
    @Body() body: unknown,
  ) {
    const input = exactInput(body, ['assignmentId', 'note']);
    return {
      data: await this.cover.end(
        contextOf(request), id, coverId,
        validateProjectUuid(requiredProjectString(input, 'assignmentId', 36), 'assignmentId'),
        nullableProjectString(input, 'note', 500) ?? null,
      ),
    };
  }
}
