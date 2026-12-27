import { Prisma } from '@prisma/client';

/**
 * PM13 material and work-method changes. Each request is an append-only chain
 * of audit events. It records and routes a proposal; it never changes a budget,
 * purchase order, usage plan, schedule or Project Variation.
 */
export const SITE_CHANGE_ENTITY = 'SITE_CHANGE_REQUEST';
export const SITE_CHANGE_ACTIONS = ['SUBMIT', 'REVISE', 'DECIDE', 'WITHDRAW'] as const;
export type SiteChangeStage = 'PROJECT' | 'PURCHASING' | 'BUDGET' | 'FINANCE';
export const STAGE_ROLE: Record<SiteChangeStage, string> = {
  PROJECT: 'PROJECT_MANAGER',
  PURCHASING: 'PROCUREMENT_OFFICER',
  BUDGET: 'MANAGEMENT',
  FINANCE: 'FINANCE_MANAGER',
};
export const SITE_CHANGE_PREPARER = 'PROJECT_MANAGER';
// A role says whose turn it is; it never gives the action. These do, and no role holds them until the Owner decides.
export const SITE_CHANGE_PREPARE = 'projects.site_change.prepare';
export const SITE_CHANGE_REVIEW = 'projects.site_change.review';

type Side = { specification: string; quantity: string | null; unitPrice: string | null };
export type SiteChangeInput = {
  kind: 'MATERIAL' | 'WORK_METHOD';
  title: string;
  reason: string;
  before: Side;
  after: Side;
  unit: string | null;
  costDifference: string;
  scopeChange: boolean;
  safetyImpact: boolean;
  exceedsPlan: boolean;
  projectVariation: boolean;
  scheduleImpactDays: number;
  scheduleImpact: string;
  documentIds: string[];
};
export type SiteChangeEvidence = { id: string; checksum: string };
export type SiteChangeContent = Omit<SiteChangeInput, 'documentIds'> & { evidence: SiteChangeEvidence[] };
export type SiteChangeEvent = {
  id: string; action: string; actorUserId: string; occurredAt: Date; newValues: unknown;
};
export type SiteChangeDecision = {
  version: number; stage: SiteChangeStage; decision: 'APPROVE' | 'RETURN';
  note: string | null; userId: string; at: string;
};
export type SiteChangeState = {
  id: string; projectId: string; latestEventId: string; version: number;
  content: SiteChangeContent; status: 'PENDING' | 'RETURNED' | 'APPROVED' | 'WITHDRAWN';
  stages: SiteChangeStage[]; waiting: SiteChangeStage[];
  submittedAt: string; preparerIds: string[]; decisions: SiteChangeDecision[];
  versions: { version: number; userId: string; at: string; content: SiteChangeContent }[];
};

/**
 * Saved on every event so the database can find what is waiting without
 * rebuilding each request. Replay refuses a value the rules do not produce.
 */
export type SiteChangeResult = Pick<SiteChangeState, 'version' | 'status' | 'waiting'>;
export const siteChangeResult = ({ version, status, waiting }: SiteChangeState): SiteChangeResult => ({ version, status, waiting });

export class SiteChangeInputError extends Error {
  constructor(readonly field: string, message: string) { super(message); }
}
const bad = (field: string, message: string): never => { throw new SiteChangeInputError(field, message); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const AMOUNT = /^(?:0|[1-9]\d{0,13})(?:\.\d{1,4})?$/;
const MONEY = /^-?(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/;

function object(value: unknown, field: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return bad(field, 'Must be an object.');
  const unknown = Object.keys(value).find((key) => !keys.includes(key));
  if (unknown) return bad(field + '.' + unknown, 'Is not accepted.');
  return value as Record<string, unknown>;
}
function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    return bad(field, 'Must be between 1 and ' + max + ' characters.');
  }
  return value.trim();
}
const flag = (value: unknown, field: string): boolean =>
  typeof value === 'boolean' ? value : bad(field, 'Must be true or false.');
const amount = (value: unknown, field: string): string | null =>
  value === null || value === undefined ? null
    : typeof value === 'string' && AMOUNT.test(value) ? value
      : bad(field, 'Use a positive number with up to 4 decimals.');
function side(value: unknown, field: string): Side {
  const row = object(value, field, ['specification', 'quantity', 'unitPrice']);
  return {
    specification: text(row.specification, field + '.specification', 2000),
    quantity: amount(row.quantity, field + '.quantity'),
    unitPrice: amount(row.unitPrice, field + '.unitPrice'),
  };
}

