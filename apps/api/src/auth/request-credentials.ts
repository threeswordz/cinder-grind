// Node normalizes repeated physical headers before guards see request.headers.
// Verify raw header multiplicity where the HTTP adapter provides it.
export function singleCredentialHeader(request: {
  headers: Record<string, string | string[] | undefined>;
  rawHeaders?: readonly string[];
}, name: 'cookie' | 'x-csrf-token' | 'x-forwarded-for'): string | undefined {
  const normalized = request.headers[name];
  if (typeof normalized !== 'string' || !normalized) return undefined;
  const raw = request.rawHeaders;
  if (raw === undefined) return normalized;
  if (!Array.isArray(raw) || raw.length % 2 !== 0) return undefined;
  let count = 0;
  for (let i = 0; i < raw.length; i += 2) {
    const field = raw[i], value = raw[i + 1];
    if (typeof field !== 'string' || typeof value !== 'string') return undefined;
    if (field.toLowerCase() === name) {
      if (++count !== 1 || value !== normalized) return undefined;
    }
  }
  return count === 1 ? normalized : undefined;
}
