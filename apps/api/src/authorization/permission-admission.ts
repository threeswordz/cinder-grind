// An explicitly invoked PermissionGuard is never an anonymous admission path.
// Undefined metadata preserves authenticated service-owned dynamic authorization.
export type PermissionAdmission = 'ALLOW' | 'AUTHENTICATION_REQUIRED' | 'PERMISSION_DENIED';

export function permissionAdmission(
  auth: { permissions: readonly string[] } | undefined,
  required: unknown,
  hasEveryPermission: (permissions: readonly string[]) => boolean,
): PermissionAdmission {
  if (!auth) return 'AUTHENTICATION_REQUIRED';
  if (!Array.isArray(auth.permissions)) return 'PERMISSION_DENIED';
  if (required === undefined) return 'ALLOW';
  if (!Array.isArray(required) || required.length === 0) return 'PERMISSION_DENIED';
  for (let i = 0; i < required.length; i++) {
    if (!Object.hasOwn(required, i) || typeof required[i] !== 'string' || !required[i] || required[i].trim() !== required[i]) {
      return 'PERMISSION_DENIED';
    }
  }
  return hasEveryPermission(required) ? 'ALLOW' : 'PERMISSION_DENIED';
}
