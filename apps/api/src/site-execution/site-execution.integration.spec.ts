import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { AuthorizationService } from '../authorization/authorization.service';
import { ProjectScopeService } from '../authorization/project-scope.service';
import { DocumentsService } from '../documents/documents.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { SiteExecutionService } from './site-execution.service';

function auth(
  companyId: string,
  userId: string,
  permissions: string[] = [
    'site.daily_report.view',
    'site.daily_report.create',
    'site.daily_report.edit',
    'site.daily_report.submit',
  ],
): AuthenticatedUserContext {
  return {
    sessionId: randomUUID(),
    userId,
    companyId,
    email: userId + '@example.com',
    displayName: userId,
    roleCodes: ['SITE_USER'],
    permissions,
    csrfTokenHash: '0'.repeat(64),
  };
}

test('Stage E keeps Daily Site Reports project-scoped, immutable after submission and linked to append-only Activity Progress', async () => {
  const prisma = new PrismaService();
  await prisma.$connect();

  try {
    const suffix = randomUUID().slice(0, 8);
    const company = await prisma.company.create({
      data: {
        companyCode: 'SE-' + suffix,
        companyName: 'Site Execution ' + suffix,
      },
    });
    const customer = await prisma.customer.create({
      data: {
        companyId: company.id,
        customerCode: 'SE-CUS-' + suffix,
        customerName: 'Site Customer',
      },
    });
    const employee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'SE-EMP-' + suffix,
        employeeName: 'Site Engineer',
      },
    });
    const user = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: employee.id,
        email: 'site-' + suffix + '@example.com',
        displayName: 'Site Engineer',
        passwordHash: 'x',
      },
    });
    const unassigned = await prisma.user.create({
      data: {
        companyId: company.id,
        email: 'unassigned-site-' + suffix + '@example.com',
        displayName: 'Unassigned Site User',
        passwordHash: 'x',
      },
    });

    const project = await prisma.project.create({
      data: {
        companyId: company.id,
        projectCode: 'SE-P-' + suffix,
        projectName: 'Site Project',
        customerId: customer.id,
        contractValue: '1000000.00',
        plannedStartDate: new Date('2026-10-01T00:00:00.000Z'),
        plannedCompletionDate: new Date('2027-03-31T00:00:00.000Z'),
      },
    });
    await prisma.projectMember.create({
      data: {
        projectId: project.id,
        employeeId: employee.id,
        projectRole: 'Site Engineer',
      },
    });

    const wbs = await prisma.wbsElement.create({
      data: {
        projectId: project.id,
        wbsCode: 'SE-WBS-' + suffix,
        wbsName: 'Ground Floor',
      },
    });
    const calendar = await prisma.workingCalendar.create({
      data: {
        companyId: company.id,
        projectId: project.id,
        calendarName: 'Site Calendar',
        timezoneName: 'Asia/Singapore',
      },
    });
    const activity = await prisma.activity.create({
      data: {
        companyId: company.id,
        projectId: project.id,
        wbsId: wbs.id,
        workingCalendarId: calendar.id,
        activityCode: 'SE-A-' + suffix,
        activityName: 'Concrete Pour',
        plannedDurationWorkDays: '1',
        plannedStartDate: new Date('2026-10-05T00:00:00.000Z'),
        plannedFinishDate: new Date('2026-10-05T00:00:00.000Z'),
      },
    });
    const uom = await prisma.unitOfMeasure.create({
      data: {
        companyId: company.id,
        uomCode: 'M3-' + suffix,
        uomName: 'Cubic metre',
        decimalPlaces: 2,
      },
    });
    const material = await prisma.material.create({
      data: {
        companyId: company.id,
        materialCode: 'CONC-' + suffix,
        materialName: 'Concrete',
        defaultUomId: uom.id,
      },
    });

    const documentType = await prisma.documentType.create({
      data: {
        companyId: company.id,
        documentTypeCode: 'SITE-' + suffix,
        documentTypeName: 'Site Photo',
      },
    });
    const document = await prisma.document.create({
      data: {
        companyId: company.id,
        documentTypeId: documentType.id,
        fileName: 'site-photo-' + suffix + '.png',
        storageProvider: 'LOCAL',
        storageKey: randomUUID(),
        mimeType: 'image/png',
        fileSizeBytes: 8,
        uploadedByUserId: user.id,
      },
    });
    await prisma.documentLink.create({
      data: {
        documentId: document.id,
        entityType: 'PROJECT',
        entityId: project.id,
        linkedByUserId: user.id,
      },
    });

    const otherProject = await prisma.project.create({
      data: {
        companyId: company.id,
        projectCode: 'SE-P2-' + suffix,
        projectName: 'Other Site Project',
        customerId: customer.id,
        contractValue: '100.00',
        plannedStartDate: new Date('2026-10-01T00:00:00.000Z'),
        plannedCompletionDate: new Date('2026-10-31T00:00:00.000Z'),
      },
    });
    const otherWbs = await prisma.wbsElement.create({
      data: {
        projectId: otherProject.id,
        wbsCode: 'SE-WBS2-' + suffix,
        wbsName: 'Other WBS',
      },
    });
    const otherCalendar = await prisma.workingCalendar.create({
      data: {
        companyId: company.id,
        projectId: otherProject.id,
        calendarName: 'Other Calendar',
        timezoneName: 'Asia/Singapore',
      },
    });
    const otherActivity = await prisma.activity.create({
      data: {
        companyId: company.id,
        projectId: otherProject.id,
        wbsId: otherWbs.id,
        workingCalendarId: otherCalendar.id,
        activityCode: 'SE-A2-' + suffix,
        activityName: 'Other Activity',
        plannedDurationWorkDays: '1',
        plannedStartDate: new Date('2026-10-05T00:00:00.000Z'),
        plannedFinishDate: new Date('2026-10-05T00:00:00.000Z'),
      },
    });

    const access = new ProjectAccessService(
      prisma,
      new ProjectScopeService(new AuthorizationService()),
    );
    const audit = new AuditService(prisma);
    const service = new SiteExecutionService(
      prisma,
      access,
      audit,
      {} as DocumentsService,
    );
    const siteAuth = auth(company.id, user.id);

    const created = await service.create(
      { auth: siteAuth },
      {
        projectId: project.id,
        reportDate: new Date('2026-10-05T00:00:00.000Z'),
        weatherObservation: 'Dry morning; light rain after 15:00.',
        generalRemarks: 'Ground floor concrete activities.',
        manpower: [
          {
            tradeRole: 'Carpenter',
            headcount: 8,
            remarks: 'Formwork crew',
          },
          {
            tradeRole: 'General Worker',
            headcount: 4,
          },
        ],
        materialUsage: [
          {
            materialId: material.id,
            uomId: uom.id,
            quantity: new Prisma.Decimal('12.5'),
            activityId: activity.id,
            wbsId: wbs.id,
            remarks: 'Observed concrete consumption only',
          },
        ],
        progress: [
          {
            activityId: activity.id,
            percentComplete: new Prisma.Decimal('65'),
            note: 'Daily site progress',
          },
        ],
        issues: [
          {
            activityId: activity.id,
            issueText: 'Access route partially blocked.',
          },
        ],
        delays: [
          {
            activityId: activity.id,
            delayReason: 'Afternoon rain slowed delivery.',
          },
        ],
        inspections: [
          {
            activityId: activity.id,
            inspectionReference: 'IR-' + suffix,
            remarks: 'Pre-pour inspection',
          },
        ],
      },
    );

    assert.equal(created.status, 'DRAFT');
    assert.equal(created.totalManpower, 12);
    assert.equal(created.progressLines.length, 1);
    assert.equal(created.materialUsage.length, 1);

    const reportDocumentLink = await prisma.documentLink.create({
      data: {
        documentId: document.id,
        entityType: 'DAILY_SITE_REPORT',
        entityId: created.id,
        linkedByUserId: user.id,
      },
    });
    assert.equal(reportDocumentLink.entityId, created.id);

    await assert.rejects(
      () =>
        service.get(
          auth(company.id, unassigned.id),
          created.id,
        ),
      (error: unknown) => error instanceof ForbiddenException,
      'unassigned user must be denied Daily Site Report access',
    );

    await assert.rejects(
      () =>
        service.create(
          { auth: siteAuth },
          {
            projectId: project.id,
            reportDate: new Date('2026-10-05T00:00:00.000Z'),
            manpower: [],
            materialUsage: [],
            progress: [],
            issues: [],
            delays: [],
            inspections: [],
          },
        ),
      (error: unknown) => error instanceof ConflictException,
      'duplicate Project/date Daily Site Report must be rejected',
    );

    await assert.rejects(
      () =>
        service.create(
          { auth: siteAuth },
          {
            projectId: project.id,
            reportDate: new Date('2026-10-06T00:00:00.000Z'),
            manpower: [],
            materialUsage: [],
            progress: [
              {
                activityId: otherActivity.id,
                percentComplete: new Prisma.Decimal('10'),
              },
            ],
            issues: [],
            delays: [],
            inspections: [],
          },
        ),
      (error: unknown) => error instanceof UnprocessableEntityException,
      'cross-Project Activity reference must be rejected',
    );

    const guardReport = await service.create(
      { auth: siteAuth },
      {
        projectId: project.id,
        reportDate: new Date('2026-10-07T00:00:00.000Z'),
        manpower: [],
        materialUsage: [],
        progress: [
          {
            activityId: activity.id,
            percentComplete: new Prisma.Decimal('20'),
            note: 'Guard direct database submission',
          },
        ],
        issues: [],
        delays: [],
        inspections: [],
      },
    );
    await assert.rejects(
      () =>
        prisma.dailySiteReport.update({
          where: { id: guardReport.id },
          data: {
            status: 'SUBMITTED',
            submittedByUserId: user.id,
            submittedAt: new Date(),
          },
        }),
      'direct database submission must not bypass Activity Progress append',
    );

    const updated = await service.update(
      { auth: siteAuth },
      created.id,
      {
        generalRemarks: 'Updated while report is still draft.',
        manpower: [
          {
            tradeRole: 'Carpenter',
            headcount: 9,
          },
        ],
      },
    );
    assert.equal(updated.status, 'DRAFT');
    assert.equal(updated.totalManpower, 9);

    const submitted = await service.submit(
      { auth: siteAuth },
      created.id,
    );
    assert.equal(submitted.status, 'SUBMITTED');
    assert.equal(submitted.progressLines[0]?.activityProgress?.percentComplete.toNumber(), 65);

    const progress = await prisma.activityProgress.findMany({
      where: {
        activityId: activity.id,
        sourceType: 'DAILY_SITE_REPORT',
        sourceEntityId: created.id,
      },
    });
    assert.equal(progress.length, 1);
    assert.equal(progress[0]?.progressDate.toISOString().slice(0, 10), '2026-10-05');
    assert.equal(progress[0]?.percentComplete.toNumber(), 65);

    await assert.rejects(
      () =>
        service.update(
          { auth: siteAuth },
          created.id,
          { generalRemarks: 'Must not overwrite submitted report.' },
        ),
      (error: unknown) => error instanceof ConflictException,
      'submitted report must reject service-layer edits',
    );

    await assert.rejects(
      () =>
        prisma.dailySiteReport.update({
          where: { id: created.id },
          data: { generalRemarks: 'Database bypass must fail.' },
        }),
      'submitted report must reject direct database edits',
    );

    await assert.rejects(
      () =>
        prisma.dailySiteReportManpower.create({
          data: {
            reportId: created.id,
            tradeRole: 'Late edit',
            headcount: 1,
          },
        }),
      'submitted report child rows must be immutable in the database',
    );

    await assert.rejects(
      () =>
        prisma.documentLink.delete({
          where: { id: reportDocumentLink.id },
        }),
      'submitted report document links must be immutable in the database',
    );

    const correction = await service.addCorrection(
      { auth: siteAuth },
      created.id,
      'Correction: rain started at 14:45, not 15:00.',
      [
        {
          activityId: activity.id,
          percentComplete: new Prisma.Decimal('60'),
          note: 'Corrected submitted Daily Site Report progress',
        },
      ],
    );
    assert.ok(correction);
    assert.equal(correction?.correctionNote.includes('14:45'), true);
    assert.equal(correction?.progressCorrections.length, 1);
    assert.equal(
      correction?.progressCorrections[0]?.percentComplete.toNumber(),
      60,
    );
    assert.equal(
      correction?.progressCorrections[0]?.sourceType,
      'DAILY_SITE_REPORT_CORRECTION',
    );

    const correctedProgressHistory = await prisma.activityProgress.findMany({
      where: { activityId: activity.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    assert.equal(
      correctedProgressHistory[0]?.percentComplete.toNumber(),
      60,
    );
    assert.equal(
      correctedProgressHistory[0]?.sourceEntityId,
      correction?.id,
    );

    await assert.rejects(
      () =>
        prisma.dailySiteReportCorrection.update({
          where: { id: correction!.id },
          data: { correctionNote: 'Must remain append-only.' },
        }),
      'Daily Site Report corrections must be append-only',
    );

    // FM01-A derived weekly read model: original source history is not overwritten by corrections.
    const weekFrom = new Date('2026-10-05T00:00:00.000Z');
    const weekTo = new Date('2026-10-11T00:00:00.000Z');
    const weekly = await service.weekly(siteAuth, project.id, weekFrom, weekTo);
    assert.equal(weekly.projectId, project.id);
    assert.equal(weekly.days.length, 7);
    assert.equal(weekly.days[0]?.status, 'SUBMITTED');
    assert.equal(weekly.days[1]?.status, 'MISSING');
    assert.equal(weekly.missingDayMeaning, 'UNKNOWN_WORKDAY_OR_HOLIDAY');
    assert.equal(weekly.reviewState, 'READ_ONLY_NO_APPROVAL');
    assert.equal(weekly.days[0]?.report?.id, created.id);
    assert.equal(weekly.days[0]?.report?.totalManpower, 9);
    assert.equal(weekly.days[0]?.report?.counts.corrections, 1);
    assert.equal(weekly.days[0]?.report?.progressObservations[0]?.activityId, activity.id);
    assert.equal(weekly.days[0]?.report?.progressObservations[0]?.percentComplete, '65');
    assert.equal(weekly.days[0]?.report?.progressObservations[0]?.note, 'Daily site progress');
    assert.equal(weekly.totals.submittedDays, 1);
    assert.equal(weekly.totals.draftDays, 1);
    assert.equal(weekly.days[2]?.status, 'DRAFT');
    assert.equal(weekly.days[2]?.report?.id, guardReport.id);
    assert.equal(weekly.totals.missingDays, 5);
    assert.equal(weekly.totals.issues, 1);
    assert.equal(weekly.totals.delays, 1);
    assert.equal(weekly.totals.inspections, 1);

    await assert.rejects(
      () => service.weekly(auth(company.id, unassigned.id), project.id, weekFrom, weekTo),
      (error: unknown) => error instanceof ForbiddenException,
      'weekly read must deny users without persisted Project membership',
    );
    await assert.rejects(
      () => service.weekly(siteAuth, otherProject.id, weekFrom, weekTo),
      (error: unknown) => error instanceof ForbiddenException,
      'weekly read must deny a different Project even within the same Company',
    );
    await assert.rejects(
      () => service.weekly(auth(randomUUID(), user.id), project.id, weekFrom, weekTo),
      (error: unknown) => error instanceof NotFoundException,
      'weekly read must not disclose an existing Project to a different Company context',
    );
    await assert.rejects(
      () => service.weekly(siteAuth, project.id, weekFrom, new Date('2026-10-12T00:00:00.000Z')),
      (error: unknown) => error instanceof UnprocessableEntityException,
      'weekly read must reject a period longer than seven calendar dates',
    );

    const auditCount = await prisma.auditLog.count({
      where: {
        companyId: company.id,
        entityType: {
          in: [
            'DAILY_SITE_REPORT',
            'DAILY_SITE_REPORT_CORRECTION',
            'ACTIVITY_PROGRESS',
          ],
        },
      },
    });
    assert.ok(auditCount >= 5);
  } finally {
    await prisma.$disconnect();
  }
});