export function parseSiteChange(body: unknown): SiteChangeInput {
  const input = object(body, 'change', [
    'kind', 'title', 'reason', 'before', 'after', 'unit', 'costDifference', 'scopeChange', 'safetyImpact',
    'exceedsPlan', 'projectVariation', 'scheduleImpactDays', 'scheduleImpact', 'documentIds',
  ]);
  const kind = input.kind === 'MATERIAL' || input.kind === 'WORK_METHOD'
    ? input.kind : bad('kind', 'Use MATERIAL or WORK_METHOD.');
  const before = side(input.before, 'before');
  const after = side(input.after, 'after');
  const figures = [before.quantity, before.unitPrice, after.quantity, after.unitPrice];
  const priced = figures.every((value) => value !== null);
  if (!priced && (kind === 'MATERIAL' || figures.some((value) => value !== null))) {
    return bad('before.quantity', 'Enter the old and new quantity and unit price together.');
  }
  const unit = priced ? text(input.unit, 'unit', 30)
    : input.unit === null || input.unit === undefined ? null : bad('unit', 'Needs quantities and prices.');
  let costDifference: string;
  if (priced) {
    // The server owns this figure; a different typed value would hide a cost.
    if (input.costDifference !== undefined && input.costDifference !== null) {
      return bad('costDifference', 'Is calculated from the quantities and prices.');
    }
    const total = (row: Side) => new Prisma.Decimal(row.quantity!).mul(row.unitPrice!);
    // Kept exact, never rounded: an increase below one satang still needs management and finance.
    const difference = total(after).minus(total(before));
    costDifference = difference.toFixed(Math.max(2, difference.decimalPlaces()));
  } else {
    costDifference = typeof input.costDifference === 'string' && MONEY.test(input.costDifference)
      ? new Prisma.Decimal(input.costDifference).toFixed(2)
      : bad('costDifference', 'Enter an amount in THB; use 0 for no difference.');
  }
  if (new Prisma.Decimal(costDifference).isZero()) costDifference = '0.00';
  const days = input.scheduleImpactDays;
  if (typeof days !== 'number' || !Number.isInteger(days) || Math.abs(days) > 3650) {
    return bad('scheduleImpactDays', 'Must be a whole number of days.');
  }
  const ids = input.documentIds;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 20 ||
    ids.some((id) => typeof id !== 'string' || !UUID.test(id)) || new Set(ids).size !== ids.length) {
    return bad('documentIds', 'Attach 1 to 20 different drawings or photos.');
  }
  const change = {
    kind, title: text(input.title, 'title', 200), reason: text(input.reason, 'reason', 2000),
    before, after, unit, costDifference,
    scopeChange: flag(input.scopeChange, 'scopeChange'),
    safetyImpact: flag(input.safetyImpact, 'safetyImpact'),
    exceedsPlan: flag(input.exceedsPlan, 'exceedsPlan'),
    projectVariation: flag(input.projectVariation, 'projectVariation'),
    scheduleImpactDays: days, scheduleImpact: text(input.scheduleImpact, 'scheduleImpact', 1000),
    documentIds: [...(ids as string[])].sort(),
  } satisfies SiteChangeInput;
  if (!siteChangeStages(change)) {
    return bad('safetyImpact', 'A change with a safety effect needs a competent safety reviewer and management. No safety reviewer is set up in ERP yet, so do not proceed with this change here.');
  }
  return change;
}

/**
 * Who must approve: Owner rules of 26 December 2026 (issue 414, comments 8096062247 and 8096657149).
 * - Material: purchasing. Without a cost increase that is enough.
 * - Any cost increase, or a Project Variation (PM13): management and finance.
 * - Scope change: management.
 * - Work method without cost, scope or safety effect: another Project Manager.
 * - Work method that saves cost: another Project Manager and finance.
 * Every rule that applies counts, so naming a further effect never removes a reviewer.
 * Null means nobody can approve it yet: a safety effect needs a competent safety
 * reviewer, and ERP has no such role.
 */
export function siteChangeStages(content: Pick<SiteChangeContent,
  'kind' | 'costDifference' | 'scopeChange' | 'safetyImpact' | 'projectVariation'>): SiteChangeStage[] | null {
  if (content.safetyImpact) return null;
  const cost = new Prisma.Decimal(content.costDifference);
  const increase = cost.greaterThan(0);
  const methodSaving = content.kind === 'WORK_METHOD' && cost.lessThan(0);
  const stages: SiteChangeStage[] = [
    ...(methodSaving ? ['PROJECT' as const] : []),
    ...(content.kind === 'MATERIAL' ? ['PURCHASING' as const] : []),
    ...(increase || content.scopeChange || content.projectVariation ? ['BUDGET' as const] : []),
    ...(increase || methodSaving || content.projectVariation ? ['FINANCE' as const] : []),
  ];
  return stages.length ? stages : ['PROJECT'];
}

