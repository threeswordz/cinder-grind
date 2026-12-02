import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const checkUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

function contains(root, path) {
  const suffix = relative(root, path);
  return suffix === '' || (suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix));
}

export async function readXpCheckKey({ directory, documentsRoot, keyId, signerUid, apiUid }) {
  if (!directory || !documentsRoot || !isAbsolute(directory) || !isAbsolute(documentsRoot) ||
      !checkUuid.test(keyId) || !Number.isSafeInteger(signerUid) || signerUid <= 0 ||
      !Number.isSafeInteger(apiUid) || apiUid <= 0 || signerUid === apiUid) {
    throw new Error('XP_CHECK_KEY_FILE_HOLD');
  }
  const keyDirectory = resolve(directory);
  const documents = await realpath(documentsRoot);
  const repo = await realpath(repositoryRoot);
  if (await realpath(keyDirectory) !== keyDirectory ||
      [repo, documents].some(root => contains(root, keyDirectory) || contains(keyDirectory, root))) {
    throw new Error('XP_CHECK_KEY_FILE_HOLD');
  }
  const dir = await lstat(keyDirectory);
  if (!dir.isDirectory() || dir.uid !== signerUid || (dir.mode & 0o777) !== 0o700 ||
      !constants.O_NOFOLLOW || !constants.O_NONBLOCK) {
    throw new Error('XP_CHECK_KEY_FILE_HOLD');
  }
  const file = await open(join(keyDirectory, keyId + '.key'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== signerUid || stat.nlink !== 1 ||
        (stat.mode & 0o777) !== 0o600 || stat.size !== 32) {
      throw new Error('XP_CHECK_KEY_FILE_HOLD');
    }
    const key = Buffer.alloc(33);
    try {
      if ((await file.read(key, 0, key.length, 0)).bytesRead !== 32) {
        throw new Error('XP_CHECK_KEY_FILE_HOLD');
      }
      return Buffer.from(key.subarray(0, 32));
    } finally {
      key.fill(0);
    }
  } finally {
    await file.close();
  }
}
