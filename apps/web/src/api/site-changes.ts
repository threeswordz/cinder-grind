import type { SiteChangeList, SiteChangeRequestBody } from '../projects/site-change-policy';
import { apiRequest } from './client';

type Data<T> = { data: T };
type Receipt = Data<{ id: string }>;
const post = (path: string, body: unknown) =>
  apiRequest<Receipt>('/site-changes' + path, { method: 'POST', body: JSON.stringify(body) });

export const siteChangesApi = {
  list: (projectId?: string, after?: string | null) =>
    apiRequest<Data<SiteChangeList>>('/site-changes' + (projectId ? '?projectId=' + projectId + (after ? '&after=' + after : '') : '')),
  submit: (projectId: string, requestId: string, change: SiteChangeRequestBody) =>
    post('', { requestId, projectId, change }),
  revise: (id: string, expectedEventId: string, change: SiteChangeRequestBody) =>
    post('/' + id + '/revise', { expectedEventId, change }),
  decide: (id: string, expectedEventId: string, decision: 'APPROVE' | 'RETURN', note: string) =>
    post('/' + id + '/decide', { expectedEventId, decision, note: note.trim() || null }),
  withdraw: (id: string, expectedEventId: string, note: string) =>
    post('/' + id + '/withdraw', { expectedEventId, note }),
};
