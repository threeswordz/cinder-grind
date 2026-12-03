import { z } from 'zod';
import { ApiError, apiUrl, apiRequest, setCsrfToken } from '../api/client';
import { readProtectedDownload, assertDocumentTypePage, assertUploadReceipt } from './hr-document-transport';
import { assertHrDocumentPage } from './hr-document-history-policy';

const item = z.object({
  id: z.string().uuid(), version: z.number().int().positive(),
  createdAt: z.string(),
}).strict();
const response = z.object({ data: z.object({
  items: z.array(item).max(100),
  nextCursor: z.number().int().positive().nullable(),
}).strict() }).strict();
export type HrDocumentHistory = z.infer<typeof response>['data'];

export function hrDocumentsPath(companyId: string, employeeId: string) {
  return '/hr/companies/' + encodeURIComponent(companyId) +
    '/employees/' + encodeURIComponent(employeeId) + '/documents';
}
export async function getHrDocumentHistory(companyId: string, employeeId: string, after = 0): Promise<HrDocumentHistory> {
  const path = hrDocumentsPath(companyId, employeeId) + (after > 0 ? '?after=' + String(after) : '');
  const page = response.parse(await apiRequest<unknown>(path)).data;
  assertHrDocumentPage(page, after);
  return page;
}
/** Called only on explicit user action. Decrypted bytes never enter React Query. */
export async function downloadHrDocument(companyId: string, employeeId: string, id: string, signal?:AbortSignal) {
  if (!z.string().uuid().safeParse(id).success) throw new Error('Invalid HR attachment ID');
  const response=await fetch(apiUrl(hrDocumentsPath(companyId,employeeId)+'/'+encodeURIComponent(id)+'/download'),{
    credentials:'include',cache:'no-store',redirect:'error',headers:{Accept:'*/*'},...(signal?{signal}:{}),
  });
  if(!response.ok){if(response.status===401)setCsrfToken(null);await response.body?.cancel().catch(()=>{});throw new ApiError('Protected download unavailable',response.status);}
  return readProtectedDownload(response,signal);
}
export function safeHrFileName(name: string | null, version: number) {
  if (name && name.length <= 255 && name !== '.' && name !== '..' && !/[/\\\x00-\x1f\x7f]/.test(name)) {
    return name;
  }
  return 'hr-protected-v' + String(version) + '.bin';
}

const typeChoice = z.object({
  id: z.string().uuid(), documentTypeCode: z.string(), documentTypeName: z.string(),
}).strict();
const options = z.object({ data: z.object({
  items: z.array(typeChoice).max(100),
  nextCursor: z.string().uuid().nullable(),
}).strict() }).strict();

/** HR-only active Company-owned generic evidence types; manage permission. */
export async function getHrDocumentTypes(companyId: string, after?: string) {
  const path = '/hr/companies/' + encodeURIComponent(companyId) + '/document-types' +
    (after ? '?after=' + encodeURIComponent(after) : '');
  return assertDocumentTypePage(options.parse(await apiRequest<unknown>(path,{cache:'no-store',redirect:'error'})).data,after??'');
}
export async function uploadHrDocument(companyId: string, employeeId: string,
  input: { file: File; documentTypeId: string; expectedVersion: number; requestId: string }) {
  const form = new FormData();
  form.set('file', input.file, input.file.name);
  form.set('documentTypeId', input.documentTypeId);
  form.set('expectedVersion', String(input.expectedVersion));
  form.set('requestId', input.requestId);
  const result = await apiRequest<unknown>(hrDocumentsPath(companyId, employeeId), {
    method: 'POST', body: form, cache:'no-store',redirect:'error',
  });
  const receipt=z.object({ data: z.object({
    id: z.string().uuid(), version: z.number().int().positive(),
  }).strict() }).strict().parse(result).data;
  assertUploadReceipt(input.expectedVersion,receipt.version);
  return receipt;
}
