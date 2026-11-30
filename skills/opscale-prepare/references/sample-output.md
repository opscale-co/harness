# Sample output — opscale-prepare

The running example is the **billing** module (`finance/billing`), the same module
used across the Plan-skill samples so the artifacts chain. Subprocess `SP-03`
(Facturación) has a step `SP-03-03` (Calcular totales) with two operations in
`bpmn.json`: a CRUD `SP-03-03-C01` (create `factura`) and a Logic `SP-03-03-L01`
(`calcular-totales`, business rules `BR-04`/`BR-05` in its SIPOC). The `dbml.json`
entities are `cliente`, `venta`, `factura` (the last with `subtotal`, `iva`, `total`).

## `docs/plan/prepare.json` (the source of truth — authored)

```json
{
  "scenarios": [
    {
      "subprocess": "SP-03",
      "title": "Factura con IVA 15%",
      "given": {
        "cliente": { "rtn": "0801-1990-12345", "nombre": "ACME S.A." },
        "venta":   { "items": [ { "producto": "Widget", "cantidad": 2, "precio": "100.00" } ] }
      },
      "when": [
        { "op": "SP-03-03-C01" },
        { "op": "SP-03-03-L01", "logic": "calcular-totales" }
      ],
      "then": {
        "intermediate": [
          { "name": "subtotal", "value": "200.00", "producedBy": "SP-03-03-L01", "rule": "BR-04" },
          { "name": "iva",      "value": "30.00",  "producedBy": "SP-03-03-L01", "rule": "BR-05" }
        ],
        "expected": [
          { "name": "total", "value": "230.00", "entity": "factura", "column": "total" }
        ]
      }
    }
  ]
}
```

Reading it: the **input** is a client and a sale of 2 × 100.00; the logic's
**intermediate** math is `subtotal = 200.00` (BR-04) and `iva = 30.00` (BR-05);
the **expected** final result is `factura.total = 230.00`. The same three numbers
anchor the domain, logic and UI tests.

## `docs/plan/prepare.feature` (the deterministic Gherkin projection — rendered)

```gherkin
Feature: billing — golden dataset

  The TDD golden dataset: one scenario per subprocess, each declaring input
  values, the intermediate values the logic computes, and the expected final
  values. The same data verifies the flow at the domain, logic and UI layers.

  Scenario: SP-03 — Factura con IVA 15%
    Given "cliente" has:
      | field | value |
      | rtn | 0801-1990-12345 |
      | nombre | ACME S.A. |
    And "venta" items:
      | producto | cantidad | precio |
      | Widget | 2 | 100.00 |
    When SP-03-03-C01 runs
    And SP-03-03-L01 runs logic "calcular-totales"
    Then intermediate "subtotal" = "200.00" (SP-03-03-L01, BR-04)
    And intermediate "iva" = "30.00" (SP-03-03-L01, BR-05)
    And expected "total" = "230.00" on factura.total
```

The `.feature` is **never hand-edited** — it is re-rendered from `prepare.json` and
re-parsed with `@cucumber/gherkin` by the validator (a parse throw is a hard FAIL).

## How the three layers reuse it (Generate phase)

| Layer | Generator | Uses | Asserts |
|---|---|---|---|
| domain | `unit-test-generator` | `given` + `intermediate` as **literals** | `factura.total == 230.00` on `->fresh()` |
| logic  | `feature-test-generator` | `given`, runs `when` ops | the Action **computes** `subtotal`/`iva`/`total` |
| ui     | `web-test-generator` | `given` through the Nova form, `when` from the toolbar | `230.00` is **visible** and persisted |

One flow, one dataset, verified three ways.
