import { AsyncLocalStorage } from 'node:async_hooks';

// F3-2: who the current HTTP request acts for, so PrismaService can bind the departure cutoff to each commit.
// Code that runs outside an HTTP request has no entry here and is not bound.
export type RequestActor = { companyId: string; userId: string; sessionId: string };
type RequestState = { actor?: RequestActor; exempt: boolean };

const requests = new AsyncLocalStorage<RequestState>();

export const currentRequest = (): Readonly<RequestState> | undefined => requests.getStore();

export function requestContext(_request: unknown, _response: unknown, next: () => void): void {
  requests.run({ exempt: false }, next);
}

export function setRequestActor({ companyId, userId, sessionId }: RequestActor): void {
  const state = requests.getStore();
  if (state) state.actor = { companyId, userId, sessionId };
}

// Only for sign-in, sign-out and the system's own settlement of expired store cover.
export function withoutCutoff<T>(work: () => Promise<T>): Promise<T> {
  const state = requests.getStore();
  return state ? requests.run({ ...state, exempt: true }, work) : work();
}
