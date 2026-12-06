// A role-denial probe must exercise an authenticated actor, not a missing session.
export function matchesRoleProbeStatus(outcome, status) {
  if (!Number.isInteger(status)) return false;
  switch (outcome) {
    case 'ALLOW': return [200, 201, 204].includes(status);
    case 'DENY_AUTH': return [403, 404].includes(status);
    case 'DENY_POLICY': return [403, 409].includes(status);
    default: return false;
  }
}
