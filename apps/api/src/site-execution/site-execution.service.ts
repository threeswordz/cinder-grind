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
import { UploadedDocumentFile } from '../documents/document-policy.service';
import { DocumentsService } from '../documents/documents.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { buildWeeklySiteSummary, isSevenCalendarDays } from './site-weekly-summary';
import { previewWeeklyWorkdays, type SiteCalendar } from './site-weekly-workday';
import {
  NO_WORK_ACTION, NO_WORK_CORRECTION_ACTION, NO_WORK_ENTITY,
  WEEKLY_ACK_ACTION, WEEKLY_REVIEW_ENTITY, calendarFingerprint,
  mayAcknowledgeWeekly, mayDeclareNoWork, noWorkEvidence, createDailyReportSubmitSourceGuard,
  validWeeklyHash, weeklyReviewFingerprint,
} from './site-weekly-operational';
import {
  assessDraftWrittenLate, assessSubmissionDeadline, captureReportDeadline, latestDraftDeadline,
  readSubmissionDeadline, retryNewDailyReport,
} from './site-report-deadline';

type AuditContext = {
  auth: AuthenticatedUserContext;
  correlationId?: string;
};

export type SiteManpowerInput = {
  tradeRole: string;
  headcount: number;
  remarks?: string | null;
};

export type SiteMaterialUsageInput = {
  materialId: string;
  uomId: string;
  quantity: Prisma.Decimal;
  activityId?: string | null;
  wbsId?: string | null;
  remarks?: string | null;
};

export type SiteProgressInput = {
  activityId: string;
  percentComplete: Prisma.Decimal;
  note?: string | null;
};

export type SiteEquipmentUsageInput = {
  equipmentId: string;
  operatingHours?: Prisma.Decimal | null;
  activityId?: string | null;
  wbsId?: string | null;
  remarks?: string | null;
};

export type SiteIssueInput = {
  activityId?: string | null;
  issueText: string;
  remarks?: string | null;
};

export type SiteDelayInput = {
  activityId?: string | null;
  delayReason: string;
  remarks?: string | null;
};

export type SiteInspectionInput = {
  activityId?: string | null;
  inspectionReference?: string | null;
  remarks?: string | null;
};

export type DailySiteReportCreateInput = {
  projectId: string;
  reportDate: Date;
  weatherObservation?: string | null;
  generalRemarks?: string | null;
  manpower: SiteManpowerInput[];
  materialUsage: SiteMaterialUsageInput[];
  equipmentUsage?: SiteEquipmentUsageInput[];
  progress: SiteProgressInput[];
  issues: SiteIssueInput[];
  delays: SiteDelayInput[];
  inspections: SiteInspectionInput[];
};

export type DailySiteReportUpdateInput = {
  reportDate?: Date;
  weatherObservation?: string | null;
  generalRemarks?: string | null;
  manpower?: SiteManpowerInput[];
  materialUsage?: SiteMaterialUsageInput[];
  equipmentUsage?: SiteEquipmentUsageInput[];
  progress?: SiteProgressInput[];
  issues?: SiteIssueInput[];
  delays?: SiteDelayInput[];
  inspections?: SiteInspectionInput[];
};

