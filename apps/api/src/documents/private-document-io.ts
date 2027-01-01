import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, unlink, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';

// LOCAL storage operates on regular byte files. Legacy regular files remain
// readable regardless of their existing mode. The operator-managed volume,
// umask and default ACL control read access (including the held CHECK worker).
function unsafe(): Error {
  return Object.assign(new Error('Document storage file is unsafe or changed.'), { code: 'DOCUMENT_FILE_UNSAFE' });
}
function requireFile(stat: BigIntStats): void {
  if (!stat.isFile() || stat.nlink !== 1n || stat.size < 0n ||
      stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw unsafe();
}
function sameObject(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}
function sameSnapshot(a: BigIntStats, b: BigIntStats): boolean {
  return sameObject(a,b) && a.mode === b.mode && a.uid === b.uid &&
    a.gid === b.gid && a.nlink === b.nlink && a.size === b.size &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}

async function openRegular(path: string): Promise<{ handle: FileHandle; before: BigIntStats }> {
  const before = await lstat(path,{bigint:true});
  requireFile(before);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameSnapshot(before,await handle.stat({bigint:true}))) throw unsafe();
    return {handle,before};
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function checkSnapshot(path: string, handle: FileHandle, before: BigIntStats): Promise<void> {
  if (!sameSnapshot(before,await handle.stat({bigint:true})) ||
      !sameSnapshot(before,await lstat(path,{bigint:true}))) throw unsafe();
}

async function readAll(handle: FileHandle, output: Buffer): Promise<void> {
  for (let offset=0; offset<output.length;) {
    const {bytesRead}=await handle.read(output,offset,output.length-offset,offset);
    if (bytesRead === 0) throw unsafe();
    offset += bytesRead;
  }
  const extra=Buffer.alloc(1);
  if ((await handle.read(extra,0,1,output.length)).bytesRead !== 0) throw unsafe();
}

async function writeAll(handle: FileHandle, buffer: Buffer, bytes: number, position: number): Promise<void> {
  for(let offset=0;offset<bytes;){
    const result=await handle.write(buffer,offset,bytes-offset,position+offset);
    if (result.bytesWritten === 0) throw new Error('Unable to persist document bytes.');
    offset += result.bytesWritten;
  }
}

async function syncDirectory(path: string): Promise<void> {
  // The configured volume can itself be an operator-managed symlink to a
  // mount. Sync the opened parent, then recheck the file binding.
  const directory = await open(dirname(path),constants.O_RDONLY | constants.O_DIRECTORY);
  try { await directory.sync(); } finally { await directory.close(); }
}

async function removeOwnedOutput(path: string, owned: BigIntStats): Promise<void> {
  try {
    const found=await lstat(path,{bigint:true});
    if (found.isFile() && sameObject(owned,found)) await unlink(path);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
}

async function createDurableFile(
  target: string, length: number, writer: (handle: FileHandle) => Promise<void>,
): Promise<void> {
  let handle: FileHandle | undefined;
  let owned: BigIntStats | undefined;
  let complete=false;
  try {
    // Ownership is established only by successful O_EXCL open. In particular,
    // an EEXIST error must never cause deletion of somebody else's document.
    // Do not override the operator's read-only access policy with chmod or
    // 0600: the separately provisioned CHECK worker must be able to read
    // evidence. The OS may narrow this mode via umask/default ACL, never
    // grant group/other write or execute access through this create.
    handle=await open(target,constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,0o644);
    owned=await handle.stat({bigint:true});
    requireFile(owned);
    await writer(handle);
    await handle.sync();
    const finished=await handle.stat({bigint:true});
    requireFile(finished);
    if (!sameObject(owned,finished) || finished.size !== BigInt(length) ||
        (finished.mode & 0o7133n) !== 0n || (finished.mode & 0o600n) !== 0o600n || !sameSnapshot(finished,await lstat(target,{bigint:true}))) throw unsafe();
    await handle.close();
    handle=undefined;
    await syncDirectory(target);
    if (!sameSnapshot(finished,await lstat(target,{bigint:true}))) throw unsafe();
    complete=true;
  } finally {
    try { await handle?.close(); }
    finally {
      if (!complete && owned) {
        // Do not unlink a pathname that was replaced with another object.
        // Failure to clean up is secondary to the original storage failure;
        // no successful return or metadata association occurs.
        await removeOwnedOutput(target,owned).catch(()=>undefined);
      }
    }
  }
}

export async function writePrivateDocumentBytes(target: string, bytes: Buffer): Promise<void> {
  await createDurableFile(target,bytes.length,async handle => {
    await writeAll(handle,bytes,bytes.length,0);
  });
}

// Stream from an already validated temporary upload. Never allocate a second
// buffer of the full file size; detect truncation, growth and identity changes
// while copying, and never publish a successful partial destination.
export async function copyPrivateDocumentFile(source: string, target: string): Promise<void> {
  const {handle:input,before}=await openRegular(source);
  const length=Number(before.size);
  const buffer=Buffer.alloc(64*1024);
  let closed = false;
  try {
    await createDurableFile(target,length,async output => {
      for(let offset=0;offset<length;){
        const {bytesRead}=await input.read(buffer,0,Math.min(buffer.length,length-offset),offset);
        if (bytesRead === 0) throw unsafe();
        await writeAll(output,buffer,bytesRead,offset);
        offset+=bytesRead;
      }
      if ((await input.read(buffer,0,1,length)).bytesRead !== 0) throw unsafe();
      await checkSnapshot(source,input,before);
      await input.close();
      closed = true;
    });
  } finally {
    buffer.fill(0);
    if (!closed) await input.close();
  }
}

export async function readRegularDocumentBytes(path: string, maximum = Number.MAX_SAFE_INTEGER): Promise<Buffer> {
  if (!Number.isSafeInteger(maximum) || maximum < 0) throw unsafe();
  const {handle,before}=await openRegular(path);
  let output: Buffer | undefined;
  try {
    const size=Number(before.size);
    if (size>maximum) throw unsafe();
    output=Buffer.alloc(size);
    await readAll(handle,output);
    await checkSnapshot(path,handle,before);
    return output;
  } catch (error) {
    output?.fill(0);
    throw error;
  } finally {
    await handle.close();
  }
}

// Existing rollback semantics are idempotent for a missing document. Only
// ordinary single-link storage objects are eligible; never dereference a link.
export async function removeRegularDocumentFile(path: string): Promise<void> {
  try {
    const before=await lstat(path,{bigint:true});
    requireFile(before);
    if (!sameSnapshot(before,await lstat(path,{bigint:true}))) throw unsafe();
    await unlink(path);
    await syncDirectory(path);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
}