/**
 * Whose approval can be given now. Purchasing, management and finance follow the
 * approved order. The Owner set no order for the Project Manager's approval, so it
 * waits for nobody and nobody waits for it; the change still needs all of them.
 */
function waitingStages(remaining: readonly SiteChangeStage[]): SiteChangeStage[] {
  const next = remaining.find((stage) => stage !== 'PROJECT');
  return [...remaining.filter((stage) => stage === 'PROJECT'), ...(next ? [next] : [])];
}

/** The people who may not decide now: every preparer and this version's reviewers. */
export const siteChangeConflicted = (state: SiteChangeState, userId: string): boolean =>
  state.preparerIds.includes(userId) ||
  state.decisions.some((row) => row.version === state.version && row.userId === userId);

const invalid = (): never => { throw new Error('SITE_CHANGE_HISTORY_INVALID'); };

/** Rebuild one request and refuse any forked, reordered or impossible history. */
export function replaySiteChange(id: string, events: readonly SiteChangeEvent[]): SiteChangeState {
  const values = (event: SiteChangeEvent) =>
    event.newValues && typeof event.newValues === 'object' && !Array.isArray(event.newValues)
      ? event.newValues as Record<string, unknown> : invalid();
  const next = new Map<unknown, SiteChangeEvent>();
  for (const event of events) {
    const parent = values(event).previousEventId;
    if (next.has(parent)) invalid();
    next.set(parent, event);
  }
  let current: SiteChangeState | null = null;
  let parent: string | null = null;
  for (let count = 0; count < events.length; count += 1) {
    const event: SiteChangeEvent = next.get(parent) ?? invalid();
    current = applySiteChange(id, current, event, values(event));
    const saved = values(event).result as Partial<SiteChangeResult> | undefined;
    if (!saved || saved.version !== current.version || saved.status !== current.status ||
      JSON.stringify(saved.waiting) !== JSON.stringify(current.waiting)) invalid();
    parent = event.id;
  }
  return current ?? invalid();
}

/** One step of the rules: the state after this event, or a refusal. */
export function applySiteChange(
  id: string, state: SiteChangeState | null, event: SiteChangeEvent, row: Record<string, unknown>,
): SiteChangeState {
  const at = event.occurredAt.toISOString();
  if (event.action === 'SUBMIT' || event.action === 'REVISE') {
    if ((event.action === 'SUBMIT') !== (state === null)) return invalid();
    if (state && (state.status !== 'RETURNED' || row.projectId !== state.projectId)) return invalid();
    const content = row.content as SiteChangeContent;
    if (!content || typeof row.projectId !== 'string' || !Array.isArray(content.evidence)) return invalid();
    const stages = siteChangeStages(content) ?? invalid();
    const version = (state?.version ?? 0) + 1;
    return {
      id, projectId: row.projectId, latestEventId: event.id, version, content, stages,
      waiting: waitingStages(stages), status: 'PENDING', submittedAt: at,
      preparerIds: [...new Set([...(state?.preparerIds ?? []), event.actorUserId])],
      decisions: state?.decisions ?? [],
      versions: [...(state?.versions ?? []), { version, userId: event.actorUserId, at, content }],
    };
  }
  if (!state || row.projectId !== state.projectId) return invalid();
  if (event.action === 'WITHDRAW') {
    if (state.status !== 'PENDING' && state.status !== 'RETURNED') return invalid();
    return { ...state, status: 'WITHDRAWN', waiting: [], latestEventId: event.id };
  }
  const stage = state.waiting.find((value) => value === row.stage);
  if (event.action !== 'DECIDE' || state.status !== 'PENDING' || !stage ||
    siteChangeConflicted(state, event.actorUserId) ||
    (row.decision !== 'APPROVE' && row.decision !== 'RETURN')) return invalid();
  const done = state.decisions.filter((entry) => entry.version === state.version).map((entry) => entry.stage);
  const waiting = row.decision === 'RETURN' ? []
    : waitingStages(state.stages.filter((value) => value !== stage && !done.includes(value)));
  return {
    ...state, latestEventId: event.id, waiting,
    status: row.decision === 'RETURN' ? 'RETURNED' : waiting.length ? 'PENDING' : 'APPROVED',
    decisions: [...state.decisions, {
      version: state.version, stage, decision: row.decision,
      note: typeof row.note === 'string' ? row.note : null, userId: event.actorUserId, at,
    }],
  };
}
