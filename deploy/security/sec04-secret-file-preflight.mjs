// SEC04 read-only metadata preflight for the documented external Production env file.
// Does not read credentials, certify TLS, change permissions, or authorize deployment.
import { lstat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function inspectSecretFile(path, expectedUid = process.getuid?.()) {
  const gaps = [];
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) {
    gaps.push('ABSOLUTE_FILE_PATH_REQUIRED');
  }
  if (!Number.isSafeInteger(expectedUid) || expectedUid < 0) {
    gaps.push('EXPECTED_OWNER_UID_REQUIRED');
  }
  if (!gaps.length) {
    let info;
    try {
      info = await lstat(path);
    } catch {
      gaps.push('FILE_METADATA_UNAVAILABLE');
    }
    if (info) {
      if (!info.isFile() || info.isSymbolicLink()) gaps.push('REGULAR_NON_SYMLINK_FILE_REQUIRED');
      if (info.uid !== expectedUid) gaps.push('FILE_OWNER_MISMATCH');
      if (info.nlink !== 1) gaps.push('SINGLE_LINK_REQUIRED');
      // Accept documented 0600 or read-only 0400; reject special, execute,
      // group and other bits. Do not change permissions or read the file.
      if (![0o400, 0o600].includes(info.mode & 0o7777)) gaps.push('OWNER_ONLY_FILE_MODE_REQUIRED');
    }
  }
  return {
    purpose: 'SEC04_SECRET_FILE_METADATA_PREFLIGHT',
    status: gaps.length ? 'METADATA_HOLD' : 'METADATA_CHECK_PASSED',
    gaps,
    contentsRead: false,
    ancestorDirectoryCustodyVerified: false,
    effectiveAclVerified: false,
    actualCredentialValidityVerified: false,
    productionAuthorized: false,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const result = args.length === 2 && args[0] === '--file'
    ? await inspectSecretFile(args[1])
    : { status: 'METADATA_HOLD', gaps: ['USAGE_REQUIRES_FILE_ARGUMENT'], productionAuthorized: false };
  process.stdout.write(JSON.stringify(result) + '\n');
  if (result.status !== 'METADATA_CHECK_PASSED') process.exitCode = 1;
}
