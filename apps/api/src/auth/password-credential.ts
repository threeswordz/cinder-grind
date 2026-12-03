import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const N = 131072, R = 8, P = 1, KEY_BYTES = 32, SALT_BYTES = 16;
const PREFIX = `scrypt$${N}$${R}$${P}$`;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_BYTES, { N, r: R, p: P, maxmem: 256 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error); else resolve(key);
    });
  });
}

export function parseCredential(value: string): { salt: Buffer; key: Buffer } | null {
  if (typeof value !== 'string' || !value.startsWith(PREFIX)) return null;
  const parts = value.slice(PREFIX.length).split('$');
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]{22}$/.test(parts[0] ?? '') || !/^[A-Za-z0-9_-]{43}$/.test(parts[1] ?? '')) return null;
  const salt = Buffer.from(parts[0]!, 'base64url'), key = Buffer.from(parts[1]!, 'base64url');
  if (salt.length !== SALT_BYTES || key.length !== KEY_BYTES || salt.toString('base64url') !== parts[0] || key.toString('base64url') !== parts[1]) {
    salt.fill(0); key.fill(0); return null;
  }
  return { salt, key };
}

export async function hashCredential(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  let key: Buffer | undefined;
  try { key = await derive(password, salt); return PREFIX + salt.toString('base64url') + '$' + key.toString('base64url'); }
  finally { salt.fill(0); key?.fill(0); }
}

export async function consumeCredentialCost(password: string): Promise<void> {
  const salt = Buffer.alloc(SALT_BYTES);
  try { const key = await derive(password, salt); key.fill(0); } finally { salt.fill(0); }
}

export async function verifyCredential(password: string, stored: string): Promise<boolean> {
  const record = parseCredential(stored);
  if (!record) { await consumeCredentialCost(password); return false; }
  let actual: Buffer | undefined;
  try { actual = await derive(password, record.salt); return timingSafeEqual(actual, record.key); }
  finally { record.salt.fill(0); record.key.fill(0); actual?.fill(0); }
}
