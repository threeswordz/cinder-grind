/** Test-only boundary. The fixture writes synthetic actors; never admit a retained target. */
export function requireHrRound3DisposableTarget(env: Readonly<Record<string,string|undefined>>): string {
  const raw = env.DATABASE_URL;
  const denied = () => new Error('HR_R3_DISPOSABLE_TARGET_REQUIRED');
  if (env.NODE_ENV !== 'test' || env.ERP_HR_R3_DISPOSABLE_DATABASE_URL !== raw || !raw) throw denied();
  let url: URL;
  try { url = new URL(raw); } catch { throw denied(); }
  if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || !url.port ||
      !url.username || !url.password || url.hash || !/^\/erp_hr_r3_[a-z0-9_]{1,40}$/.test(url.pathname) ||
      (url.search !== '' && url.search !== '?schema=public')) throw denied();
  return url.pathname.slice(1);
}
