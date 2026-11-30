# Migration guide — adopting the `opscale` harness

For an existing Opscale/Laravel module moving onto the harness-v2 CLI. The harness
is **additive**: the Plan artifacts, the generators and the tests are unchanged;
what is new is the `opscale` CLI that sequences the stages, seals them by hash, and
enforces who may write what.

## 1. Install the CLI

```bash
# from the skills repo
cd cli && npm link           # exposes `opscale` on PATH (no runtime deps)
```

## 2. Initialize the project

```bash
cd <your-module>
opscale init                 # detects the project type, writes .opscale/, installs the guard hook
```

`opscale init` creates `.opscale/` (`state.json`, `config.yml`, `runs/`) and installs
the `PreToolUse` guard hook into `.claude/settings.json`. It is merge-safe — existing
hooks are kept. Review `.opscale/config.yml`: `skillsRepo` (where the validators live),
`protectedPaths`, and `stackCommands` (the per-layer test command `opscale verify` runs,
and the `reviewChecks` list `opscale review` runs).

## 3. Seal the Plan you already have

If `docs/plan/` already holds valid JSON artifacts, seal each stage in order:

```bash
for s in process dbml bpmn sipoc graph; do opscale begin $s && opscale gate $s; done
opscale graph resolve        # → docs/plan/graph.resolved.json
```

## 4. The dataset becomes a person's, not an agent's

The biggest behavioral change (invariant I4): `prepare.json` is **no longer authored
by an agent**. If you have an old agent-written `prepare.json`, a domain expert must
review and own it, then:

```bash
opscale dataset scaffold     # template, if starting fresh
opscale dataset check        # references + coverage (now a hard failure)
opscale dataset sign         # a person runs this; it refuses inside a Claude Code session
opscale gate plan            # closes Plan → renders BRIEF.md + AGENTS.md
```

Also add a `context/<stage>.meta.json` per interactive Plan stage (decisions/assumptions)
— `opscale gate plan` requires it.

## 5. Generate / Review / Publish

- Generate stays the same, but its gates **no longer run the linters** — they keep
  `php -l` + auto-format, and `opscale verify --layer=<layer>` is the gate.
- `opscale review` now **runs** the technical gate (Duster, Larastan strict-rules,
  Rector, dependency audit, Sonar) — the Review phase, separate from Generate.
- `opscale-release` becomes **Publish** (CI/deploy wiring), after Review passes.
- `opscale drift` keeps the graph ↔ manifest ↔ code in 1-1 parity; wire
  `opscale drift --staged` into the pre-commit hook.

## 6. Iterate as a change

Later changes go through `opscale-iterate`, which drives `opscale change` — a computed
graph delta, not a hand-written user story. The MVP is itself the first change.

## Not yet migrated (deferred)

- The full spec-kit → OpenSpec move (`cli/lib/sdd/` adapter): `opscale-init` still opens
  the `001-mvp` spec-kit feature and Generate still drives `/speckit.*`; the constitution
  and `business-types.php` still live under `.specify/memory/`.
- The PHP flow-test generators that populate the manifest and run under `opscale verify`.
- `opscale dataset import` (CSV/XLSX); seeding `references/playbook.md`.

Until those land, the CLI governs the stages, the dataset and the parity, while the
existing spec-kit-based Generate continues to work underneath.
