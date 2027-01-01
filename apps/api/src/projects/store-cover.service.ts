import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { sessionAuthority } from '../auth/session-authority';
import { currentMembershipWhere } from '../authorization/project-membership';
import {
  STORE_COVER_AUDIT_ENTITY,
  STORE_COVER_PERMISSION,
  STORE_COVER_ROLE,
  endStoreCoverByRequest,
  storeCoverAssignments,
  storeCoverIneligibility,
  storeCoverToday,
} from '../authorization/store-cover';
import { withXpAuthorityAdminWrite } from '../authorization/xp-authority-transaction';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from './project-access.service';
import { projectInvalid } from './project-validation';

type Context = { auth: AuthenticatedUserContext; correlationId?: string };
type Db = Prisma.TransactionClient | PrismaService;

const day = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;
const HISTORY_LIMIT = 50;

@Injectable()
export class StoreCoverService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly audit: AuditService,
  ) {}

  async list(auth: AuthenticatedUserContext, projectId: string) {
    await this.access.assertAccess(auth, projectId);
    const project = await this.prisma.project.findFirstOrThrow({
      where: { id: projectId, companyId: auth.companyId },
      select: { isActive: true },
    });
    const rows = await this.prisma.projectMember.findMany({
      where: { projectId, projectRole: STORE_COVER_ROLE },
      orderBy: [{ startDate: 'desc' }, { id: 'asc' }],
      select: {
        id: true, startDate: true, endDate: true, isActive: true,
        employee: { select: { id: true, employeeCode: true, employeeName: true } },
      },
    });
    const events = await this.prisma.auditLog.findMany({
      where: {
        companyId: auth.companyId,
        entityType: STORE_COVER_AUDIT_ENTITY,
        entityId: { in: rows.map((row) => row.id) },
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: HISTORY_LIMIT,
      select: {
        id: true, entityId: true, action: true, occurredAt: true, newValues: true,
        actorUser: { select: { displayName: true } },
      },
    });
    const active = rows.filter((row) => row.isActive);
    const assignments = await storeCoverAssignments(this.prisma, auth.companyId, active.map((row) => row.id));
    const people = new Map(rows.map((row) => [row.id, row.employee]));
    return {
      projectId,
      today: day(storeCoverToday()),
      canManage: project.isActive && this.isProjectManager(auth),
      active: active.map((row) => ({
        id: row.id,
        assignmentId: assignments.get(row.id) ?? null,
        employee: row.employee,
        startDate: day(row.startDate),
        endDate: day(row.endDate),
      })),
      history: events.map((event) => {
        const values = (event.newValues ?? {}) as Record<string, unknown>;
        return {
          id: event.id,
          action: event.action,
          occurredAt: event.occurredAt.toISOString(),
          employee: people.get(event.entityId)!,
          endDate: typeof values.endDate === 'string' ? values.endDate : null,
          note: typeof values.note === 'string' ? values.note : null,
          // An automatic end is a rule, not that login's decision.
          actorName: event.action === 'EXPIRE' || event.action === 'REVOKE' ? null : event.actorUser.displayName,
        };
      }),
    };
  }

  /** Storekeepers in the Company. Only eligible people can be assigned. */
  async candidates(auth: AuthenticatedUserContext, projectId: string) {
    this.assertProjectManager(auth);
    await this.access.assertAccess(auth, projectId);
    const rows = await this.storekeepers(this.prisma, auth.companyId, projectId);
    return rows.map(({ id, employeeCode, employeeName, reason }) => ({
      id, employeeCode, employeeName, reason,
    }));
  }

  async assign(
    context: Context,
    projectId: string,
    input: { employeeId: string; endDate: Date | null; note: string | null },
  ) {
    return this.write(context, async ({ tx, auth }) => {
        await this.assertManageable(tx, auth, projectId);
        const today = storeCoverToday();
        if (input.endDate && input.endDate < today) {
          throw projectInvalid('endDate', 'Must be today or later.');
        }
        const person = (await this.storekeepers(tx, auth.companyId, projectId, input.employeeId))[0];
        const reason = person ? person.reason : 'NOT_STOREKEEPER';
        if (reason === 'ALREADY_ON_PROJECT') {
          throw new ConflictException({
            code: 'STORE_COVER_ALREADY_ON_PROJECT',
            detail: 'This person already has access to this Project.',
          });
        }
        if (reason) {
          throw new UnprocessableEntityException({
            code: 'STORE_COVER_NOT_ELIGIBLE',
            detail: 'Choose an active Storekeeper from another site whose access covers Store duties only.',
          });
        }
        const data = { startDate: today, endDate: input.endDate, isActive: true };
        const cover = await tx.projectMember.upsert({
          where: {
            projectId_employeeId_projectRole: {
              projectId, employeeId: input.employeeId, projectRole: STORE_COVER_ROLE,
            },
          },
          create: { projectId, employeeId: input.employeeId, projectRole: STORE_COVER_ROLE, ...data },
          update: data,
          select: { id: true },
        });
        const values = { startDate: day(today), endDate: day(input.endDate) };
        await this.audit.record({
          ...context, auth,
          entityType: STORE_COVER_AUDIT_ENTITY, entityId: cover.id, action: 'ASSIGN',
          // The roles and permissions agreed for this site; anything added later ends the cover.
          newValues: { projectId, employeeId: input.employeeId, ...values, isActive: true, note: input.note, authority: person!.authority },
        }, tx);
        const assignmentId = (await storeCoverAssignments(tx, auth.companyId, [cover.id])).get(cover.id)!;
        return { id: cover.id, assignmentId, ...values, isActive: true };
      },
    );
  }

  async end(context: Context, projectId: string, coverId: string, assignmentId: string, note: string | null) {
    return this.write(context, async ({ tx, auth }) => {
        // Ending access stays possible after a Project is archived.
        await this.assertManageable(tx, auth, projectId, false);
        const before = await tx.projectMember.findFirst({
          where: { id: coverId, projectId, projectRole: STORE_COVER_ROLE },
        });
        if (!before) {
          throw new NotFoundException({
            code: 'STORE_COVER_NOT_FOUND', detail: 'Store cover not found.',
          });
        }
        await endStoreCoverByRequest(tx, { ...context, auth }, before, assignmentId, note);
        return { id: coverId, startDate: day(before.startDate), endDate: day(before.endDate), isActive: false };
      },
    );
  }

  // The loser of two clashing writes is told to reload; nothing of its attempt is kept.
  private async write<T>(context: Context, work: (scope: { tx: Prisma.TransactionClient; auth: AuthenticatedUserContext }) => Promise<T>) {
    try {
      return await withXpAuthorityAdminWrite(this.prisma, context.auth, STORE_COVER_PERMISSION, work);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2034' || error.code === 'P2002' || error.code === 'P2010' && ['40001', '40P01'].includes(String(error.meta?.code)))) {
        throw new ConflictException({ code: 'STORE_COVER_RETRY', detail: 'Another change happened at the same time. Reload and try again.' });
      }
      throw error;
    }
  }

  private isProjectManager(auth: AuthenticatedUserContext) {
    return auth.roleCodes.includes('PROJECT_MANAGER') &&
      ['projects.team.view', STORE_COVER_PERMISSION].every((code) => auth.permissions.includes(code));
  }

  private assertProjectManager(auth: AuthenticatedUserContext) {
    if (!this.isProjectManager(auth)) {
      throw new ForbiddenException({
        code: 'STORE_COVER_MANAGER_REQUIRED',
        detail: 'Only the Project Manager can arrange Store cover.',
      });
    }
  }

  private async assertManageable(
    tx: Prisma.TransactionClient, auth: AuthenticatedUserContext, projectId: string, mustBeActive = true,
  ) {
    this.assertProjectManager(auth);
    await this.access.assertAccess(auth, projectId, tx);
    if (!mustBeActive) return;
    const project = await tx.project.findFirst({
      where: { id: projectId, companyId: auth.companyId, isActive: true },
      select: { id: true },
    });
    if (!project) {
      throw new ConflictException({
        code: 'STORE_COVER_PROJECT_ARCHIVED',
        detail: 'Store cover cannot be added to an archived Project.',
      });
    }
  }

  private async storekeepers(db: Db, companyId: string, projectId: string, employeeId?: string) {
    const employees = await db.employee.findMany({
      where: {
        ...(employeeId ? { id: employeeId } : {}),
        companyId, isActive: true,
        user: {
          companyId, isActive: true,
          userRoles: { some: { companyId, role: { companyId, isActive: true, roleCode: 'STOREKEEPER' } } },
        },
      },
      orderBy: [{ employeeName: 'asc' }, { employeeCode: 'asc' }],
      select: {
        id: true, employeeCode: true, employeeName: true,
        user: {
          select: {
            userRoles: {
              select: {
                companyId: true,
                role: {
                  select: {
                    companyId: true, isActive: true, roleCode: true,
                    rolePermissions: { select: { permission: { select: { permissionCode: true } } } },
                  },
                },
              },
            },
          },
        },
        projectMembers: {
          where: { ...currentMembershipWhere(), project: { companyId, isActive: true } },
          select: { projectId: true, projectRole: true },
        },
      },
    });
    return employees.map(({ user, projectMembers, ...employee }) => {
      const authority = sessionAuthority(companyId, user!.userRoles);
      return {
        ...employee,
        authority,
        reason: storeCoverIneligibility({
          ...authority,
          alreadyOnProject: projectMembers.some((row) => row.projectId === projectId),
          hasHomeSite: projectMembers.some((row) =>
            row.projectId !== projectId && row.projectRole !== STORE_COVER_ROLE),
        }),
      };
    });
  }
}
