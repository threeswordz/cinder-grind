import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function randomOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function safeHashEquals(expectedHex: string, candidateValue: string): boolean {
  // Buffer.from(hex) silently truncates at invalid characters. Reject malformed
  // stored credentials before comparison; retain the generated lowercase format.
  if (typeof expectedHex !== 'string' || !/^[0-9a-f]{64}$/.test(expectedHex) ||
      typeof candidateValue !== 'string') return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const candidate = Buffer.from(sha256Hex(candidateValue), 'hex');
  return timingSafeEqual(expected, candidate);
}
