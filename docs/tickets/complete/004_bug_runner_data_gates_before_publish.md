# 004 — run data-quality and harm-score gates before the runner publishes

**Created:** 2026-12-10 · **Owner:** Wesley
**Status:** Built (`63ddd89`, `e1a5c30`, `4d5fede`); operator to add the `.agents/gates.md` Traps line and graduate · **Priority:** P1 · **Type:** bug
**Estimated Points:** 10 (three phases, none over 5)
**Source:** Mentat proposal `mentat:starbird:e3e6f006`, approved by Wesley via Daily Dispatch
**Target:** this repo only. No sibling-repo changes, no unit or crontab changes.
**Refs:** `docs/tickets/complete/003_bug_runner_push_failure_visibility.md` (same failure-path shape and test fixture), `.agents/gates.md`

## Goal

A daily run never commits `static/data.json` that fails a data gate which the
committed (`HEAD`) copy passes.

## Context

- `scripts/starbird-runner.sh:329` runs `validate-data.mjs` (zod) and nothing
  else before commit and push. It never calls `scripts/dq-check.mjs` or
  `scripts/verify-harm-score.py`; the latter is only an instruction to the
  research model in `scripts/starbird-runner-prompt.md`.
- Release catches such data only afterwards (`[release.blocking_gate]`,
  `.agents/config.toml`).
- Evidence quoted from the proposal: `medic.incident` 2026-12-02T00:00:19Z,
  "dataQuality gate cohortDrift spread 21 > limit 10 (2026-11 median 49 vs
  70)", similar on 2026-12-01. Commit `2798fcc` rescaled scores and edited the
  prompt but added no runner check.
- The 05:00 crontab entry runs the runner **from this checkout**, through
  `wabbazzar-ice/scripts/cron-run.sh`.

### Reproduced 2026-12-10 (HEAD `d8f3381`)

A `sed`-rewritten runner copy in a throwaway clone with a bare remote, with the
model stubbed to append a `narrow` firm scoring 90 (the Phase 3 script):
`exit=0`, `job.end ... status=ok`, `schema OK`, `Done. exit=0 new=1`, and the
commit reached the remote. `verify-harm-score.py` on that clone then failed:
`zz_stub_firm=90 (narrow allows 0-65)`.

### Baselines (2026-12-10, `d8f3381`)

`npx vitest run` 7 files / 64 tests pass; `svelte-check` 0 errors, 9 warnings;
`npm run build` ok; `verify-harm-score.py` OK; `dq-check.mjs` OK in 0.4 s.
Python 3.12.3, Node 24.12.0.

**Coverage gap:** `tests/unit/runner-push-failure.test.ts:62` stubs
`validate-data.mjs` to a no-op; no test executes a rejecting data gate.

## Decisions

No user-decision-class item is open. D5 is the one worth a veto at review.

### Locked

| # | Decision | Reason |
|---|---|---|
| D1 | Baseline is `git show HEAD:static/data.json`, not `tmp/data-before.json`. | Identical on a clean tree. On a dirty tree (left by a blocked, refresh-only or dry run) the snapshot already holds the bad rows, which would be classed "pre-existing" and published. |
| D2 | Every check is compared, not only cohort drift. Per-record violations match on (check, record id, offending value). Cohort drift is one boolean: if the baseline already fails it, it warns, even if the spread widens (print both spreads). | "Block only failures this run introduced; warn on ones already present." |
| D3 | Fail closed: a gate or `git show` that crashes, prints unreadable output, or reports a rubric-integrity error blocks (`gate_error`). | A gate that did not run is not a pass. |
| D4 | The schema gate at `:329` stays absolute, and the comparator also blocks on any candidate schema issue. | Schema-invalid data breaks the site however old the fault is. |
| D6 | Gates run in `daily` mode only, where the schema gate already runs. | Dry runs publish nothing. |
| D7 | Gate scripts gain input flags; with no arguments they behave as before. Thresholds are untouched. | The same gate must run on the baseline. |
| D8 | The runner sends one page per blocked run. `cron-run.sh` also sends its generic `cron.fail` notice on any non-zero exit; that is existing behaviour in another repo and stays. | Same as `push_failed` today. |

### Open, with default (apply and proceed)

| # | Question | Default |
|---|---|---|
| D5 | How is a blocked diff preserved and cleared? | Leave the tree dirty (as the proposal says), copy evidence to `tmp/runner-blocked/<UTC stamp>/`, write `tmp/runner-blocked/PENDING` (contains that directory path). While the marker exists **and** `static/data.json` differs from `HEAD`, daily runs stop before research. Nothing is auto-restored. Alternative not taken: restore `HEAD` automatically after archiving, so the runner never stalls. |

