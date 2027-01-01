# V1.0-B Backup / Restore / Recovery

This package implements the approved V1.0-B baseline under AC-V10-009–016, BR-V10-05–07/15 and D10-07.

## Recovery objectives

Initial approved operating targets:

- RPO: no worse than 24 hours;
- RTO: no worse than 8 hours.

These are operating targets, not contractual SLAs. Meeting the RPO requires scheduling verified recovery-set creation at least every 24 hours. RTO is measured through restore drills and operational evidence.

## Safety model

A recovery set is one logical business-record point containing:

- PostgreSQL custom-format dump;
- complete Documents storage archive;
- manifest with source release, database identity, storage deployment identity, versions, sizes and SHA-256 checksums;
- readiness marker.

The baseline recovery set is intentionally taken while the application is offline / traffic is drained. This avoids cross-store write races between PostgreSQL metadata and Documents bytes.

Recovery artifacts must be stored outside the repository and outside the live Documents root on access-controlled storage. Recovery-root containment is checked on canonical paths, including existing symlinks and `..` aliases, before any backup artifact is created. Scripts use restrictive umask/modes, but host encryption, replication and physical media controls remain operator responsibilities.

No script performs reverse migrations, `prisma migrate reset`, `db push`, database dropping or Production restore automatically.

## 1. Create a consistent recovery set

Prerequisites:

1. stop/drain Production traffic and the active API;
2. verify the intended Production Documents volume is mounted;
3. use the exact deployed release checkout;
4. install compatible `pg_dump`, `psql`, `tar`, Node.js and pnpm tooling;
5. choose an absolute recovery root outside Git and outside `STORAGE_ROOT` on a filesystem supporting same-directory hard links. A completed readiness marker is published exclusively after verification; if sealing is unsupported, capture fails closed rather than publishing a partial READY set.

Example:

```bash
RECOVERY_ROOT=/srv/construction-erp-recovery \
RECOVERY_SITE_OFFLINE_CONFIRMED=YES \
PRODUCTION_ENV_FILE=/etc/construction-erp/production.env \
bash deploy/recovery/create-recovery-set.sh
```

The command fails closed unless the source Documents sentinel matches `STORAGE_DEPLOYMENT_ID`. Native PostgreSQL tooling receives a credential-free connection URL; password authentication is supplied through a temporary mode-`0600` `PGPASSFILE` that is removed on exit, so database passwords are not placed in `pg_dump` / `psql` / `pg_restore` process arguments. Database and Documents artifact SHA-256 values are computed with streaming reads so verification does not require loading large backup files into one Node.js buffer.

A completed set contains:

```text
<recovery-set>/
  database.dump
  documents.tar.gz
  manifest.json
  RECOVERY-SET.READY
```

Verify at any time:

```bash
bash deploy/recovery/verify-recovery-set.sh /srv/construction-erp-recovery/<recovery-set>
```

### Publish the encrypted copy

Run this after verification and **before** any restore drill on the same set. The drill writes its receipt into the set directory, and publication accepts only the four capture files, so a drilled set is refused with `POSTCAPTURE_INPUT_HOLD`.

```bash
node deploy/recovery/postcapture-encrypted-publication.mjs <release-sha> <manifest-sha256> <private-key-file> <source-set> <new-local-encrypted-set> <new-mounted-copy-set> <new-evidence-file> <live-documents-root>
```

- Give every path as an absolute path without symlinks. The paths must not overlap each other and must be outside the checkout.
- The key file holds exactly 32 bytes. The source set is named by its recovery set ID. The source set and its files, the key file, and the parent directories of the key and the three outputs belong to the operator, with no group or other access; those four parents must be separate.
- The three outputs must not exist yet. Nothing is overwritten or retried.
- `POSTCAPTURE_COPY_PUBLISHED` exits 0. `POSTCAPTURE_COPY_PUBLISHED_RPO_HOLD` means the capture is older than 24 hours and exits 1. A failure prints `POSTCAPTURE_<stage>_HOLD` and exits non-zero; keep what was written and inspect it.
- Keep the printed receipt hash, key fingerprint and evidence hash away from this host. They do not prove that the copy is offsite or that it restores.

## 2. Isolated restore drill