test('FM01 native PostgreSQL: date rollover retains late evidence and create/submit retries remain atomic', async (t) => {
  const prisma = new PrismaService();
  await prisma.$connect();
  try {
    const suffix = randomUUID().slice(0, 8);
    const company = await prisma.company.create({data:{
      companyCode:'FM01-' + suffix, companyName:'Synthetic FM01',
    }});
    const customer = await prisma.customer.create({data:{
      companyId:company.id, customerCode:'FM01-' + suffix, customerName:'Synthetic customer',
    }});
    const employee = await prisma.employee.create({data:{
      companyId:company.id, employeeCode:'FM01-' + suffix, employeeName:'Synthetic preparer',
    }});
    const user = await prisma.user.create({data:{
      companyId:company.id, employeeId:employee.id, email:'fm01-' + suffix + '@example.com',
      displayName:'Synthetic preparer', passwordHash:'x',
    }});
    const siteAuth = auth(company.id, user.id);
    const access = new ProjectAccessService(prisma, new ProjectScopeService(new AuthorizationService()));
    const audit = new AuditService(prisma);
    const service = new SiteExecutionService(prisma, access, audit, {} as DocumentsService);
    // Only the app's evidence clock is controlled; real PostgreSQL transactions,
    // audit timestamps, row constraints, rollback and scoped reads execute.
    let now = new Date('2026-12-17T12:00:00.000Z');
    t.mock.method(service as unknown as {deadlineNow(): Date}, 'deadlineNow', () => new Date(now.getTime()));
    const day = (date: string) => new Date(date + 'T00:00:00.000Z');
    const createProject = async (index: number, configured = true) => {
      const project = await prisma.project.create({data:{
        companyId:company.id, customerId:customer.id, projectCode:'FM01-' + suffix + '-' + index,
        projectName:'Synthetic site ' + index, contractValue:'100.00',
        plannedStartDate:day('2026-01-01'), plannedCompletionDate:day('2027-12-31'),
      }});
      await prisma.projectMember.create({data:{
        projectId:project.id, employeeId:employee.id, projectRole:'Site Engineer',
      }});
      const calendar = configured ? await prisma.workingCalendar.create({data:{
        companyId:company.id, projectId:project.id, calendarName:'Synthetic site calendar',
        timezoneName:'Asia/Bangkok', isDefault:true,
        weekdays:{create:Array.from({length:7}, (_, index) => ({
          weekdayNo:index + 1, isWorking:true,
          startTime:new Date('1970-01-01T08:00:00.000Z'),
          endTime:new Date('1970-01-01T17:00:00.000Z'),
        }))},
      }}) : null;
      return {project, calendar};
    };
    const input = (projectId: string, reportDate: string) => ({
      projectId, reportDate:day(reportDate), manpower:[], materialUsage:[],
      progress:[], issues:[], delays:[], inspections:[],
    });
    const primary = await createProject(0);
    assert.ok(primary.calendar);
    const projectId = primary.project.id;
    const draft = await service.create({auth:siteAuth}, input(projectId, '2026-12-17'));
    const originalAudit = await prisma.auditLog.findFirstOrThrow({where:{
      companyId:company.id, entityType:'DAILY_SITE_REPORT', entityId:draft.id, action:'CREATE',
    }});
    const original = (originalAudit.newValues as {deadlineSnapshot: {capturedAt:string; deadlineAt:string; calendarFingerprint:string}}).deadlineSnapshot;
    assert.equal(original.deadlineAt, '2026-12-18T01:00:00.000Z');
    // Reproduce independent finding: move off the date and back after cutoff.
    now = new Date('2026-12-19T02:00:00.000Z');
    await service.update({auth:siteAuth}, draft.id, {reportDate:day('2026-12-20')});
    await service.update({auth:siteAuth}, draft.id, {reportDate:day('2026-12-17')});
    // Unrelated future holiday changes the full hash but not the resolved cutoff.
    await prisma.workingCalendarException.create({data:{
      workingCalendarId:primary.calendar.id, exceptionDate:day('2027-04-15'),
      isWorkingOverride:false, reason:'Synthetic unrelated holiday',
    }});
    await service.submit({auth:siteAuth}, draft.id);
    const lateWritten = await service.create({auth:siteAuth}, input(projectId, '2026-12-16'));
    const lateDraftWeek = await service.weekly(siteAuth, projectId, day('2026-12-14'), day('2026-12-20'));
    const lateDraft = lateDraftWeek.days.find(entry => entry.date === '2026-12-16');
    assert.equal(lateDraft?.status, 'DRAFT');
    assert.equal(lateDraft?.report?.draftWrittenLateEvidence?.status, 'WRITTEN_AT_OR_AFTER_CAPTURED_DEADLINE');
    assert.equal(lateDraft?.report?.submissionDeadlineEvidence, null);
    await service.submit({auth:siteAuth}, lateWritten.id);
    const weekly = await service.weekly(siteAuth, projectId, day('2026-12-14'), day('2026-12-20'));
    const before = weekly.days.find(entry => entry.date === '2026-12-17')?.report?.submissionDeadlineEvidence;
    const written = weekly.days.find(entry => entry.date === '2026-12-16')?.report?.submissionDeadlineEvidence;
    assert.equal(before?.status, 'AT_OR_AFTER_CAPTURED_DEADLINE');
    assert.equal(before?.capturedAt, original.capturedAt);
    assert.equal(before?.calendarFingerprint, original.calendarFingerprint);
    assert.equal(written?.status, 'WRITTEN_AT_OR_AFTER_CAPTURED_DEADLINE');
    assert.equal(weekly.days.find(entry => entry.date === '2026-12-16')?.status, 'SUBMITTED');
    // A relevant change is genuinely different evidence, not a guessed cutoff.
    const changed = await service.create({auth:siteAuth}, input(projectId, '2026-12-20'));
    await prisma.workingCalendarException.create({data:{
      workingCalendarId:primary.calendar.id, exceptionDate:day('2026-12-21'),
      isWorkingOverride:false, reason:'Synthetic changed next shift',
    }});
    await service.submit({auth:siteAuth}, changed.id);
    const changedWeek = await service.weekly(siteAuth, projectId, day('2026-12-14'), day('2026-12-20'));
    assert.equal(changedWeek.days.find(entry => entry.date === '2026-12-20')?.report?.submissionDeadlineEvidence, null);
    assert.deepEqual(changedWeek.days.find(entry => entry.date === '2026-12-17')?.report?.submissionDeadlineEvidence, before);

    // Owner decision, 28 December 2026: the late mark recorded when the report
    // was written survives every later calendar edit, as a draft and once submitted.
    const calendarEdits: Array<(calendarId: string, siteId: string) => Promise<unknown>> = [
      calendarId => prisma.workingCalendarException.create({data:{
        workingCalendarId:calendarId, exceptionDate:day('2026-12-17'),
        isWorkingOverride:false, reason:'Synthetic holiday on the due date',
      }}),
      calendarId => prisma.workingCalendarWeekday.updateMany({
        where:{workingCalendarId:calendarId}, data:{startTime:new Date('1970-01-01T08:30:00.000Z')},
      }),
      calendarId => prisma.workingCalendar.update({where:{id:calendarId}, data:{isActive:false}}),
      async (calendarId, siteId) => {
        await prisma.workingCalendar.update({where:{id:calendarId}, data:{isDefault:false}});
        await prisma.workingCalendar.create({data:{
          companyId:company.id, projectId:siteId, calendarName:'Synthetic replacement calendar',
          timezoneName:'Asia/Bangkok', isDefault:true,
          weekdays:{create:Array.from({length:7}, (_, index) => ({
            weekdayNo:index + 1, isWorking:true,
            startTime:new Date('1970-01-01T08:00:00.000Z'), endTime:new Date('1970-01-01T17:00:00.000Z'),
          }))},
        }});
      },
    ];
    for (const [index, editCalendar] of calendarEdits.entries()) {
      const site = await createProject(14 + index);
      assert.ok(site.calendar);
      const siteId = site.project.id;
      const report = await service.create({auth:siteAuth}, input(siteId, '2026-12-16'));
      const read = async () => (await service.weekly(siteAuth, siteId, day('2026-12-14'), day('2026-12-20')))
        .days.find(entry => entry.date === '2026-12-16')?.report;
      const marked = (await read())?.draftWrittenLateEvidence;
      assert.equal(marked?.status, 'WRITTEN_AT_OR_AFTER_CAPTURED_DEADLINE');
      await editCalendar(site.calendar.id, siteId);
      assert.deepEqual((await read())?.draftWrittenLateEvidence, marked);
      await service.submit({auth:siteAuth}, report.id);
      const kept = (await read())?.submissionDeadlineEvidence;
      assert.equal(kept?.status, 'WRITTEN_AT_OR_AFTER_CAPTURED_DEADLINE');
      assert.equal(kept?.deadlineAt, marked?.deadlineAt);
      assert.equal(kept?.calendarFingerprint, marked?.calendarFingerprint);
    }

    const unconfigured = await createProject(1, false);
    const unknown = await service.create({auth:siteAuth}, input(unconfigured.project.id, '2026-12-16'));
    await service.submit({auth:siteAuth}, unknown.id);
    assert.equal((await service.weekly(siteAuth, unconfigured.project.id, day('2026-12-14'), day('2026-12-20')))
      .days.find(entry => entry.date === '2026-12-16')?.report?.submissionDeadlineEvidence, null);
    await assert.rejects(() => service.weekly(auth(randomUUID(), user.id), projectId,
      day('2026-12-14'), day('2026-12-20')), NotFoundException);

    // Concurrent distinct site writes must not be refused by avoidable SSI
    // conflicts. Every successful create has one, and only one, audit event.
    const sites: Array<{project: {id: string}}> = [];
    for (let index=2; index<14; index++) sites.push(await createProject(index));
    for (const date of ['2026-12-22','2026-12-23','2026-12-24']) {
      const results: Array<{id: string}> = await Promise.all(sites.map(({project}) =>
        service.create({auth:siteAuth}, input(project.id, date))));
      assert.equal(new Set(results.map(report => report.id)).size, sites.length);
      assert.equal(await prisma.dailySiteReport.count({where:{
        companyId:company.id, projectId:{in:sites.map(({project}) => project.id)}, reportDate:day(date),
      }}), sites.length);
      const events = await prisma.auditLog.findMany({where:{
        companyId:company.id, entityType:'DAILY_SITE_REPORT', action:'CREATE',
        entityId:{in:results.map(report => report.id)},
      }});
      assert.equal(events.length, sites.length);
      assert.equal(new Set(events.map(event => event.entityId)).size, sites.length);
      // Submit two different sites at a time: neither may lose an otherwise
      // valid report merely because PostgreSQL aborts its serializable write.
      for (let offset = 0; offset < results.length; offset += 2) {
        const submitted = await Promise.all(results.slice(offset, offset + 2).map(report =>
          service.submit({auth:siteAuth}, report.id)));
        assert.ok(submitted.every(report => report.status === 'SUBMITTED'));
      }
      const submissions = await prisma.auditLog.findMany({where:{
        companyId:company.id, entityType:'DAILY_SITE_REPORT', action:'SUBMIT',
        entityId:{in:results.map(report => report.id)},
      }});
      assert.equal(submissions.length, sites.length);
      assert.equal(new Set(submissions.map(event => event.entityId)).size, sites.length);
    }
    const duplicateAttempts = await Promise.allSettled(Array.from({length:6}, () =>
      service.create({auth:siteAuth}, input(projectId, '2026-12-25'))));
    const winners = duplicateAttempts.filter(result => result.status === 'fulfilled');
    assert.equal(winners.length, 1);
    for (const result of duplicateAttempts) {
      if (result.status !== 'rejected') continue;
      assert.ok(result.reason instanceof ConflictException);
      assert.equal((result.reason.getResponse() as {code:string}).code, 'DAILY_SITE_REPORT_DUPLICATE');
    }
    assert.equal(await prisma.dailySiteReport.count({where:{projectId, reportDate:day('2026-12-25')}}), 1);

    // A repeated request for the SAME draft must not post twice.
    const single = await prisma.dailySiteReport.findFirstOrThrow({where:{projectId, reportDate:day('2026-12-25')}});
    const submits = await Promise.allSettled([1, 2].map(() =>
      service.submit({auth:siteAuth}, single.id)));
    assert.equal(submits.filter(result => result.status === 'fulfilled').length, 1);
    for (const result of submits) {
      if (result.status !== 'rejected') continue;
      assert.ok(result.reason instanceof ConflictException);
      assert.equal((result.reason.getResponse() as {code:string}).code, 'DAILY_SITE_REPORT_SUBMITTED');
    }
    assert.equal(await prisma.auditLog.count({where:{
      companyId:company.id, entityType:'DAILY_SITE_REPORT', entityId:single.id, action:'SUBMIT',
    }}), 1);

    // Force a P2034 after the audit insert: actual PostgreSQL must roll back
    // the first attempt, then perform exactly one commit of the unchanged draft.
    const retryDraft = await service.create({auth:siteAuth}, input(projectId, '2026-12-27'));
    let submitAudits = 0;
    const abortOnceAudit = {record: async (...args: Parameters<AuditService['record']>) => {
      const result = await audit.record(...args);
      if (args[0].action === 'SUBMIT' && ++submitAudits === 1) {
        throw new Prisma.PrismaClientKnownRequestError('synthetic rolled-back serialization conflict', {
          code:'P2034', clientVersion:'synthetic-test',
        });
      }
      return result;
    }} as unknown as AuditService;
    const retryService = new SiteExecutionService(prisma, access, abortOnceAudit, {} as DocumentsService);
    assert.equal((await retryService.submit({auth:siteAuth}, retryDraft.id)).status, 'SUBMITTED');
    assert.equal(submitAudits, 2);
    assert.equal(await prisma.auditLog.count({where:{
      companyId:company.id, entityType:'DAILY_SITE_REPORT', entityId:retryDraft.id, action:'SUBMIT',
    }}), 1);

    // A failed audit insert must roll back the report; a validation/unknown
    // error is not a serialization abort and must not be retried.
    let auditCalls = 0;
    const failingAudit = {record: async () => { auditCalls++; throw new Error('synthetic audit failure'); }} as unknown as AuditService;
    const failingService = new SiteExecutionService(prisma, access, failingAudit, {} as DocumentsService);
    await assert.rejects(() => failingService.create({auth:siteAuth}, input(projectId, '2026-12-26')),
      /synthetic audit failure/);
    assert.equal(auditCalls, 1);
    assert.equal(await prisma.dailySiteReport.count({where:{projectId, reportDate:day('2026-12-26')}}), 0);
    const failedSubmit = await service.create({auth:siteAuth}, input(projectId, '2026-12-26'));
    await assert.rejects(() => failingService.submit({auth:siteAuth}, failedSubmit.id),
      /synthetic audit failure/);
    assert.equal(auditCalls, 2);
    assert.equal((await prisma.dailySiteReport.findUniqueOrThrow({where:{id:failedSubmit.id}})).status, 'DRAFT');
    assert.equal(await prisma.auditLog.count({where:{
      companyId:company.id, entityType:'DAILY_SITE_REPORT', entityId:failedSubmit.id, action:'SUBMIT',
    }}), 0);
  } finally {
    await prisma.$disconnect();
  }
});
