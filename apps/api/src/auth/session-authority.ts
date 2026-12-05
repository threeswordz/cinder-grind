type RoleAssignment = {
  companyId: string;
  role: { companyId: string; isActive: boolean; roleCode: string; rolePermissions: readonly { permission: { permissionCode: string } }[] };
};

// Resolve authority only from active role assignments in the authenticated Company.
// A malformed or historical cross-Company assignment must never confer authority.
export function sessionAuthority(companyId: string, assignments: readonly RoleAssignment[]) {
  const roles = assignments.filter(a => a.companyId === companyId && a.role.companyId === companyId && a.role.isActive).map(a => a.role);
  return {
    roleCodes: [...new Set(roles.map(r => r.roleCode))].sort(),
    permissions: [...new Set(roles.flatMap(r => r.rolePermissions.map(p => p.permission.permissionCode)))].sort(),
  };
}
