export type LoginInput = { email: string; password: string };
export type ValidationError = { field: string; message: string };
export type LoginFieldResult = { ok: true; input: LoginInput } | { ok: false; errors: ValidationError[] };

function ownDataField(body: object, key: string): unknown {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(body, key);
    return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
  } catch { return undefined; }
}

// Read only submitted own data fields. Never accept inherited credentials or
// execute accessors. PostgreSQL text cannot represent a NUL in an email lookup.
export function validateLoginFields(body: unknown): LoginFieldResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, errors: [{ field: 'body', message: 'Request body must be a JSON object.' }] };
  }
  const email = ownDataField(body, 'email');
  const password = ownDataField(body, 'password');
  const errors: ValidationError[] = [];
  if (typeof email !== 'string' || email.length < 3 || email.length > 320 ||
      email.includes('\0') || !/^[^\s@]+@[^\s@]+$/.test(email)) {
    errors.push({ field: 'email', message: 'Enter a valid email address.' });
  }
  if (typeof password !== 'string' || password.length < 1 || password.length > 1024) {
    errors.push({ field: 'password', message: 'Password must be between 1 and 1024 characters.' });
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, input: { email: email as string, password: password as string } };
}
