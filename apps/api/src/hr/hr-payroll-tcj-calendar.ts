import type { Prisma } from '@prisma/client';
import { isCanonicalPayrollId } from './hr-payroll-canonical-input';
import { reconcileCalendarSources } from './hr-payroll-calendar-sources';
import type { readCompanyPayrollPeriodInputs } from './hr-payroll-period-input';

type PeriodInputs = Extract<Awaited<ReturnType<typeof readCompanyPayrollPeriodInputs>>, {state:'COMPANY_PERIOD_INPUTS_ONLY'}>;
type CalendarDay = { projectId:string|null; date:string; kind:'WORK_DAY'|'WEEKLY_REST'|'HOLIDAY' };
export type SyntheticTcjCalendarRevision = {
  companyId:string;
  revisionId:string;
  effectiveFrom:string;
  effectiveUntil:string|null;
  days:readonly CalendarDay[];
};
type CalendarTx = Pick<Prisma.TransactionClient,'company'>;
const hold = (reason:string) => ({state:'HOLD' as const, reason});
const date = (value:string) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01') return false;
  const parsed = new Date(value+'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === value;
};
const dayKey = (projectId:string|null, value:string) => `${projectId ?? 'OFFICE'}/${value}`;
const includesDate = (revision:SyntheticTcjCalendarRevision, value:string) =>
  revision.effectiveFrom <= value && (revision.effectiveUntil === null || value < revision.effectiveUntil);

/** Internal source evidence after Company, employee and Project authorization.
 * Every working or rest day comes from the provided dated roster. The calendar
 * never decides paid time, absence, entitlements or statutory calculations. */
export async function readSyntheticTcjCalendar(
  tx:CalendarTx, companyId:string, inputs:PeriodInputs,
  readRevisions:() => Promise<readonly SyntheticTcjCalendarRevision[]>,
) {
  if (process.env.NODE_ENV !== 'test') return hold('PAYROLL_ACTIVATION_HOLD');
  const company = await tx.company.findUnique({where:{id:companyId},select:{id:true,companyCode:true,isActive:true}});
  if (!company?.isActive || company.id !== companyId) return hold('PAYROLL_CALENDAR_COMPANY_HOLD');
  if (company.companyCode !== 'TCJ') return {state:'EXISTING_COMPANY_CALENDAR' as const};

  const locations = new Set<string|null>([null]);
  for (const member of inputs.inputs.roster.members) locations.add(member.scope.projectId);
  for (const line of inputs.inputs.submitted) locations.add(line.sourceProjectId);
  for (const line of inputs.inputs.pending) locations.add(line.projectId);
  for (const line of inputs.leave) locations.add(line.projectId);
  if (locations.size > 1000) return hold('PAYROLL_CALENDAR_BOUND_HOLD');

  const revisions = await readRevisions();
  if (revisions.length > 32) return hold('PAYROLL_CALENDAR_BOUND_HOLD');
  const revisionIds = new Set<string>();
  const roster = new Map<string, CalendarDay & {revisionId:string}>();
  let suppliedDays = 0;
  for (const revision of revisions) {
    if (revision.companyId !== companyId || !isCanonicalPayrollId(revision.revisionId) || revisionIds.has(revision.revisionId) ||
        !date(revision.effectiveFrom) || (revision.effectiveUntil !== null && (!date(revision.effectiveUntil) || revision.effectiveUntil <= revision.effectiveFrom))) {
      return hold('PAYROLL_CALENDAR_REVISION_HOLD');
    }
    revisionIds.add(revision.revisionId);
    suppliedDays += revision.days.length;
    if (suppliedDays > 16000) return hold('PAYROLL_CALENDAR_BOUND_HOLD');
    for (const day of revision.days) {
      if ((day.projectId !== null && !isCanonicalPayrollId(day.projectId)) || !date(day.date) || !includesDate(revision,day.date) ||
          !['WORK_DAY','WEEKLY_REST','HOLIDAY'].includes(day.kind)) return hold('PAYROLL_CALENDAR_DAY_HOLD');
      if (day.date < inputs.period.start || day.date > inputs.period.end) continue;
      if (!locations.has(day.projectId)) return hold('PAYROLL_CALENDAR_SCOPE_HOLD');
      const key = dayKey(day.projectId,day.date);
      if (roster.has(key)) return hold('PAYROLL_CALENDAR_OVERLAP_HOLD');
      roster.set(key,{projectId:day.projectId,date:day.date,kind:day.kind,revisionId:revision.revisionId});
    }
  }

  const observed = [];
  const orderedLocations = [...locations].sort((a,b) => (a??'').localeCompare(b??''));
  for (const cursor = new Date(inputs.period.start+'T00:00:00.000Z'); ; cursor.setUTCDate(cursor.getUTCDate()+1)) {
    const value = cursor.toISOString().slice(0,10);
    const active = revisions.filter(revision => includesDate(revision,value));
    if (active.length > 1) return hold('PAYROLL_CALENDAR_OVERLAP_HOLD');
    if (!active[0]) return hold('PAYROLL_CALENDAR_EFFECTIVE_DATE_PENDING');
    const {revisionId,effectiveFrom,effectiveUntil} = active[0];
    for (const location of orderedLocations) {
      const day = roster.get(dayKey(location,value));
      if (!day || day.revisionId !== revisionId) return hold('PAYROLL_CALENDAR_DAY_MISSING');
      observed.push({...day,effectiveFrom,effectiveUntil});
    }
    if (value === inputs.period.end) break;
  }
  const sourceDays = reconcileCalendarSources(observed,inputs.inputs.submitted,inputs.inputs.pending,inputs.inputs.roster.members,inputs.leave);
  if(sourceDays===null)return hold('PAYROLL_CALENDAR_SOURCE_RECONCILIATION_HOLD');
  return {state:'TCJ_DATED_CALENDAR_SOURCE_ONLY' as const, observed, sourceDays};
}