For an encrypted paired set, first stage the four authenticated artifacts in a new private directory using `node deploy/recovery/encrypted-paired-recovery-set.mjs decrypt <release-sha> <manifest-sha256> <private-key-file> <encrypted-set> <new-plain-set> <receipt-sha256>`. Use the original recovery set ID as the staging directory's basename. Keep the key outside both sets and pin the receipt and manifest hashes from their independently retained recovery record. `DECRYPTED_PAIRED_SET_STAGED` confirms staging. The restore drill below verifies the staged set and performs the database and Documents restore.

Each drill attempt must have its own private, verified staging directory (with the original recovery set ID as its basename), fresh isolated database and empty isolated Documents root. Retain any earlier receipt with its original attempt; do not delete or overwrite it to repeat a drill. The restore operator rejects an occupied receipt path before native database or target-storage operations, pins the manifest bytes around verification and before receipt publication, and publishes complete mode-`0600` receipt bytes without replacing a destination entry. The staging filesystem must support same-directory hard links; do not bypass a failed publication. Keep the stage under exclusive operator custody with unchanged artifacts for the whole attempt. Only an observed successful operator exit and independently retained evidence hashes count; a receipt alone is not proof of a successful subsequent attempt.

Never point the drill at the source Production database or live Documents path. Database identity is resolved through live PostgreSQL connections using the connected server address, server port and `current_database()`, so hostname/DNS aliases and Prisma `?schema=` changes cannot disguise the source database. Native PostgreSQL tools receive a normalized, credential-free URL with Prisma-only query parameters removed; password authentication is provided only through the protected temporary `PGPASSFILE`. Before `pg_restore`, the target is also checked for database-wide emptiness rather than only the selected Prisma schema. `RESTORE_STORAGE_ROOT` is canonicalized before use and must be disjoint from live `STORAGE_ROOT` in both directions.

Create an empty non-Production PostgreSQL database first. The restore script must also know the Unix account that will actually run the API after restoration so restored Documents are owned and readable by that runtime account. Set `api_runtime_user` below to the existing host account used by your process supervisor. `RESTORE_RUNTIME_UID` and `RESTORE_RUNTIME_GID` are mandatory numeric IDs; if your supervisor uses numeric IDs directly, supply those numeric values instead.

Then run:

```bash
api_runtime_user=replace-with-api-runtime-account

RESTORE_ENVIRONMENT=drill \
RESTORE_DATABASE_URL='postgresql://.../construction_erp_restore?schema=public' \
RESTORE_STORAGE_ROOT=/srv/construction-erp-restore-drill/documents \
RESTORE_RUNTIME_UID="$(id -u "$api_runtime_user")" \
RESTORE_RUNTIME_GID="$(id -g "$api_runtime_user")" \
PRODUCTION_ENV_FILE=/etc/construction-erp/production.env \
bash deploy/recovery/restore-drill.sh /srv/construction-erp-recovery/<recovery-set>
```

Do not substitute the recovery operator's account merely to satisfy the gate. The UID/GID must identify the API runtime account that will read the restored Documents. When the drill is run as root, the script assigns that configured ownership without dereferencing links; when it is run unprivileged, the operator must already be the configured runtime UID/GID. The drill fails closed on an ownership mismatch.

The drill:

1. verifies manifest checksums and archive paths;
2. proves the target PostgreSQL database is empty at database scope, including rejection of other non-system schemas/user objects;
3. restores the database with `pg_restore`;
4. restores the matching Documents archive and enforces the configured API runtime UID/GID ownership;
5. verifies restored Documents ownership before the API is started;
6. runs Prisma migration status;
7. verifies every restored LOCAL Document metadata row against the restored byte size/checksum using streaming SHA-256 reads;
8. records restore duration/evidence.

After the script succeeds, start the API against the restored database/storage and run authenticated non-Production smoke/UAT. CI performs this automatically for the V1.0-B baseline.

## 3. Application-only rollback compatibility

Application-only rollback is deliberately conservative.

From the exact rollback release checkout:

```bash
ROLLBACK_RELEASE_COMMIT=<rollback-sha> \
CURRENT_RELEASE_COMMIT=<currently-deployed-sha> \
PRODUCTION_ENV_FILE=/etc/construction-erp/production.env \
bash deploy/recovery/verify-application-rollback.sh
```

