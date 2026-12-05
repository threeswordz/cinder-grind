// Test-only admission. Never turn this into an application runtime-role check.
export const assetFixtureDatabase = 'erp_m4_jai_asset';
const hold = (): never => { throw new Error('JAI_ASSET_DISPOSABLE_DB_ONLY'); };
export function assertAssetFixtureEnvironment(env: Readonly<Record<string, string | undefined>>): void {
  if (env.GITHUB_ACTIONS !== 'true' || env.M4_NON_PRODUCTION_CONFIRMED !== 'YES' ||
      env.NODE_ENV === 'production' || !env.DATABASE_URL) return hold();
  let url: URL;
  try { url = new URL(env.DATABASE_URL); } catch { return hold(); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      url.pathname !== '/' + assetFixtureDatabase || url.hash ||
      [...url.searchParams].some(([key, value]) => key !== 'schema' || value !== 'public') ||
      url.searchParams.getAll('schema').length > 1) return hold();
}
export type AssetFixtureIdentity = {
  database: string; version: string; owner: boolean; sameRole: boolean;
  replication: string; guardEnabled: boolean; companies: number; users: number;
};
export function assertAssetFixtureIdentity(rows: readonly AssetFixtureIdentity[]): void {
  const row = rows[0];
  if (rows.length !== 1 || !row || row.database !== assetFixtureDatabase ||
      row.version !== '170011' || row.owner !== true || row.sameRole !== true ||
      row.replication !== 'origin' || row.guardEnabled !== true ||
      row.companies !== 0 || row.users !== 0) return hold();
}
