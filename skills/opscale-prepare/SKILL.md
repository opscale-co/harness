---
name: opscale-prepare
description: >
  Authors the module's TDD golden dataset: prepare.json — one scenario per
  subprocess with input → intermediate (calculated) → expected values — plus its
  deterministic Gherkin projection prepare.feature. Step 5 of Plan, after
  opscale-sipoc, before opscale-graph; it verifies the flow at the domain, logic
  and UI layers. Trigger: "prepare the test data", "build the golden dataset".
  Use it whenever a flow needs concrete expected I/O. Not for action detail
  (opscale-sipoc) or the graph (opscale-graph).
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

The analyst **authors** `prepare.json` (the expected values are a human judgement — that is the point of TDD). Every reference, though, is checked against the four sibling JSONs and must resolve: `subprocess` → `process.json`; `when[].op` / `logic` → `bpmn.json`; `rule` → the producing Logic's `sipoc.json`; `given` entity + `expected.entity`/`.column` → `dbml.json`. A dangling reference fails the gate. `prepare.feature` is **never hand-edited** — it is re-rendered from the JSON.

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

- **Subprocess resolves** — every `scenario.subprocess` is a `code` in `process.json`. Coverage is a REVIEW warning: a subprocess with no scenario is flagged, not failed (the dataset can grow incrementally).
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

### Phase 0 — Verify the four sources (STOP-gate)

Confirm `docs/plan/process.json`, `dbml.json`, `bpmn.json`, and `sipoc.json` all exist and passed their own gates. If any is missing, STOP and name the owning skill to run — do not author scenarios against a partial plan.

### Phase 1 — Author + render (agent)

Spawn `plan-generator` (skill: `prepare`). Reading the four sibling JSONs, it authors `docs/plan/prepare.json`: for each subprocess, a scenario whose `given`/`when`/`then.intermediate`/`then.expected` are drawn from the SIPOC inputs/outputs and the analyst's expected numbers, every reference resolving to the sibling JSONs. Then it projects the Gherkin:

```
node scripts/render-prepare.mjs --dir=docs/plan
```

`generate()` validates the authored JSON against the schema + semantic rules and writes `docs/plan/prepare.feature`. Never hand-edit the `.feature`.

Because the expected values are a human judgement (the whole point of TDD), present the authored scenarios — the inputs, the intermediate math, and the expected results — to the user for confirmation before validating. **Wait for user approval before continuing.**

### Phase 2 — Validate (agent)

Spawn `plan-validator` (skill: `prepare`). It runs:

```
node scripts/validate-prepare.mjs --dir=docs/plan
```

The gate re-checks `prepare.json`: schema, the semantic cross-references above, then re-renders `prepare.feature`, parses it with `@cucumber/gherkin`, and confirms the on-disk file matches the projection. A failed gate is fixed by correcting `prepare.json` and regenerating — never by patching the `.feature`. An uncovered subprocess is a REVIEW (exit 2), not a failure.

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

## Success condition

```bash
node scripts/validate-prepare.mjs --dir=docs/plan
```

Exit code 0 = pass (1 = fail, 2 = review warnings). `docs/plan/prepare.json` + `docs/plan/prepare.feature` exist and are coherent with the four Plan JSONs.
