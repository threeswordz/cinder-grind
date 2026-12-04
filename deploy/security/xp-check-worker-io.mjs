import { checkUuid } from './xp-check-key-file.mjs';
import { strictEvidenceJson } from './sec-r7-strict-json.mjs';

const sessionToken = /^[A-Za-z0-9_-]{43}$/;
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

export {checkEvidenceStorage} from './xp-check-evidence-storage.mjs';
