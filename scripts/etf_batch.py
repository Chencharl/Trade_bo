"""One atomic report per window. Check every old blob even when retrying a race."""

import base64
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

from spy_forward_ops import REPO, gh

FILES = re.compile(
    r"(?:intraday-(?:spy|vti)|(?:intraday|sampling|replay)/(?:spy|vti)/\d{4}-\d\d-\d\d|session-health|signal-bands|(?:revisions|minute-coverage)/\d{4}-\d\d-\d\d)\.json"
)
MUTATION = """mutation($input:CreateCommitOnBranchInput!){
  createCommitOnBranch(input:$input){commit{oid}}
}"""


def stage(root, name, body, previous):
    if not FILES.fullmatch(name):
        raise ValueError("Unexpected public file")
    json.loads(body)
    root.mkdir(mode=0o700, exist_ok=True, parents=True)
    path = root / name.replace("/", "_")
    data = dict(path=name, contents=base64.b64encode(body).decode(), before=previous)
    with path.open("x") as f:
        json.dump(data, f)


def flush(root, title, api=gh):
    from spy_forward_publish import git_blob

    files = [json.loads(p.read_bytes()) for p in sorted(root.glob("*.json"))]
    if not files:
        return
    for item in files:
        if not FILES.fullmatch(item["path"]):
            raise ValueError("Unexpected batch target")
    for delay in [0, 2, 6, 12, 22]:
        time.sleep(delay)
        try:
            tip = api(
                "api", f"repos/{REPO}/git/ref/heads/forward-data", "--jq", ".object.sha"
            ).strip()
            tree = json.loads(api("api", f"repos/{REPO}/git/trees/{tip}?recursive=1"))
            if tree["truncated"]:
                raise ValueError("Incomplete public tree")
            current = {e["path"]: e["sha"] for e in tree["tree"]}
            changes = []
            for item in files:
                old = current.get(item["path"])
                if old == git_blob(base64.b64decode(item["contents"])):
                    continue
                if old != item["before"]:
                    raise ValueError("Concurrent change, retain the newer record")
                changes.append(dict(path=item["path"], contents=item["contents"]))
            if not changes:
                return
            spec = dict(
                branch=dict(repositoryNameWithOwner=REPO, branchName="forward-data"),
                message=dict(headline=title),
                expectedHeadOid=tip,
                fileChanges=dict(additions=changes),
            )
            response = json.loads(
                api(
                    "api",
                    "graphql",
                    "--input",
                    "-",
                    payload=dict(query=MUTATION, variables=dict(input=spec)),
                )
            )
            if (response.get("data") or {}).get("createCommitOnBranch"):
                print("Published", len(changes), "reports in one commit")
                return
        except (OSError, subprocess.SubprocessError):
            continue
    raise RuntimeError("Could not publish the batch")


if __name__ == "__main__":
    flush(Path(os.environ["TRADEBO_SPOOL"]), sys.argv[1])
