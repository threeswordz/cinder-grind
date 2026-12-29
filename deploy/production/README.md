# Construction ERP — V1.0 Production Deployment Baseline

This directory implements the V1.0-A provider-neutral Production environment/deployment baseline under AC-V10-001–008.

It adds no mandatory paid service. The reference topology is:

```text
Browser
  |
HTTPS
  v
Open-source reverse proxy / static web server
  |                         |
  | /api/*                  | web assets
  v                         v
NestJS API              apps/web/dist
  |
  +--> PostgreSQL
  +--> configured Documents storage
```

The included Caddy file is an example open-source HTTPS boundary, not a hosting-provider commitment. An equivalent approved open-source reverse proxy may be used.

## 1. Production environment contract

Use `.env.example` only as a template. Real Production values, especially `DATABASE_URL`, must be supplied outside Git through a protected host/process-manager environment file or equivalent secret mechanism. The deployment scripts parse this as data with Node's `.env` parser; they do **not** shell-source or evaluate file contents, so credentials containing shell metacharacters are preserved as values.

Required critical Production inputs:

- `NODE_ENV=production`
- `RELEASE_COMMIT` — full approved 40-character Git SHA
- `DEPLOYMENT_MODE` — `fresh` or `upgrade`
- `UPGRADE_SITE_OFFLINE_CONFIRMED` — `YES` is mandatory for upgrades and may be set only after public traffic is in maintenance/offline and the active API is stopped; fresh deployments use `NO`
- `RECOVERY_POINT_VERIFIED=YES` — must be changed from the fail-closed template default `NO` only after verification
- `RECOVERY_POINT_REFERENCE` — replace the template placeholder with the real non-secret evidence identifier for the verified pre-migration recovery point; upgrades reject the fresh-empty reference
- `API_HOST` / `API_PORT`
- `WEB_ORIGIN` — HTTPS public browser origin
- `VITE_API_BASE_URL` — `/api/v1` for the preferred same-origin topology
- `DATABASE_URL`
- absolute persistent `STORAGE_ROOT`
- `STORAGE_DEPLOYMENT_ID` — stable non-secret identifier unique to this Production deployment; the mounted Documents volume must carry the matching sentinel identity

The API independently fails fast on unsafe/missing critical Production configuration.

## 2. Exact-release preparation

Check out the exact approved release commit and ensure the working tree is clean.

```bash
git checkout <approved-release-sha>
git rev-parse HEAD
```

Provide a protected environment file:

```bash
cp deploy/production/.env.example /secure/path/construction-erp-production.env
chmod 600 /secure/path/construction-erp-production.env
```

Set `RELEASE_COMMIT` in that file to the exact checked-out SHA. Provision the persistent document directory with permissions for the application account.

**Persistent storage identity is operator-provisioned, never auto-created by deployment.** After independently verifying that the intended persistent volume/filesystem is actually mounted using the host's storage/mount tooling, set a local shell variable to the exact absolute path that you verified. Do not assume `STORAGE_ROOT` from the protected environment file has been exported into the shell:

```bash
verified_storage_root=/srv/construction-erp/documents  # replace with the exact independently verified mount path
verified_storage_deployment_id=production-primary         # unique stable ID for this Production deployment
test -d "$verified_storage_root" && test -w "$verified_storage_root"
printf 'construction-erp-production-storage-v1:%s\n' "$verified_storage_deployment_id" \
  > "$verified_storage_root/.construction-erp-storage-ready"
chmod 600 "$verified_storage_root/.construction-erp-storage-ready"
```

Then confirm that the protected environment file's `STORAGE_ROOT` is exactly the same verified absolute path **and** its `STORAGE_DEPLOYMENT_ID` exactly matches the sentinel identifier before running the deployment scripts. Do not create the sentinel merely because a mountpoint directory exists. If the persistent volume cannot be independently verified, stop the deployment. `prepare-release.sh`, `run-api.sh` and the Production API only **verify** this sentinel; they never create it.

Use an inactive versioned release checkout rather than building over the currently served release. The reference layout is:

```text
/srv/construction-erp/releases/<release-sha>/   # prepared immutable checkout
/srv/construction-erp/current -> releases/<activated-sha>
/srv/construction-erp/documents/                # persistent storage
```

The preparation guard requires the versioned `releases/<commit>` checkout and its sibling `current` symlink as shown above. For upgrades `current` must resolve to a different real versioned directory; an active, dangling, ambiguous, or missing upgrade pointer fails closed. For a fresh deployment a missing pointer is allowed. The operator must independently ensure the active API is stopped, traffic held, and the inactive checkout quiescent; the pointer check is not proof of process inactivity. No other production host layout is admitted by this guard without review.

