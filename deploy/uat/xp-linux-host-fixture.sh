#!/usr/bin/env bash
# Sourced only by the explicitly selected temporary GitHub-hosted test mode.

xp_host_cleanup() {
  if [[ ${xp_host_units_installed:-false} == true ]]; then
    sudo -n systemctl stop construction-erp-xp-check.socket 'construction-erp-xp-check@*.service' || true
    sudo -n rm -f /run/systemd/system/{construction-erp-xp-check.socket,construction-erp-xp-check@.service}
    sudo -n rm -f /run/systemd/system/construction-erp-xp-check@.service.d/90-xp-fixture.conf
    sudo -n rmdir /run/systemd/system/construction-erp-xp-check@.service.d || true
    sudo -n systemctl daemon-reload
  fi
  if [[ ${xp_host_key_owned:-false} == true ]]; then
    sudo -n chown -R -- "$(id -u):$(id -g)" "$tmp/worker-key" "$tmp/worker-credentials"
  fi
}

run_xp_host_fixture() {
  [[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
  [[ "$repo" == /opt/construction-erp-xp-proof && "$(ps -p 1 -o comm=)" == systemd ]]
  [[ "$(id -u)" -ne 0 && "$tmp" == /opt/construction-erp-xp-proof-fixtures/erp-xp-positive.* ]]
  local unit_root=/run/systemd/system socket=/run/construction-erp-xp-check.sock
  local api_uid api_gid signer_uid socket_gid node_path env_file
  api_uid=$(id -u)
  api_gid=$(id -g)
  node_path=$(command -v node)
  [[ "$node_path" == /opt/* ]]
  ! getent group construction-erp-api >/dev/null
  ! getent passwd construction-erp-check >/dev/null
  sudo -n test ! -e "$socket"
  sudo -n test ! -e "$unit_root/construction-erp-xp-check@.service.d"
  ! systemctl cat construction-erp-xp-check.socket >/dev/null 2>&1
  ! systemctl cat construction-erp-xp-check@.service >/dev/null 2>&1
  sudo -n groupadd --system construction-erp-api
  sudo -n useradd --system --user-group --no-create-home --shell /usr/sbin/nologin construction-erp-check
  signer_uid=$(id -u construction-erp-check)
  socket_gid=$(getent group construction-erp-api | cut -d: -f3)
  [[ "$signer_uid" -ne "$api_uid" && "$signer_uid" -ne 0 ]]

  # Permit the signer to reach the Documents mount, while the database,
  # signing key, and credential paths retain private ownership and modes.
  chmod 0711 "$tmp"
  sudo -n chgrp construction-erp-api "$tmp/documents" "$tmp/documents/.construction-erp-storage-ready"
  chmod 2750 "$tmp/documents"
  chmod 0640 "$tmp/documents/.construction-erp-storage-ready"
  xp_host_key_owned=true
  sudo -n chown -R construction-erp-check:construction-erp-check "$tmp/worker-key"
  sudo -n chown -R root:root "$tmp/worker-credentials"
  env_file="$tmp/systemd-worker.env"
  (
    umask 077
    cat > "$env_file" <<EOF
XP_CHECK_WORKER_ENABLED=YES
XP_CHECK_SIGNER_UID=$signer_uid
XP_CHECK_API_UID=$api_uid
XP_CHECK_KEY_DIRECTORY=$tmp/worker-key
XP_CHECK_KEY_ID=$XP_CHECK_KEY_ID
XP_CHECK_TARGET_ID=$XP_CHECK_TARGET_ID
XP_CHECK_WRITER_ROLE=xp_fixture_check_writer
XP_CHECK_DOCUMENTS_ROOT=$STORAGE_ROOT
XP_CHECK_STORAGE_DEPLOYMENT_ID=xp-fixture
XP_CHECK_MAX_DOCUMENT_BYTES=26214400
EOF
  )
  xp_host_units_installed=true
  sudo -n install -m 0644 "$repo/deploy/security/construction-erp-xp-check.socket" "$unit_root/"
  sudo -n install -m 0644 "$repo/deploy/security/construction-erp-xp-check@.service" "$unit_root/"
  sudo -n install -d -m 0755 "$unit_root/construction-erp-xp-check@.service.d"
  sudo -n tee "$unit_root/construction-erp-xp-check@.service.d/90-xp-fixture.conf" >/dev/null <<EOF
[Service]
WorkingDirectory=$repo
SupplementaryGroups=construction-erp-api
EnvironmentFile=
EnvironmentFile=$env_file
LoadCredential=
LoadCredential=database-url:$tmp/worker-credentials/database-url
ExecStart=
ExecStart=$node_path $repo/deploy/security/xp-check-worker.mjs
EOF
  sudo -n systemctl daemon-reload
  sudo -n systemctl start construction-erp-xp-check.socket
  [[ -S "$socket" && "$(stat -c '%u:%g:%a' "$socket")" == "0:$socket_gid:660" ]]

  export XP_TEST_HOST_SIGNER_UID="$signer_uid"
  export XP_TEST_HOST_KEY_PATH="$tmp/worker-key/$XP_CHECK_KEY_ID.key"
  export XP_TEST_HOST_CREDENTIAL_PATH="$tmp/worker-credentials/database-url"
  (
    umask 0027
    unset XP_TEST_WRITER_DATABASE_URL XP_CHECK_KEY_FILE XP_CHECK_BAD_KEY_FILE XP_CHECK_KEY_ID XP_CHECK_TARGET_ID
    sudo -n --preserve-env=NODE_ENV,DATABASE_URL,STORAGE_ROOT,XP_TEST_IDENTITY,XP_TEST_RUNTIME_DATABASE_URL,XP_TEST_SIGNED_CHECK_ONLY,XP_TEST_ISOLATED_CHECK_WORKER,XP_TEST_HOST_SIGNER_UID,XP_TEST_HOST_KEY_PATH,XP_TEST_HOST_CREDENTIAL_PATH \
      setpriv --reuid "$api_uid" --regid "$api_gid" --groups "$socket_gid" \
      --no-new-privs --bounding-set=-all "$node_path" --test dist/inventory/xp-disposable-positive.integration.spec.js
  )
}
