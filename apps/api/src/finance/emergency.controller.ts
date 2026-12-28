import { Body, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { emergencyActions, emergencyCommand, incidentInput, type EmergencyAction } from './emergency-contract';
import { EmergencyService } from './emergency.service';
import { stepContext as context } from './finance-step';
import { financeObject } from './finance-validation';

const uuid = () => new ParseUUIDPipe({ version: '4' });

// The service enforces the exact permission for each step.
@Controller('finance')
export class EmergencyController {
  constructor(private readonly service: EmergencyService) {}

  @Get('emergency-incidents/projects')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.emergency.view')
  async projects(@Req() r: AuthenticatedRequest) {
    return { data: await this.service.projects(context(r).auth) };
  }
  @Get('projects/:projectId/emergency-incidents')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.emergency.view')
  async list(@Req() r: AuthenticatedRequest, @Param('projectId', uuid()) projectId: string) {
    return { data: await this.service.list(context(r).auth, projectId) };
  }
  @Post('projects/:projectId/emergency-incidents')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.emergency.view', 'finance.emergency.authorize')
  async create(@Req() r: AuthenticatedRequest, @Param('projectId', uuid()) projectId: string, @Body() body: unknown) {
    return { data: await this.service.create(context(r), projectId, incidentInput(financeObject(body))) };
  }
  @Post('emergency-incidents/:id/:action')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.emergency.view')
  async command(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string, @Param('action') name: string, @Body() body: unknown) {
    const action = name.toUpperCase().replaceAll('-', '_');
    if (!/^[a-z-]+$/.test(name) || !Object.hasOwn(emergencyActions, action)) throw new NotFoundException();
    return { data: await this.service.command(context(r), id, action as EmergencyAction, emergencyCommand(action as EmergencyAction, financeObject(body))) };
  }
}
