import type { CompanySettings } from '../api/admin';

export type CompanyDraft = {
  base: CompanySettings;
  companyCode: string;
  companyName: string;
};

type CompanyPatch = Pick<Partial<CompanySettings>, 'companyCode' | 'companyName' | 'baseCurrencyCode'>;
export type CompanyCommand = { kind: 'identity' | 'currency'; companyId: string; patch: CompanyPatch };

export function companyDraft(source: CompanySettings): CompanyDraft {
  return { base: { ...source }, companyCode: source.companyCode, companyName: source.companyName };
}

export function companyDraftDirty(draft: CompanyDraft): boolean {
  return draft.companyCode !== draft.base.companyCode || draft.companyName !== draft.base.companyName;
}

export function sameCompanySource(left: CompanySettings, right: CompanySettings): boolean {
  return left.id === right.id && left.companyCode === right.companyCode &&
    left.companyName === right.companyName && left.baseCurrencyCode === right.baseCurrencyCode &&
    left.isActive === right.isActive;
}

// Refetch never replaces dirty input for the same Company. A different
// Company cannot inherit any previous Company's draft.
export function reconcileCompanyDraft(previous: CompanyDraft | null, source: CompanySettings): CompanyDraft {
  if (!previous || previous.base.id !== source.id || !companyDraftDirty(previous)) return companyDraft(source);
  return previous;
}

export function companyIdentityError(draft: CompanyDraft): string | null {
  const code = draft.companyCode.trim();
  const name = draft.companyName.trim();
  if (code.length > 50 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(code)) {
    return 'Company code must be 1–50 characters using letters, numbers, dot, underscore or hyphen.';
  }
  if (!name || name.length > 200) return 'Company name must be 1–200 characters.';
  return null;
}

// Existing API supports partial PATCH. Never include identity fields in the
// separate currency action, and never resend unchanged fields.
export function companyCommand(
  kind: CompanyCommand['kind'], source: CompanySettings | undefined,
  draft: CompanyDraft | null, verified: boolean, pending: boolean,
): CompanyCommand | null {
  if (!verified || pending || !source || !draft || !sameCompanySource(draft.base, source)) return null;
  if (kind === 'currency') {
    if (companyDraftDirty(draft) || source.baseCurrencyCode === 'THB') return null;
    return { kind, companyId: source.id, patch: { baseCurrencyCode: 'THB' } };
  }
  if (companyIdentityError(draft)) return null;
  const patch: CompanyPatch = {};
  const companyCode = draft.companyCode.trim();
  const companyName = draft.companyName.trim();
  if (companyCode !== source.companyCode) patch.companyCode = companyCode;
  if (companyName !== source.companyName) patch.companyName = companyName;
  return Object.keys(patch).length ? { kind, companyId: source.id, patch } : null;
}

export function companyReceiptMatches(command: CompanyCommand, result: CompanySettings): boolean {
  return result.id === command.companyId &&
    Object.entries(command.patch).every(([field, value]) => result[field as keyof CompanySettings] === value);
}
