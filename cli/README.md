# `opscale` CLI

Internal CLI that enforces the Opscale harness: stages run in order, each sealed
by a deterministic gate, and later stages go `stale` when an earlier artifact
changes. Node ESM, zero runtime dependencies — it wraps the existing
`skills/opscale-*/scripts/validate-*.mjs` validators rather than reimplementing
them.

## Commands (Fase 1)

```
opscale init [--type=app|module|package|library] [--skillsRepo=PATH] [--force]
opscale status [--json]
opscale next
opscale begin <stage>
opscale gate <stage>
opscale graph resolve [--dir=docs/plan] [--stdout]
opscale dataset scaffold|check|sign [--dir=docs/plan] [--unattended]
opscale gate plan
opscale verify --layer=domain|logic|ui [--scenario=SP-XX]
opscale drift
opscale review [--json]
opscale guard                 # PreToolUse hook entry point (reads JSON on stdin)
opscale graph diff --from=<planDir> --to=<planDir> [--stdout]
opscale change new <slug> | delta | status | archive
opscale feedback add "<text>" [--node=ID] [--skill=opscale-ui] | sync [--out=DIR]
opscale improve collect | report [--json]
```

`feedback`/`improve` feed the self-improvement loop. `feedback add` records a
local signal; `feedback sync` emits a **sanitized** batch (every event reduced to
an allowlist — ts, project, stage, skill, skillVersion, node, kind, ruleId,
bullets, text — so **no golden-dataset value can leave the project**). `improve
collect` groups the signals per skill for the reflector agent; `improve report`
gives the metrics (gate pass-rate per stage, review findings, feedback count).
A per-skill `references/playbook.md` holds the learned bullets; the skill linter
rejects a bullet that references an identifier present in `evals/` (overfitting).

`change` is the iteration lifecycle (and the MVP is just its first change). `new`
opens a working copy of the Plan under `.opscale/changes/<slug>/plan/` and sets
`state.activeChange`; a person edits the Plan there. `delta` **computes** (never
authors) `delta.json` by diffing the working copy's resolved graph against the
current one — grouping every ADDED / MODIFIED / REMOVED node by ontology kind
(entity, business-rule, operation, scenario). An empty delta is allowed for
fix/perf/refactor. `archive` merges the working copy into `docs/plan`, clears the
active change, and files it under `.opscale/changes/archive/<date>-<slug>/` — the
caller lands it as one conventional commit. `graph diff` is the standalone delta
between any two plan dirs. This native backend sits behind a thin boundary so the
OpenSpec adapter (`cli/lib/sdd/`, D1) can replace it without touching the rest.

**Enforcement — three rings** (`opscale init` installs ring 1):
- **Ring 1 — `opscale guard`**: a `PreToolUse` hook (matcher `Edit|Write|MultiEdit`,
  installed into the target `.claude/settings.json`) that **denies** Claude's
  writes to the human dataset (`prepare.json`), rendered projections (`.mmd`,
  `.dbml`, `.bpmn`, `.feature`, `graph.*`, `sipoc/*.md`, `BRIEF.md`, `AGENTS.md`),
  `.opscale/**` / `.claude/hooks/**`, and protected code outside an open Generate
  stage or an active change — each denial names the command to run instead.
- **Ring 3 — `opscale drift --staged`**: a pre-commit / CI check that blocks a
  protected file staged for commit without an active change.
