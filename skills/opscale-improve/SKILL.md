---
name: opscale-improve
description: >
  Orchestrates the online self-improvement loop (scheduled, not per task): runs
  improve-reflector then improve-curator per skill to update each skill's playbook
  by delta operations, re-runs lint + the functional evals with the hold-out
  intact, and — only with no regression — opens the improve/<date> PR for a person
  to approve. Trigger: "run the improvement loop", "update the playbooks from
  feedback". Use it weekly or on demand. Not for a per-task change
  (opscale-iterate) or deep SKILL rewrites.
---

# opscale-improve

## Context

### Purpose

Skills improve from real use — in small, versioned, measured, human-approved steps
(invariant I10). There are two loops with the **same judge** (the functional evals):

| Loop | What changes | When |
|---|---|---|
| **Online incremental** (this skill) | a per-skill `<skill>/references/playbook.md`, by delta operations on bullets | scheduled (weekly), from real-use signal |
| **Offline deep** (`tools/improve_loop.py`) | the whole `SKILL.md` | on demand, when a skill falls below threshold |

This skill runs the online loop. It never edits a `SKILL.md`; it grows the
playbook — the learned product conventions, frequent stumbles and stack
quirks — while `SKILL.md` keeps the stable flow and contracts.

### Separation of roles

The one who executes does not correct itself:

- **Generator** — the Opscale skills (they read their playbook and declare the
  bullet ids they applied).
- **`improve-reflector`** (read-only) — turns a batch of signals into lessons.
- **`improve-curator`** — applies the lessons to the playbook as delta ops.

### Signals — captured by the CLI, no forms

`opscale improve collect` reads the local telemetry (`runs/*.jsonl`) and the
explicit `opscale feedback` notes, grouped per skill. Everything is **sanitized**:
no golden-dataset value ever leaves the project.

## Steps

### Phase 1 — Collect

```bash
opscale improve collect > /tmp/batch.json
```

Group the sanitized signals per skill.

### Phase 2 — Reflect, then curate (per skill)

For each skill with enough signal: spawn `improve-reflector` (read-only) with its
batch + current playbook → lessons; then spawn `improve-curator` with those lessons
→ delta edits to `<skill>/references/playbook.md`. The reflector needs **≥2 independent
events or one detailed feedback**; otherwise it proposes nothing.

### Phase 3 — Measure (the hold-out is sacred)

Run the judge before and after, with the test split intact (the reflector never
sees the held-out cases):

```bash
python3 tools/lint_skills.py skills/<skill>          # layer 1 — incl. playbook-overfit
python3 tools/run_functional_evals.py skills/<skill> # layer 3 — before vs after
```

If any skill **regresses**, revert its playbook edits and exclude it from the PR.

### Phase 4 — Open the PR (a person approves)

Only with no regression, open `improve/<date>` with the delta operations, the
evidence, and the before/after eval numbers. A person approves — nothing merges
automatically.

### Promote to code

Best-to-worst place for a lesson: a fix in the template/generator → a deterministic
check (validator/grader/gate) → a playbook bullet → prose in `SKILL.md`. When the
curator marks a lesson `promote`, open a task to turn it into a check and drop the
bullet once the check exists.

## Success condition

```bash
python3 tools/lint_skills.py                # 0 errors (incl. playbook-overfit)
```

An `improve/<date>` PR exists with per-skill delta operations, evidence, and
before/after eval numbers showing no regression — pending human approval.
