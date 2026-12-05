// Internal synthetic master import preflight. Never emits credentials or admits a live target.
import { isIP } from 'node:net';

export type OwnedMasterCreateTarget = Readonly<{ identity: string; companyCode: string; companyId: string }>;
export const ownedMasterCreatePermissions = {
  customer: 'master.customer.manage',
  supplier: 'master.supplier.manage',
  uom: 'master.uom.manage',
  material: 'master.material.manage',
} as const;
export type OwnedMasterFixtureProof = { db: string | null; address: string | null; identity: string | null; podman_address: string | null };

const identityPattern = /^[a-f0-9]{32}$/u;
const companyCodePattern = /^SYN_[A-Z0-9_]{1,46}$/u;
const companyIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

export function ownedMasterFixtureAddress(target: OwnedMasterCreateTarget, env: Readonly<Record<string, string | undefined>>): string | null {
  if (!target || typeof target.identity !== 'string' || !identityPattern.test(target.identity) ||
      typeof target.companyCode !== 'string' || !companyCodePattern.test(target.companyCode) ||
      typeof target.companyId !== 'string' || !companyIdPattern.test(target.companyId) ||
      env.NODE_ENV !== 'test' || env.DATA_INTAKE_CANONICAL_IMPORT_TEST !== 'YES' ||
      env.XP_MIGRATION_DATABASE_URL !== undefined || env.DIRECT_URL !== undefined ||
      !env.DATA_INTAKE_FIXTURE_DATABASE_URL || env.DATABASE_URL !== env.DATA_INTAKE_FIXTURE_DATABASE_URL) return null;
  try {
    const url = new URL(env.DATA_INTAKE_FIXTURE_DATABASE_URL);
    if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || !url.port ||
        !url.username || !url.password || url.pathname !== '/data_intake_' + target.identity ||
        url.hash || (url.search !== '' && url.search !== '?schema=public')) return null;
  } catch { return null; }
  const pinned = env.DATA_INTAKE_PODMAN_SERVER_ADDR;
  if (pinned === undefined) return '127.0.0.1';
  return isIP(pinned) === 4 && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/u.test(pinned) ? pinned : null;
}

export function matchesOwnedMasterFixture(target: OwnedMasterCreateTarget, address: string, proof: readonly OwnedMasterFixtureProof[]): boolean {
  if (proof.length !== 1) return false;
  const row = proof[0];
  return !!row && row.db === 'data_intake_' + target.identity &&
    row.identity === target.identity && row.address === address &&
    (address === '127.0.0.1' || row.podman_address === address);
}
