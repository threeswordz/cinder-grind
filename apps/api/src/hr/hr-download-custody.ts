/** Retain only the plaintext buffer from the successfully committed transaction.
 * A retry replaces and erases the previous attempt's plaintext. A failed or
 * ambiguous transaction erases every registered buffer before propagating.
 */
export async function withHrDownloadCustody<T extends { bytes: Uint8Array }>(
  run: (register: (bytes: T['bytes']) => void) => Promise<T>,
): Promise<T> {
  let retained: T['bytes'] | undefined;
  try {
    const result = await run(bytes => {
      if (retained && retained !== bytes) retained.fill(0);
      retained = bytes;
    });
    if (!retained || result.bytes !== retained) {
      result.bytes.fill(0);
      throw new Error('HR_DOWNLOAD_CUSTODY_MISMATCH');
    }
    retained = undefined;
    return result;
  } finally {
    retained?.fill(0);
  }
}