The gate refuses application-only rollback if the tracked Prisma schema differs at all (including comment-only changes), migration files differ, either release lacks an ordinary nonempty schema or valid migration tree/lockfile, or Prisma validation/migration status does not report compatibility. If it fails, use the matching database + Documents recovery set instead. Do not write reverse SQL to force compatibility.

## 4. Production schema/data recovery

When schema/data recovery is required:

1. take the site offline;
2. select and verify the intended recovery set;
3. provision an empty recovery database and empty restore storage path;
4. restore database + matching Documents set together using the documented drill procedure adapted for the approved Production recovery window;
5. verify migration status, document metadata/bytes, authentication and safe read-only business smoke;
6. only then switch the application to the recovered logical set.

The baseline does not automate destructive replacement of an existing Production database/storage. That final cutover remains an explicit operator action so a wrong target cannot be silently overwritten.

## 5. Evidence

Record at minimum:

- recovery set ID and timestamp;
- source release commit;
- PostgreSQL / pg_dump versions;
- database and Documents checksums;
- restore environment;
- restore start/end/duration;
- migration status;
- restored document consistency;
- authenticated smoke result;
- operator conclusion / defects.

Use `deploy/recovery/RECOVERY-EVIDENCE-TEMPLATE.md`.

## 6. Open-source / zero-cost-first

The baseline uses PostgreSQL-native `pg_dump` / `pg_restore`, ordinary filesystem archives, Node.js and shell tooling. No managed backup service, cloud provider or paid storage product is required.

## Empty retained V12 UAT

The Production entry points above must not be repointed at UAT or supplied a fabricated storage sentinel. The bounded [V1.2-C empty-store procedure](../../docs/V1.2-C-EMPTY-RECOVERY.md) uses container clients, explicit zero-file/zero-LOCAL-row evidence and new disposable restore resources. Its separate CI/review gates precede Mac execution; it does not prove uploaded-byte recovery or human acceptance.

### XP-D01 restored runtime admission (candidate; no automatic ACL changes)

Physical restore success is not runtime admission. The existing pg_restore --no-owner --no-privileges procedure intentionally does not reconstitute database or cluster grants. After a separately authorized ACL reconstruction, run the read-only compiled verifier in restore-drill mode with RESTORE_ENVIRONMENT=drill, XP_SOURCE_DATABASE_URL (source login), XP_MIGRATION_DATABASE_URL (restore owner), and DATABASE_URL (restricted restored API login), all supplied through protected operator environment values. The verifier checks actual source/target distinctness by temporary transaction-level lock challenge, same restored database for owner/runtime, distinct authenticated roles, and the effective runtime role preflight. Missing ACLs must HOLD, never use the restore owner as the API login. The existing recovery-set receipt remains physical recovery evidence; it must not be promoted to XP runtime readiness without this separate successful check. Do not use actual Production credentials in disposable tests. This verifier performs no role provisioning, grants, posting or deployment.

The candidate helper `bash deploy/recovery/verify-restored-xp-runtime.sh <recovery-set-dir>` checks the physical drill receipt then invokes the same read-only credential-pair verifier. Physical recovery evidence explicitly records `xpRuntimeRoleAdmission: PENDING_SEPARATE_VERIFICATION`. The physical receipt records the verified manifest SHA-256 and database fingerprint (system identifier, database OID, actual endpoint and name hashed, never raw credentials). The helper rejects missing or changed evidence and checks the fingerprint on the owner connection inside the same transaction as the runtime identity challenge. Metadata access failure or a changed target holds XP recovery; physical-only receipts remain valid for their original limited purpose. A successful helper is not complete business-data or full-runtime certification. No ACL reconstruction is performed by the helper.

The helper's final JSON line is a separate `XP_RESTORED_RUNTIME_PREFLIGHT_PASS` record, bound to the physical receipt SHA-256, recovery manifest SHA-256 and actual restored database fingerprint. Capture it in the protected operator evidence log; the physical receipt is never overwritten. The helper rejects changed receipt/manifest bytes during verification and requires the bounded pair verifier's actual PASS. This is point-in-time catalog/identity proof, not full ERP operation or security admission.
