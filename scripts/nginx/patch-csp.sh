#!/bin/bash
set -euo pipefail
f=/etc/nginx/sites-available/lingxia
cp "$f" "$f.bak-csp"
python3 - <<'PY'
from pathlib import Path
p = Path("/etc/nginx/sites-available/lingxia")
t = p.read_text()
old = "script-src 'self'; connect-src 'self';"
new = "script-src 'self' https://static.cloudflareinsights.com; connect-src 'self' https://cloudflareinsights.com;"
if old not in t:
    raise SystemExit("csp pattern missing")
p.write_text(t.replace(old, new, 1))
PY
nginx -t
systemctl reload nginx
grep Content-Security-Policy "$f"
