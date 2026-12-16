#!/bin/zsh -f
# Open a local Strategy Lab. No credentials in arguments, URLs, or shell history.
set -eu
cd "${0:A:h:h}"
service="$HOME/Library/Application Support/TradeBo/minute-service"
python="$service/venv/bin/python"
if [[ ! -x "$python" || ! -f "$service/app/scripts/etf_tencent.py" || ! -f dist/index.html ]]; then
  echo "Install the Mac collector and build Strategy Lab first. See docs/STRATEGY_FORWARD_MINUTE_ALERTS.md."
  exit 1
fi
exec "$python" -B -E -s - <<'PY'
import webbrowser
from backend.server import Handler, ThreadingHTTPServer

with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
    url = f"http://127.0.0.1:{server.server_port}/?local=1#lab-open"
    print("Private Strategy Lab", url, flush=True)
    print("Press Control-C to close the viewer. Background collection continues.")
    webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
PY
