// Shared owned-fixture guard; no database connection or write.
import {isIP} from 'node:net';
const identityPattern = /^[0-9a-f]{32}$/u;
export function requireFixtureUrl(raw, identity) {
  const url = new URL(raw);
  if (!identityPattern.test(identity) || url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1'
      || !url.port || !url.username || !url.password || url.pathname !== `/data_intake_${identity}`
      || url.hash || (url.search !== '' && url.search !== '?schema=public')) {
    throw Error('DISPOSABLE_DATABASE_REQUIRED');
  }
}

export async function isDataIntakeFixture(tx, identity) {
  const [proof] = await tx.$queryRaw`
    SELECT current_database() AS db, host(inet_server_addr()) AS address,
           current_setting('data_intake_fixture.identity', true) AS identity,
           current_setting('data_intake_fixture.podman_address', true) AS podman_address
  `;
  if (!proof || typeof identity !== 'string' || !identityPattern.test(identity) ||
      proof.db !== `data_intake_${identity}` || proof.identity !== identity) return false;
  const pinned = process.env.DATA_INTAKE_PODMAN_SERVER_ADDR;
  if (pinned === undefined) return proof.address === '127.0.0.1';
  // Explicit Podman fixture only: require independently inspected private IPv4
  // and an exact marker installed in the newly owned database.
  const privateAddress = isIP(pinned) === 4 && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(pinned);
  return privateAddress && proof.address === pinned && proof.podman_address === pinned;
}
