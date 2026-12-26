import { Module } from '@nestjs/common';

import { ApprovalModule } from '../approval/approval.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { PrismaModule } from '../prisma/prisma.module';
import { HrDeadlineController } from './hr-deadline.controller';
import { HrDeadlineService } from './hr-deadline.service';
import { HrRequestController } from './hr-request.controller';
import { HrRequestService } from './hr-request.service';

@Module({ imports: [PrismaModule, ApprovalModule, AuditModule, AuthModule, AuthorizationModule], controllers: [HrRequestController, HrDeadlineController], providers: [HrRequestService, HrDeadlineService] })
export class HrRequestModule {}
