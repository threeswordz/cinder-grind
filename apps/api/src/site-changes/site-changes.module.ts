import { Module } from '@nestjs/common';

import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { DocumentsModule } from '../documents/documents.module';
import { PrismaModule } from '../prisma/prisma.module';
import { ProjectsModule } from '../projects/projects.module';
import { SiteChangeController } from './site-change.controller';
import { SiteChangeService } from './site-change.service';

@Module({
  imports: [PrismaModule, AuthModule, AuthorizationModule, AuditModule, ProjectsModule, DocumentsModule],
  controllers: [SiteChangeController],
  providers: [SiteChangeService],
})
export class SiteChangesModule {}
