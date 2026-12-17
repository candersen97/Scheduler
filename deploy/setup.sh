#!/usr/bin/env bash
# One-time setup for Gather on a fresh Debian 12 server (e.g. a Google Cloud e2-micro).
# Run with:  sudo bash setup.sh
# Safe to run again: it updates the app and keeps your data and settings.
set -euo pipefail

REPO_URL="${GATHER_REPO:-https://github.com/candersen97/Scheduler.git}"
BRANCH="${GATHER_BRANCH:-main}"
APP_DIR=/opt/gather
DATA_DIR=/var/lib/gather
ENV_FILE=/etc/gather.env

if [[ $EUID -ne 0 ]]; then echo "Please run with sudo:  sudo bash setup.sh"; exit 1; fi
say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }

# ---------- questions (skipped if settings already exist) ----------
if [[ ! -f $ENV_FILE ]]; then
  say "A few questions first"
  read -rp "Web address for the app (e.g. andersen-family.duckdns.org): " DOMAIN
  read -rp "Gmail address to send invites from: " GMAIL
  while true; do
    read -rp "Gmail app password (the 16 letters from Google; spaces are fine): " GPASS
    GPASS="${GPASS// /}"
    if [[ ${#GPASS} -eq 16 ]]; then break; fi
    echo "That was ${#GPASS} characters, but Google's app passwords are 16 letters. Please try again."
  done
  clear  # don't leave the password on screen
  read -rp "Name shown on emails [Family Calendar]: " FROMNAME
  FROMNAME="${FROMNAME:-Family Calendar}"
  read -rp "Organizer passcode, so strangers can't create events (blank for none): " PASSCODE
  umask 077
  cat > "$ENV_FILE" <<ENV
BASE_URL=https://$DOMAIN
PORT=3000
DATABASE_PATH=$DATA_DIR/scheduler.db
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=$GMAIL
SMTP_PASS=$GPASS
MAIL_FROM="$FROMNAME <$GMAIL>"
ORGANIZER_PASSCODE=$PASSCODE
ENV
  umask 022
else
  DOMAIN="$(sed -n 's#^BASE_URL=https://##p' "$ENV_FILE")"
  say "Keeping existing settings in $ENV_FILE (web address: $DOMAIN)"
fi

# ---------- swap: the e2-micro only has 1 GB of memory ----------
if ! swapon --show | grep -q /swapfile; then
  say "Adding 1 GB of swap space"
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# ---------- software ----------
say "Installing Node.js 22 (from nodejs.org), Caddy (for HTTPS) and git"
apt-get update -qq
apt-get install -y -qq ca-certificates curl git xz-utils caddy >/dev/null
if ! /usr/local/bin/node -v 2>/dev/null | grep -qE '^v22\.'; then
  case "$(uname -m)" in x86_64) ARCH=x64 ;; aarch64) ARCH=arm64 ;; *) echo "Unsupported CPU $(uname -m)"; exit 1 ;; esac
  DIST=https://nodejs.org/dist/latest-v22.x
  TARBALL="$(curl -fsSL "$DIST/SHASUMS256.txt" | grep -oE "node-v22\.[0-9.]+-linux-$ARCH\.tar\.xz" | head -1)"
  TMP="$(mktemp -d)"
  curl -fsSL "$DIST/$TARBALL" -o "$TMP/$TARBALL"
  (cd "$TMP" && curl -fsSL "$DIST/SHASUMS256.txt" | grep " $TARBALL\$" | sha256sum -c --quiet)
  tar -xJf "$TMP/$TARBALL" -C /usr/local --strip-components=1 --exclude='*.md' --exclude=LICENSE
  rm -rf "$TMP"
fi
export PATH=/usr/local/bin:$PATH

# ---------- the app ----------
say "Downloading Gather ($BRANCH)"
id gather >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin gather
mkdir -p "$DATA_DIR"
if [[ -d $APP_DIR/.git ]]; then
  git -c safe.directory="$APP_DIR" -C "$APP_DIR" fetch -q origin "$BRANCH" && git -c safe.directory="$APP_DIR" -C "$APP_DIR" checkout -q -B "$BRANCH" FETCH_HEAD
else
  git clone -q --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
fi
(cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
chown -R gather:gather "$APP_DIR" "$DATA_DIR"
chmod 640 "$ENV_FILE" && chgrp gather "$ENV_FILE"

cat > /etc/systemd/system/gather.service <<UNIT
[Unit]
Description=Gather group date finder
After=network-online.target
Wants=network-online.target

[Service]
User=gather
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=/usr/local/bin/node --disable-warning=ExperimentalWarning src/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT

# ---------- daily backup, keeping 14 days ----------
cat > /etc/cron.daily/gather-backup <<'CRON'
#!/bin/sh
mkdir -p /var/lib/gather/backups
chown gather:gather /var/lib/gather/backups  # the backup runs as the gather user
cd /opt/gather && runuser -u gather -- /usr/local/bin/node --disable-warning=ExperimentalWarning -e "
const { DatabaseSync, backup } = require('node:sqlite');
backup(new DatabaseSync('/var/lib/gather/scheduler.db'), '/var/lib/gather/backups/scheduler-' + new Date().toISOString().slice(0,10) + '.db');"
find /var/lib/gather/backups -name '*.db' -mtime +14 -delete
CRON
chmod 755 /etc/cron.daily/gather-backup

# ---------- HTTPS ----------
cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
	encode gzip
	reverse_proxy localhost:3000
}
CADDY

say "Starting everything"
systemctl daemon-reload
systemctl enable -q --now gather
systemctl restart gather
systemctl reload caddy 2>/dev/null || systemctl restart caddy

sleep 3
if curl -fsS localhost:3000/api/config >/dev/null; then
  say "Done! Open https://$DOMAIN  (the first visit can take up to a minute while the HTTPS certificate is issued)"
else
  echo "The app didn't start. See what went wrong with:  sudo journalctl -u gather -n 50"
  exit 1
fi
