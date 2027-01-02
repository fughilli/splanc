#!/usr/bin/env python3
"""Run sync_dashboards.sh on the real dashboards against a local stand-in for Grafana.

Fails if the script fails or a dashboard doesn't arrive whole: #2700's RAM dashboard was too
large for the way the script sent it, which only showed on main. CI runs this on every PR
that changes a dashboard (.github/workflows/grafana-dashboards-check.yaml). Needs jq, curl.

  python3 pi/hitl/observability/check_sync.py
"""

from __future__ import annotations

import glob
import http.server
import json
import os
import subprocess
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = "example/repo"


class Grafana(http.server.BaseHTTPRequestHandler):
    got: dict[str, dict] = {}

    def log_message(self, *args) -> None:
        pass

    def reply(self, body: dict) -> None:
        data = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        self.reply({"meta": {"folderUid": "folder"}})

    def do_POST(self) -> None:
        sent = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.got[sent["dashboard"]["uid"]] = sent
        self.reply({"status": "success"})


def main() -> int:
    want = {}
    for path in sorted(glob.glob(os.path.join(HERE, "dashboards", "*.json"))):
        with open(path) as f:
            board = json.loads(f.read().replace("__GITHUB_REPOSITORY__", REPO))
        want[board["uid"]] = (os.path.basename(path), {**board, "id": None})
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Grafana)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    env = {
        **os.environ,
        "GRAFANA_URL": f"http://127.0.0.1:{server.server_port}",
        "GRAFANA_TOKEN": "stand-in",
        "GITHUB_REPOSITORY": REPO,
    }
    rc = subprocess.run(
        ["bash", os.path.join(HERE, "sync_dashboards.sh")], env=env, timeout=120
    ).returncode
    server.shutdown()
    wrong = [
        name
        for uid, (name, board) in want.items()
        if Grafana.got.get(uid, {}).get("dashboard") != board
        or Grafana.got[uid]["folderUid"] != "folder"
    ]
    if rc or wrong or not want:
        print(f"FAILED: exit code {rc}; not synced whole: {wrong or 'none'}", file=sys.stderr)
        return 1
    print(f"OK: {len(want)} dashboards synced whole")
    return 0


if __name__ == "__main__":
    sys.exit(main())