The Caddy example serves web assets through `current`. For a **Production upgrade**, first place public traffic into an explicit maintenance/offline state and stop the active API. Only then set `DEPLOYMENT_MODE=upgrade` and `UPGRADE_SITE_OFFLINE_CONFIRMED=YES`. Do not set that confirmation merely to satisfy validation. Prepare the new versioned checkout while the site is offline. After all preparation gates pass, atomically switch the `current` pointer using the host's link/rename mechanism, start the new API, restore HTTPS traffic, and run the smoke check. This prevents a new browser bundle being served against the old API/schema during preparation.

Then run:

```bash
PRODUCTION_ENV_FILE=/secure/path/construction-erp-production.env \
  bash deploy/production/prepare-release.sh
```

The preparation gate validates the environment, verifies the exact commit, requires a clean working tree, verifies the deployment-specific persistent Documents storage sentinel, verifies the exact Node.js and pnpm versions declared by the repository, installs the frozen lockfile, generates/validates Prisma, and probes the target PostgreSQL schema before migration. `DEPLOYMENT_MODE=fresh` is accepted only when the target schema contains no base tables; if an existing schema is detected the deployment must use `upgrade` and its recovery/offline safeguards. The gate then audits Production dependencies, runs non-destructive typecheck/build, applies only forward Prisma migrations, and verifies migration status. **It deliberately does not run the repository integration test suite against the Production database.** Full tests must already be green in CI against isolated CI PostgreSQL for the exact release commit. Before `prisma migrate deploy`, the gate also requires `RECOVERY_POINT_VERIFIED=YES` and a non-secret `RECOVERY_POINT_REFERENCE`. For an upgrade this reference must identify the verified matching database + Documents recovery set; for a genuinely fresh empty deployment it documents the verified empty-state recovery point. V1.0-B supplies the full backup/restore/recovery procedure.

## 3. HTTPS / same-origin boundary

The preferred initial Production shape serves the web app and API under one HTTPS origin:

- web: `https://erp.example.com/`
- API: `https://erp.example.com/api/v1`

Build-time `VITE_API_BASE_URL=/api/v1` keeps browser API requests same-origin. An absolute HTTPS API base is accepted only when it uses the same origin as `WEB_ORIGIN`; cross-origin Production browser/API deployment is intentionally rejected while sessions use `SameSite=Lax` cookies. A future cross-site cookie model would require explicit security design and Change Control rather than being enabled implicitly.

`Caddyfile.example` shows an open-source reference. Configure DNS and TLS prerequisites for the chosen environment before exposure. Do not expose the NestJS API directly to the public Internet as a shortcut.

## 4. Start / restart / shutdown

Start the API under the chosen host process supervisor so it receives the protected environment. The provided foreground command is:

```bash
PRODUCTION_ENV_FILE=/secure/path/construction-erp-production.env \
  bash deploy/production/run-api.sh
```

For a service manager:

- **start:** launch the exact prepared release using the command above; API startup independently verifies the persistent storage sentinel and refuses to start if the configured storage volume/path identity is unavailable;
- **document I/O:** Production document reads/writes/removals re-check the storage sentinel so a volume disappearing after startup fails closed instead of silently writing to an underlying host directory;
- **restart:** stop the current API process gracefully, verify it exits, then launch the same approved release/environment;
- **shutdown:** send the process supervisor's normal termination signal and allow NestJS shutdown hooks to run;
- **failed start:** keep the reverse proxy from routing traffic to an unhealthy API, preserve logs, and do not improvise database changes.

The concrete service-manager unit may be systemd, OpenRC, a container supervisor, or equivalent. V1.0-A deliberately does not mandate a hosting provider or paid orchestration service.

### Held XP receiving CHECK worker

The Linux service and socket in `deploy/security` are admission candidates. Keep the socket disabled and `XpHeldRuntimeModule` unmounted pending independent review, restricted runtime admission, and separate deployment authorization. The socket is root-owned and uses the ordinary API's service group. The worker runs under its own unprivileged account, uses the restricted CHECK database login via `LoadCredential`, and reads the verified Documents mount read-only. Only the socket request carries the actor's existing session and CSRF credentials. Configure Documents read/execute access for this UID, including read access to the storage sentinel.

Keep worker settings in the unit's external environment file. Set `XP_CHECK_SIGNER_UID`, `XP_CHECK_API_UID`, `XP_CHECK_DOCUMENTS_ROOT`, `XP_CHECK_STORAGE_DEPLOYMENT_ID`, `XP_CHECK_MAX_DOCUMENT_BYTES`, `XP_CHECK_WRITER_ROLE`, `XP_CHECK_TARGET_ID`, `XP_CHECK_KEY_ID`, and `XP_CHECK_KEY_DIRECTORY` there. The operator supplies `XP_CHECK_WORKER_ENABLED=YES` only at admitted startup. Keep the API, worker, and key operator credentials in separate files. The ordinary API refuses CHECK environment variables.

