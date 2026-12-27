export type WbsActivityType = 'WBS' | 'ACTIVITY';
export type WbsActivityScope = Readonly<{ projectId: string; entityType: WbsActivityType; entityId: string }>;
export type TargetChoice = { id: string; label: string };
export type TargetDocumentRow = {
  id: string;
  fileName: string;
  documentTypeId: string;
  mimeType: string;
  fileSizeBytes: number;
  uploadedAt: string;
  isActive: boolean;
  documentType: { id: string; documentTypeCode: string; documentTypeName: string };
  uploadedBy: { id: string; displayName: string };
};
export type TargetSelection = {
  wbs: readonly { id: string; wbsCode: string; wbsName: string }[];
  activities: readonly { id: string; activityCode: string; activityName: string }[];
};
type TypeOption = { id: string };
export type UploadPlan = Readonly<{ scope: WbsActivityScope; documentTypeId: string; files: readonly File[] }>;
export type FileOutcome = {
  index: number;
  fileName: string;
  status: 'uploaded' | 'unconfirmed' | 'not-attempted';
  documentId?: string;
};
export type BatchOutcome = { files: FileOutcome[]; reason?: string };

export function isWbsActivityType(value: string): value is WbsActivityType {
  return value === 'WBS' || value === 'ACTIVITY';
}

export function scopeKey(scope: WbsActivityScope): string {
  return JSON.stringify([scope.projectId, scope.entityType, scope.entityId]);
}

export function targetChoicesFor(type: WbsActivityType, options: TargetSelection): TargetChoice[] {
  return type === 'WBS'
    ? options.wbs.map(row => ({ id: row.id, label: row.wbsCode + ' · ' + row.wbsName }))
    : options.activities.map(row => ({ id: row.id, label: row.activityCode + ' · ' + row.activityName }));
}

export function filterTargetChoices(choices: readonly TargetChoice[], search: string, selectedId: string): TargetChoice[] {
  const needle = search.trim().toLowerCase();
  return choices.filter(row => row.id === selectedId || !needle || row.label.toLowerCase().includes(needle));
}

export function selectedTarget(choices: readonly TargetChoice[], selectedId: string): TargetChoice | undefined {
  const matching = choices.filter(row => row.id === selectedId);
  return selectedId && matching.length === 1 ? matching[0] : undefined;
}

// A transient options refresh must not change the selected workspace identity.
// Only fresh, unique target options authorize starting new actions.
export function targetWorkspaceState(
  projectId: string, entityType: WbsActivityType, entityId: string,
  choices: readonly TargetChoice[], optionsCurrent: boolean,
) {
  const target = optionsCurrent ? selectedTarget(choices, entityId) : undefined;
  return {
    scope: projectId && entityId ? { projectId, entityType, entityId } : undefined,
    target,
    confirmed: Boolean(target),
    unavailable: optionsCurrent && Boolean(entityId) && !target,
  };
}

export function visibleTargetDocuments<T extends TargetDocumentRow>(
  rows: readonly T[], search: string, typeId: string, active: 'all' | 'active' | 'archived',
): T[] {
  const needle = search.trim().toLowerCase();
  return rows.filter(row =>
    (!typeId || row.documentTypeId === typeId) &&
    (active === 'all' || row.isActive === (active === 'active')) &&
    (!needle || [row.fileName, row.documentType.documentTypeName,
      row.documentType.documentTypeCode, row.uploadedBy.displayName]
      .some(value => value.toLowerCase().includes(needle))),
  );
}

function validScope(scope: WbsActivityScope): void {
  if (!scope.projectId || !scope.entityId || !isWbsActivityType(scope.entityType))
    throw new Error('Select a WBS or Activity in the current project.');
}

export function makeUploadPlan(scope: WbsActivityScope, documentTypeId: string, files: readonly File[]): UploadPlan {
  validScope(scope);
  if (!documentTypeId || !files.length) throw new Error('Select a document type and at least one file.');
  if (files.some(file => file.size < 1 || !file.name)) throw new Error('Empty documents cannot be uploaded.');
  return Object.freeze({
    scope: Object.freeze({ ...scope }),
    documentTypeId,
    files: Object.freeze([...files]),
  });
}

