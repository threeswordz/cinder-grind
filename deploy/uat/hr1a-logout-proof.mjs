// Verify the original session is unusable, not merely that logout acknowledged.
export async function logoutAndVerify(request) {
  let logoutHttpStatus = 'FAILED', revokedSessionHttpStatus = null;
  try { logoutHttpStatus = (await request('/auth/logout', 'POST')).status; }
  catch { return { logoutHttpStatus, revokedSessionHttpStatus, verified: false }; }
  if (logoutHttpStatus !== 204) return { logoutHttpStatus, revokedSessionHttpStatus, verified: false };
  try { revokedSessionHttpStatus = (await request('/auth/me', 'GET')).status; }
  catch { revokedSessionHttpStatus = 'FAILED'; }
  return { logoutHttpStatus, revokedSessionHttpStatus, verified: revokedSessionHttpStatus === 401 };
}
