"""I/O for the landing dashboard: the merge-train runner's files, GitHub, the rigs'
daemons, Prometheus through Grafana, the review desk, and the release upload.

Stdlib only. Nothing here prints a token.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request


def log(msg: str) -> None:
    print(f"[landing] {msg}", file=sys.stderr, flush=True)


def _request(
    url, *, token=None, data=None, method=None, headers=None, auth="token", retries=4, timeout=120
):
    h = dict(headers or {})
    if token:
        h["Authorization"] = f"{'Bearer' if auth == 'bearer' else 'token'} {token}"
    for attempt in range(retries):
        req = urllib.request.Request(url, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                body = r.read()
                return json.loads(body) if body else {}
        except urllib.error.HTTPError as e:
            if e.code in (502, 503, 504, 429) and attempt + 1 < retries:
                time.sleep(2**attempt * 3)
                continue
            raise
        except urllib.error.URLError:
            if attempt + 1 < retries:
                time.sleep(2**attempt * 3)
                continue
            raise
    raise RuntimeError("unreachable")


# ------------------------------------------------------------------ merge-train runner
def read_queue(ram: str) -> dict:
    """mergeq.txt order / parents / nohitl, the runner state (chain) and status lines.
    mergeq.txt comments are NOT returned for publishing (they may name people); they are
    only used to classify features, see `queue_comments`."""
    order, parents, nohitl, comments = {}, {}, set(), {}
    last_comment = ""
    with open(os.path.join(ram, "mergeq.txt")) as f:
        for i, line in enumerate(f):
            s = line.strip()
            if s.startswith("#"):
                last_comment = s.lstrip("# ")
                continue
            toks = s.split("#")[0].split()
            if not toks or not toks[0].isdigit():
                continue
            n = int(toks[0])
            order.setdefault(n, i)
            comments.setdefault(n, last_comment)
            for x in toks[1:]:
                if x == "nohitl":
                    nohitl.add(n)
                elif x.startswith("parent="):
                    parents[n] = int(x[7:])
    done = set()
    p = os.path.join(ram, "mergeq.done")
    if os.path.exists(p):
        done = {int(x) for x in open(p).read().split() if x.isdigit()}
    state = {}
    p = os.path.join(ram, "mergetrain.state.json")
    if os.path.exists(p):
        state = json.load(open(p))
    status = {}
    p = os.path.join(ram, "mergetrain.status")
    if os.path.exists(p):
        for line in open(p):
            m = re.match(r"^(\d+) (.*)$", line.strip())
            if m:
                status[int(m[1])] = m[2]
    return {
        "order": order,
        "parents": parents,
        "nohitl": nohitl,
        "done": done,
        "state": state,
        "status": status,
        "comments": comments,
    }


def runner_log(ram: str) -> str:
    return open(os.path.join(ram, "mergeq.runner.out"), errors="replace").read()


# ---------------------------------------------------------------------------- GitHub
PR_QUERY = """
query($owner:String!,$name:String!,$after:String){
 repository(owner:$owner,name:$name){
  pullRequests(states:OPEN,first:50,after:$after,orderBy:{field:CREATED_AT,direction:ASC}){
   pageInfo{hasNextPage endCursor}
   nodes{number title isDraft createdAt updatedAt headRefName baseRefName
    labels(first:20){nodes{name}}
    commits(last:1){nodes{commit{statusCheckRollup{state
      contexts(first:60){nodes{__typename
        ... on CheckRun{name conclusion status}
        ... on StatusContext{context state}}}}}}}}}}}
