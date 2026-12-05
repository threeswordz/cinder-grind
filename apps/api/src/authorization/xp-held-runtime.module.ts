import {Module} from '@nestjs/common';
import {PrismaModule} from '../prisma/prisma.module';
import {AuthModule} from '../auth/auth.module';
import {AuthorizationModule} from './authorization.module';
import {ProjectsModule} from '../projects/projects.module';
import {AuditModule} from '../audit/audit.module';
import {ApprovalModule} from '../approval/approval.module';
import {AdministrationModule} from '../administration/administration.module';
import {ProcurementModule} from '../procurement/procurement.module';
import {InventoryModule} from '../inventory/inventory.module';
import {DocumentsModule} from '../documents/documents.module';
import {XpProcurementController,XpInventoryController} from './xp-runtime.controller';

// Not imported into AppModule. Mount only after full independent runtime
// admission, actual restricted role contract and integrated positive proof.
@Module({imports:[PrismaModule,AuthModule,AuthorizationModule,ProjectsModule,AuditModule,ApprovalModule,AdministrationModule,ProcurementModule,InventoryModule,DocumentsModule],
 controllers:[XpProcurementController,XpInventoryController]})
export class XpHeldRuntimeModule{}
