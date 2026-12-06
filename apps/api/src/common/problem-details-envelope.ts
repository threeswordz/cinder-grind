export type HttpExceptionBody = {
  code?: unknown;
  message?: unknown;
  detail?: unknown;
  errors?: unknown;
};

export function safeRequestPath(url: string | undefined): string {
  if (!url) return '';
  try { return new URL(url, 'http://local.invalid').pathname; }
  catch { return ''; }
}

function defaultCode(status: number): string {
  switch (status) {
    case 400: return 'BAD_REQUEST';
    case 401: return 'UNAUTHORIZED';
    case 403: return 'FORBIDDEN';
    case 404: return 'NOT_FOUND';
    case 409: return 'CONFLICT';
    case 422: return 'VALIDATION_ERROR';
    case 503: return 'SERVICE_UNAVAILABLE';
    default: return status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'REQUEST_ERROR';
  }
}

function titleForStatus(status: number): string {
  if (status >= 500) return 'Server error';
  if (status === 404) return 'Not found';
  if (status === 403) return 'Forbidden';
  if (status === 401) return 'Unauthorized';
  if (status === 409) return 'Conflict';
  if (status === 422) return 'Validation failed';
  return 'Request failed';
}

function serverCode(body: HttpExceptionBody): unknown {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(body, 'code');
    return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
  } catch { return undefined; }
}

export function problemDetailsEnvelope(status: number, body: HttpExceptionBody,
  request: { url?: string; correlationId?: string }, fallbackMessage?: string) {
  const serverFailure = status >= 500;
  // Preserve established machine-readable domain codes, not arbitrary server text.
  // Read only a single own data property for server errors, never an accessor.
  const suppliedCode = serverFailure ? serverCode(body) : body.code;
  const code = typeof suppliedCode === 'string' && (!serverFailure || /^[A-Z][A-Z0-9_]{0,95}$/.test(suppliedCode))
    ? suppliedCode : defaultCode(status);
  const detail = serverFailure ? 'An unexpected server error occurred.'
    : typeof body.detail === 'string' ? body.detail
    : typeof body.message === 'string' ? body.message
    : Array.isArray(body.message) ? body.message.filter((item): item is string => typeof item === 'string').join(' ')
    : fallbackMessage;
  return {
    type: `https://construction-erp.local/problems/${code.toLowerCase().replaceAll('_', '-')}`,
    title: titleForStatus(status), status, code, detail,
    instance: safeRequestPath(request.url), correlationId: request.correlationId ?? '',
    ...(!serverFailure && Array.isArray(body.errors) ? { errors: body.errors } : {}),
  };
}
