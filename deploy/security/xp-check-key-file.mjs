import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withPinnedCredentialDirectory } from './xp-check-custody.mjs';

export const checkUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const hold=()=>{throw Error('XP_CHECK_KEY_FILE_HOLD');};

function contains(root, path) {
  const suffix = relative(root, path);
  return suffix === '' || (suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix));
}

export async function readXpCheckKey({ directory, documentsRoot, keyId, signerUid, apiUid }) {
  if (!directory || !documentsRoot || !isAbsolute(directory) || !isAbsolute(documentsRoot) ||
      typeof keyId !== 'string' || !checkUuid.test(keyId) || !Number.isSafeInteger(signerUid) || signerUid <= 0 ||
      !Number.isSafeInteger(apiUid) || apiUid <= 0 || signerUid === apiUid) hold();
  try {
    const keyDirectory = resolve(directory);
    const documents = await realpath(documentsRoot);
    const repo = await realpath(repositoryRoot);
    if ([repo, documents].some(root => contains(root, keyDirectory) || contains(keyDirectory, root))) hold();
    return await withPinnedCredentialDirectory(keyDirectory,
      stat=>stat.uid===BigInt(signerUid)&&(stat.mode&0o7777n)===0o700n,
      read=>read(keyId+'.key',32,stat=>stat.uid===BigInt(signerUid)&&(stat.mode&0o7777n)===0o600n&&stat.size===32n));
  } catch { hold(); }
}
