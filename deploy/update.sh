#!/usr/bin/env bash
# Pull the latest version of Gather and restart it. Run with:  sudo bash /opt/gather/deploy/update.sh
set -euo pipefail
export PATH=/usr/local/bin:$PATH
BRANCH="${GATHER_BRANCH:-$(git -C /opt/gather rev-parse --abbrev-ref HEAD)}"
git -C /opt/gather fetch -q origin "$BRANCH"
git -C /opt/gather checkout -q -B "$BRANCH" FETCH_HEAD
(cd /opt/gather && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
chown -R gather:gather /opt/gather
systemctl restart gather
echo "Updated to $(git -C /opt/gather log -1 --format='%h %s')"
