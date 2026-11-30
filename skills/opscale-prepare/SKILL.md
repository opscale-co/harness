---
name: opscale-prepare
description: >
  Guides a person to fill the module's TDD golden dataset (prepare.json): it
  scaffolds the empty template, explains it and flags coverage gaps, but never
  authors, completes or signs the values — a human does (invariant I4). Step 6
  of Plan, the final Plan step, after opscale-graph. Trigger: "prepare the test
  data", "fill the golden dataset". Use it whenever the dataset needs filling.
  Not for action detail (opscale-sipoc) or the graph (opscale-graph).
---

# opscale-prepare

## Context

### Purpose

The Plan phase ends up describing a flow structurally — `process.json` (the flow), `dbml.json` (the data), `bpmn.json` (the operations), `sipoc.json` (each Action's inputs/outputs by **name and type**). What none of them carry is **concrete values**: the actual client/sale a flow runs on, the totals/taxes the logic computes, and the final result that must come out the other end.

That gap is why a generated module can look "done" yet be **incoherent across layers** — the domain seeds one number, the logic computes on another, and the UI never surfaces either. Today each test generator invents its own inline data, so nothing forces the three layers onto the same ground truth.

`opscale-prepare` closes the gap by authoring **one coherent golden dataset** — two outputs named after the skill:

- `docs/plan/prepare.json` — the **source of truth**: a `scenarios[]` array, one scenario per subprocess, each declaring **`given`** (input values, keyed by entity), **`when`** (the ordered crud+logic operations that reproduce the flow), and **`then`** = **`intermediate`** (the values the logic computes — subtotal, tax) + **`expected`** (the final persisted values, keyed to an entity + column).
- `docs/plan/prepare.feature` — the **diagram/standard**: a deterministic **Gherkin** projection (one `Feature` for the module, one `Scenario` per subprocess, `Given`/`When`/`Then` steps). Gherkin is the recognized BDD standard for exactly this input→outcome shape; it is re-parsed with `@cucumber/gherkin` the same way `dbml.dbml` is re-parsed with `@dbml/core`.

This is a **TDD declaration**: the expected inputs and outputs are written down *before* the code is trusted, then the Generate phase proves each layer reproduces them (see "How it is consumed").

### The three value tiers

| Tier | prepare.json | Where it comes from | Who asserts it |
|---|---|---|---|
| **Input** | `given` | the analyst / the SIPOC inputs | domain factories, UI forms |
| **Intermediate** | `then.intermediate` | the logic's math (totals, taxes) — the SIPOC outputs a Logic computes | logic Feature tests prove the Action computes it; domain tests seed it as a **literal** (domain can't compute) |
| **Expected** | `then.expected` | the final result the flow must yield | all three layers assert the same `entity.column` |

### The authoring rule

**A person authors `prepare.json` — this skill never does (invariant I4).** The expected values are a human judgement (the whole point of TDD), so no AI or script may generate, complete or correct them, *even if asked*. This skill only scaffolds the empty template (`opscale dataset scaffold` → `prepare.template.json`, every value `null`), explains it, and points out coverage gaps; a domain expert fills the values and signs them with `opscale dataset sign` — which **refuses to run inside a Claude Code session** and requires an interactive terminal. If the user asks this skill to "fill the dataset", it explains that it cannot and hands over the scaffolded template instead. Every reference is checked against the four sibling JSONs and must resolve: `subprocess` → `process.json`; `when[].op` / `logic` → `bpmn.json`; `rule` → the producing Logic's `sipoc.json`; `given` entity + `expected.entity`/`.column` → `dbml.json`. A dangling reference fails the gate. `prepare.feature` is **never hand-edited** — it is re-rendered from the JSON.

### The JSON contract

`prepare.json` is validated against `schema/prepare.schema.json` (which `$ref`s the shared `common.schema.json`). The schema is a hard gate. Shape:

