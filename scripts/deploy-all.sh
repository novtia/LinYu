#!/bin/bash
set -euo pipefail
rm -rf /opt/lingxia/frontend/dist
tar -xzf /root/lingxia-dist.tgz -C /opt/lingxia/frontend
rm -rf /tmp/lingxia-app-new
mkdir -p /tmp/lingxia-app-new
tar -xzf /root/lingxia-app.tgz -C /tmp/lingxia-app-new
rm -rf /opt/lingxia/backend/app
mv /tmp/lingxia-app-new/app /opt/lingxia/backend/app
systemctl restart lingxia
sleep 2
systemctl is-active lingxia
curl -sS https://xinx.shop/api/health
echo