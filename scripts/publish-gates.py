#!/usr/bin/env python3
"""
Publish gate for the runner: run dq-check.mjs and verify-harm-score.py on a
baseline (the committed data.json) and on a candidate, and block only what the
candidate introduces.

  python3 scripts/publish-gates.py --baseline <file> [--candidate <file>]

Output: `WARN pre-existing: <check> <id>` for violations in both,
`BLOCK: <check> <id> <value>` for new ones, then `BLOCKED_CHECKS=<list>` when
blocking. Any schema issue in the candidate blocks, however old.
Exit 0 publish allowed, 1 blocked, 2 gate error (a gate that did not run is
not a pass).
"""
import argparse
import collections
import json
import pathlib
import subprocess
import sys

REPO = pathlib.Path(__file__).resolve().parent.parent


class GateError(Exception):
    pass


def run_gate(cmd: list) -> dict:
    proc = subprocess.run(cmd, cwd=REPO, capture_output=True, text=True, timeout=120)
    name = " ".join(pathlib.Path(c).name for c in cmd[:2])
    if proc.returncode in (0, 1):
        try:
            return json.loads(proc.stdout)
        except ValueError:
            pass
    tail = " | ".join(proc.stderr.strip().splitlines()[-3:])[:400]
    raise GateError(f"{name} exit {proc.returncode} without a readable report: {tail}")


def check(data_file: pathlib.Path):
    """Return (violations as a multiset of (check, id, value), cohort drift report)."""
    dq = run_gate([str(REPO / "node_modules/.bin/tsx"), str(REPO / "scripts/dq-check.mjs"),
                   "--data", str(data_file)])
    harm = run_gate([sys.executable, str(REPO / "scripts/verify-harm-score.py"),
                     "--data", str(data_file), "--json"])
    found = collections.Counter()
    for issue in dq["schema"]["issues"]:
        found["schema", issue, ""] += 1
    for x in dq["strayKeys"]:
        found["strayKeys", f"{x['kind']}:{x['id']}", x["key"]] += 1
    for x in dq["fkDangling"]:
        found["fkDangling", x["brand"], x["firmId"]] += 1
    for x in dq["evidence"]["tagLinkageMisses"]:
        found["evidenceLinkage", f"{x['kind']}:{x['id']}", x["tag"]] += 1
    for x in dq["scopeRole"]["missing"]:
        found["scopeRole", x["id"], ""] += 1
    for x in harm["violations"]:
        value = "" if x["value"] is None else str(x["value"])
        found[x["check"], x["id"], value] += 1
    return found, dq["cohortDrift"]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", required=True)
    parser.add_argument("--candidate", default="static/data.json")
    args = parser.parse_args()

    base, base_drift = check(REPO / args.baseline)
    cand, cand_drift = check(REPO / args.candidate)

    blocked = []
    for key in sorted(cand):
        name, ident, value = key
        new = cand[key] if name == "schema" else cand[key] - base[key]
        if new > 0:
            blocked.append(name)
            print(f"BLOCK: {name} {ident} {value}".rstrip())
        else:
            print(f"WARN pre-existing: {name} {ident}")

    if cand_drift["spread"] > cand_drift["limit"]:
        spreads = (f"spread baseline {base_drift['spread']} candidate {cand_drift['spread']}"
                   f" limit {cand_drift['limit']}")
        if base_drift["spread"] > base_drift["limit"]:
            print(f"WARN pre-existing: cohortDrift {spreads}")
        else:
            blocked.append("cohortDrift")
            print(f"BLOCK: cohortDrift {spreads}")

    if blocked:
        print(f"BLOCKED_CHECKS={','.join(dict.fromkeys(blocked))}")
        return 1
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # fail closed
        print(f"BLOCK: gate_error {type(e).__name__}: {e}")
        print("BLOCKED_CHECKS=gate_error")
        sys.exit(2)
