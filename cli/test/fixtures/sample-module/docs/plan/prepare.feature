Feature: ops/widget — golden dataset

  The TDD golden dataset: one scenario per subprocess, each declaring input
  values, the intermediate values the logic computes, and the expected final
  values. The same data verifies the flow at the domain, logic and UI layers.

  Scenario: SP-01 — Activate a draft widget
    Given "widget" has:
      | field | value |
      | code | W-001 |
      | name | Test widget |
      | status | draft |
    And "widget-line" has:
      | field | value |
      | quantity | 3 |
    When SP-01-01-C01 runs
    And SP-01-02-L01 runs logic "activate-widget"
    Then intermediate "status" = "active" (SP-01-02-L01, BR-01)
    And expected "Widget status" = "active" on widget.status
