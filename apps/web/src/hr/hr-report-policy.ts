export type MonthRow = { id: string; employeeCode: string; employeeName: string; employmentForm: string; siteKind: string; place: string | null; days: number; minutes: number; overtimeMinutes: number; overtimeEstimated: boolean; leave: Record<string, number> | null };
export type MonthReportData = { month: string; start: string; end: string; wholeCompany: boolean; sheetsWaiting: number; headcount: { place: string | null; employmentForm: string; count: number }[]; rows: MonthRow[] };
const forms: Readonly<Record<string, string>> = { PROBATION: 'Probation', PERMANENT: 'Permanent', FIXED_TERM: 'Fixed-term contract', TEMPORARY: 'Temporary or project' };
export const leaveNames = { SICK: 'Sick', PERSONAL: 'Personal', ANNUAL: 'Annual', MATERNITY: 'Maternity', UNPAID: 'Unpaid' } as const;
export const reportRights = ['hr.request.hr', 'hr.request.store', 'hr.request.foreman', 'hr.request.pm'] as const;
export const formName = (code: string) => forms[code] ?? code;
/** An unnamed place is the office for HR, and a person from somewhere else for a site reader. */
export const placeName = (report: Pick<MonthReportData, 'wholeCompany'>, place: string | null) => place ?? (report.wholeCompany ? 'Office or no project' : 'Working here from another place');
export const clockText = (minutes: number) => Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0');
export const totalPeople = (report: MonthReportData) => report.headcount.reduce((sum, row) => sum + row.count, 0);
export const leaveText = (row: MonthRow) => Object.entries(row.leave ?? {}).map(([type, days]) => (leaveNames[type as keyof typeof leaveNames] ?? type) + ' ' + days).join(', ');
const cell = (value: string) => '"' + (/^[=+\-@\t\r]/.test(value) ? "'" : '') + value.replace(/"/g, '""') + '"';
/** Opens in Excel. Hours are decimals so they can be added up; text cells cannot start a formula. */
export function monthCsv(report: MonthReportData): string {
  const hours = (minutes: number) => (minutes / 60).toFixed(2), types = report.wholeCompany ? Object.keys(leaveNames) : [];
  return '\uFEFF' + [['Employee code', 'Name', 'Place', 'Employment', 'Days with time', 'Hours recorded', 'Approved overtime hours', 'Overtime basis', ...types.map(type => leaveNames[type as keyof typeof leaveNames] + ' leave days')].map(cell).join(','),
    ...report.rows.map(row => [cell(row.employeeCode), cell(row.employeeName), cell(placeName(report, row.place)), cell(formName(row.employmentForm)), row.days, hours(row.minutes), hours(row.overtimeMinutes),
      cell(!row.overtimeMinutes ? '' : row.overtimeEstimated ? 'Requested time; actual not recorded' : 'Actual time'), ...types.map(type => row.leave?.[type] ?? 0)].join(','))].join('\r\n');
}
