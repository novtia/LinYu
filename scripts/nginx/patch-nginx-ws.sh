#!/bin/bash
set -euo pipefail
CONF=/etc/nginx/sites-available/lingxia
if grep -q 'map $http_upgrade $connection_upgrade' "$CONF"; then
  echo "upgrade map already present"
else
  python3 - "$CONF" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
text = p.read_text()
needle = """map $http_x_forwarded_proto $lingxia_proto {
    default $http_x_forwarded_proto;
    \"\"      $scheme;
}
"""
insert = needle + """
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}
"""
if needle not in text:
    raise SystemExit('proto map block not found')
p.write_text(text.replace(needle, insert, 1))
print('added upgrade map')
PY
fi
if grep -q 'proxy_set_header Upgrade' "$CONF"; then
  echo "Upgrade header already present"
else
  python3 - "$CONF" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
text = p.read_text()
old = """    location /api/ {
        proxy_pass http://127.0.0.1:8001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $lingxia_proto;
        proxy_set_header X-Forwarded-Host $host;
    }
"""
new = """    location /api/ {
        proxy_pass http://127.0.0.1:8001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $lingxia_proto;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
"""
if old not in text:
    raise SystemExit('api location block not found')
p.write_text(text.replace(old, new, 1))
print('patched /api/ location')
PY
fi
nginx -t
systemctl reload nginx
echo "nginx reloaded"
