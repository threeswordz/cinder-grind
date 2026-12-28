// Applies only to already authorized, selected-Project metadata. Never fetches
// another Project, expands access, restores an archived file or allocates IDs.
type RegisterRow = {
  id: string; fileName: string; mimeType: string; documentType: { id: string; documentTypeCode: string; documentTypeName: string };
  uploadedBy: { displayName: string }; isActive: boolean;
};
export type RegisterFilter = { keyword: string; category: string; status: 'ALL' | 'ACTIVE' | 'ARCHIVED' };
export const emptyRegisterFilter: RegisterFilter = { keyword: '', category: '', status: 'ALL' };
const fold = (value: string) => value.normalize('NFKC').toLocaleLowerCase('en-US');
export function filterProjectDocuments<T extends RegisterRow>(rows: readonly T[], filter: RegisterFilter): T[] {
  const terms = fold(filter.keyword).trim().split(/\s+/).filter(Boolean);
  return rows.filter(row => {
    if (filter.category && row.documentType.id !== filter.category) return false;
    if (filter.status === 'ACTIVE' && !row.isActive || filter.status === 'ARCHIVED' && row.isActive) return false;
    const searchable = fold([row.fileName, row.mimeType, row.documentType.documentTypeCode, row.documentType.documentTypeName, row.uploadedBy.displayName].join(' '));
    return terms.every(term => searchable.includes(term));
  });
}
export function currentProjectRows<T>(selected: string, projectVerified: boolean, responseCurrent: boolean, response?: {projectId: string; rows: readonly T[]}): readonly T[] {
  return selected && projectVerified && responseCurrent && response?.projectId === selected ? response.rows : [];
}

/** An open Project keeps its upload work through a background refresh or a lost
 *  connection. A list without the Project, or a refusal by the server, closes it. */
export function projectWorkspaceOpen(projectId: string, listed: readonly { id: string }[] | undefined, error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return Boolean(projectId && listed?.some(row => row.id === projectId)) && !(status === 401 || status === 403 || status === 404);
}

export type ProjectDownload = { projectId: string; controller: AbortController };
export function beginProjectDownload(previous: ProjectDownload | null, projectId: string): ProjectDownload {
  previous?.controller.abort();
  return { projectId, controller: new AbortController() };
}
export function isCurrentProjectDownload(ticket: ProjectDownload, current: ProjectDownload | null, projectId: string): boolean {
  return current === ticket && ticket.projectId === projectId && !ticket.controller.signal.aborted;
}