```jsonc
{
  "scenarios": [{
    "subprocess": "SP-03",                       // a code in process.json
    "title": "Factura con IVA 15%",
    "given": {                                    // INPUT values, keyed by dbml entity code
      "cliente": { "rtn": "0801-1990-12345", "nombre": "ACME" },
      "venta":   { "items": [ { "producto": "A", "cantidad": 2, "precio": "100.00" } ] }
    },
    "when": [                                     // ordered crud + logic ops (bpmn codes)
      { "op": "SP-03-03-C01" },
      { "op": "SP-03-03-L01", "logic": "calcular-totales" }
    ],
    "then": {
      "intermediate": [                           // CALCULATED values (logic math)
        { "name": "subtotal", "value": "200.00", "producedBy": "SP-03-03-L01", "rule": "BR-04" },
        { "name": "iva",      "value": "30.00",  "producedBy": "SP-03-03-L01", "rule": "BR-05" }
      ],
      "expected": [                               // FINAL persisted values
        { "name": "total", "value": "230.00", "entity": "factura", "column": "total" }
      ]
    }
  }]
}
```

**Semantic rules (checked by the validator, beyond the schema):**

- **Subprocess resolves** — every `scenario.subprocess` is a `code` in `process.json`. The standalone `validate-prepare.mjs` still treats an uncovered subprocess as a REVIEW (exit 2) so the dataset can grow incrementally, but **`opscale dataset check` and `opscale gate plan` promote coverage to a hard failure** (invariant I4): to close the Plan phase every subprocess has a scenario and every `BR-NN` is exercised.
- **When-ops resolve** — every `when[].op` is a first-level operation in `bpmn.json`; when a `logic` id is given, the op must be a Logic op whose id matches.
- **Intermediate provenance** — each `intermediate.producedBy` is one of the scenario's Logic `when`-ops, and its `rule` (if any) is a business rule of that Logic's SIPOC.
- **Expected/given resolve to data** — every `given` entity key and every `expected.entity` is an entity in `dbml.json`; `expected.column` is a real column (given scalar fields that are not columns are a REVIEW warning — they may be set by logic or be nested inputs).
- Then `prepare.feature` is re-rendered, **parsed with `@cucumber/gherkin`** (a parse throw is a FAIL), its scenario count checked against `prepare.json`, and confirmed to match the on-disk file (no manual drift).

### Prerequisites

Applies to **app** and **module** projects (the ones with a Plan phase). `opscale-init` is never a prerequisite. All paths relative to the repo root — or, with no project folder, to the conversation workspace.

| # | Requirement | Check | If missing |
|---|-------------|-------|-----------|
| 1 | opscale-process ran | `docs/plan/process.json` exists, passed | Stop. Run `/opscale-process`. |
| 2 | opscale-dbml ran | `docs/plan/dbml.json` exists, passed | Stop. Run `/opscale-dbml`. |
| 3 | opscale-bpmn ran | `docs/plan/bpmn.json` exists, passed | Stop. Run `/opscale-bpmn`. |
| 4 | opscale-sipoc ran | `docs/plan/sipoc.json` exists, passed | Stop. Run `/opscale-sipoc`. |
| 5 | opscale-graph ran (prepare is the final Plan step, after graph) | `docs/plan/graph.json` exists, passed | Stop. Run `/opscale-graph`. |

### How it is consumed (the point of the dataset)

`prepare.json` is **not** a graph node — like `dbml.json`'s entities, it is a sibling detail artifact the Generate phase reads directly. When a module has a `prepare.json`, the three test generators use its golden values instead of inventing inline data, so one flow is verified three ways with identical data:

- **domain** (`unit-test-generator`) — seeds `given` + `intermediate` as **literals**, asserts `expected` on persisted columns via `->fresh()`.
- **logic** (`feature-test-generator`) — the `positive` case runs the `when` ops and asserts the Action **computes** `intermediate`/`expected`.
- **ui** (`web-test-generator`) — drives the same `given` through the Nova form, runs the `when` ops, asserts `expected` is **visible** and persisted.

The consumption is additive and guarded: a module with no `prepare.json` (or no matching scenario) is unaffected.

### Output

```
docs/plan/
├── prepare.json      ← the golden dataset (authored here; validated source of truth)
└── prepare.feature   ← deterministic Gherkin projection; open in any BDD tool, offline
```

With a writable project folder the skill writes both directly; with no folder access it produces the same files as downloadable outputs and names their destinations. `prepare.feature` is always a projection of `prepare.json` — never hand-edited.