No `[memory]` table and no `.agents/specialists/`, so neither review applies.

## Design

### Comparator: new `scripts/publish-gates.py`

```
python3 scripts/publish-gates.py --baseline <file> [--candidate <file>]
```

- Candidate defaults to `static/data.json`. All paths resolve from the script's
  own location. Runs `node_modules/.bin/tsx scripts/dq-check.mjs --data <f>`
  and `python3 scripts/verify-harm-score.py --data <f> --json` on each file.
- Output: `WARN pre-existing: <check> <id>` per violation in both;
  `BLOCK: <check> <id> <value>` per new one; when blocking, a final
  `BLOCKED_CHECKS=<comma list>`.
- Check names: `schema`, `strayKeys`, `fkDangling`, `evidenceLinkage`,
  `scopeRole`, `cohortDrift` (dq-check's `fail()` names),
  `harmScore.unmapped|missingScope|missingRole|badEnum|outOfBand`, `gate_error`.
- Identities from the dq JSON report: strayKeys (kind,id,key), fkDangling
  (brand,firmId), tagLinkageMisses (kind,id,tag), scopeRole.missing (id).
- Exit 0 publish allowed, 1 blocked, 2 gate error. A dq exit of 1 **without**
  parsable JSON is a gate error.

### Gate script flags

- `dq-check.mjs:14` imports `../static/data.json` statically. Read the file at
  run time instead, `--data <path>` overriding the default.
- `verify-harm-score.py`: `fail()` stops at the first problem, so an old
  violation would hide a new one. `--json` collects **all** data violations,
  prints `{"violations":[{"check","id","value"}]}`, exits 1 if non-empty.
  Rubric-integrity errors still go through `fail()`. Records lacking `scope`,
  `role` or a numeric score are reported, never a traceback.

### Runner

- `data_blocked <checks>`, modelled on `push_failed` (`:68-85`):
  `trap - ERR; set +e`; archive; marker; log; exactly one
  `job.end mode=… status=fail exit_code=1 reason=data_gate check=<names>`;
  exactly one page via `${QUARTET_NOTIFY_CMD:-$NOTIFY}` naming the checks,
  archive directory and clearing commands; `exit 1`. A failing notifier or
  logger changes nothing. The inline block at `:329-339` becomes
  `data_blocked schema`.
- After the schema gate passes and before the blog append (`:353`):
  `git show HEAD:static/data.json > tmp/data-head.json`, run the comparator,
  append its output to `$LOG_FILE`. Capture its status with
  `rc=0; out=$(…) || rc=$?` so the ERR trap does not fire. Non-zero without a
  `BLOCKED_CHECKS` line means `check=gate_error`.
- With warnings, add `Gate warnings (pre-existing): <n>` to `SUMMARY` (`:420`).
- Pre-flight: `daily` only, after the sync block (`:100-105`) and before the
  `.gitignore` self-repair. Marker present and
  `git diff --quiet HEAD -- static/data.json` fails: one
  `job.end … status=fail reason=blocked_data_pending`, one page with the
  archive path and clearing commands, `exit 1`. Marker present and file clean:
  delete the marker, continue.

### Preserve and clear

Archive: `data.json`, `data.patch` (`git diff HEAD -- static/data.json`),
`gates.txt`, `blog-draft.json` if present. `tmp/` is gitignored; the runner
never deletes archives. In the repo root:

- **Discard:** `git checkout -- static/data.json`
- **Keep:** fix `static/data.json`, then
  `git show HEAD:static/data.json > tmp/data-head.json && python3 scripts/publish-gates.py --baseline tmp/data-head.json`;
  on exit 0, commit and push it.

The next daily run removes the marker.

## Orchestration

The builder is an orchestrator: delegate as marked, keep its own context lean,
and re-run each gate itself before committing. Every brief ends with:

> Converge honestly or report the precise blocker with the actual evidence —
> NEVER fake green, weaken a check, or hand-wave "should work". Run the real
> command, read the real file, curl the real port, and report exact output
> (exit codes, JSONL lines, HTTP codes), not adjectives.

Subagents return at most 40 lines: files changed; commands and exit codes;
evidence lines; blockers.

**Branch:** the runner is live from `main`'s checkout. Build in
`git worktree add .worktrees/004 -b runner-data-gates`, then
`ln -s "$PWD/node_modules" .worktrees/004/node_modules`. Merge to `main` only
after Phase 3, then remove the worktree and branch. Never run the unmodified
runner by hand: its paths are hard-coded to the main checkout.

## Phases

### Phase 1 — gate flags and comparator (3 pts)

Delegation: subagent — owns `scripts/dq-check.mjs`,
`scripts/verify-harm-score.py`, new `scripts/publish-gates.py`, new
`tests/unit/publish-gates.test.ts`; assumes Design and D1-D4, D7.

Inert in production: the runner is unchanged.

Tests build a small synthetic dataset (copy one real firm and brand, override
fields; two `addedAt` months of 10 firms each) in a temp dir:
- one case per harm-score kind and per dq check: new violation → exit 1 with
  that name in `BLOCKED_CHECKS`;
- same violation in both → exit 0 with a `WARN` line;
- one old plus one new → exit 1, `BLOCK` names only the new one;
- cohort drift: introduced → 1; already failing and widened → 0;
- unparsable candidate → exit 2;
- no-argument guard for both gate scripts (exit 0 and the same success lines),
  **shown passing before the edit**.

Gates: `npx vitest run`; `npx tsx scripts/dq-check.mjs`;
`python3 scripts/verify-harm-score.py`; `npx tsx scripts/validate-data.mjs`.

DoD: all exit 0, and
`python3 scripts/publish-gates.py --baseline static/data.json` exits 0.
Commit: `scripts: compare data gates against a baseline`.

### Phase 2 — wire the runner (5 pts)

Delegation: subagent — owns `scripts/starbird-runner.sh`, new
`tests/unit/runner-data-gates.test.ts`, and the fixture line in
`runner-push-failure.test.ts`; assumes Phase 1, the Runner and Preserve
sections.

The new tests reuse the push-failure fixture pattern (`sed`-rewritten
`STARBIRD_DIR`, `NOTIFY`, `LOG_EVENT`; stubbed `claude`, `npx`) with a
`publish-gates.py` stub whose output and exit code the case chooses, and a way
to run the same fixture twice. Add `put(join(seed,'scripts/publish-gates.py'),'pass\n')`
to the old fixture. The research stub marks each model call in a file.

Cases:
- blocked: exit 1; no new commit locally or remotely; `blog.json` unchanged;
  data diff still present; one `job.end` with `reason=data_gate` and
  `check=<name>`; one page; archive and marker written;
- comparator crashes (no output): `check=gate_error`;
- failing notifier: still exit 1, one `job.end`;
- second daily run with marker and dirty file: `reason=blocked_data_pending`,
  no new model call;
- after `git checkout -- static/data.json`: marker removed, run publishes;
- warnings only: publishes, `SUMMARY` carries the warning count;
- dry run: comparator not invoked.

The blocked case must fail against the pre-change runner; show it.

Gates: `bash -n scripts/starbird-runner.sh`; `npx vitest run`.
Events and notifications are stubs; send no real page.

DoD: all tests pass, including the untouched push-failure, gitignore-guard and
auth-preflight cases.
Commit: `runner: block publish when a run fails the data gates`.

### Phase 3 — real gates, real data, docs (2 pts)

Delegation: inline (the builder must read the event, page and log output
itself).

From the worktree root, with Phase 2 committed:

```bash
R=$PWD; S=$(mktemp -d); mkdir $S/bin
git clone -q $R $S/work && git clone -q --bare $S/work $S/remote.git
git -C $S/work remote set-url origin $S/remote.git
ln -s $(readlink -f $R/node_modules) $S/work/node_modules
cat > $S/bin/claude <<'E'
#!/bin/bash
if [ "$1" = auth ]; then echo '{"loggedIn": true}'; exit 0; fi
for a in "$@"; do [ "$a" = --dangerously-skip-permissions ] && python3 -c '
import json,os;p="static/data.json";d=json.load(open(p));case=os.environ["CASE"]
new=lambda i,**k: d["firms"].append(dict(d["firms"][0],id=i,addedAt="2027-01-01",**k))
if case=="band": new("zz_band",scope="narrow",harmScore=90)
if case=="drift": [new("zz_%d"%n,scope="narrow",harmScore=25) for n in range(10)]
if case=="clean": new("zz_ok",scope="narrow",harmScore=60)
json.dump(d,open(p,"w"),indent=2)'; done
echo '{"result":"stub","total_cost_usd":0.1,"usage":{}}'
E
printf '#!/bin/bash\necho "$*" >> %s/events\n' $S > $S/bin/log_event.sh
printf '#!/bin/bash\necho "$1" >> %s/pages\n' $S > $S/bin/notify.sh
chmod +x $S/bin/*
sed -e "s#^STARBIRD_DIR=.*#STARBIRD_DIR=\"$S/work\"#" \
    -e "s#^NOTIFY=.*#NOTIFY=\"$S/bin/notify.sh\"#" \
    -e "s#^LOG_EVENT=.*#LOG_EVENT=\"$S/bin/log_event.sh\"#" \
    scripts/starbird-runner.sh > $S/runner.sh
grep -cE '^(STARBIRD_DIR|NOTIFY|LOG_EVENT)="/home' $S/runner.sh   # must print 0
run() { env -u QUARTET_NOTIFY_CMD CASE=$1 CLAUDE_BIN=$S/bin/claude \
  FORCE_STRATEGY=pesp_bankruptcy_tracker TARGET_PAIRS=1 bash $S/runner.sh daily; echo exit=$?
  tail -1 $S/events; tail -1 $S/pages; git -C $S/remote.git log --oneline -1; }
```

Expected, in order:

| Step | Expect |
|---|---|
| `run band` | `exit=1`, `reason=data_gate check=harmScore.outOfBand`, remote head unchanged |
| `run clean` | `exit=1`, `reason=blocked_data_pending` |
| `git -C $S/work checkout -- static/data.json; run drift` | `exit=1`, `check=cohortDrift` |
| same checkout; `run clean` | `exit=0`, `status=ok`, remote head advanced |

`rm -rf $S` afterwards. Then docs: in `CLAUDE.md` (Runner levers) add the gate,
`reason=data_gate` / `blocked_data_pending` and the two clearing commands; add a
Traps line to `.agents/gates.md`: "a blocked runner leaves `static/data.json`
dirty with `tmp/runner-blocked/PENDING`; clear it per CLAUDE.md".

Final gate: `npx vitest run`, `npx svelte-check --threshold error`,
`npx tsx scripts/validate-data.mjs`, `npx tsx scripts/dq-check.mjs`,
`python3 scripts/verify-harm-score.py`, `npm run build`.

Commit: `docs: record the runner data gates`. Merge to `main`, push, remove the
worktree and branch.

## Definition of Done

- [ ] A run introducing any dq or harm-score violation commits nothing, pushes
      nothing, appends no blog post and leaves its diff in the tree.
- [ ] It emits one `job.end status=fail` naming the check and sends one page.
- [ ] Violations already in `HEAD` produce `WARN` lines and do not block.
- [ ] The diff is archived; no later daily run calls the model until it is
      cleared.
- [ ] A passing run, and both gate scripts without arguments, behave as before.
- [ ] `static/data.json`, `src/lib/schema.ts`, thresholds and scores unchanged.
- [ ] `git status --short` empty; `git worktree list` shows only the main one.

## Risks

- A false positive stalls research until someone clears it (D5). Each daily run
  pages with the commands.
- While blocked, the dirty tree also affects other crews: release reads the
  working file and will report it, and the build agent skips dirty trees.
- Medic's freshness check (`Done. exit=0`) will also report a blocked run.

## Out of scope

Editing `static/data.json`, changing gate thresholds, rescoring firms, changing
`schema.ts`, the release gate, `cron-run.sh`, strategy metrics for blocked runs
(recorded before the gate, as today), and refresh-only runs
(`new_entities = 0`), whose edits stay uncommitted and are gated at the next
publish.

**Builder note:** `[build] in_scope_paths` does not list the three Phase 1
scripts and forbids `.agents/**`. Build with `execute-ticket` in an
operator-run session, not the unattended build agent.

## Ledger

_(builder appends plan, builder line and commit hash per phase)_

Polish, 2026-12-10: inline. Reproduced the defect and checked the toolchain.
The Phase 3 script is the reproduction script plus the `CASE` switch; its
`drift` and `clean` cases have not been run.

Build, 2026-12-12, unattended build agent (`--mode ticket`, 30 min wall clock).

- Baseline (`3ca8793`, then ff to `ac90b39`): 64 tests, svelte-check 0 errors / 9 warnings, validate/dq/harm OK, build OK.
- Phase 1 `63ddd89`. builder: inline (30 min wall clock of the ticket runner). No-argument guards passed before the edit. 81 tests; comparator against itself exit 0. Faults the schema also rejects (unmapped >100, bad enum, dangling FK) still block when old, as `schema` (D4).
- Phase 2 `e1a5c30`. builder: inline (same reason). 87 tests; the blocked case failed against the pre-change runner (exit 0, expected 1). Events and pages stubbed.
- Phase 3. builder: inline. Real gates on a throwaway clone: band → `check=harmScore.outOfBand`; clean → `blocked_data_pending`; drift → `check=cohortDrift` (spread 8 → 45); clean → `status=ok`, remote advanced.
- **Not done:** the Traps line in `.agents/gates.md`. `.agents/**` is in `[build] forbidden_paths` and this run was the unattended agent. The ticket stays in `pending/` until an operator adds it and graduates the ticket.

---
Run with `execute-ticket docs/tickets/pending/004_bug_runner_data_gates_before_publish.md`.
