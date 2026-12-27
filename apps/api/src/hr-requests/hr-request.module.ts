import { Module } from '@nestjs/common';

import { ApprovalModule } from '../approval/approval.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { PrismaModule } from '../prisma/prisma.module';
import { HrCorrectionController } from './hr-correction.controller';
import { HrCorrectionService } from './hr-correction.service';
import { HrDeadlineController } from './hr-deadline.controller';
import { HrDeadlineService } from './hr-deadline.service';
import { HrDepartureController } from './hr-departure.controller';
import { HrDepartureService } from './hr-departure.service';
import { HrRequestController } from './hr-request.controller';
import { HrRequestService } from './hr-request.service';

@Module({ imports: [PrismaModule, ApprovalModule, AuditModule, AuthModule, AuthorizationModule], controllers: [HrRequestController, HrDeadlineController, HrDepartureController, HrCorrectionController], providers: [HrRequestService, HrDeadlineService, HrDepartureService, HrCorrectionService] })
export class HrRequestModule {}
