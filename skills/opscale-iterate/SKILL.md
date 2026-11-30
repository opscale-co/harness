---
name: opscale-iterate
description: >
  Adds a change, feature or fix to a finished Opscale module as a computed graph
  delta: open an `opscale change`, re-run only the affected Plan skills in a
  working copy, compute the delta, regenerate only the impacted nodes, verify +
  review, then archive as one commit. The MVP is the first change. Trigger:
  "let's iterate", "add a feature", "ship a small change". Use it whenever a
  change is added to a built module. Not for first-time setup (opscale-init) or
  greenfield builds.
---

# opscale-iterate

## Context

### Purpose

Take one change from idea → proposal → **computed delta** → generate → verify →
review → archive, as a governed mini plan/generate/review loop. This skill is the
**orchestrator** that drives the `opscale change` lifecycle; it is not a code
generator, and it never authors or signs the golden dataset (I4).

The iteration's plan is **not written — it is computed**: `opscale change delta`
diffs the working copy's resolved graph against the current one and reports every
ADDED / MODIFIED / REMOVED node. That delta is the plan. The output is **one**
Conventional Commits commit that `semantic-release` reads.

### Prerequisites — strict pre-flight gate

`opscale change new` enforces these; stop and direct the user to the fix if any fails.

| # | Requirement | If missing |
|---|-------------|-----------|
| 1 | The MVP change is archived (the module is built) | Finish the MVP first. |
| 2 | Git tree is clean | Commit or stash before iterating. |
| 3 | Zero drift (`opscale drift` is green) | Reconcile the graph ↔ manifest ↔ code first. |
| 4 | No other active change | Archive the active change before opening a new one. |

### Change type → Conventional Commits

The full rules and examples are in `references/commit-message.md`. Summary:

| User intent | Prefix | semantic-release bump |
|-------------|--------|----------------------|
| New user-facing feature | `feat` | minor |
| Bug fix | `fix` | patch |
| Performance | `perf` | patch |
| Refactor (no behavior change) | `refactor` | none |
| Tests / docs / tooling / CI / style | `test`/`docs`/`chore`/`ci`/`style` | none |

`fix`, `perf` and `refactor` may have an **empty delta** (no graph change): the
change declares the nodes it touches, the graph does not move, and verify + review
still run. If the user is vague, ask which prefix fits — never guess; the prefix is
what drives the release.

### Skill mapping — delta to invocations

Iteration is surgical: re-run only the Plan skills the change touches, **in the
working copy**, then re-run `opscale-graph`.

| Change touches | Plan skill to re-run | Generate skill for its nodes |
|----------------|----------------------|------------------------------|
| actors, steps, subprocess flow | `opscale-process` | — |
| entities, columns, enums, relationships | `opscale-dbml` | `opscale-domain` |
| process flow, operations, Logic grouping | `opscale-bpmn` | `opscale-logic` |
| Logic detail (inputs, rules, process) | `opscale-sipoc` | `opscale-logic` |
| anything structural | `opscale-graph` (always, last) | — |
| resources, fields, relation tabs | — | `opscale-ui` |

### Domain rules

1. **The delta is computed, never authored** — `opscale change delta` is the plan; present it, don't invent it.
2. **Everything happens in the working copy** (`.opscale/changes/<slug>/plan/`), never in `docs/plan/` — the guard enforces this until `archive`.
3. **The person owns the dataset** — this skill never writes or signs `prepare.json` values (I4). It asks; a person updates and runs `opscale dataset sign`.
4. **One change = one commit** — if it is too big for one logical commit, split it into separate changes.
5. **Only regenerate the delta's nodes** — running the full pipeline on a one-column change is waste.
6. **Clean tree in, one commit out** — refuse to start dirty; finish with a single conventional commit.
7. **Verify is the full regression** — `opscale verify` runs the whole dataset in three layers, not just the changed scenario.
8. **BREAKING CHANGE is opt-in** — never infer it from the diff.
9. **Never push or open a PR automatically** — stop at the local commit.

## Steps

### Phase 1 — Open the change (gate)

```bash
opscale change new <slug>
```

Refused unless the MVP is archived, the tree is clean, and drift is zero. It
creates the working copy and `proposal.md`, and sets the active change.

### Phase 2 — Ask what changes in the domain (business language)

Ask the person, one question at a time (`AskUserQuestion`), **what changes in the
business** — the actors, the new/changed capability, the business reason. No stack
terms, no user-story ceremony. Capture it in the change's `proposal.md`. **Wait for
approval.**

### Phase 3 — Re-run the affected Plan skills in delta mode

Re-run only the Plan skills the change touches (see Skill mapping), then
`opscale-graph` — **all writing into `.opscale/changes/<slug>/plan/`**, never
`docs/plan/`. Record the decisions in that copy's `context/<stage>.meta.json`.

### Phase 4 — Compute and approve the delta

```bash
opscale change delta
```

This **computes** `delta.json`: the ADDED/MODIFIED/REMOVED nodes grouped by entity
/ business-rule / operation / scenario, plus the impacted files via the manifest.
Present it — **this is the plan of the iteration.** An empty delta is allowed for
`fix`/`perf`/`refactor`. **Wait for approval.**

### Phase 5 — The person updates and signs the impacted scenarios

For every impacted subprocess / `BR-NN` in the delta, the **person** updates
`prepare.json` in the working copy and re-signs:

```bash
opscale dataset check --dir=.opscale/changes/<slug>/plan
opscale dataset sign       # refuses inside a Claude Code session (I4)
```

This skill never proposes or completes values.

### Phase 6 — Generate only the delta nodes

Invoke the Generate skills only for the delta's nodes, layer by layer
(`opscale-domain` → `opscale-logic` → `opscale-ui`), inside the active change (the
guard allows protected writes while a change is active). Each refreshes only the
impacted files and their tests.

### Phase 7 — Verify (regression) and review

```bash
opscale verify --layer=domain && opscale verify --layer=logic && opscale verify --layer=ui
opscale review
```

`verify` runs the **full** dataset in three layers (the whole regression); `review`
runs the technical gate. Do not proceed on red.

### Phase 8 — Archive as one commit

```bash
opscale change archive
```

Merges the working copy into `docs/plan/`, regenerates the graph, updates the
manifest, and files the change under `.opscale/changes/archive/<date>-<slug>/`.
Then land it as **one** Conventional Commits commit (see the type table). Never
push or open a PR automatically.

## Sample

A worked delta (add a column with a new rule) and its conventional commit — see
[`references/sample-output.md`](references/sample-output.md).

## Success condition

```bash
opscale change status                      # "no active change"
node scripts/validate-iterate.mjs --commit=HEAD   # deterministic iteration gate
```

The change is merged into `docs/plan/`, archived, `opscale drift` is green, and the
module advanced by exactly one commit.
