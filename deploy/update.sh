#!/usr/bin/env bash
# Pull the latest version of Gather and restart it. Run with:  sudo bash /opt/gather/deploy/update.sh
set -euo pipefail
export PATH=/usr/local/bin:$PATH
G="git -c safe.directory=/opt/gather -C /opt/gather"
BRANCH="${GATHER_BRANCH:-$($G rev-parse --abbrev-ref HEAD)}"

# Safety copy of the data before anything changes.
if [[ -f /var/lib/gather/scheduler.db ]]; then
  mkdir -p /var/lib/gather/backups
  chown gather:gather /var/lib/gather/backups  # the backup runs as the gather user
  SNAP="/var/lib/gather/backups/before-update-$(date +%Y%m%d-%H%M%S).db"
  (cd /opt/gather && runuser -u gather -- /usr/local/bin/node --disable-warning=ExperimentalWarning -e "
    const { DatabaseSync, backup } = require('node:sqlite');
    backup(new DatabaseSync('/var/lib/gather/scheduler.db'), '$SNAP').then(() => console.log('Backed up data to $SNAP'));")
fi

$G fetch -q origin "$BRANCH"
$G checkout -q -B "$BRANCH" FETCH_HEAD
(cd /opt/gather && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
chmod +x /opt/gather/deploy/*.sh /opt/gather/deploy/gather
chown -R gather:gather /opt/gather /var/lib/gather
systemctl restart gather
sleep 2
if systemctl is-active --quiet gather; then
  echo "Updated to $($G log -1 --format='%h %s')"
else
  echo "The app didn't start after updating. See:  sudo journalctl -u gather -n 50"
  exit 1
fi
