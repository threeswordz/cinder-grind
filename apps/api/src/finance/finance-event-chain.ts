import type { Prisma } from '@prisma/client';

import type { StoredEvidence } from './finance-step';

// An append-only history kept as audit events. Every reader rebuilds it, and a gap, fork or impossible step is refused, never repaired.
export type ChainRules = Readonly<Record<string, { from: readonly string[]; to: string }>>;
export type ChainEvent = Readonly<{ id: string; action: string; actorUserId: string | null; occurredAt: Date; newValues: Prisma.JsonValue }>;
export type ChainStep = Readonly<{ id: string; version: number; action: string; state: string; actorUserId: string; occurredAt: Date; note: string | null; evidence: StoredEvidence[]; requestKey: string; bodyDigest: string;
  saved: Readonly<Record<string, unknown>> }>;
export type Chain = Readonly<{ state: string; version: number; steps: ChainStep[] }>;

export function replayChain(events: readonly ChainEvent[], rules: ChainRules, broken: () => never): Chain {
  const text = (value: unknown) => typeof value === 'string';
  const rows = events.map(event => ({ event, saved: (event.newValues && typeof event.newValues === 'object' && !Array.isArray(event.newValues) ? event.newValues : broken()) as Record<string, unknown> }))
    .sort((a, b) => Number(a.saved.version) - Number(b.saved.version));
  let state = 'NONE', previous: string | null = null;
  const steps: ChainStep[] = [];
  for (const { event, saved } of rows) {
    const rule = Object.hasOwn(rules, event.action) ? rules[event.action]! : broken();
    if (!rule.from.includes(state) || saved.version !== steps.length + 1 || saved.state !== rule.to || saved.previousEventId !== previous || !event.actorUserId ||
        !text(saved.requestKey) || !text(saved.bodyDigest) || saved.note !== null && !text(saved.note) || !Array.isArray(saved.evidence)) return broken();
    steps.push({ id: event.id, version: steps.length + 1, action: event.action, state: rule.to, actorUserId: event.actorUserId, occurredAt: event.occurredAt, note: saved.note as string | null,
      evidence: saved.evidence as StoredEvidence[], requestKey: saved.requestKey as string, bodyDigest: saved.bodyDigest as string, saved });
    state = rule.to; previous = event.id;
  }
  return { state, version: steps.length, steps };
}
