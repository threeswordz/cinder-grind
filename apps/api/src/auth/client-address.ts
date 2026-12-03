import { isIP } from 'node:net';

export function canonicalClientAddress(value: string | undefined): string | null {
  if (!value) return null;
  const raw = value.trim();
  const family = isIP(raw);
  if (family === 4) return raw;
  if (family !== 6) return null;
  let canonical: string;
  try { canonical = new URL('http://[' + raw + ']/').hostname.slice(1, -1); }
  catch { return null; }
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  if (!mapped) return canonical;
  const high = parseInt(mapped[1]!, 16), low = parseInt(mapped[2]!, 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

// Preserve the existing single trusted ingress/right-most hop contract.
// Never fall back from an invalid last hop to an earlier client-supplied one.
export function ingressClientAddress(peerValue: string | undefined, forwarded: string | string[] | undefined, trusted: Iterable<string>): string {
  const peer = canonicalClientAddress(peerValue) ?? 'unknown';
  if (peer === 'unknown' || !Array.from(trusted).some(p => canonicalClientAddress(p) === peer)) return peer;
  if (typeof forwarded !== 'string' || forwarded.length > 8192) return peer;
  const last = forwarded.slice(forwarded.lastIndexOf(',') + 1);
  return canonicalClientAddress(last) ?? peer;
}
