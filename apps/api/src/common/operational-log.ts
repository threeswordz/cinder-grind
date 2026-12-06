export type OperationalLogValue = string | number | boolean;
export type OperationalLogFields = Record<string, OperationalLogValue | undefined>;

// Exception names are not trusted log text: custom errors can carry arbitrary
// sensitive values, and accessors must not execute while handling an exception.
const SAFE_ERROR_NAMES = new Set([
  'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError',
  'EvalError', 'AggregateError', 'PrismaClientKnownRequestError',
  'PrismaClientUnknownRequestError', 'PrismaClientRustPanicError',
  'PrismaClientInitializationError', 'PrismaClientValidationError',
]);

export function safeOperationalErrorName(error: unknown): string {
  try {
    if (!(error instanceof Error)) return 'UnknownError';
    let current: object | null = error;
    for (let depth = 0; current && depth < 16; depth++) {
      const descriptor = Object.getOwnPropertyDescriptor(current, 'name');
      if (descriptor) return Object.hasOwn(descriptor, 'value') &&
        typeof descriptor.value === 'string' && SAFE_ERROR_NAMES.has(descriptor.value)
        ? descriptor.value : 'UnknownError';
      current = Object.getPrototypeOf(current) as object | null;
    }
  } catch { /* Invalid exception objects cannot disclose log fields. */ }
  return 'UnknownError';
}

export function safeOperationalPath(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url, 'http://local.invalid').pathname;
  } catch {
    return '';
  }
}

export function buildOperationalEvent(
  event: string,
  fields: OperationalLogFields = {},
  timestamp = new Date().toISOString(),
): Record<string, OperationalLogValue> {
  const compactFields: Record<string, OperationalLogValue> = {};
  for (const key of Object.keys(fields)) {
    // Envelope identity is owned by the logger, never its payload.
    if (key === 'timestamp' || key === 'event' || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const descriptor = Object.getOwnPropertyDescriptor(fields, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) continue;
    const value: unknown = descriptor.value;
    if (typeof value === 'string' || typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value))) {
      Object.defineProperty(compactFields, key, {value, enumerable: true, writable: true, configurable: true});
    }
  }
  return { timestamp, event, ...compactFields };
}

export function serializeOperationalEvent(
  event: string,
  fields: OperationalLogFields = {},
  timestamp?: string,
): string {
  return JSON.stringify(buildOperationalEvent(event, fields, timestamp));
}

export function buildRequestOperationalEvent(input: {
  method?: string | undefined;
  url?: string | undefined;
  statusCode: number;
  durationMs: number;
  correlationId?: string | undefined;
  timestamp?: string | undefined;
}): Record<string, OperationalLogValue> {
  const path = safeOperationalPath(input.url);
  const isLogin = path === '/api/v1/auth/login';
  const fields: OperationalLogFields = {
    method: (input.method ?? '').toUpperCase(),
    path,
    status: input.statusCode,
    durationMs: Math.max(0, Math.round(input.durationMs * 1000) / 1000),
    correlationId: input.correlationId ?? '',
  };
  if (isLogin) fields.outcome = input.statusCode < 400 ? 'success' : 'failure';

  return buildOperationalEvent(
    isLogin ? 'auth.login' : 'http.request',
    fields,
    input.timestamp,
  );
}

export function startupFailureReason(error: unknown): string {
  let message = '';
  try {
    if (error instanceof Error) {
      const descriptor = Object.getOwnPropertyDescriptor(error, 'message');
      if (descriptor && Object.hasOwn(descriptor, 'value') && typeof descriptor.value === 'string') {
        message = descriptor.value;
      }
    }
  } catch { /* Invalid exception objects cannot interrupt startup failure reporting. */ }
  if (
    message.includes('Production document storage sentinel is missing') ||
    message.includes('Production document storage sentinel is invalid') ||
    message.includes('STORAGE_ROOT must exist and be writable')
  ) {
    return 'storage_sentinel_missing_or_invalid';
  }
  if (message.includes('WEB_ORIGIN must use HTTPS')) {
    return 'web_origin_requires_https';
  }
  return 'startup_failed';
}