"""


def open_prs(repo: str, token: str) -> list[dict]:
    owner, name = repo.split("/")
    out, after = [], None
    for _ in range(20):
        res = _request(
            "https://api.github.com/graphql",
            token=token,
            auth="bearer",
            data=json.dumps(
                {"query": PR_QUERY, "variables": {"owner": owner, "name": name, "after": after}}
            ).encode(),
            headers={"Content-Type": "application/json"},
        )
        if res.get("errors"):
            raise RuntimeError(f"graphql: {res['errors'][:1]}")
        prs = res["data"]["repository"]["pullRequests"]
        for n in prs["nodes"]:
            checks = {}
            roll = None
            for c in n["commits"]["nodes"]:
                r = c["commit"].get("statusCheckRollup") or {}
                roll = r.get("state")
                for x in (r.get("contexts") or {}).get("nodes", []):
                    if x["__typename"] == "CheckRun":
                        checks[x["name"]] = (x.get("conclusion") or x.get("status") or "").lower()
                    else:
                        checks[x["context"]] = (x.get("state") or "").lower()
            out.append(
                {
                    "number": n["number"],
                    "title": n["title"],
                    "draft": n["isDraft"],
                    "created": n["createdAt"],
                    "updated": n["updatedAt"],
                    "head": n["headRefName"],
                    "base": n["baseRefName"],
                    "labels": [x["name"] for x in n["labels"]["nodes"]],
                    "rollup": (roll or "").lower(),
                    "checks": checks,
                }
            )
        if not prs["pageInfo"]["hasNextPage"]:
            break
        after = prs["pageInfo"]["endCursor"]
    return out


def upload_release(
    repo: str, token: str, tag: str, files: dict[str, bytes], title: str, body: str
) -> None:
    api = f"https://api.github.com/repos/{repo}"
    try:
        rel = _request(f"{api}/releases/tags/{tag}", token=token)
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
        rel = _request(
            f"{api}/releases",
            token=token,
            method="POST",
            data=json.dumps(
                {"tag_name": tag, "name": title, "prerelease": True, "body": body}
            ).encode(),
            headers={"Content-Type": "application/json"},
        )
        log(f"created release {tag}")
    existing = {a["name"]: a["id"] for a in rel.get("assets", [])}
    for name, payload in files.items():
        if name in existing:
            _request(f"{api}/releases/assets/{existing[name]}", token=token, method="DELETE")
        _request(
            f"https://uploads.github.com/repos/{repo}/releases/{rel['id']}/assets?name={name}",
            token=token,
            method="POST",
            data=payload,
            headers={
                "Content-Type": "application/gzip" if name.endswith(".gz") else "application/json"
            },
        )
        log(f"uploaded {name} ({len(payload)} B)")


# ------------------------------------------------------------------------------ rigs
def rig_status(host: str, port: int = 8087, timeout: float = 8.0) -> dict | None:
    try:
        return _request(f"http://{host}:{port}/status", retries=1, timeout=timeout)
    except Exception as e:  # noqa: BLE001 - a down rig is data, not an error
        log(f"{host}: /status failed: {e}")
        return None


def rig_quote(
    host: str, unit_type: str = "esp32c6", port: int = 8087, timeout: float = 8.0
) -> dict | None:
    """The planner's ETA for one more 1-board request of the merge-queue class. Only
    rigs whose daemon advertises the "quote" feature answer (planner shadow / on)."""
    body = {"owner": "landing-eta-probe", "priority": "merge-queue", "unit_type": unit_type}
    try:
        return _request(
            f"http://{host}:{port}/quote",
            data=json.dumps(body).encode(),
            method="POST",
            headers={"Content-Type": "application/json"},
            retries=1,
            timeout=timeout,
        )
    except Exception as e:  # noqa: BLE001
        log(f"{host}: /quote failed: {e}")
        return None


def rig_schedule(host: str, port: int = 8087, timeout: float = 8.0) -> dict | None:
    try:
        return _request(f"http://{host}:{port}/schedule", retries=1, timeout=timeout)
    except Exception:  # noqa: BLE001
        return None


# ------------------------------------------------------------------ Prometheus (Grafana)
class GrafanaProm:
    """Range queries through Grafana's /api/ds/query (a Viewer service-account token
    is enough; no Prometheus read key)."""

    def __init__(self, url: str, token: str, uid: str = "grafanacloud-prom"):
        self.url, self.token, self.uid = url.rstrip("/"), token, uid

    def range(self, expr: str, start: float, end: float, step: int = 60) -> list[tuple[dict, list]]:
        body = {
            "queries": [
                {
                    "refId": "A",
                    "datasource": {"uid": self.uid},
                    "expr": expr,
                    "range": True,
                    "instant": False,
                    "intervalMs": step * 1000,
                    "interval": f"{step}s",
                    "maxDataPoints": 100000,
                }
            ],
            "from": str(int(start * 1000)),
            "to": str(int(end * 1000)),
        }
        for _ in range(6):
            res = _request(
                self.url + "/api/ds/query",
                token=self.token,
                auth="bearer",
                data=json.dumps(body).encode(),
                headers={"Content-Type": "application/json"},
            )
            if res.get("code") != "Loading":
                break
            time.sleep(10)
        a = res.get("results", {}).get("A", {})
        if a.get("error"):
            raise RuntimeError(f"query failed: {a['error']}: {expr}")
        out = []
        for fr in a.get("frames", []):
            fields = fr["schema"]["fields"]
            vals = (fr.get("data") or {}).get("values") or []
            if len(fields) < 2 or len(vals) < 2:
                continue
            out.append((fields[-1].get("labels") or {}, list(zip(vals[0], vals[-1]))))
        return out

    def chunked(self, expr: str, start: float, end: float, step: int, chunk_s: int = 6 * 3600):
        out, t = [], start
        while t < end:
            out += self.range(expr, t, min(end, t + chunk_s), step)
            t += chunk_s
        return out


# ------------------------------------------------------------------------ review desk
def desk_projects(prs: list[int], rd: str) -> dict[int, str]:
    """PR -> the desk project of the newest desk item that mentions it (`rd ref pr`).
    Only the project name is used; desk text is never published."""
    out = {}
    if not os.path.exists(rd):
        return out
    for n in prs:
        try:
            r = subprocess.run(
                [rd, "ref", "pr", str(n)], capture_output=True, text=True, timeout=20
            )
            items = json.loads(r.stdout or "{}").get("items") or []
        except Exception:  # noqa: BLE001
            continue
        if items:
            items.sort(key=lambda x: x.get("id", 0))
            out[n] = items[-1].get("project") or ""
    return out
