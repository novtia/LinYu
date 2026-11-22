#!/bin/bash
set -euo pipefail
rm -rf /opt/lingxia/frontend/dist
tar -xzf /root/lingxia-dist.tgz -C /opt/lingxia/frontend
test -f /opt/lingxia/frontend/dist/index.html
curl -sS https://xinx.shop/api/health
echo
ls -lh /opt/lingxia/frontend/dist/assets | tail -n 8
