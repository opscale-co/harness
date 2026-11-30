---
name: opscale-review
description: >
  The Review phase: the only technical-focus phase. It RUNS the technical gate on
  generated code — Duster, Larastan strict-rules, Rector, a dependency audit,
  SonarQube — and writes .opscale/review.json, each finding attributed
  to the skill that wrote the file. After Generate is green in three layers,
  before Publish. Trigger: "run the technical review", "run the quality gate".
  Use it whenever generated code must pass the technical gate. Not for wiring CI
  or deploying — that is opscale-release.
---

# opscale-review

## Context

### Purpose

The harness keeps three audiences separate: Plan is **business**, Generate is **product** (does the whole business process run with the signed dataset in three layers?), and **Review is the only phase with a technical focus**. Review does not discuss business or product; it **executes** the technical gate on code Generate already produced and proved behaviorally correct.

This is the counterpart to the change in Generate: the Generate skills no longer run Duster/PHPStan/Rector as their gate (they keep only auto-format + `php -l` and `opscale verify`). All linting, static analysis, architecture and security checks live here, and they are **run**, not configured — wiring CI is Publish's job (`opscale-release`).

### What it runs

`opscale review` executes the checks declared in `.opscale/config.yml` under `reviewChecks` and records the outcome in `.opscale/review.json`:

| Check | What it is |
|---|---|
| **Duster** | PHP + JS lint (style + simple correctness) |
| **Larastan (strict-rules)** | static analysis at the strict level, with the Opscale strict-rules sets |
| **Rector (dry-run)** | reports refactorings it would apply, without applying them |
| **constitution-enforcer** | the project constitution, as a **diagnostic** (explains violations; the deterministic checks decide) |
| **dependency audit** | known-vulnerability scan of the lockfile |
| **SonarQube** | only when `SONAR_TOKEN` (or the configured credential) is present |

### The cardinal rule — never approve what you did not run

A check with no command configured, an unmet `requires` env var, or a missing tool is reported **`not-executed`**, never `pass`. `opscale review` exits `0` only when every check ran and passed; any failure exits `1`; any `not-executed` exits `2`. A green Review means the technical gate actually ran — not that it was skipped.

### Attribution

Every finding is attributed, via `.opscale/manifest.json`, to the **skill that generated the offending file** (`opscale-domain` / `opscale-logic` / `opscale-ui`). This is the signal the self-improvement loop (Fase 7) later consumes: a recurring Larastan finding on Action files is feedback for `opscale-logic`.

## Prerequisites

| # | Requirement | If missing |
|---|-------------|-----------|
| 1 | `opscale-init` ran (constitution + linter configs present) | Stop. Run `/opscale-init`. |
| 2 | Generate produced code **and** tests in three layers (`tests/Unit`, `tests/Feature`, `tests/Browser`) and `opscale verify` is green per layer | Stop. Finish Generate first. |
| 3 | `reviewChecks` configured in `.opscale/config.yml` | A missing check is reported `not-executed`, never silently passed. |

## Steps

### Phase 1 — Run the gate

```bash
opscale review            # runs reviewChecks, writes .opscale/review.json
```

Read `.opscale/review.json`: each check is `pass` / `fail` / `not-executed`. For every `fail`, surface the finding **with its attributed skill** so the fix lands in the right generator. A `not-executed` is a gap to close (install the tool or set the credential), not a pass.

### Phase 2 — Report

Summarize for the user: which checks passed, which failed (and the skill each finding maps to), and which could not run and why. Do not report an unrun check as approved.

## Success condition

```bash
opscale review
```

Exit code `0` — every configured check ran and passed; `.opscale/review.json` records the run. A module whose business process is green in three layers (Generate passed) but violates strict-rules **passes Generate and fails Review** — that separation is the point.
