/** Ensure the server-issued HR document cursor describes exactly the displayed page. */
export type DocumentPage = { items: readonly { id: string; version: number }[]; nextCursor: number | null };
export function assertHrDocumentPage(page: DocumentPage, after: number): void {
  if (!Number.isSafeInteger(after) || after < 0 || page.items.length > 100) throw new Error('Invalid HR document page');
  let previous = after;
  const ids = new Set<string>();
  for (const row of page.items) {
    if (!Number.isSafeInteger(row.version) || row.version <= previous || ids.has(row.id)) throw new Error('Invalid HR document page');
    ids.add(row.id);
    previous = row.version;
  }
  // The current API issues a cursor at exactly 100 rows, even when there are no more records.
  // Do not let a malformed short page masquerade as a continuation or hide a newer version.
  if (page.nextCursor !== (page.items.length === 100 ? previous : null)) throw new Error('Invalid HR document page');
}