@Injectable()
export class SiteExecutionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly audit: AuditService,
    private readonly documents: DocumentsService,
  ) {}

  async projects(auth: AuthenticatedUserContext) {
    const scope = await this.access.scopeWhere(auth);
    return this.prisma.project.findMany({
      where: { ...scope, isActive: true },
      select: { id: true, projectCode: true, projectName: true },
      orderBy: [{ projectName: 'asc' }, { projectCode: 'asc' }],
    });
  }

  async options(auth: AuthenticatedUserContext, projectId: string) {
    await this.access.assertAccess(auth, projectId);

    const [activities, wbs, materials, uoms, documentTypes] =
      await Promise.all([
        this.prisma.activity.findMany({
          where: {
            companyId: auth.companyId,
            projectId,
            isActive: true,
          },
          select: {
            id: true,
            activityCode: true,
            activityName: true,
            wbsId: true,
            isSummary: true,
            isMilestone: true,
          },
          orderBy: { activityCode: 'asc' },
        }),
        this.prisma.wbsElement.findMany({
          where: { projectId, isActive: true },
          select: { id: true, wbsCode: true, wbsName: true },
          orderBy: { wbsCode: 'asc' },
        }),
        this.prisma.material.findMany({
          where: { companyId: auth.companyId, isActive: true },
          select: {
            id: true,
            materialCode: true,
            materialName: true,
            defaultUomId: true,
          },
          orderBy: { materialCode: 'asc' },
        }),
        this.prisma.unitOfMeasure.findMany({
          where: { companyId: auth.companyId, isActive: true },
          select: {
            id: true,
            uomCode: true,
            uomName: true,
            decimalPlaces: true,
          },
          orderBy: { uomCode: 'asc' },
        }),
        this.documents.typeOptions(auth),
      ]);

    return {
      activities,
      wbs,
      materials,
      uoms,
      documentTypes,
      equipmentIntegration: {
        available: true,
        targetStage: 'V0.2-F',
        message:
          'Equipment usage references the canonical Equipment Register and effective Project assignment.',
      },
    };
  }

  async list(
    auth: AuthenticatedUserContext,
    projectId: string,
    from?: Date,
    to?: Date,
    db: PrismaService | Prisma.TransactionClient = this.prisma,
  ) {
    await this.access.assertAccess(auth, projectId, db);
    const rows = await db.dailySiteReport.findMany({
      where: {
        companyId: auth.companyId,
        projectId,
        ...(from || to
          ? {
              reportDate: {
                ...(from ? { gte: from } : {}),
                ...(to ? { lte: to } : {}),
              },
            }
          : {}),
      },
      include: {
        createdBy: { select: { id: true, displayName: true } },
        submittedBy: { select: { id: true, displayName: true } },
        manpowerLines: { select: { headcount: true } },
        _count: {
          select: {
            materialUsage: true,
            equipmentUsage: true,
            progressLines: true,
            issues: true,
            delays: true,
            inspections: true,
            corrections: true,
          },
        },
      },
      orderBy: [{ reportDate: 'desc' }, { createdAt: 'desc' }],
    });

    return rows.map((row) => ({
      ...row,
      totalManpower: row.manpowerLines.reduce(
        (total, line) => total + line.headcount,
        0,
      ),
      manpowerLines: undefined,
    }));
  }

  // FM01-A: no new permissions or persistence; the canonical list enforces Project scope.
  async weekly(
    auth: AuthenticatedUserContext,
    projectId: string,
    from: Date,
    to: Date,
    db: PrismaService | Prisma.TransactionClient = this.prisma,
  ) {
    if (!isSevenCalendarDays(from, to)) {
      throw new UnprocessableEntityException({
        code: 'SITE_WEEK_WINDOW_INVALID',
        detail: 'Select exactly seven consecutive calendar dates.',
      });
    }
    const sources = await this.list(auth, projectId, from, to, db);
    const ids = sources.map(source => source.id);
    const lines = ids.length ? await db.dailySiteReportProgressLine.findMany({
      where: {
        reportId: { in: ids },
        report: { companyId: auth.companyId, projectId },
      },
      select: {
        reportId: true,
        activityId: true,
        percentComplete: true,
        note: true,
        activity: { select: { activityCode: true, activityName: true } },
      },
      orderBy: [{ reportId: 'asc' }, { activityId: 'asc' }],
    }) : [];
    // FM01-B: the only calendar authority is an explicitly configured
    // default for this Project (or Company fallback), never an assumed
    // Monday-Friday rule. This read is still within the scoped Project route.
    const calendars = await db.workingCalendar.findMany({
      where: {
        companyId: auth.companyId,
        isActive: true,
        isDefault: true,
        OR: [{ projectId }, { projectId: null }],
      },
      select: {
        id: true,
        projectId: true,
        isActive: true,
        isDefault: true,
        calendarName: true,
        timezoneName: true,
        weekdays: { select: {
          weekdayNo: true, isWorking: true, startTime: true,
        } },
        exceptions: { select: {
          exceptionDate: true, isWorkingOverride: true,
          startTime: true, reason: true,
        } },
      },
    });
    const summary = buildWeeklySiteSummary(
      projectId,
      from,
      to,
      sources,
      lines.map(line => ({
        reportId: line.reportId,
        activityId: line.activityId,
        activityCode: line.activity.activityCode,
        activityName: line.activity.activityName,
        percentComplete: line.percentComplete.toString(),
        note: line.note,
      })),
    );
    // Read only Company- and report-scoped operational events. A review event
    // cannot confer approval, grant access or alter canonical daily reports.
    const noWorkRows = ids.length ? await db.auditLog.findMany({
      where: {
        companyId: auth.companyId,
        entityType: NO_WORK_ENTITY,
        entityId: { in: ids },
        action: { in: [NO_WORK_ACTION, NO_WORK_CORRECTION_ACTION] },
      },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    }) : [];
    const noWorkMap = new Map(ids.map(id => [id, noWorkEvidence(
      noWorkRows.filter(row => row.entityId === id),
    )] as const));
    // Read immutable SUBMIT evidence only for already-authorized report IDs.
    // Legacy reports have no capture; today's mutable calendar is never used
    // to infer their historical submission timing.
    const submitRows = ids.length ? await db.auditLog.findMany({
      where: {
        companyId: auth.companyId,
        entityType: 'DAILY_SITE_REPORT',
        entityId: { in: ids },
        action: 'SUBMIT',
      },
      select: { entityId: true, newValues: true },
    }) : [];
    const deadlineMap = new Map(summary.days.flatMap(day => {
      if (!day.report || day.status !== 'SUBMITTED') return [];
      const report = day.report;
      return [[report.id, readSubmissionDeadline(
        submitRows.filter(row => row.entityId === report.id),
        { companyId: auth.companyId, projectId, reportDate: day.date },
        report.submittedAt,
      )] as const];
    }));
    const draftIds = summary.days.flatMap(day =>
      day.status === 'DRAFT' && day.report ? [day.report.id] : []);
    const draftDeadlineRows = draftIds.length ? await db.auditLog.findMany({
      where: {
        companyId: auth.companyId, entityType: 'DAILY_SITE_REPORT',
        entityId: { in: draftIds }, action: { in: ['CREATE', 'UPDATE'] },
      },
      select: { entityId: true, action: true, occurredAt: true, oldValues: true, newValues: true },
    }) : [];
    const draftLateMap = new Map(summary.days.flatMap(day => {
      if (!day.report || day.status !== 'DRAFT') return [];
      const scope = { companyId: auth.companyId, projectId, reportDate: day.date };
      return [[day.report.id, assessDraftWrittenLate(
        latestDraftDeadline(draftDeadlineRows.filter(row => row.entityId === day.report!.id), scope),
        scope, calendars,
      )] as const];
    }));
    const enriched = {
      ...summary,
      days: summary.days.map(day => ({
        ...day,
        report: day.report ? {
          ...day.report,
          noWork: noWorkMap.get(day.report.id) ?? null,
          submissionDeadlineEvidence: deadlineMap.get(day.report.id) ?? null,
          draftWrittenLateEvidence: draftLateMap.get(day.report.id) ?? null,
        } : null,
      })),
      workCalendarPreview: previewWeeklyWorkdays(projectId, summary.days, calendars),
    };
    const documentLinks = ids.length ? await db.documentLink.findMany({
      where: {
        entityType: 'DAILY_SITE_REPORT',
        entityId: { in: ids },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    }) : [];
    const reviewFingerprint = weeklyReviewFingerprint(
      summary, noWorkMap, enriched.workCalendarPreview,
      documentLinks.map(link => link.id), deadlineMap, draftLateMap,
    );
    const reviewRows = await db.auditLog.findMany({
      where: {
        companyId: auth.companyId,
        entityType: WEEKLY_REVIEW_ENTITY,
        entityId: projectId,
        action: WEEKLY_ACK_ACTION,
      },
      select: {
        id: true, occurredAt: true, actorUserId: true, newValues: true,
        actorUser: { select: { displayName: true } },
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    });
    const latest = reviewRows.find(row => {
      const v = row.newValues;
      return v && typeof v === 'object' && !Array.isArray(v) &&
        v.from === summary.from && v.to === summary.to;
    });
    const previous = latest?.newValues;
    const lastHash = previous && typeof previous === 'object' && !Array.isArray(previous) &&
      typeof previous.fingerprint === 'string' ? previous.fingerprint : null;
    return {
      ...enriched,
      reviewFingerprint,
      reviewAcknowledgment: latest ? {
        status: lastHash === reviewFingerprint ? 'CURRENT' as const : 'STALE' as const,
        acknowledgedAt: latest.occurredAt,
        acknowledgedByUserId: latest.actorUserId,
        acknowledgedByName: latest.actorUser.displayName,
        acknowledgedFingerprint: lastHash,
        authority: 'MANAGEMENT_REVIEW_ONLY_NOT_APPROVAL' as const,
      } : {
        status: 'NOT_REVIEWED' as const,
        acknowledgedAt: null, acknowledgedByUserId: null,
        acknowledgedByName: null, acknowledgedFingerprint: null,
        authority: 'MANAGEMENT_REVIEW_ONLY_NOT_APPROVAL' as const,
      },
    };
  }

  // Explicit existing calendar authority, with no assumed weekday/holiday.
  private async calendarFor(
    db: PrismaService | Prisma.TransactionClient,
    auth: AuthenticatedUserContext,
    projectId: string,
  ): Promise<SiteCalendar[]> {
    return db.workingCalendar.findMany({
      where: {
        companyId: auth.companyId, isActive: true, isDefault: true,
        OR: [{ projectId }, { projectId: null }],
      },
      select: {
        id: true, projectId: true, isActive: true, isDefault: true,
        calendarName: true, timezoneName: true,
        weekdays: { select: { weekdayNo: true, isWorking: true, startTime: true } },
        exceptions: { select: {
          exceptionDate: true, isWorkingOverride: true, startTime: true, reason: true,
        } },
      },
    });
  }

  private async noWorkEvents(
    db: PrismaService | Prisma.TransactionClient,
    auth: AuthenticatedUserContext,
    reportId: string,
  ) {
    return db.auditLog.findMany({
      where: {
        companyId: auth.companyId,
        entityType: NO_WORK_ENTITY,
        entityId: reportId,
        action: { in: [NO_WORK_ACTION, NO_WORK_CORRECTION_ACTION] },
      },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });
  }

  async declareNoWork(context: AuditContext, id: string, reason: string) {
    if (!mayDeclareNoWork(context.auth)) {
      throw new ForbiddenException({code:'NO_WORK_FOREMAN_ROLE_REQUIRED',
        detail:'Only an authorized Project Engineer/Foreman may declare planned no-work.'});
    }
    await this.guardedSerializable(async tx => {
      const report = await tx.dailySiteReport.findFirst({
        where: { id, companyId: context.auth.companyId },
        include: { _count: { select: {
          manpowerLines: true, materialUsage: true, equipmentUsage: true,
          progressLines: true, inspections: true,
        } } },
      });
      if (!report) throw this.notFound();
      await this.access.assertAccess(context.auth, report.projectId, tx);
      this.assertDraft(report.status);
      if (report.createdByUserId !== context.auth.userId) {
        throw new ForbiddenException({code:'NO_WORK_ORIGINAL_FOREMAN_REQUIRED',
          detail:'Only the original Daily Report preparer may declare planned no-work.'});
      }
      if (Object.values(report._count).some(count => count > 0)) {
        throw new ConflictException({code:'NO_WORK_HAS_RECORDED_WORK',
          detail:'A no-work declaration cannot overwrite recorded manpower, equipment, activity, material or inspection.'});
      }
      if (noWorkEvidence(await this.noWorkEvents(tx, context.auth, id))) {
        throw new ConflictException({code:'NO_WORK_ALREADY_DECLARED',
          detail:'No-work declaration is immutable. Append a reason correction instead.'});
      }
      const calendars = await this.calendarFor(tx, context.auth, report.projectId);
      const date = report.reportDate.toISOString().slice(0,10);
      const days = Array.from({length:7},(_,i)=>({
        date:new Date(report.reportDate.getTime()+i*86_400_000).toISOString().slice(0,10),
        status:'DRAFT' as const,
      }));
      const preview = previewWeeklyWorkdays(report.projectId, days, calendars);
      const first = preview.days[0];
      if (preview.status !== 'CONFIGURED' || first?.plannedDayKind !== 'PLANNED_WORKDAY') {
        throw new UnprocessableEntityException({code:'NO_WORK_NOT_PLANNED_WORKDAY',
          detail:'No-work declarations require a unique configured active Project or Company work calendar marking the report date as planned work.'});
      }
      const calendar = calendars.find(row => row.id === preview.calendarId);
      if (!calendar) throw new ConflictException('Configured calendar identity changed.');
      await this.audit.record({
        ...context, entityType: NO_WORK_ENTITY, entityId: id, action: NO_WORK_ACTION,
        newValues: {
          reason, projectId: report.projectId, reportDate: date,
          plannedDayEvidence: {
            calendarId: calendar.id, calendarName: calendar.calendarName,
            timezoneName: calendar.timezoneName, reportDate: date,
            plannedDayKind: 'PLANNED_WORKDAY',
            dueLocalDate: first.dueLocalDate,
            dueLocalStartTime: first.dueLocalStartTime,
            calendarFingerprint: calendarFingerprint(calendar),
            historicTimeliness: 'NOT_ASSESSED',
          },
        },
      }, tx);
    });
    return this.get(context.auth, id);
  }

  async correctNoWork(context: AuditContext, id: string, reason: string) {
    if (!mayDeclareNoWork(context.auth)) {
      throw new ForbiddenException({code:'NO_WORK_FOREMAN_ROLE_REQUIRED',
        detail:'Only the authorized Foreman may correct a planned no-work reason.'});
    }
    await this.guardedSerializable(async tx => {
      const report = await tx.dailySiteReport.findFirst({
        where: {id, companyId: context.auth.companyId},
      });
      if (!report) throw this.notFound();
      await this.access.assertAccess(context.auth, report.projectId, tx);
      if (report.createdByUserId !== context.auth.userId ||
        report.status !== 'SUBMITTED') {
        throw new ForbiddenException({code:'NO_WORK_REASON_CORRECTION_DENIED',
          detail:'Only the original preparer may append a submitted no-work reason correction.'});
      }
      const prior = noWorkEvidence(await this.noWorkEvents(tx, context.auth, id));
      if (!prior) throw new ConflictException({code:'NO_WORK_DECLARATION_MISSING',
        detail:'Only an existing no-work declaration may be corrected.'});
      if (prior.reason === reason) throw new ConflictException({code:'NO_WORK_UNCHANGED',
        detail:'Supply a different reason for an append-only correction.'});
      await this.audit.record({
        ...context, entityType: NO_WORK_ENTITY, entityId: id,
        action: NO_WORK_CORRECTION_ACTION,
        oldValues: {reason: prior.reason},
        newValues: {
          reason, oldReason: prior.reason,
          previousEventId: prior.latestEventId,
          reportDate: report.reportDate,
        },
      }, tx);
    });
    return this.get(context.auth, id);
  }

  async acknowledgeWeekly(
    context: AuditContext, projectId: string,
    from: Date, to: Date, expectedFingerprint: string,
  ) {
    if (!validWeeklyHash(expectedFingerprint)) {
      throw new UnprocessableEntityException({code:'WEEKLY_FINGERPRINT_INVALID',
        detail:'Expected a canonical SHA256 weekly source fingerprint.'});
    }
    return this.guardedSerializable(async tx => {
      // All source, correction and review reads share the same serializable
      // snapshot. Stale/missing evidence fails closed; no approval is created.
      const week = await this.weekly(context.auth, projectId, from, to, tx);
      if (week.reviewFingerprint !== expectedFingerprint) {
        throw new ConflictException({code:'WEEKLY_SOURCE_CHANGED',
          detail:'Daily source or correction history changed since review preview.'});
      }
      const reportIds = week.days.flatMap(day => day.report ? [day.report.id] : []);
      const correctionAuthors = reportIds.length ? await tx.dailySiteReportCorrection.findMany({
        where: {reportId: {in:reportIds}},
        select: {createdByUserId:true},
      }) : [];
      if (!mayAcknowledgeWeekly(context.auth, week, correctionAuthors.map(row=>row.createdByUserId))) {
        throw new ForbiddenException({code:'WEEKLY_BEN_REVIEW_DENIED',
          detail:'Only authorized Management, separate from the source preparer/corrector, may acknowledge a submitted weekly source.'});
      }
      if (week.reviewAcknowledgment.status === 'CURRENT') {
        throw new ConflictException({code:'WEEKLY_ALREADY_ACKNOWLEDGED',
          detail:'The same source version was already reviewed.'});
      }
      await this.audit.record({
        ...context, entityType: WEEKLY_REVIEW_ENTITY, entityId: projectId,
        action: WEEKLY_ACK_ACTION,
        newValues: {
          from: week.from, to: week.to, fingerprint: expectedFingerprint,
          submittedDays: week.totals.submittedDays,
          draftDays: week.totals.draftDays,
          missingDays: week.totals.missingDays,
          authority: 'MANAGEMENT_REVIEW_ONLY_NOT_APPROVAL',
          sourceReportIds: reportIds,
        },
      }, tx);
      return {
        projectId, from: week.from, to: week.to,
        reviewFingerprint: expectedFingerprint,
        reviewState: 'ACKNOWLEDGED_NOT_APPROVED' as const,
      };
    });
  }

  async get(auth: AuthenticatedUserContext, id: string) {
    const report = await this.prisma.dailySiteReport.findFirst({
      where: { id, companyId: auth.companyId },
      include: this.detailInclude(),
    });
    if (!report) throw this.notFound();
    await this.access.assertAccess(auth, report.projectId);

    const correctionIds = report.corrections.map((row) => row.id);
    const correctionProgress = correctionIds.length
      ? await this.prisma.activityProgress.findMany({
          where: {
            companyId: auth.companyId,
            sourceType: 'DAILY_SITE_REPORT_CORRECTION',
            sourceEntityId: { in: correctionIds },
          },
          include: {
            activity: {
              select: {
                id: true,
                activityCode: true,
                activityName: true,
              },
            },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        })
      : [];
    const correctionEquipment = correctionIds.length
      ? await this.prisma.equipmentUsage.findMany({
          where: {
            companyId: auth.companyId,
            sourceType: 'DAILY_SITE_REPORT_CORRECTION',
            sourceEntityId: { in: correctionIds },
          },
          include: {
            equipment: {
              select: { id: true, equipmentCode: true, equipmentName: true },
            },
            activity: {
              select: { id: true, activityCode: true, activityName: true },
            },
            wbs: { select: { id: true, wbsCode: true, wbsName: true } },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        })
      : [];

    const progressByCorrection = new Map<string, typeof correctionProgress>();
    for (const progress of correctionProgress) {
      if (!progress.sourceEntityId) continue;
      const rows = progressByCorrection.get(progress.sourceEntityId) ?? [];
      rows.push(progress);
      progressByCorrection.set(progress.sourceEntityId, rows);
    }

    const equipmentByCorrection = new Map<string, typeof correctionEquipment>();
    for (const usage of correctionEquipment) {
      if (!usage.sourceEntityId) continue;
      const rows = equipmentByCorrection.get(usage.sourceEntityId) ?? [];
      rows.push(usage);
      equipmentByCorrection.set(usage.sourceEntityId, rows);
    }

    const noWork = noWorkEvidence(await this.noWorkEvents(this.prisma, auth, id));
    return {
      ...report, noWork,
      corrections: report.corrections.map((correction) => ({
        ...correction,
        progressCorrections:
          progressByCorrection.get(correction.id) ?? [],
        equipmentCorrections:
          equipmentByCorrection.get(correction.id) ?? [],
      })),
      totalManpower: report.manpowerLines.reduce(
        (total, line) => total + line.headcount,
        0,
      ),
    };
  }

  async create(
    context: AuditContext,
    input: DailySiteReportCreateInput,
  ) {
    try {
      const id = await this.guardedSerializable(async (tx) => {
        await this.access.assertAccess(context.auth, input.projectId, tx);
        await this.validateReferences(
          tx,
          context.auth.companyId,
          input.projectId,
          input.reportDate,
          input,
        );

        const report = await tx.dailySiteReport.create({
          data: {
            companyId: context.auth.companyId,
            projectId: input.projectId,
            reportDate: input.reportDate,
            ...(input.weatherObservation !== undefined
              ? { weatherObservation: input.weatherObservation }
              : {}),
            ...(input.generalRemarks !== undefined
              ? { generalRemarks: input.generalRemarks }
              : {}),
            createdByUserId: context.auth.userId,
            manpowerLines: {
              create: input.manpower.map((line) => ({
                tradeRole: line.tradeRole,
                headcount: line.headcount,
                ...(line.remarks !== undefined
                  ? { remarks: line.remarks }
                  : {}),
              })),
            },
            materialUsage: {
              create: input.materialUsage.map((line) => ({
                materialId: line.materialId,
                uomId: line.uomId,
                quantity: line.quantity,
                ...(line.activityId !== undefined
                  ? { activityId: line.activityId }
                  : {}),
                ...(line.wbsId !== undefined
                  ? { wbsId: line.wbsId }
                  : {}),
                ...(line.remarks !== undefined
                  ? { remarks: line.remarks }
                  : {}),
              })),
            },
            equipmentUsage: {
              create: (input.equipmentUsage ?? []).map((line) => ({
                equipmentId: line.equipmentId,
                ...(line.operatingHours !== undefined
                  ? { operatingHours: line.operatingHours }
                  : {}),
                ...(line.activityId !== undefined
                  ? { activityId: line.activityId }
                  : {}),
                ...(line.wbsId !== undefined
                  ? { wbsId: line.wbsId }
                  : {}),
                ...(line.remarks !== undefined
                  ? { remarks: line.remarks }
                  : {}),
              })),
            },
            progressLines: {
              create: input.progress.map((line) => ({
                activityId: line.activityId,
                percentComplete: line.percentComplete,
                ...(line.note !== undefined ? { note: line.note } : {}),
              })),
            },
            issues: {
              create: input.issues.map((line) => ({
                ...(line.activityId !== undefined
                  ? { activityId: line.activityId }
                  : {}),
                issueText: line.issueText,
                ...(line.remarks !== undefined
                  ? { remarks: line.remarks }
                  : {}),
              })),
            },
            delays: {
              create: input.delays.map((line) => ({
                ...(line.activityId !== undefined
                  ? { activityId: line.activityId }
                  : {}),
                delayReason: line.delayReason,
                ...(line.remarks !== undefined
                  ? { remarks: line.remarks }
                  : {}),
              })),
            },
            inspections: {
              create: input.inspections.map((line) => ({
                ...(line.activityId !== undefined
                  ? { activityId: line.activityId }
                  : {}),
                ...(line.inspectionReference !== undefined
                  ? { inspectionReference: line.inspectionReference }
                  : {}),
                ...(line.remarks !== undefined
                  ? { remarks: line.remarks }
                  : {}),
              })),
            },
          },
        });

        const calendars = await this.calendarFor(tx, context.auth, report.projectId);
        const deadlineSnapshot = captureReportDeadline({
          companyId: context.auth.companyId, projectId: report.projectId,
          reportDate: report.reportDate.toISOString().slice(0, 10),
        }, calendars, this.deadlineNow());
        await this.audit.record(
          {
            ...context,
            entityType: 'DAILY_SITE_REPORT',
            entityId: report.id,
            action: 'CREATE',
            newValues: {
              projectId: report.projectId,
              reportDate: report.reportDate,
              status: report.status,
              deadlineSnapshot,
            },
          },
          tx,
        );
        return report.id;
      }, true);

      return this.get(context.auth, id);
    } catch (error) {
      this.throwDuplicate(error);
      throw error;
    }
  }

  async update(
    context: AuditContext,
    id: string,
    input: DailySiteReportUpdateInput,
  ) {
    try {
      await this.guardedSerializable(async (tx) => {
        const before = await tx.dailySiteReport.findFirst({
          where: { id, companyId: context.auth.companyId },
        });
        if (!before) throw this.notFound();
        await this.access.assertAccess(context.auth, before.projectId, tx);
        this.assertDraft(before.status);
        const noWork = noWorkEvidence(await this.noWorkEvents(tx, context.auth, id));
        if (noWork && (
          (input.reportDate !== undefined &&
            input.reportDate.getTime() !== before.reportDate.getTime()) ||
          (input.manpower?.length ?? 0) > 0 ||
          (input.materialUsage?.length ?? 0) > 0 ||
          (input.equipmentUsage?.length ?? 0) > 0 ||
          (input.progress?.length ?? 0) > 0 ||
          (input.inspections?.length ?? 0) > 0
        )) {
          throw new ConflictException({code:'NO_WORK_CANNOT_RECORD_WORK',
            detail:'A planned no-work declaration forbids changes to report date or positive work lines.'});
        }

        await this.validateReferences(
          tx,
          context.auth.companyId,
          before.projectId,
          input.reportDate ?? before.reportDate,
          {
            manpower: input.manpower ?? [],
            materialUsage: input.materialUsage ?? [],
            equipmentUsage: input.equipmentUsage ?? [],
            progress: input.progress ?? [],
            issues: input.issues ?? [],
            delays: input.delays ?? [],
            inspections: input.inspections ?? [],
          },
        );

        if (input.manpower !== undefined) {
          await tx.dailySiteReportManpower.deleteMany({
            where: { reportId: id },
          });
          if (input.manpower.length) {
            await tx.dailySiteReportManpower.createMany({
              data: input.manpower.map((line) => ({
                reportId: id,
                tradeRole: line.tradeRole,
                headcount: line.headcount,
                ...(line.remarks !== undefined
                  ? { remarks: line.remarks }
                  : {}),
              })),
            });
          }
        }

        if (input.materialUsage !== undefined) {
          await tx.dailySiteReportMaterialUsage.deleteMany({
            where: { reportId: id },
          });
          if (input.materialUsage.length) {
            await tx.dailySiteReportMaterialUsage.createMany({
              data: input.materialUsage.map((line) => ({
                reportId: id,
                materialId: line.materialId,
                uomId: line.uomId,
                quantity: line.quantity,
                ...(line.activityId !== undefined
                  ? { activityId: line.activityId }
                  : {}),
                ...(line.wbsId !== undefined
                  ? { wbsId: line.wbsId }
                  : {}),
                ...(line.remarks !== undefined
                  ? { remarks: line.remarks }
                  : {}),
              })),
            });
          }
        }

        if (input.equipmentUsage !== undefined) {
          await tx.dailySiteReportEquipmentUsage.deleteMany({
            where: { reportId: id },
          });
          if (input.equipmentUsage.length) {
            await tx.dailySiteReportEquipmentUsage.createMany({
              data: input.equipmentUsage.map((line) => ({
                reportId: id,
                equipmentId: line.equipmentId,
                ...(line.operatingHours !== undefined
                  ? { operatingHours: line.operatingHours }
                  : {}),
                ...(line.activityId !== undefined
                  ? { activityId: line.activityId }
                  : {}),
                ...(line.wbsId !== undefined ? { wbsId: line.wbsId } : {}),
                ...(line.remarks !== undefined
                  ? { remarks: line.remarks }
                  : {}),
              })),
            });
          }
        }

        if (input.progress !== undefined) {
          await tx.dailySiteReportProgressLine.deleteMany({
            where: { reportId: id },
          });
          if (input.progress.length) {
            await tx.dailySiteReportProgressLine.createMany({
              data: input.progress.map((line) => ({
                reportId: id,
                activityId: line.activityId,
                percentComplete: line.percentComplete,
                ...(line.note !== undefined ? { note: line.note } : {}),
              })),
            });
          }
        }

        if (input.issues !== undefined) {
          await tx.dailySiteReportIssue.deleteMany({ where: { reportId: id } });
          if (input.issues.length) {
            await tx.dailySiteReportIssue.createMany({
              data: input.issues.map((line) => ({
                reportId: id,
                ...(line.activityId !== undefined
                  ? { activityId: line.activityId }
                  : {}),
                issueText: line.issueText,
                ...(line.remarks !== undefined
                  ? { remarks: line.remarks }
                  : {}),
              })),
            });
          }
        }

        if (input.delays !== undefined) {
          await tx.dailySiteReportDelay.deleteMany({ where: { reportId: id } });
          if (input.delays.length) {
            await tx.dailySiteReportDelay.createMany({
              data: input.delays.map((line) => ({
                reportId: id,
                ...(line.activityId !== undefined
                  ? { activityId: line.activityId }
                  : {}),
                delayReason: line.delayReason,
                ...(line.remarks !== undefined
                  ? { remarks: line.remarks }
                  : {}),
              })),
            });
          }
        }

        if (input.inspections !== undefined) {
          await tx.dailySiteReportInspection.deleteMany({
            where: { reportId: id },
          });
          if (input.inspections.length) {
            await tx.dailySiteReportInspection.createMany({
              data: input.inspections.map((line) => ({
                reportId: id,
                ...(line.activityId !== undefined
                  ? { activityId: line.activityId }
                  : {}),
                ...(line.inspectionReference !== undefined
                  ? { inspectionReference: line.inspectionReference }
                  : {}),
                ...(line.remarks !== undefined
                  ? { remarks: line.remarks }
                  : {}),
              })),
            });
          }
        }

        const updated = await tx.dailySiteReport.update({
          where: { id },
          data: {
            ...(input.reportDate !== undefined
              ? { reportDate: input.reportDate }
              : {}),
            ...(input.weatherObservation !== undefined
              ? { weatherObservation: input.weatherObservation }
              : {}),
            ...(input.generalRemarks !== undefined
              ? { generalRemarks: input.generalRemarks }
              : {}),
          },
        });

        const reportDateChanged = before.reportDate.getTime() !== updated.reportDate.getTime();
        const deadlineSnapshot = reportDateChanged ? captureReportDeadline({
          companyId: context.auth.companyId, projectId: updated.projectId,
          reportDate: updated.reportDate.toISOString().slice(0, 10),
        }, await this.calendarFor(tx, context.auth, updated.projectId), this.deadlineNow()) : null;
        await this.audit.record(
          {
            ...context,
            entityType: 'DAILY_SITE_REPORT',
            entityId: id,
            action: 'UPDATE',
            oldValues: {
              reportDate: before.reportDate,
              weatherObservation: before.weatherObservation,
              generalRemarks: before.generalRemarks,
            },
            newValues: {
              reportDate: updated.reportDate,
              weatherObservation: updated.weatherObservation,
              generalRemarks: updated.generalRemarks,
              ...(reportDateChanged ? { deadlineSnapshot } : {}),
            },
          },
          tx,
        );
      });

      return this.get(context.auth, id);
    } catch (error) {
      this.throwDuplicate(error);
      throw error;
    }
  }

  async submit(context: AuditContext, id: string) {
    const sameSource = createDailyReportSubmitSourceGuard();
    await this.guardedSerializable(async (tx) => {
      const report = await tx.dailySiteReport.findFirst({
        where: { id, companyId: context.auth.companyId },
        include: {
          progressLines: { orderBy: { id: 'asc' } },
          equipmentUsage: { orderBy: { id: 'asc' } },
        },
      });
      if (!report) throw this.notFound();
      await this.access.assertAccess(context.auth, report.projectId, tx);
      this.assertDraft(report.status);
      const noWorkEvents = await this.noWorkEvents(tx, context.auth, id);
      const draftHistory = await tx.auditLog.findMany({
        where: {
          companyId: context.auth.companyId, entityType: 'DAILY_SITE_REPORT',
          entityId: id, action: { in: ['CREATE', 'UPDATE'] },
        },
        select: { id: true, action: true, occurredAt: true, oldValues: true, newValues: true },
      });
      // Never submit a newly edited draft on behalf of a request that read
      // an older version. Authorization and the DRAFT check also run again.
      if (!sameSource(report, draftHistory.map(event => event.id), noWorkEvents.map(event => event.id))) {
        throw new ConflictException({
          code: 'DAILY_SITE_REPORT_CONCURRENT_SOURCE',
          detail: 'The draft changed during submission. Refresh and retry after reviewing the latest source.',
        });
      }
      const noWork = noWorkEvidence(noWorkEvents);
      if (noWork) {
        const substantive = await Promise.all([
          tx.dailySiteReportManpower.count({where:{reportId:id}}),
          tx.dailySiteReportMaterialUsage.count({where:{reportId:id}}),
          tx.dailySiteReportInspection.count({where:{reportId:id}}),
        ]);
        if (report.progressLines.length || report.equipmentUsage.length ||
          substantive.some(count=>count>0)) {
          throw new ConflictException({code:'NO_WORK_CANNOT_RECORD_WORK',
            detail:'No-work submission cannot post Activity Progress, material, equipment or work observations.'});
        }
      }

      for (const line of report.progressLines) {
        const progress = await tx.activityProgress.create({
          data: {
            companyId: context.auth.companyId,
            projectId: report.projectId,
            activityId: line.activityId,
            progressDate: report.reportDate,
            percentComplete: line.percentComplete,
            note: line.note,
            sourceType: 'DAILY_SITE_REPORT',
            sourceEntityId: report.id,
            recordedByUserId: context.auth.userId,
          },
        });

        await tx.dailySiteReportProgressLine.update({
          where: { id: line.id },
          data: { activityProgressId: progress.id },
        });

        await this.audit.record(
          {
            ...context,
            entityType: 'ACTIVITY_PROGRESS',
            entityId: progress.id,
            action: 'CREATE',
            newValues: {
              projectId: report.projectId,
              activityId: line.activityId,
              progressDate: report.reportDate,
              percentComplete: line.percentComplete,
              sourceType: 'DAILY_SITE_REPORT',
              sourceEntityId: report.id,
            },
          },
          tx,
        );
      }

      for (const line of report.equipmentUsage) {
        const usage = await tx.equipmentUsage.create({
          data: {
            companyId: context.auth.companyId,
            equipmentId: line.equipmentId,
            projectId: report.projectId,
            usageDate: report.reportDate,
            ...(line.operatingHours !== null
              ? { operatingHours: line.operatingHours }
              : {}),
            ...(line.activityId !== null ? { activityId: line.activityId } : {}),
            ...(line.wbsId !== null ? { wbsId: line.wbsId } : {}),
            ...(line.remarks !== null ? { remarks: line.remarks } : {}),
            sourceType: 'DAILY_SITE_REPORT',
            sourceEntityId: report.id,
            recordedByUserId: context.auth.userId,
          },
        });
        await tx.dailySiteReportEquipmentUsage.update({
          where: { id: line.id },
          data: { equipmentUsageId: usage.id },
        });
        await this.audit.record(
          {
            ...context,
            entityType: 'EQUIPMENT_USAGE',
            entityId: usage.id,
            action: 'CREATE',
            newValues: {
              equipmentId: line.equipmentId,
              projectId: report.projectId,
              usageDate: report.reportDate,
              sourceType: 'DAILY_SITE_REPORT',
              sourceEntityId: report.id,
            },
          },
          tx,
        );
      }

      const deadlineScope = {
        companyId: context.auth.companyId, projectId: report.projectId,
        reportDate: report.reportDate.toISOString().slice(0, 10),
      };
      const deadlineSnapshot = latestDraftDeadline(draftHistory, deadlineScope);
      const calendars = deadlineSnapshot
        ? await this.calendarFor(tx, context.auth, report.projectId) : [];
      const submittedAt = this.deadlineNow();
      const submissionDeadlineEvidence = assessSubmissionDeadline(
        deadlineSnapshot, deadlineScope, calendars, submittedAt,
      );
      const submitted = await tx.dailySiteReport.update({
        where: { id },
        data: {
          status: 'SUBMITTED',
          submittedByUserId: context.auth.userId,
          submittedAt,
        },
      });

      await this.audit.record(
        {
          ...context,
          entityType: 'DAILY_SITE_REPORT',
          entityId: id,
          action: 'SUBMIT',
          oldValues: { status: report.status },
          newValues: {
            status: submitted.status,
            submittedByUserId: submitted.submittedByUserId,
            submittedAt: submitted.submittedAt,
            submissionDeadlineEvidence,
          },
        },
        tx,
      );
    }, true);

    return this.get(context.auth, id);
  }

  async addCorrection(
    context: AuditContext,
    id: string,
    correctionNote: string,
    progressCorrections: SiteProgressInput[] = [],
    equipmentCorrections: SiteEquipmentUsageInput[] = [],
  ) {
    const correctionId = await this.prisma.$transaction(async (tx) => {
      const report = await tx.dailySiteReport.findFirst({
        where: { id, companyId: context.auth.companyId },
      });
      if (!report) throw this.notFound();
      await this.access.assertAccess(context.auth, report.projectId, tx);
      if (report.status !== 'SUBMITTED') {
        throw new ConflictException({
          code: 'DAILY_SITE_REPORT_NOT_SUBMITTED',
          detail: 'Corrections can only be appended after report submission.',
        });
      }
      if ((progressCorrections.length || equipmentCorrections.length) &&
        noWorkEvidence(await this.noWorkEvents(tx, context.auth, id))) {
        throw new ConflictException({code:'NO_WORK_CANNOT_RECORD_WORK',
          detail:'No-work reports cannot post progress/equipment corrections; correct the reason separately.'});
      }

      await this.validateReferences(
        tx,
        context.auth.companyId,
        report.projectId,
        report.reportDate,
        {
          manpower: [],
          materialUsage: [],
          equipmentUsage: equipmentCorrections,
          progress: progressCorrections,
          issues: [],
          delays: [],
          inspections: [],
        },
      );

      const correction = await tx.dailySiteReportCorrection.create({
        data: {
          reportId: id,
          correctionNote,
          createdByUserId: context.auth.userId,
        },
      });

      for (const line of progressCorrections) {
        const progress = await tx.activityProgress.create({
          data: {
            companyId: context.auth.companyId,
            projectId: report.projectId,
            activityId: line.activityId,
            progressDate: report.reportDate,
            percentComplete: line.percentComplete,
            ...(line.note !== undefined ? { note: line.note } : {}),
            sourceType: 'DAILY_SITE_REPORT_CORRECTION',
            sourceEntityId: correction.id,
            recordedByUserId: context.auth.userId,
          },
        });

        await this.audit.record(
          {
            ...context,
            entityType: 'ACTIVITY_PROGRESS',
            entityId: progress.id,
            action: 'CREATE',
            newValues: {
              projectId: report.projectId,
              activityId: line.activityId,
              progressDate: report.reportDate,
              percentComplete: line.percentComplete,
              sourceType: 'DAILY_SITE_REPORT_CORRECTION',
              sourceEntityId: correction.id,
            },
          },
          tx,
        );
      }

      for (const line of equipmentCorrections) {
        const usage = await tx.equipmentUsage.create({
          data: {
            companyId: context.auth.companyId,
            equipmentId: line.equipmentId,
            projectId: report.projectId,
            usageDate: report.reportDate,
            ...(line.operatingHours !== undefined
              ? { operatingHours: line.operatingHours }
              : {}),
            ...(line.activityId !== undefined
              ? { activityId: line.activityId }
              : {}),
            ...(line.wbsId !== undefined ? { wbsId: line.wbsId } : {}),
            ...(line.remarks !== undefined ? { remarks: line.remarks } : {}),
            sourceType: 'DAILY_SITE_REPORT_CORRECTION',
            sourceEntityId: correction.id,
            recordedByUserId: context.auth.userId,
          },
        });
        await this.audit.record(
          {
            ...context,
            entityType: 'EQUIPMENT_USAGE',
            entityId: usage.id,
            action: 'CREATE',
            newValues: {
              equipmentId: line.equipmentId,
              projectId: report.projectId,
              usageDate: report.reportDate,
              sourceType: 'DAILY_SITE_REPORT_CORRECTION',
              sourceEntityId: correction.id,
            },
          },
          tx,
        );
      }

      await this.audit.record(
        {
          ...context,
          entityType: 'DAILY_SITE_REPORT_CORRECTION',
          entityId: correction.id,
          action: 'CREATE',
          newValues: {
            reportId: id,
            correctionNote,
            progressCorrectionCount: progressCorrections.length,
            equipmentCorrectionCount: equipmentCorrections.length,
          },
        },
        tx,
      );
      return correction.id;
    });

    const correction = await this.prisma.dailySiteReportCorrection.findUnique({
      where: { id: correctionId },
      include: {
        createdBy: { select: { id: true, displayName: true } },
      },
    });
    if (!correction) return null;

    const persistedProgressCorrections =
      await this.prisma.activityProgress.findMany({
      where: {
        companyId: context.auth.companyId,
        sourceType: 'DAILY_SITE_REPORT_CORRECTION',
        sourceEntityId: correctionId,
      },
      include: {
        activity: {
          select: { id: true, activityCode: true, activityName: true },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    const persistedEquipmentCorrections =
      await this.prisma.equipmentUsage.findMany({
        where: {
          companyId: context.auth.companyId,
          sourceType: 'DAILY_SITE_REPORT_CORRECTION',
          sourceEntityId: correctionId,
        },
        include: {
          equipment: {
            select: { id: true, equipmentCode: true, equipmentName: true },
          },
          activity: {
            select: { id: true, activityCode: true, activityName: true },
          },
          wbs: { select: { id: true, wbsCode: true, wbsName: true } },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });

    return {
      ...correction,
      progressCorrections: persistedProgressCorrections,
      equipmentCorrections: persistedEquipmentCorrections,
    };
  }

  async listDocuments(auth: AuthenticatedUserContext, reportId: string) {
    const report = await this.reportForAccess(auth, reportId);
    const rows = await this.prisma.document.findMany({
      where: {
        companyId: auth.companyId,
        links: {
          some: {
            entityType: 'DAILY_SITE_REPORT',
            entityId: reportId,
          },
        },
      },
      select: {
        links: { select: { entityType: true, entityId: true } },
        id: true,
        fileName: true,
        mimeType: true,
        fileSizeBytes: true,
        uploadedAt: true,
        isActive: true,
        documentType: {
          select: {
            id: true,
            documentTypeCode: true,
            documentTypeName: true,
          },
        },
        uploadedBy: {
          select: { id: true, displayName: true },
        },
      },
      orderBy: [{ uploadedAt: 'desc' }, { fileName: 'asc' }],
    });
    const visible = await this.documents.filterSourceDocuments(auth, report.projectId, rows);
    return visible.map(({ links: _links, ...document }) => document);
  }

  async uploadPhoto(
    context: AuditContext,
    reportId: string,
    documentTypeId: string,
    file: UploadedDocumentFile,
  ) {
    const report = await this.reportForAccess(context.auth, reportId);
    this.assertDraft(report.status);
    const document = await this.documents.uploadProjectDocument(
      context,
      report.projectId,
      documentTypeId,
      file,
    );
    await this.linkDocument(context, reportId, document.id);
    return document;
  }

  async downloadDocument(
    auth: AuthenticatedUserContext,
    reportId: string,
    documentId: string,
  ) {
    const report = await this.reportForAccess(auth, reportId);
    const linked = await this.prisma.documentLink.findFirst({
      where: {
        documentId,
        entityType: 'DAILY_SITE_REPORT',
        entityId: reportId,
        document: { companyId: auth.companyId },
      },
      select: { id: true },
    });
    if (!linked) {
      throw new NotFoundException({
        code: 'DAILY_SITE_REPORT_DOCUMENT_NOT_FOUND',
        detail: 'Daily Site Report document not found.',
      });
    }
    return this.documents.downloadProjectDocument(
      auth,
      report.projectId,
      documentId,
    );
  }

  private async linkDocument(
    context: AuditContext,
    reportId: string,
    documentId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const report = await tx.dailySiteReport.findFirst({
        where: { id: reportId, companyId: context.auth.companyId },
      });
      if (!report) throw this.notFound();
      await this.access.assertAccess(context.auth, report.projectId, tx);
      this.assertDraft(report.status);

      const document = await tx.document.findFirst({
        where: {
          id: documentId,
          companyId: context.auth.companyId,
          isActive: true,
          links: {
            some: {
              entityType: 'PROJECT',
              entityId: report.projectId,
            },
          },
        },
        select: { id: true, links: { select: { entityType: true, entityId: true } } },
      });
      if (!document || !(await this.documents.filterSourceDocuments(context.auth, report.projectId, [document], tx)).length) {
        throw new UnprocessableEntityException({
          code: 'DAILY_SITE_REPORT_DOCUMENT_INVALID',
          detail:
            'Document must be active and already linked to the same Project.',
        });
      }

      const existing = await tx.documentLink.findFirst({
        where: {
          documentId,
          entityType: 'DAILY_SITE_REPORT',
          entityId: reportId,
        },
      });
      if (existing) return existing;

      const link = await tx.documentLink.create({
        data: {
          documentId,
          entityType: 'DAILY_SITE_REPORT',
          entityId: reportId,
          linkedByUserId: context.auth.userId,
        },
      });
      await this.audit.record(
        {
          ...context,
          entityType: 'DOCUMENT_LINK',
          entityId: link.id,
          action: 'CREATE',
          newValues: {
            documentId,
            entityType: 'DAILY_SITE_REPORT',
            entityId: reportId,
          },
        },
        tx,
      );
      return link;
    });
  }

  private async reportForAccess(
    auth: AuthenticatedUserContext,
    id: string,
  ) {
    const report = await this.prisma.dailySiteReport.findFirst({
      where: { id, companyId: auth.companyId },
      select: { id: true, projectId: true, status: true },
    });
    if (!report) throw this.notFound();
    await this.access.assertAccess(auth, report.projectId);
    return report;
  }

  private async validateReferences(
    tx: Prisma.TransactionClient,
    companyId: string,
    projectId: string,
    reportDate: Date,
    input: {
      materialUsage: SiteMaterialUsageInput[];
      equipmentUsage?: SiteEquipmentUsageInput[];
      progress: SiteProgressInput[];
      issues: SiteIssueInput[];
      delays: SiteDelayInput[];
      inspections: SiteInspectionInput[];
      manpower?: SiteManpowerInput[];
    },
  ) {
    const equipmentUsage = input.equipmentUsage ?? [];
    const activityIds = new Set<string>();
    for (const line of input.materialUsage) {
      if (line.activityId) activityIds.add(line.activityId);
    }
    for (const line of equipmentUsage) {
      if (line.activityId) activityIds.add(line.activityId);
    }
    for (const line of input.progress) activityIds.add(line.activityId);
    for (const line of input.issues) {
      if (line.activityId) activityIds.add(line.activityId);
    }
    for (const line of input.delays) {
      if (line.activityId) activityIds.add(line.activityId);
    }
    for (const line of input.inspections) {
      if (line.activityId) activityIds.add(line.activityId);
    }

    const activities = activityIds.size
      ? await tx.activity.findMany({
          where: {
            id: { in: [...activityIds] },
            companyId,
            projectId,
            isActive: true,
          },
          select: { id: true, wbsId: true },
        })
      : [];
    if (activities.length !== activityIds.size) {
      throw this.invalidReference(
        'All Activity references must be active and belong to the Daily Site Report Project.',
      );
    }
    const activityMap = new Map(
      activities.map((activity) => [activity.id, activity]),
    );

    const wbsIds = new Set(
      [...input.materialUsage, ...equipmentUsage]
        .map((line) => line.wbsId)
        .filter((id): id is string => Boolean(id)),
    );
    if (wbsIds.size) {
      const count = await tx.wbsElement.count({
        where: {
          id: { in: [...wbsIds] },
          projectId,
          isActive: true,
        },
      });
      if (count !== wbsIds.size) {
        throw this.invalidReference(
          'All WBS references must be active and belong to the Daily Site Report Project.',
        );
      }
    }

    const materialIds = new Set(
      input.materialUsage.map((line) => line.materialId),
    );
    if (materialIds.size) {
      const count = await tx.material.count({
        where: {
          id: { in: [...materialIds] },
          companyId,
          isActive: true,
        },
      });
      if (count !== materialIds.size) {
        throw this.invalidReference(
          'All Material references must be active and belong to the current Company.',
        );
      }
    }

    const uomIds = new Set(input.materialUsage.map((line) => line.uomId));
    if (uomIds.size) {
      const count = await tx.unitOfMeasure.count({
        where: {
          id: { in: [...uomIds] },
          companyId,
          isActive: true,
        },
      });
      if (count !== uomIds.size) {
        throw this.invalidReference(
          'All UOM references must be active and belong to the current Company.',
        );
      }
    }

    for (const line of input.materialUsage) {
      if (
        line.activityId &&
        line.wbsId &&
        activityMap.get(line.activityId)?.wbsId !== line.wbsId
      ) {
        throw this.invalidReference(
          'When both Activity and WBS are supplied on a material-use line, the Activity must belong to that WBS.',
        );
      }
    }

    const equipmentIds = new Set(
      equipmentUsage.map((line) => line.equipmentId),
    );
    if (equipmentIds.size) {
      const eligible = await tx.equipment.findMany({
        where: {
          id: { in: [...equipmentIds] },
          companyId,
          isActive: true,
          operationalStatus: 'AVAILABLE',
        },
        select: { id: true },
      });
      if (eligible.length !== equipmentIds.size) {
        throw this.invalidReference(
          'All Equipment references must be active, AVAILABLE and belong to the current Company.',
        );
      }

      const assigned = await tx.equipmentAssignment.findMany({
        where: {
          companyId,
          projectId,
          equipmentId: { in: [...equipmentIds] },
          assignedFrom: { lte: reportDate },
          OR: [{ assignedTo: null }, { assignedTo: { gte: reportDate } }],
        },
        select: { equipmentId: true },
      });
      const assignedIds = new Set(assigned.map((row) => row.equipmentId));
      if ([...equipmentIds].some((id) => !assignedIds.has(id))) {
        throw this.invalidReference(
          'All Equipment must be assigned to the Daily Site Report Project on the reporting date.',
        );
      }
    }

    for (const line of equipmentUsage) {
      if (
        line.activityId &&
        line.wbsId &&
        activityMap.get(line.activityId)?.wbsId !== line.wbsId
      ) {
        throw this.invalidReference(
          'When both Activity and WBS are supplied on an Equipment line, the Activity must belong to that WBS.',
        );
      }
    }
  }

  private detailInclude() {
    return {
      project: {
        select: { id: true, projectCode: true, projectName: true },
      },
      createdBy: { select: { id: true, displayName: true } },
      submittedBy: { select: { id: true, displayName: true } },
      manpowerLines: { orderBy: { createdAt: 'asc' as const } },
      materialUsage: {
        include: {
          material: {
            select: { id: true, materialCode: true, materialName: true },
          },
          uom: { select: { id: true, uomCode: true, uomName: true } },
          activity: {
            select: { id: true, activityCode: true, activityName: true },
          },
          wbs: { select: { id: true, wbsCode: true, wbsName: true } },
        },
        orderBy: { createdAt: 'asc' as const },
      },
      equipmentUsage: {
        include: {
          equipment: {
            select: {
              id: true,
              equipmentCode: true,
              equipmentName: true,
              operationalStatus: true,
              isActive: true,
            },
          },
          activity: {
            select: { id: true, activityCode: true, activityName: true },
          },
          wbs: { select: { id: true, wbsCode: true, wbsName: true } },
          equipmentUsage: {
            select: {
              id: true,
              usageDate: true,
              operatingHours: true,
              sourceType: true,
              sourceEntityId: true,
              createdAt: true,
            },
          },
        },
        orderBy: { createdAt: 'asc' as const },
      },
      progressLines: {
        include: {
          activity: {
            select: { id: true, activityCode: true, activityName: true },
          },
          activityProgress: {
            select: {
              id: true,
              progressDate: true,
              percentComplete: true,
              createdAt: true,
            },
          },
        },
        orderBy: { createdAt: 'asc' as const },
      },
      issues: {
        include: {
          activity: {
            select: { id: true, activityCode: true, activityName: true },
          },
        },
        orderBy: { createdAt: 'asc' as const },
      },
      delays: {
        include: {
          activity: {
            select: { id: true, activityCode: true, activityName: true },
          },
        },
        orderBy: { createdAt: 'asc' as const },
      },
      inspections: {
        include: {
          activity: {
            select: { id: true, activityCode: true, activityName: true },
          },
        },
        orderBy: { createdAt: 'asc' as const },
      },
      corrections: {
        include: {
          createdBy: { select: { id: true, displayName: true } },
        },
        orderBy: { createdAt: 'asc' as const },
      },
    };
  }

  private assertDraft(status: string) {
    if (status !== 'DRAFT') {
      throw new ConflictException({
        code: 'DAILY_SITE_REPORT_SUBMITTED',
        detail:
          'Submitted Daily Site Report content is immutable. Append a correction instead.',
      });
    }
  }

  private invalidReference(detail: string) {
    return new UnprocessableEntityException({
      code: 'DAILY_SITE_REPORT_REFERENCE_INVALID',
      detail,
    });
  }

  private notFound() {
    return new NotFoundException({
      code: 'DAILY_SITE_REPORT_NOT_FOUND',
      detail: 'Daily Site Report not found.',
    });
  }

  // Every FM01 source transaction maps a concurrent serializable abort into
  // an actionable domain conflict rather than leaking an opaque HTTP 500.
  // Opt in only for a new report or a submission guarded by its original
  // draft and audit source. Other existing-report mutations require reread.
  // P2034 means all transaction-local writes have been rolled back.
  private deadlineNow(): Date { return new Date(); }

  private async guardedSerializable<T>(
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
    retryRolledBack = false,
  ): Promise<T> {
    try {
      const attempt = () => this.prisma.$transaction(operation, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
      return await (retryRolledBack ? retryNewDailyReport(attempt, error =>
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') : attempt());
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034'
      ) {
        throw new ConflictException({
          code: 'DAILY_SITE_REPORT_CONCURRENT_SOURCE',
          detail: 'The report or immutable source changed concurrently. Refresh and retry after reviewing the latest source.',
        });
      }
      throw error;
    }
  }

  private throwDuplicate(error: unknown) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new ConflictException({
        code: 'DAILY_SITE_REPORT_DUPLICATE',
        detail:
          'Only one Daily Site Report is allowed per Project and reporting date.',
      });
    }
  }
}
