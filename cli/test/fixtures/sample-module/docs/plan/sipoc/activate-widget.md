# SIPOC — Activate widget

**Identifier:** `activate-widget`
**Business Rules:** BR-01
**Composes:** none

Transitions a draft widget to the active status.

## SIPOC

| Suppliers | Inputs | Process | Outputs | Customers |
|---|---|---|---|---|
| User | Widget id | SP-01-02-L01-C01 | Activated widget | User |
|  |  | SP-01-02-L01-C02 |  |  |
|  |  | SP-01-02-L01-O01 |  |  |

## Suppliers
- User — Requests activation from the widget detail screen.

## Inputs
| Input | Source | Type | Validation rules | Description |
|-------|--------|------|------------------|-------------|
| Widget id | User | identifier |  | The widget to activate. |

## Process
1. `SP-01-02-L01-C01` Load the draft widget. (BR-01)
2. `SP-01-02-L01-C02` Set the widget status to active. (BR-01)
3. `SP-01-02-L01-O01` Return the activated widget. (BR-01)
4. return result

## Outputs
| Output | Consumer | Type | Description |
|--------|----------|------|-------------|
| Activated widget | User | widget | The widget now in the active status. |

## Customers
- User — Sees the widget become active.

## Business Rules
- **BR-01** — A widget may only be activated when it is currently in the draft status.

## Failure modes
- **Soft failure** (returns `success=false` + `message`): The widget is not in the draft status.
- **Hard failure** (throws): The widget does not exist.