type IntakeApi = {
  targetOptions(projectId: string): Promise<{ data: TargetSelection }>;
  typeOptions(): Promise<{ data: readonly TypeOption[] }>;
  targetDocuments(projectId: string, type: WbsActivityType, id: string): Promise<{ data: readonly TargetDocumentRow[] }>;
  uploadTargetDocument(projectId: string, type: WbsActivityType, id: string, documentTypeId: string, file: File):
    Promise<{ data: { id: string; documentTypeId: string } }>;
};

// Existing endpoint accepts one file at a time. Never replay an uncertain
// request: a network failure may occur after the server committed it.
export async function executeTargetUploadBatch(
  plan: UploadPlan,
  api: IntakeApi,
  continueBatch: () => boolean,
  onProgress?: (outcomes: readonly FileOutcome[]) => void,
): Promise<BatchOutcome> {
  const { projectId, entityType, entityId } = plan.scope;
  const outcomes: FileOutcome[] = plan.files.map((file, index) => ({ index, fileName: file.name, status: 'not-attempted' }));
  const snapshot = () => outcomes.map(row => ({ ...row }));
  const stop = (reason: string): BatchOutcome => ({ files: snapshot(), reason });
  const notify = () => onProgress?.(snapshot());
  if (!continueBatch()) return stop('Stopped before any upload.');
  try {
    // Re-read all selections and target access; server enforces them again on each write.
    const [options, types] = await Promise.all([api.targetOptions(projectId), api.typeOptions()]);
    if (!selectedTarget(targetChoicesFor(entityType, options.data), entityId))
      return stop('The selected target is no longer available in this project.');
    if (!types.data.some(row => row.id === plan.documentTypeId))
      return stop('The selected document type is no longer available.');
    if (!continueBatch()) return stop('Stopped before any upload.');
    await api.targetDocuments(projectId, entityType, entityId);
  } catch {
    return stop('Unable to confirm current target and document type access. No upload was attempted.');
  }

  for (const [index, file] of plan.files.entries()) {
    if (!continueBatch()) return stop('Stopped before sending remaining files.');
    try {
      const result = await api.uploadTargetDocument(projectId, entityType, entityId, plan.documentTypeId, file);
      if (!result.data.id || result.data.documentTypeId !== plan.documentTypeId)
        throw new Error('Unexpected upload response.');
      outcomes[index] = { index, fileName: file.name, status: 'uploaded', documentId: result.data.id };
    } catch {
      outcomes[index] = { index, fileName: file.name, status: 'unconfirmed' };
      notify();
      return stop('One upload could not be confirmed. Refresh and check the target register before manually selecting any remaining files.');
    }
    notify();
  }
  return { files: snapshot() };
}

export async function executeTargetActivation<T>(
  scope: WbsActivityScope, before: Pick<TargetDocumentRow, 'id' | 'isActive'>,
  api: {
    targetDocuments(projectId: string, type: WbsActivityType, id: string): Promise<{ data: readonly TargetDocumentRow[] }>;
    setTargetDocumentActive(projectId: string, type: WbsActivityType, id: string, documentId: string, active: boolean): Promise<T>;
  },
  stillCurrent: () => boolean,
): Promise<T> {
  validScope(scope);
  const snapshot = { ...scope };
  const documentId = before.id;
  const priorState = before.isActive;
  if (!stillCurrent()) throw new Error('The selected target changed.');
  const rows = (await api.targetDocuments(snapshot.projectId, snapshot.entityType, snapshot.entityId)).data;
  const matching = rows.filter(row => row.id === documentId);
  if (matching.length !== 1 || matching[0]?.isActive !== priorState)
    throw new Error('The document changed or is no longer linked to this target. Refresh before changing its state.');
  if (!stillCurrent()) throw new Error('The selected target changed.');
  return api.setTargetDocumentActive(snapshot.projectId, snapshot.entityType, snapshot.entityId, documentId, !priorState);
}