- Ring 2 (an assert-stage-open guard inside the generators/renderers, for writes
  via Bash the hook can't see) is the remaining, generator-side piece.

`review` is the Review phase: it **runs** the configured technical checks
(`reviewChecks` in `config.yml` — e.g. Duster, Larastan strict-rules, Rector
dry-run, a dependency audit, Sonar when `SONAR_TOKEN` is set) and writes
`.opscale/review.json`. A check with no command, an unmet `requires` env var, or
a missing tool is reported **`not-executed`, never `pass`** — Review never
approves what it did not verify. Exit: any failure ⇒ 1, any not-executed ⇒ 2,
all passed ⇒ 0. Findings attribute back to the skill that wrote the file via the
manifest (`attributePath`).

`verify` runs the configured per-layer flow-test command (`stackCommands.<layer>`
in `config.yml`) and gates on its exit code — it is the gate of each Generate
skill. `drift` checks parity between the graph, `.opscale/manifest.json` (every
generated file with the graph nodes it came from) and the code on disk, both
ways: a deleted artifact fails naming its node, a hand-added file under a
protected path fails naming the file, and every entity / Logic-operation node
must have an artifact. `opscale graph resolve` folds the manifest's
`implemented_by` / `tested_by` edges into `graph.resolved.json` once code exists.

`gate plan` closes the Plan phase: it requires every Plan stage sealed, a valid
`context/<stage>.meta.json` for each interactive stage (the "why" — decisions /
assumptions / open questions / sources; schema at
`shared/plan-contract/schema/meta.schema.json`), the dataset signed and its
signature current, and full coverage. On success it renders two deterministic
docs into `docs/plan/`: **`BRIEF.md`** (business-language summary — no stack
terms) and **`AGENTS.md`** (entry point for any AI: which file answers which
question, the id spine, and the business-step → Action `identifier()` → SIPOC
inputs map).

`dataset` manages the human-authored TDD golden dataset (`prepare.json`, invariant
I4 — never generated):
- **scaffold** writes `prepare.template.json`, a null-valued skeleton (one scenario
  per subprocess, the `given` entities + columns and the `when` sequence) for a
  person to fill.
- **check** runs the `validate-prepare` references gate plus **coverage as a hard
  failure**: every subprocess has a scenario and every `BR-NN` is exercised.
- **sign** records `{hash, author, signedAt}` in `state.json`. It **refuses inside
  a Claude Code session** (`CLAUDECODE` set) and requires an interactive terminal
  (`--unattended` for CI). `import` (CSV/XLSX) is a follow-up.

`graph resolve` writes `docs/plan/graph.resolved.json` — a deterministic
projection of `graph.json` into a flat nodes + typed-edges graph with content
inlined, adding entity / business-rule / scenario nodes and `contains` /
`reads` / `writes` / `governed_by` / `verified_by` edges. `graph.json` stays the
source of truth. The contract is `cli/schema/graph.resolved.schema.json`; a tiny
valid Plan fixture lives at `cli/test/fixtures/sample-module/`.

- **init** — creates `.opscale/` (state + config + runs), detects the project
  type (override with `--type`).
- **status** — the stage ledger; refreshes staleness on every call.
- **next** — the next stage to run, or a non-zero exit naming a stage that is
  `open`/`stale` and must be gated first.
- **begin `<stage>`** — opens a stage; refused (exit 1) with the command to run
  if an earlier stage is not sealed.
- **gate `<stage>`** — runs the stage's validator; on exit 0 it seals the stage
  and hashes its `docs/plan/` artifacts. Exit 1 = fail, exit 2 = review (treated
  as a failure in Fase 1).

Flags are `--key=value`; the stage is a bare positional.

## State under `.opscale/`

- `state.json` — project type, active stage, and per stage `{status, hash,
  skillVersion, sealedAt}`. Status is `pending → open → sealed`, or `stale`.
- `config.yml` — `skillsRepo` (where to find the validators), `protectedPaths`,
  `stackCommands`. **Written as pretty-printed JSON, which is valid YAML**: it is
  read back with `JSON.parse` (no YAML dependency) and a YAML parser reads it
  unchanged. Keep edits JSON-compatible.
- `runs/<date>.jsonl` — local telemetry (one event per gate/begin/init).

The ordered stage list per project type and each stage's gate + sealed artifacts
live in `cli/config/stages.json` (data, not code).

## Staleness

Sealing records a sha256 over the stage's `docs/plan/` artifacts. On the next
`status`/`begin`/`gate`, any sealed stage whose artifacts no longer match its
sealed hash becomes `stale`, and every later sealed stage cascades to `stale` —
so editing `process.json` invalidates everything downstream until each is
re-gated.

## Scope notes (Fase 1)

Delivered: `init`/`status`/`next`/`begin`/`gate`, hash sealing + stale cascade,
`runs/` telemetry, and gates for the six **Plan** stages (which have
`--dir`-based validators).

Deferred to later sub-steps / phases (gates marked `deferred` in
`stages.json`):

- Wrapping the lifecycle validators (`init`/`release`/`showcase`/`iterate`) and
  the Generate gates (`domain`/`logic`/`ui` → `opscale verify`, Fase 3).
- Replacing each `SKILL.md`'s prose prerequisite table with `opscale begin` /
  `opscale gate` — deferred because ~8 `SKILL.md` are mid-refactor in the
  working tree; doing it now would re-entangle committed and uncommitted work.

## Tests

```
cd cli && node --test
```
