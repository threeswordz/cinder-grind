// UI preflight for the existing permission-guarded Administration endpoints.
// The server remains authoritative. A fresh list prevents known stale edits,
// but without a conditional server update it cannot eliminate the GET/write race.
export type StatusRecord = {
  id: string;
  entityType: string;
  statusCode: string;
  statusLabel: string;
  sortOrder: number;
  isActive: boolean;
};
export type SettingRecord = { id: string; settingKey: string; settingValue: unknown };
export type StatusDraft = {
  entityType: string;
  statusCode: string;
  statusLabel: string;
  sortOrder: string;
  isActive: boolean;
};
export type StatusWrite =
  | { kind: 'create'; draft: StatusDraft }
  | { kind: 'edit'; before: StatusRecord; draft: StatusDraft };
export type SettingWrite =
  | { kind: 'create'; key: string; json: string }
  | { kind: 'edit'; before: SettingRecord; json: string };
type StatusCreate = Pick<StatusRecord, 'entityType' | 'statusCode' | 'statusLabel' | 'sortOrder'>;
type StatusPatch = Partial<Pick<StatusRecord, 'statusLabel' | 'sortOrder' | 'isActive'>>;
const sensitive = /(password|secret|token|credential|private[_-]?key|api[_-]?key)/i;
const codePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const minOrder = -1_000_000;
const maxOrder = 1_000_000;

export function statusDraft(row: StatusRecord): StatusDraft {
  return {
    entityType: row.entityType, statusCode: row.statusCode,
    statusLabel: row.statusLabel, sortOrder: String(row.sortOrder), isActive: row.isActive,
  };
}

export function newStatusDraft(entityType = 'PROJECT'): StatusDraft {
  return { entityType, statusCode: '', statusLabel: '', sortOrder: '', isActive: true };
}

export function nextStatusOrder(rows: readonly StatusRecord[], entityType: string): number {
  const orders = rows.filter(row => row.entityType === entityType).map(row => row.sortOrder);
  const next = (orders.length ? Math.max(...orders) : 0) + 1;
  if (next > maxOrder) throw new Error('Enter a sort order explicitly; this entity has reached the maximum.');
  return next;
}

function code(input: string, max: number, label: string): string {
  const value = input.trim();
  if (value.length > max || !codePattern.test(value))
    throw new Error(label + ' must use letters, numbers, dots, underscores or hyphens.');
  return value;
}

function labelOf(input: string): string {
  const value = input.trim();
  if (!value || value.length > 150) throw new Error('Status label must contain 1–150 characters.');
  return value;
}

function orderOf(input: string): number {
  const value = input.trim();
  if (!/^[+-]?\d+$/.test(value) || !Number.isInteger(Number(value)) ||
      Number(value) < minOrder || Number(value) > maxOrder)
    throw new Error('Sort order must be an integer from -1000000 to 1000000.');
  return Number(value);
}

export function sameStatus(left: StatusRecord, right: StatusRecord): boolean {
  return left.id === right.id && left.entityType === right.entityType &&
    left.statusCode === right.statusCode && left.statusLabel === right.statusLabel &&
    left.sortOrder === right.sortOrder && left.isActive === right.isActive;
}

export function planStatus(write: StatusWrite, current: readonly StatusRecord[]):
  { kind: 'create'; body: StatusCreate } | { kind: 'edit'; id: string; body: StatusPatch } {
  const draft = write.draft;
  const entityType = code(draft.entityType, 100, 'Entity type');
  const statusCode = code(draft.statusCode, 80, 'Status code');
  const statusLabel = labelOf(draft.statusLabel);
  if (write.kind === 'create') {
    if (current.some(row => row.entityType === entityType && row.statusCode === statusCode))
      throw new Error('This entity and status code already exist. Select the existing definition to edit it.');
    if (!draft.isActive) throw new Error('New status definitions must use the existing active creation workflow.');
    const sortOrder = draft.sortOrder.trim() === '' ? nextStatusOrder(current, entityType) : orderOf(draft.sortOrder);
    return { kind: 'create', body: { entityType, statusCode, statusLabel, sortOrder } };
  }
  const before = write.before;
  if (entityType !== before.entityType || statusCode !== before.statusCode)
    throw new Error('Entity type and status code cannot be changed.');
  const found = current.find(row => row.id === before.id);
  if (!found || !sameStatus(found, before))
    throw new Error('This status changed or is no longer available. Reload it before saving.');
  const sortOrder = orderOf(draft.sortOrder);
  const body: StatusPatch = {};
  if (statusLabel !== before.statusLabel) body.statusLabel = statusLabel;
  if (sortOrder !== before.sortOrder) body.sortOrder = sortOrder;
  if (draft.isActive !== before.isActive) body.isActive = draft.isActive;
  if (Object.keys(body).length === 0) throw new Error('No status changes to save.');
  return { kind: 'edit', id: before.id, body };
}

