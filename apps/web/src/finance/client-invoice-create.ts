import type { ClientInvoiceDetail, ClientInvoiceLineInput } from '../api/finance';
import { requireClientInvoiceReceipt } from './client-invoice-scope';

type Scope = { companyId: string; projectId: string; userId: string };
type Context = Scope & { active: boolean; permissions: readonly string[] };
type Draft = {
  customerId: string;
  invoiceDate: string;
  dueDate: string | null;
  lines: readonly Readonly<ClientInvoiceLineInput>[];
};
type Command = Readonly<Scope & Draft & { createKey: string }>;
type Entry = Readonly<{ command: Command; sending: boolean }>;
type Store = { entries: Map<string, Entry>; listeners: Set<() => void> };
type Receipt = { data: ClientInvoiceDetail & { createKey: string } };

const stores = new WeakMap<object, Store>();
const keyFor = ({ companyId, projectId, userId }: Scope) => JSON.stringify([companyId, projectId, userId]);

function storeFor(owner: object): Store {
  let store = stores.get(owner);
  if (!store) {
    store = { entries: new Map(), listeners: new Set() };
    stores.set(owner, store);
  }
  return store;
}

function notify(store: Store) {
  for (const listener of [...store.listeners]) listener();
}

export function subscribeClientInvoiceCreates(owner: object, listener: () => void) {
  const { listeners } = storeFor(owner);
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function pendingClientInvoiceCreate(owner: object, scope: Scope) {
  return stores.get(owner)?.entries.get(keyFor(scope));
}

export function canSendClientInvoiceCreate(context: Context) {
  return !!(context.companyId && context.projectId && context.userId && context.active &&
    context.permissions.includes('finance.client_invoice.view') &&
    context.permissions.includes('finance.client_invoice.create'));
}

export function discardClientInvoiceCreate(owner: object, command: Command) {
  const store = storeFor(owner);
  const key = keyFor(command);
  const current = store.entries.get(key);
  if (current?.command !== command || current.sending) return false;
  store.entries.delete(key);
  notify(store);
  return true;
}

export async function sendClientInvoiceCreate(
  owner: object,
  context: Context,
  draft: Draft | null,
  makeKey: () => string,
  send: (command: Command) => Promise<Receipt>,
) {
  if (!canSendClientInvoiceCreate(context)) throw Error('Client Invoice creation requires current Project access and permission.');
  const store = storeFor(owner);
  const key = keyFor(context);
  const previous = store.entries.get(key);
  if (previous?.sending) throw Error('This Client Invoice creation request is already being sent.');
  if (draft && previous) throw Error('Resolve the outstanding Client Invoice creation before starting another.');

  const command = draft ? Object.freeze({
    companyId: context.companyId, projectId: context.projectId, userId: context.userId,
    ...draft,
    lines: Object.freeze(draft.lines.map(line => Object.freeze({ ...line }))),
    createKey: makeKey(),
  }) : previous?.command;
  if (!command?.createKey) throw Error('The original Client Invoice creation request is unavailable.');

  store.entries.set(key, Object.freeze({ command, sending: true }));
  notify(store);
  let confirmed = false;
  try {
    const result = await send(command);
    const row = result?.data;
    if (row?.createKey !== command.createKey || row.createdBy?.id !== command.userId) {
      throw Error('The response did not confirm this Client Invoice creation.');
    }
    requireClientInvoiceReceipt(result, { ...row, companyId: command.companyId, projectId: command.projectId, customerId: command.customerId });
    confirmed = true;
    return result;
  } finally {
    if (confirmed) store.entries.delete(key);
    else store.entries.set(key, Object.freeze({ command, sending: false }));
    notify(store);
  }
}
