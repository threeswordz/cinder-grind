import type { Prisma } from '@prisma/client';
import { attendanceDay, attendancePeriod } from './attendance-contract';

/** Internal HR02 -> HR03 contract. No HTTP exposure or authorization grant.
 * Call only after the consumer has authorized the exact source Company,
 * employee, sending Project (or OFFICE) and day from persisted request facts.
 * For a mutation, resolve and persist pins inside the same serializable
 * transaction. Raw attendance is NOT an overtime entitlement or calculation. */
export type AttendanceEvidenceScope = Readonly<{
  companyId: string;
  employeeId: string;
  sourceProjectId: string | null;
  workDate: string;
}>;
export type AttendanceEvidenceLine = Readonly<{
  batchId: string;
  revisionId: string;
  version: number;
  lineId: string;
  companyId: string;
  employeeId: string;
  employmentRevisionId: string;
  sourceProjectId: string | null;
  workCompanyId: string;
  workProjectId: string | null;
  allocationId: string | null;
  workDate: string;
  startMinute: number;
  endMinute: number;
  recordedMinutes: number;
}>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Only current SUBMITTED snapshots qualify, even when older submitted
 * revisions exist. Revocation does not rewrite an already sealed allocation.
 * Keep source and attributed work Company/Project separate. No person-link,
 * salary, bank, private documents, actor details or unrelated employee rows. */
export async function readCurrentAttendanceEvidence(
  tx: Prisma.TransactionClient,
  scope: AttendanceEvidenceScope,
): Promise<AttendanceEvidenceLine[]> {
  const {companyId, employeeId, sourceProjectId, workDate} = scope;
  if (!uuid.test(companyId) || !uuid.test(employeeId) ||
      (sourceProjectId !== null && !uuid.test(sourceProjectId))) {
    throw new Error('HR_ATTENDANCE_EVIDENCE_SCOPE_INVALID');
  }
  attendanceDay(workDate);
  const period = attendancePeriod(workDate).start;
  const sourceKey = sourceProjectId ?? 'OFFICE';
  return tx.$queryRaw<AttendanceEvidenceLine[]>`
    SELECT b.id AS "batchId", r.id AS "revisionId", r.version,
           l.id AS "lineId", b.company_id AS "companyId",
           l.employee_id AS "employeeId",
           l.employment_revision_id AS "employmentRevisionId",
           b.project_id AS "sourceProjectId",
           coalesce(a.target_company_id, b.company_id) AS "workCompanyId",
           coalesce(a.target_project_id, b.project_id) AS "workProjectId",
           l.allocation_id AS "allocationId",
           to_char(l.work_date, 'YYYY-MM-DD') AS "workDate",
           l.start_minute AS "startMinute", l.end_minute AS "endMinute",
           l.end_minute - l.start_minute AS "recordedMinutes"
    FROM hr_attendance_batches b
    JOIN hr_attendance_revisions r
      ON r.company_id = b.company_id AND r.batch_id = b.id
      AND r.version = b.current_version AND r.state = 'SUBMITTED'
    JOIN hr_attendance_lines l
      ON l.company_id = r.company_id AND l.revision_id = r.id
    LEFT JOIN hr_attendance_allocations a ON a.id = l.allocation_id
    WHERE b.company_id = CAST(${companyId} AS uuid)
      AND b.scope_key = ${sourceKey}
      AND b.period_start = CAST(${period} AS date)
      AND l.employee_id = CAST(${employeeId} AS uuid)
      AND l.work_date = CAST(${workDate} AS date)
    ORDER BY l.start_minute, l.end_minute, l.id
  `;
}