While CHECK is offline, stage a fresh 32-byte random key as `<key-id>.key` owned by the signer with mode 0600 in its 0700 directory outside Documents and the release tree. The key operator runs `node apps/api/scripts/rotate-xp-check-key.mjs <target-id> <new-key-id> <expected-current-key-id|none>` with the same role, UID and directory settings plus `XP_CHECK_KEY_ADMIN_DATABASE_URL` and the independently verified `XP_CHECK_EXPECTED_DATABASE_SHA256`. Keep the database administrator connection out of the worker. On confirmed activation, update the worker's key ID before restarting CHECK. If the activation result is ambiguous, read back the active key ID through the administrator connection before restarting. After a keyless restore, use a fresh target identifier and fresh key and verify the restored database's fingerprint before first provisioning with `none`. Key IDs may appear in operator receipts. Key bytes must stay in protected custody outside paired recovery archives.

## 5. Post-start smoke

After the HTTPS boundary is active:

```bash
PRODUCTION_ENV_FILE=/secure/path/construction-erp-production.env \
  bash deploy/production/smoke.sh
```

This checks only non-destructive web and health access through HTTPS. Release preparation checks the inactive checkout before preparation, clears only ignored `apps/api/dist`, `apps/api/tsconfig.build.tsbuildinfo`, and `apps/api/tsconfig.tsbuildinfo` after typecheck, rebuilds, rechecks the inactive checkout, stamps the compiled API identity and writes the public `apps/web/dist/release.json` commit/tree marker before migration. The cleanup rejects tracked outputs, unsafe file types/links and cross-device paths; on Linux it also rejects build-path mountpoints. Keep the checkout quiescent; these checks do not establish adversarial filesystem isolation. Use the inactive prepared checkout; a stale marker must not be overwritten (rebuild the inactive release through the governed preparation procedure). The smoke command requires the local marker to match the approved checkout before network access, then compares the served index, marker and every prepared `apps/web/dist/assets` file byte for byte against that checkout. It fails before network access if that bundle is missing, unsafe or over its size limits. It requires API status, database and document storage health, plus the exact compiled API release commit/tree in the live health response, independently of the web marker, and stable Construction ERP application markers. Curl ignores ambient `.curlrc`, allows HTTPS only, follows no redirects, uses a 5-second connection limit and 15-second total limit per request, and applies response-size limits. Confirm the host curl version supports limits for unknown-length responses (8.4 or later). The static marker, index and bundle comparisons are web evidence only. The API health field reports the expected compiled identity but neither check is cryptographic runtime attestation, proof of files outside the prepared bundle or of all API bytes, actual database identity, host readiness or business/UAT acceptance. Business/UAT and final Production go/no-go remain separate gates.

## 6. Deployment failure

If environment validation, dependency installation, build, migration, or startup fails:

1. stop the rollout;
2. record the exact release SHA and failing command;
3. preserve logs;
4. do not use `prisma migrate reset`, ordinary `db push`, or ad-hoc destructive reverse SQL;
5. determine schema compatibility before any application rollback;
6. use V1.0-B backup/restore/recovery procedures when database/storage recovery is required;
7. retest in a non-Production environment before another Production attempt.

## 7. Evidence

Copy `DEPLOYMENT-EVIDENCE-TEMPLATE.md` into the release evidence record and fill it with the exact commit, runtime/tool versions, environment identifier, migration status, build result, HTTPS/reverse-proxy version, process supervisor, smoke result, defects and operator decision.

## 8. Provider-neutral boundary

This package does not select a cloud, VPS, managed database, object store, identity provider, WAF, CDN, monitoring SaaS, Kubernetes platform, or paid process manager. Such choices remain separate owner/Change Control decisions when they create cost or lock-in.

### XP-D01 candidate credential separation

The runtime environment's DATABASE_URL is the restricted application login, not the migration owner. Release preparation requires a separately supplied protected XP_MIGRATION_DATABASE_URL (operator environment only; never place it in the runtime .env). The preparation script passes the owner credential only to migration/status/target checks and the two-client identity check. The API rejects migration credentials and runs the effective-role preflight before listening. The same-database challenge uses a temporary transaction-level advisory lock; different logins, public schema and actual shared database are mandatory. The post-migration role check can HOLD until the separately approved runtime ACL has been reconstructed; do not work around this with owner login or broad grants. No role provisioning is performed by these scripts. This is a candidate technical gate, not authorization to deploy. Recovery-specific ACL reconstruction and runtime data access still need separate evidence.

### Additional candidate startup ACL checks (#590)

The restricted runtime preflight now requires effective table-level SELECT on `hr_departures`, `ledger_entries`, `payment_cheques`, `payment_plan_instalments`, `payment_plans`, `supplier_advance_events` and `supplier_advances`, plus SELECT, INSERT, UPDATE and DELETE on `login_rate_limit_buckets` for rate limiting. Missing tables, missing privileges or grant options cause startup HOLD. These are the minimum login/payment guard dependencies, not a complete ERP ACL inventory or a grant of business permissions. The migration owner and runtime remain distinct. Do not apply CI fixture grants to a retained or Production database; separately approved operator ACL reconstruction and verification are still required.
