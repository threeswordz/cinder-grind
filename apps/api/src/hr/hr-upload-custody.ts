/** A storage object has already been created. Delete it only when the database
 * definitely rejected this write or returned a receipt for a different object.
 * Unknown/ambiguous transaction errors retain encrypted bytes for reconciliation.
 */
export async function settleHrUploadCustody<T extends { id: string }>(
  attachmentId: string,
  write: () => Promise<T>,
  removeSpeculative: () => Promise<void>,
  confirmedRejection: (error: unknown) => boolean,
): Promise<T> {
  let receipt: T;
  try {
    receipt = await write();
  } catch (error) {
    if (confirmedRejection(error)) await removeSpeculative();
    throw error;
  }
  if (receipt.id !== attachmentId) await removeSpeculative();
  return receipt;
}
