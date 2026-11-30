/** Explicit private HR allowlists; not public Employee, Project or Document DTOs. */
export type HrPrivateCategory = 'identity' | 'bank';
export const hrPrivateFields = {
  identity: ['identityNumber', 'passportNumber', 'address', 'contactPhone', 'contactEmail',
    'emergencyContact', 'dateOfBirth', 'workPermitNumber'],
  bank: ['bankName', 'accountNumber', 'accountHolder'],
} as const;

/** Fail closed: a new backend private field must not be silently cached or
 * projected in the UI. A masked endpoint must never emit plaintext. */
export function safeHrPrivateValues(category: HrPrivateCategory, value: unknown, masked: boolean): Record<string, string> {
  const deny = (): never => { throw new Error('Unsafe private HR projection'); };
  if (!value || Array.isArray(value) || typeof value !== 'object' || typeof masked !== 'boolean' ||
      !Object.hasOwn(hrPrivateFields, category)) return deny();
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return deny();
  const allowed = hrPrivateFields[category] as readonly string[];
  const entries: [string, string][] = [];
  // Capture a detached allowlisted snapshot. Never invoke an accessor or retain
  // the original response object after validating it.
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key)) return deny();
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !Object.hasOwn(field, 'value') || typeof field.value !== 'string' ||
        (masked && field.value !== '••••')) return deny();
    entries.push([key, field.value]);
  }
  return Object.fromEntries(entries);
}
