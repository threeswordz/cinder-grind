import { constants } from 'node:fs';
import { open, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { checkUuid } from './xp-check-key-file.mjs';
import { strictEvidenceJson } from './sec-r7-strict-json.mjs';

const sessionToken = /^[A-Za-z0-9_-]{43}$/;
const storageKey = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function hold() { throw new Error('XP_CHECK_WORKER_HOLD'); }

function hasFields(value, names) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}

export async function readCheckRequest(input) {
  const chunks = [];
  let size = 0;
  let bytes;
  try {
    for await (const chunk of input) {
      if (!Buffer.isBuffer(chunk)) hold();
      chunks.push(chunk);
      size += chunk.length;
      if (size > 8192) hold();
    }
    bytes = Buffer.concat(chunks, size);
    let value;
    try { value = strictEvidenceJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes), 8192); }
    catch { hold(); }
    if (!hasFields(value, ['companyId', 'sessionToken', 'csrfToken', 'childId', 'command']) ||
        !hasFields(value.command, ['requestKey', 'expectedRootVersion', 'reason'])) hold();
    const { companyId, childId, csrfToken, sessionToken: token, command } = value;
    if (![companyId, childId, command.requestKey].every(v => typeof v === 'string' && checkUuid.test(v)) ||
        ![csrfToken, token].every(v => typeof v === 'string' && v.length === 43 && sessionToken.test(v)) ||
        !Number.isInteger(command.expectedRootVersion) || command.expectedRootVersion < 1 ||
        command.expectedRootVersion > 2147483647 || typeof command.reason !== 'string' ||
        !command.reason.trim() || command.reason.length > 1000) hold();
    return value;
  } finally {
    bytes?.fill(0);
    for (const chunk of chunks) chunk.fill(0);
  }
}

export async function checkEvidenceStorage(root, deploymentId, maxBytes) {
  if (!root || !isAbsolute(root) || await realpath(root) !== resolve(root) ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(deploymentId ?? '') ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 2_000_000_000) hold();
  const sentinel = await readFile(join(root, '.construction-erp-storage-ready'), 'utf8');
  if (sentinel.trim() !== 'construction-erp-production-storage-v1:' + deploymentId) hold();
  return {
    async read(key) {
      if (typeof key !== 'string' || key.length !== 36 || !storageKey.test(key)) hold();
      const file = await open(join(root, key), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > maxBytes) hold();
        const bytes = Buffer.alloc(stat.size + 1);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
          if (bytesRead === 0) break;
          offset += bytesRead;
        }
        if (offset !== stat.size) hold();
        return bytes.subarray(0, offset);
      } finally {
        await file.close();
      }
    },
  };
}
