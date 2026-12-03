const SENSITIVE_KEY = /(password|token|secret|authorization|cookie|credential)/i;

export function sanitizeAuditValue(value: unknown): unknown {
  return visit(value, new WeakSet<object>());
}

function visit(value: unknown, ancestors: WeakSet<object>): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return Date.prototype.toISOString.call(value);
  // Prisma Bytes may be Uint8Array rather than Buffer; redact raw binary views
  // before object traversal can turn them into enumerable numeric bytes.
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer ||
      value instanceof SharedArrayBuffer) return '[BINARY]';
  if (typeof value !== 'object' || value === null) return undefined;
  if (ancestors.has(value)) throw new Error('AUDIT_PAYLOAD_CYCLE');
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return Array.from({ length: value.length }, (_, index) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor) return null;
        if (!Object.hasOwn(descriptor, 'value')) throw new Error('AUDIT_PAYLOAD_ACCESSOR');
        return visit(descriptor.value, ancestors) ?? null;
      });
    }
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      let sanitized: unknown;
      if (SENSITIVE_KEY.test(key)) sanitized = '[REDACTED]';
      else {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new Error('AUDIT_PAYLOAD_ACCESSOR');
        sanitized = visit(descriptor.value, ancestors);
      }
      // Do not invoke Object.prototype.__proto__ setters or inherited setters.
      if (sanitized !== undefined) Object.defineProperty(result, key, { value: sanitized, enumerable: true, writable: true, configurable: true });
    }
    return result;
  } finally { ancestors.delete(value); }
}
