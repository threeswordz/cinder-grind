type Scope = {companyId: string; projectId: string; paymentId: string};
export type CancellationInput = Scope & {reason: string; expectedReviewPin: string};
export type CancellationCommand = Readonly<CancellationInput & {actionKey: string}>;
type Entry = Readonly<{command: CancellationCommand; sending: boolean}>;
type Store = {entries: Map<string, Entry>; listeners: Set<() => void>};
type Context = Scope & {
  fresh: boolean;
  paymentState: string | undefined;
  cancelledAt: string | null | undefined;
  permissions: readonly string[];
};
type Receipt = {data: {
  id: string; companyId: string; projectId: string; state: string;
  cancelledAt: string | null; cancellationReason: string | null; reviewPin?: string;
}};
const stores = new WeakMap<object, Store>();
const scopeKey = (scope: Scope) => JSON.stringify([scope.companyId, scope.projectId, scope.paymentId]);
const pinPattern = /^[a-f0-9]{64}$/;
const cancelled = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));

function store(owner: object) {
  let session = stores.get(owner);
  if (!session) {
    session = {entries: new Map(), listeners: new Set()};
    stores.set(owner, session);
  }
  return session;
}

function notify(session: Store) {
  for (const listener of [...session.listeners]) listener();
}

export function subscribeCancellations(owner: object, listener: () => void) {
  const session = store(owner);
  session.listeners.add(listener);
  return () => { session.listeners.delete(listener); };
}

export function pendingCancellation(owner: object, scope: Scope) {
  return stores.get(owner)?.entries.get(scopeKey(scope));
}

export function canRetryCancellation(context: Context) {
  return !!(context.companyId && context.projectId && context.paymentId && context.fresh &&
    context.permissions.includes('finance.payment.view') && context.permissions.includes('finance.payment.cancel') &&
    ((context.paymentState === 'APPROVED' && context.cancelledAt === null) ||
     (context.paymentState === 'CANCELLED' && cancelled(context.cancelledAt))));
}

export function discardCancellation(owner: object, command: CancellationCommand) {
  const session = store(owner);
  const key = scopeKey(command);
  const previous = session.entries.get(key);
  if (previous?.command !== command || previous.sending) return false;
  session.entries.delete(key);
  notify(session);
  return true;
}

export async function sendCancellation<R extends Receipt>(
  owner: object, context: Context, input: CancellationInput | null,
  makeKey: () => string, send: (command: CancellationCommand) => Promise<R>,
): Promise<R> {
  if (!canRetryCancellation(context)) throw new Error('Payment cancellation is unavailable. Reload and check access.');
  const session = store(owner);
  const key = scopeKey(context);
  const previous = session.entries.get(key);
  if (previous?.sending) throw new Error('This cancellation is already being sent.');
  if (input && previous) throw new Error('Resolve the outstanding cancellation before starting another.');
  if (input && (context.paymentState !== 'APPROVED' || scopeKey(input) !== key ||
      !pinPattern.test(input.expectedReviewPin) || !input.reason.trim() || input.reason.trim().length > 5000)) {
    throw new Error('Review the current approved payment and provide a cancellation reason.');
  }
  const command = input
    ? Object.freeze({...input, reason: input.reason.trim(), actionKey: makeKey()})
    : previous?.command;
  if (!command?.actionKey) throw new Error('The original cancellation request is unavailable.');
  session.entries.set(key, Object.freeze({command, sending: true}));
  notify(session);

  let confirmed = false;
  try {
    const result = await send(command);
    const row = result?.data;
    if (!row || row.id !== command.paymentId || row.companyId !== command.companyId ||
        row.projectId !== command.projectId || row.state !== 'CANCELLED' || !cancelled(row.cancelledAt) ||
        row.cancellationReason !== command.reason || !row.reviewPin || !pinPattern.test(row.reviewPin) ||
        row.reviewPin === command.expectedReviewPin) {
      throw new Error('The response did not confirm this cancellation. Refresh or retry the original request.');
    }
    confirmed = true;
    return result;
  } finally {
    if (confirmed) session.entries.delete(key);
    else session.entries.set(key, Object.freeze({command, sending: false}));
    notify(session);
  }
}
