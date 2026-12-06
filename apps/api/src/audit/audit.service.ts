import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuthenticatedUserContext } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';

import { sanitizeAuditValue } from './audit-value';
export { sanitizeAuditValue } from './audit-value';

export type AuditRecordInput = {
  auth: AuthenticatedUserContext;
  entityType: string;
  entityId: string;
  action: string;
  correlationId?: string;
  oldValues?: unknown;
  newValues?: unknown;
};

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(
    input: AuditRecordInput,
    client?: Prisma.TransactionClient,
  ): Promise<void> {
    const oldValues =
      input.oldValues === undefined
        ? undefined
        : (sanitizeAuditValue(input.oldValues) as Prisma.InputJsonValue);
    const newValues =
      input.newValues === undefined
        ? undefined
        : (sanitizeAuditValue(input.newValues) as Prisma.InputJsonValue);

    const db = client ?? this.prisma;

    await db.auditLog.create({
      data: {
        companyId: input.auth.companyId,
        entityType: input.entityType,
        entityId: input.entityId,
        action: input.action,
        actorUserId: input.auth.userId,
        ...(input.correlationId
          ? { correlationId: input.correlationId }
          : {}),
        ...(oldValues !== undefined ? { oldValues } : {}),
        ...(newValues !== undefined ? { newValues } : {}),
      },
    });
  }
}
