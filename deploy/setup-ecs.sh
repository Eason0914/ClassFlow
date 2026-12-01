#!/usr/bin/env bash
# Idempotent one-time ECS setup script for ClassFlow Cloud on Ubuntu 22.04 + Caddy + Node 22+.
# Coexists safely with /opt/wzry-cup (wzry.service): never touches wzry files or /etc/ssh/sshd_config.
set -euo pipefail

APP_USER="classflow"
APP_DIR="/opt/classflow"
DOMAIN="${CLASSFLOW_DOMAIN:-classflow.asia}"
NODE_BIN="$(command -v node)"

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run as root." >&2
  exit 1
fi

echo "==> Checking prerequisites"
"$NODE_BIN" -e "require('node:sqlite')" >/dev/null
command -v caddy >/dev/null || { echo "caddy not found" >&2; exit 1; }
if ! command -v rsync >/dev/null; then
  apt-get update -qq && apt-get install -y -qq rsync
fi

echo "==> Creating dedicated user & directories ($APP_DIR)"
if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd -r -m -d "$APP_DIR" -s /bin/bash "$APP_USER"
fi
mkdir -p "$APP_DIR"/{current,data,backups,.ssh}
chown -R "$APP_USER:$APP_USER" "$APP_DIR"
chmod 750 "$APP_DIR" "$APP_DIR/data" "$APP_DIR/backups"
chmod 700 "$APP_DIR/.ssh"

if [ -n "${DEPLOY_PUBKEY:-}" ]; then
  touch "$APP_DIR/.ssh/authorized_keys"
  grep -qxF "$DEPLOY_PUBKEY" "$APP_DIR/.ssh/authorized_keys" || echo "$DEPLOY_PUBKEY" >> "$APP_DIR/.ssh/authorized_keys"
  chown "$APP_USER:$APP_USER" "$APP_DIR/.ssh/authorized_keys"
  chmod 600 "$APP_DIR/.ssh/authorized_keys"
  echo "==> Authorized deploy SSH public key for user $APP_USER"
fi

echo "==> Creating /opt/classflow/.env if absent"
if [ ! -f "$APP_DIR/.env" ]; then
  SESSION_SECRET="$(openssl rand -hex 32)"
  INVITE_CODE="${CLASSFLOW_INVITE_CODE:-CF-$(openssl rand -hex 4 | tr '[:lower:]' '[:upper:]')}"
  cat > "$APP_DIR/.env" <<EOF
HOST=127.0.0.1
PORT=3460
TZ=Asia/Shanghai

CLASSFLOW_MULTIUSER=1
CLASSFLOW_DATA_DIR=/opt/classflow/data
CLASSFLOW_MAX_USERS=10
CLASSFLOW_SYNC_INTERVAL_MIN=60

CLASSFLOW_INVITE_CODE=${INVITE_CODE}
CLASSFLOW_SESSION_SECRET=${SESSION_SECRET}

CLASSFLOW_DEFAULT_PROVIDER=openai
OPENAI_BASE_URL=https://api.deepseek.com/v1
OPENAI_MODEL=deepseek-flash
OPENAI_API_KEY=
CLASSFLOW_SHARED_BUDGET_USD=2
EOF
  chown "$APP_USER:$APP_USER" "$APP_DIR/.env"
  chmod 600 "$APP_DIR/.env"
  echo "    Generated $APP_DIR/.env (invite code: $INVITE_CODE)"
fi

echo "==> Configuring restricted sudoers for $APP_USER"
SUDOERS_TMP="$(mktemp)"
cat > "$SUDOERS_TMP" <<'EOF'
classflow ALL=(root) NOPASSWD: /usr/bin/systemctl restart classflow.service, /usr/bin/systemctl is-active classflow.service
EOF
visudo -cf "$SUDOERS_TMP"
install -m 440 -o root -g root "$SUDOERS_TMP" /etc/sudoers.d/classflow
rm -f "$SUDOERS_TMP"

echo "==> Installing systemd service (MemoryHigh=160M, MemoryMax=224M)"
cat > /etc/systemd/system/classflow.service <<EOF
[Unit]
Description=ClassFlow Cloud (Multi-user Student Planner)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=classflow
Group=classflow
WorkingDirectory=/opt/classflow/current
EnvironmentFile=/opt/classflow/.env
ExecStart=${NODE_BIN} --max-old-space-size=128 /opt/classflow/current/server.cjs
Restart=on-failure
RestartSec=3
MemoryHigh=160M
MemoryMax=224M
CPUQuota=100%
NoNewPrivileges=true
PrivateTmp=true
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable classflow.service

echo "==> Configuring Caddy (/etc/caddy/conf.d/classflow.caddy)"
mkdir -p /etc/caddy/conf.d
cat > /etc/caddy/conf.d/classflow.caddy <<EOF
${DOMAIN} {
	encode zstd gzip
	reverse_proxy 127.0.0.1:3460
}

www.${DOMAIN} {
	redir https://${DOMAIN}{uri} permanent
}
EOF

CADDYFILE="/etc/caddy/Caddyfile"
CADDY_BACKUP="${CADDYFILE}.bak.$(date +%Y%m%d%H%M%S)"
cp "$CADDYFILE" "$CADDY_BACKUP"
if ! grep -qF "import /etc/caddy/conf.d/*.caddy" "$CADDYFILE"; then
  printf '\nimport /etc/caddy/conf.d/*.caddy\n' >> "$CADDYFILE"
fi

if caddy validate --config "$CADDYFILE"; then
  systemctl reload caddy
  echo "    Caddy validated and reloaded cleanly."
else
  echo "Caddy validation failed! Restoring $CADDY_BACKUP" >&2
  mv "$CADDY_BACKUP" "$CADDYFILE"
  rm -f /etc/caddy/conf.d/classflow.caddy
  exit 1
fi

echo "==> Installing daily SQLite hot-backup cron (03:30 Asia/Shanghai, keep 14 days)"
cat > /etc/cron.d/classflow-backup <<EOF
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
30 3 * * * classflow [ -f /opt/classflow/current/server.cjs ] && ${NODE_BIN} /opt/classflow/current/server.cjs --backup /opt/classflow/backups 14 >> /opt/classflow/backups/backup.log 2>&1
EOF
chmod 644 /etc/cron.d/classflow-backup

echo "==> Done! ClassFlow ECS environment is ready."
