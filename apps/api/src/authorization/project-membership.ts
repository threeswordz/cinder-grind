import type { Prisma } from '@prisma/client';

import { storeCoverToday } from './store-cover';

/**
 * A Project Team row that gives access today. The last day itself still counts
 * (Thailand date). The row stays active afterwards on purpose: HR accepts late
 * attendance and leave for the person's final days only from an active row.
 */
export const currentMembershipWhere = (today: Date = storeCoverToday()) => ({
  isActive: true,
  OR: [{ endDate: null }, { endDate: { gte: today } }],
}) satisfies Prisma.ProjectMemberWhereInput;

/** Someone who was on the Project team and has left it. Never having been on it is different. */
export const leftProjectWhere = (projectId: string, today: Date = storeCoverToday()) => ({
  AND: [
    { projectMembers: { some: { projectId } } },
    { projectMembers: { none: { projectId, ...currentMembershipWhere(today) } } },
  ],
}) satisfies Prisma.EmployeeWhereInput;

export const membershipHasEnded = (
  endDate: Date | null, today: Date = storeCoverToday(),
): boolean => endDate !== null && endDate < today;