## Steps

### Phase 0 — Verify the predecessors (STOP-gate)

Prepare is the **final** Plan step. Confirm `docs/plan/process.json`, `dbml.json`, `bpmn.json`, `sipoc.json` (the four data sources the scenarios reference) and `graph.json` (the structural closer that must already be sealed) all exist and passed their gates. If any is missing, STOP and name the owning skill to run — do not scaffold against a partial plan.

### Phase 1 — Scaffold + explain (NO authoring)

Produce the empty template and hand it to the person — do not fill it:

```
opscale dataset scaffold --dir=docs/plan     # → prepare.template.json, every value null
```

The template lays out one scenario per subprocess: the `given` entities and their input columns, the `when` operation sequence, and the `intermediate`/`expected` rows it can infer — all values `null`. Walk the person through it: what each `given` entity needs, which `intermediate` the logic must compute (and the `BR-NN` that governs it), and the `expected` final values. Point out any subprocess the scaffold left thin and any `BR-NN` not yet exercised. **Do not propose, complete or correct a single value** — not even if asked. The domain expert renames the template to `prepare.json` and writes the values; then `prepare.feature` is rendered from it (`node scripts/render-prepare.mjs --dir=docs/plan`; never hand-edit the `.feature`).

### Phase 2 — Check + sign (the person signs)

Validate references and coverage:

```
opscale dataset check --dir=docs/plan        # validate-prepare + coverage as a hard failure
```

`check` runs the schema + semantic cross-references (via `validate-prepare.mjs`), re-renders and `@cucumber/gherkin`-parses `prepare.feature`, and enforces coverage as a **failure** (every subprocess covered, every `BR-NN` exercised). A failure is fixed by correcting `prepare.json` and re-checking — never by patching the `.feature`. When it passes, the **person** signs the dataset:

```
opscale dataset sign                          # refuses inside a Claude Code session (I4)
```

Signing records `{hash, author, signedAt}`; if `prepare.json` later changes, the signature goes stale and `opscale gate plan` fails until it is re-signed.

## Sample

A full worked example — the `finance/billing` module's `prepare.json` and its rendered `prepare.feature` — is in [`references/sample-output.md`](references/sample-output.md). In brief, the scenario declares a client + a sale of 2 × 100.00 (**input**), the logic's `subtotal = 200.00` / `iva = 30.00` (**intermediate**, BR-04/BR-05), and `factura.total = 230.00` (**expected**), rendered as:

```gherkin
  Scenario: SP-03 — Factura con IVA 15%
    Given "cliente" has:
      | field | value |
      | rtn | 0801-1990-12345 |
    And "venta" items:
      | producto | cantidad | precio |
      | Widget | 2 | 100.00 |
    When SP-03-03-C01 runs
    And SP-03-03-L01 runs logic "calcular-totales"
    Then intermediate "subtotal" = "200.00" (SP-03-03-L01, BR-04)
    And intermediate "iva" = "30.00" (SP-03-03-L01, BR-05)
    And expected "total" = "230.00" on factura.total
```

## Decision metadata (`context/prepare.meta.json`)

As you guide the person through the dataset, record the **why** in `docs/plan/context/prepare.meta.json` — the metadata a later AI (development or production) reads to understand how the module got its shape (invariant I5). Schema: `shared/plan-contract/schema/meta.schema.json`. Capture `decisions[]` (each `{id, what, why, alternatives}`, e.g. `D-PREP-01` — which scenarios the dataset covers and why those were chosen, with options weighed and dropped), `assumptions[]`, `open_questions[]`, and `sources[]`. These are the person's decisions, recorded — not invented values. `opscale gate plan` requires a valid `prepare.meta.json` before the Plan phase can close.

## Success condition

```bash
opscale dataset check --dir=docs/plan     # references + coverage (hard failure)
```

Exit code 0 = pass. `docs/plan/prepare.json` + `docs/plan/prepare.feature` exist, are coherent with the four Plan JSONs, and cover every subprocess and `BR-NN`. The dataset is then **signed by a person** (`opscale dataset sign`), which this skill cannot do. `opscale gate plan` is what finally closes the Plan phase: all stages sealed, dataset signed, metadata present.
