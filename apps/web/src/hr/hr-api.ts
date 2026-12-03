import { assertEmployeePage, assertEmploymentHistory, type IdentityLinkBody } from './hr-lifecycle-policy';
import { z } from 'zod';
import { apiRequest } from '../api/client';
import type { EmploymentRevisionBody } from './hr-employment-revision-draft';
import { parseEmploymentReveal } from './hr-employment-reveal-policy';

// Strict public-field projections; unknown backend fields are stripped instead
// of accidentally entering the HR screen or React's data cache.
const employeeSchema = z.object({
  id: z.string().uuid(),
  employeeCode: z.string(),
  employeeName: z.string(),
  jobTitle: z.string().nullable(),
  isActive: z.boolean(),
});
const companySchema = z.object({
  id: z.string().uuid(),
  companyCode: z.string(),
  companyName: z.string(),
  categories: z.array(z.string()),
  permissions: z.array(z.string()),
});
const revisionSchema = z.object({
  id: z.string().uuid(),
  version: z.number().int().positive(),
  payBasis: z.string(),
  employmentForm: z.string(),
  siteKind: z.string(),
  startDate: z.string(),
  endDate: z.string().nullable(),
  projectId: z.string().uuid().nullable(),
  createdAt: z.string(),
});
const directoryEmployeeSchema=employeeSchema.extend({
  hrEmployment:z.object({currentVersion:z.number().int().nonnegative(),
    revisions:z.array(revisionSchema.pick({id:true,version:true,startDate:true,endDate:true})).max(1)}).nullable().optional(),
});
const historySchema = z.object({
  employee: employeeSchema,
  employment: z.object({
    id: z.string().uuid(),
    currentVersion: z.number().int().nonnegative(),
    revisions: z.array(revisionSchema),
  }).nullable(),
});

export type HrCompany = z.infer<typeof companySchema>;
export type HrEmployee = z.infer<typeof directoryEmployeeSchema>;
export type HrEmploymentHistory = z.infer<typeof historySchema>;

export async function getHrCompanies(): Promise<HrCompany[]> {
  const result = await apiRequest<unknown>('/hr/companies');
  return z.object({ data: z.array(companySchema) }).parse(result).data;
}

export async function getHrEmployees(companyId: string, after = ''): Promise<{
  items: HrEmployee[];
  nextCursor: string | null;
}> {
  const route = '/hr/companies/' + encodeURIComponent(companyId) + '/employees';
  const result = await apiRequest<unknown>(route + (after ? '?after=' + encodeURIComponent(after) : ''));
  return assertEmployeePage(z.object({ data: z.object({
    items: z.array(directoryEmployeeSchema).max(100),
    nextCursor: z.string().uuid().nullable(),
  }) }).parse(result).data, after);
}

export async function getHrEmploymentHistory(companyId: string, employeeId: string): Promise<HrEmploymentHistory> {
  const route = '/hr/companies/' + encodeURIComponent(companyId) +
    '/employees/' + encodeURIComponent(employeeId) + '/employment';
  const result = await apiRequest<unknown>(route);
  return assertEmploymentHistory(z.object({ data: historySchema }).parse(result).data, employeeId);
}

/** HR1-A operational enrolment only: no salary, bank, identity or payroll fields. */
export type HrEmployeeCreate = {
  requestId: string;
  employeeCode: string;
  employeeName: string;
  jobTitle: string | null;
  predecessor?: { companyId:string; employeeId:string; verificationReason:string };
  facts: {
    payBasis: 'MONTHLY' | 'DAILY';
    employmentForm: 'PROBATION' | 'PERMANENT' | 'FIXED_TERM' | 'TEMPORARY';
    siteKind: 'OFFICE' | 'SITE';
    startDate: string;
    endDate: string | null;
    projectId: string | null;
    hiringApprovalReference: string;
    reason: string;
  };
};

export async function createHrEmployee(companyId: string, value: HrEmployeeCreate): Promise<{ id: string; version: number }> {
  const result = await apiRequest<unknown>('/hr/companies/' + encodeURIComponent(companyId) + '/employees', {
    method: 'POST', body: JSON.stringify(value),
  });
  return z.object({
    data: z.object({ id: z.string().uuid(), version: z.literal(1) }).strict(),
  }).strict().parse(result).data;
}

/** Append an authorized employment revision using the existing scoped endpoint. */
export async function reviseHrEmployment(companyId: string, employeeId: string, body: EmploymentRevisionBody): Promise<{ id: string; version: number }> {
  const route = '/hr/companies/' + encodeURIComponent(companyId) + '/employees/' + encodeURIComponent(employeeId) + '/employment';
  const result = await apiRequest<unknown>(route, { method: 'POST', body: JSON.stringify(body) });
  const receipt = z.object({ data: z.object({ id: z.string().uuid(), version: z.number().int().positive() }) }).parse(result).data;
  if (receipt.id !== employeeId || receipt.version !== body.expectedVersion + 1) throw new Error('Unexpected employment revision receipt');
  return receipt;
}

/** Explicit audited private reveal; never a query cache entry. */
export async function revealHrEmploymentReason(companyId: string, employeeId: string, revisionId: string,signal?:AbortSignal) {
  const route = '/hr/companies/' + encodeURIComponent(companyId) + '/employees/' + encodeURIComponent(employeeId) + '/employment/' + encodeURIComponent(revisionId) + '/reveal';
  return parseEmploymentReveal(await apiRequest<unknown>(route,{method:'POST',body:'{}',cache:'no-store',redirect:'error',...(signal?{signal}:{})}));
}

/** Existing independently authorized identity-link endpoint. No person lookup or implicit merge. */
export async function linkHrEpisodes(companyId:string,employeeId:string,body:IdentityLinkBody) {
  const route='/hr/companies/'+encodeURIComponent(companyId)+'/employees/'+encodeURIComponent(employeeId)+'/person-link';
  const result=await apiRequest<unknown>(route,{method:'POST',body:JSON.stringify(body),cache:'no-store',redirect:'error'});
  const receipt=z.object({data:z.object({id:z.string().uuid(),version:z.literal(1)}).strict()}).strict().parse(result).data;
  if(receipt.id!==employeeId)throw Error('HR_LINK_RECEIPT_SCOPE');
  return receipt;
}

/** Exact pair status is deliberately not an idempotent write receipt. */
export async function checkHrPersonLink(companyId:string,employeeId:string,source:{companyId:string;employeeId:string}){
  const route='/hr/companies/'+encodeURIComponent(companyId)+'/employees/'+encodeURIComponent(employeeId)+'/person-link/status';
  const result=await apiRequest<unknown>(route,{method:'POST',body:JSON.stringify(source),cache:'no-store',redirect:'error'});
  return z.object({data:z.object({status:z.enum(['LINKED','NOT_LINKED','SEPARATE_GROUPS'])}).strict()}).strict().parse(result).data.status;
}
