export type ToolDue = { dueOn: string; daysOverdue: number };

/** What the list says about a tool's return date, in one short phrase. */
export function dueLabel(loan: ToolDue, asOf: string): string {
  const due = loan.dueOn.slice(0, 10);
  if (loan.daysOverdue > 0) return loan.daysOverdue === 1 ? '1 day late' : loan.daysOverdue + ' days late';
  return due === asOf ? 'Due today' : 'Due ' + due;
}

export function pageCount(matching: number, pageSize: number): number {
  return Math.max(1, Math.ceil(matching / pageSize));
}