export async function executeStatusWrite<T>(write: StatusWrite, api: {
  statuses(): Promise<{ data: StatusRecord[] }>;
  createStatus(body: StatusCreate): Promise<T>;
  updateStatus(id: string, body: StatusPatch): Promise<T>;
}): Promise<T> {
  const plan = planStatus(write, (await api.statuses()).data);
  return plan.kind === 'create' ? api.createStatus(plan.body) : api.updateStatus(plan.id, plan.body);
}

export function visibleStatuses(rows: readonly StatusRecord[], entity: string, active: 'all' | 'active' | 'inactive', search: string): StatusRecord[] {
  const needle = search.trim().toLowerCase();
  return rows.filter(row =>
    (!entity || row.entityType === entity) &&
    (active === 'all' || row.isActive === (active === 'active')) &&
    (!needle || [row.entityType, row.statusCode, row.statusLabel].some(value => value.toLowerCase().includes(needle))),
  ).sort((a, b) => a.entityType.localeCompare(b.entityType) ||
    a.sortOrder - b.sortOrder || a.statusCode.localeCompare(b.statusCode));
}

export function settingJson(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? '';
}

// JSON object order has no semantic significance, including PostgreSQL JSONB
// round trips. Compare structure without sorting or mutating user input.
function equalJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b))
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
      a.every((v, i) => equalJson(v, b[i]));
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  const av = a as Record<string, unknown>, bv = b as Record<string, unknown>;
  const keys = Object.keys(av);
  return keys.length === Object.keys(bv).length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(bv, key) && equalJson(av[key], bv[key]));
}

function validateSettingKey(key: string): string {
  if (!/^[a-z][a-z0-9_.-]{0,149}$/.test(key))
    throw new Error('Setting key must use lowercase letters, numbers, dots, underscores or hyphens.');
  if (sensitive.test(key)) throw new Error('Secrets and credentials must not be stored in system settings.');
  return key;
}

function validateJsonTree(value: unknown): void {
  const stack: unknown[] = [value];
  while (stack.length) {
    const item = stack.pop();
    if (typeof item === 'number' && !Number.isFinite(item))
      throw new Error('JSON numbers must be finite.');
    if (Array.isArray(item)) {
      for (const v of item) stack.push(v);
    } else if (item !== null && typeof item === 'object') {
      for (const [key, v] of Object.entries(item)) {
        if (sensitive.test(key)) throw new Error('Secret or credential fields are not allowed.');
        stack.push(v);
      }
    }
  }
}

export function settingValue(json: string): unknown {
  let value: unknown;
  try { value = JSON.parse(json) as unknown; }
  catch { throw new Error('Enter valid JSON.'); }
  if (value === null) throw new Error('A non-null JSON value is required.');
  validateJsonTree(value);
  let serialized: string;
  try { serialized = JSON.stringify(value); }
  catch { throw new Error('Setting JSON is too deeply nested.'); }
  if (serialized.length > 16384) throw new Error('Setting value must be no larger than 16 KB.');
  return value;
}

export function sameSetting(a: SettingRecord, b: SettingRecord): boolean {
  return a.id === b.id && a.settingKey === b.settingKey && equalJson(a.settingValue, b.settingValue);
}

export function planSetting(write: SettingWrite, current: readonly SettingRecord[]):
  { key: string; value: unknown } {
  const key = validateSettingKey(write.kind === 'create' ? write.key : write.before.settingKey);
  const value = settingValue(write.json);
  const found = current.find(row => row.settingKey === key);
  if (write.kind === 'create') {
    if (found) throw new Error('This setting already exists. Select it to edit the current value.');
  } else {
    if (!found || !sameSetting(found, write.before))
      throw new Error('This setting changed or is no longer available. Reload it before saving.');
    if (equalJson(value, found.settingValue)) throw new Error('No setting changes to save.');
  }
  return { key, value };
}

export async function executeSettingWrite<T>(write: SettingWrite, api: {
  systemSettings(): Promise<{ data: SettingRecord[] }>;
  setSystemSetting(key: string, value: unknown): Promise<T>;
}): Promise<T> {
  const plan = planSetting(write, (await api.systemSettings()).data);
  return api.setSystemSetting(plan.key, plan.value);
}

export function visibleSettings(rows: readonly SettingRecord[], search: string): SettingRecord[] {
  const needle = search.trim().toLowerCase();
  return rows.filter(row => row.settingKey.toLowerCase().includes(needle))
    .sort((a, b) => a.settingKey.localeCompare(b.settingKey));
}

export function configurationError(error: unknown): string {
  return error instanceof Error ? error.message : 'Unable to save configuration.';
}
