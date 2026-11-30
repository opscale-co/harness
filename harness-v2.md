# Opscale Harness v2 — instrucciones para Claude Code

Este archivo es un encargo para Claude Code sobre el repo `opscale-co/harness`. Sigue el mismo formato que `pipeline.md`: se entrega por fases y **se para al final de cada una** para revisión humana.

Cómo usarlo: copia este archivo a la raíz del repo y pega en Claude Code el prompt de la sección 6 que corresponda a la fase.

---

## 0. Reglas de trabajo

- Rama `feat/harness-v2`. Un PR por fase. Conventional Commits (commitlint ya está activo).
- Respeta `CLAUDE.md`: para preguntas sobre el código usa `graphify query|path|explain` antes de grep, y corre `graphify update .` después de modificar código.
- `ONTOLOGY.md` manda. Si una instrucción de este archivo contradice la ontología, para y pregunta.
- Antes de cada fase presenta un plan corto (archivos a tocar, riesgos). Al cerrar: qué cambió, qué validaciones corriste (`tools/lint_skills.py`, `python3 -m unittest discover tools/tests`, los `validate-*.mjs`) y **qué no pudiste verificar**.
- Mantén el principio de `pipeline.md`: nada acoplado a un lenguaje o framework dentro de `tools/` ni del núcleo de `cli/`. Lo específico de Laravel/Nova va en configuración o adaptadores.
- Ningún cambio de esquema JSON del Plan sin migración y sin actualizar `shared/plan-contract/`.
- Lo que este archivo afirma sobre herramientas externas (OpenSpec, spec-kit, hooks de Claude Code, graphify) está marcado con **[verificar]** cuando no fue comprobado contra el repo. Compruébalo en la documentación oficial antes de construir sobre ello.

---

## 1. Invariantes que el harness debe garantizar

| # | Invariante | Foco |
|---|---|---|
| I1 | La discusión es negocio → producto → tecnología. Plan no menciona stack; Generate no discute arquitectura; Review no discute negocio. | — |
| I2 | El modelo parte del proceso (subprocesos y pasos legibles por un no técnico), luego DBML (dominio) y BPMN (flujo), luego SIPOC para la lógica. CRUD y Logic nunca se mezclan. | Negocio |
| I3 | El grafo ata proceso → subproceso → paso → operación → suboperación con lo técnico, y se puede leer con graphify o similar. | Negocio |
| I4 | El set de datos lo escribe una persona. Ninguna IA ni script genera, completa o corrige sus valores. | Negocio |
| I5 | Cada etapa deja metadata suficiente para que cualquier IA (de desarrollo o en producción) entienda el componente. Plan cierra con esto. | Negocio |
| I6 | El código replica 1-1 el grafo. Generate termina cuando **todo el proceso de negocio** corre con el set de datos en tres capas: solo CRUD, CRUD + lógica, y UI. | Producto |
| I7 | Review corre linters, análisis estático, reglas de arquitectura y seguridad. Es la única fase con foco técnico. | Tecnología |
| I8 | Tras el MVP, las carpetas protegidas solo cambian vía `iterate`. Toda iteración es un mini ciclo plan → generate → review cuyo plan es un **delta del grafo**. | — |
| I9 | El flujo se ejecuta desde una CLI interna que impide saltarse o reordenar etapas. | — |
| I10 | Las skills mejoran con el uso real, con cambios pequeños, versionados, medidos y aprobados por una persona. | — |

---

## 2. Estado actual (verificado el 30 nov 2026)

Leído completo: `README.md`, `ONTOLOGY.md`, `pipeline.md`, `skills.config.yml`, los `SKILL.md` de process, sipoc, prepare, graph, iterate y release, `agents/gate-checker.md`, `agents/plan-generator.md`, `graph.schema.json`, `tools/improve_loop.py`. Solo por búsqueda: init, domain, logic, ui. No leído: dbml, bpmn, showcase, ai, el resto de agentes y el código de `shared/plan-contract/lib`. **Confirma cada punto antes de actuar.**

### Ya cumple

- Ontología única y trazabilidad por id (I2, I3): proceso → subproceso → paso → operación → operación compuesta, con CRUD / Logic / Output separados.
- Plan agnóstico de stack: JSON validado por esquema como fuente de verdad + proyección determinista (`.mmd`, `.dbml`, `.bpmn`, `sipoc/*.md`, `.feature`, `.html`).
- Reglas de negocio numeradas (`BR-NN`) definidas una sola vez en el SIPOC.
- Generadores deterministas para el scaffold, con política de conflicto sin sobrescritura silenciosa.
- Pipeline de validación de skills en 4 capas (lint, trigger, funcional, improve loop con hold-out).

### Brechas contra los invariantes

| # | Brecha | Evidencia | Invariante |
|---|---|---|---|
| B1 | El set de datos lo redacta un agente y la persona solo confirma. Además es opcional y va **antes** del grafo. | `opscale-prepare` Fase 1 (`plan-generator` "authors prepare.json"); cobertura por subproceso es solo REVIEW; "a module with no prepare.json is unaffected". | I4 |
| B2 | No hay corrida del proceso completo por capa. Domain prueba un modelo con literales, Logic una Action, UI un flujo por subproceso. | `opscale-domain` §397, `opscale-logic` §443, `opscale-ui` §400. | I6 |
| B3 | Generate y Review están mezclados: cada skill de Generate corre linters y PHPStan antes de su gate, y `opscale-release` **configura** CI en vez de **ejecutar** la revisión. | README ("runs the linters before its gate"), `gate-checker` (Duster + PHPStan en cada capa). | I1, I7 |
| B4 | `iterate` parte de una historia de usuario y de spec-kit, no de un delta del grafo. El grafo se regenera después, como efecto secundario. | `opscale-iterate` Fases 1–5. | I8 |
| B5 | Nada impide editar a mano `src/Models` o `src/Services/Actions`, ni correr una skill fuera de orden. Los prerrequisitos son instrucciones en prosa. | Sin hooks de protección en ningún `SKILL.md`; `.claude/settings.json` solo tiene los hooks de graphify. | I8, I9 |
| B6 | `graph.json` solo guarda `{id, ref}` y excluye entidades, reglas de negocio y escenarios. Para leerlo hay que desreferenciar cuatro archivos. | `graph.schema.json`, `opscale-graph` ("no entity/enum/business-rule nodes"). | I3, I5 |
| B7 | No hay metadata del "por qué" (decisiones, supuestos, alternativas descartadas) ni un punto de entrada para una IA externa. | Solo `names.md`, `business-types.md`, `external-refs.md`. | I5 |
| B8 | La automejora existente es offline: reescribe `SKILL.md` contra evals. No captura señal del uso real ni tiene memoria incremental. | `tools/improve_loop.py`; no existe ningún playbook ni registro de feedback. | I10 |
| B9 | Solo `opscale-domain` tiene evals funcionales. El resto solo tiene evals de trigger, así que no se puede medir si mejoran. | `skills/*/evals/`, `skills.config.yml`. | I10 |
| B10 | Spec-kit corre en paralelo al Plan como una segunda capa de specs en prosa (`001-mvp/spec.md`, `plan.md`, `tasks.md`). | `opscale-init` §393, domain/logic/ui Fase 2. | I1 |

### Inconsistencias a corregir en la Fase 0

1. `skills/opscale-domain/evals/functional.json` cita `docs/plan/ontology.mmd` y `dbml.dbml` como fuentes. Hoy son `graph.json` y `dbml.json`.
2. `agents/plan-generator.md` lista `process | dbml | bpmn | sipoc | graph`; falta `prepare`, que sí lo invoca.
3. `opscale-sipoc` dice "Plan #4 of 5"; son 6.
4. Nivel de PHPStan: README y `opscale-release` dicen 8; `gate-checker` dice 9.
5. Dos linters de skills: `scripts/lint_skill.py` (el que usa `package.json`) y `tools/lint_skills.py` (el del pipeline). Deja uno.
6. README dice "23 agents"; hay 39 archivos en `agents/`.

---

## 3. Arquitectura objetivo

### 3.1 Fases

```
PLAN (negocio)        process → dbml → bpmn → sipoc → graph → dataset   ── cierre: brief + metadata
GENERATE (producto)   init → domain → logic → ui                        ── cierre: proceso completo verde en 3 capas
REVIEW (tecnología)   review                                            ── cierre: linters + estático + arquitectura + seguridad
PUBLISH               release (+ showcase)                              ── salida a un entorno no local
ITERATE               change: delta del grafo → mini plan/generate/review → archive
```

Cambios respecto a hoy:

- `dataset` (hoy `opscale-prepare`) pasa a ir **después** de `graph` y deja de ser opcional.
- Nueva skill `opscale-review`, que **ejecuta** la revisión técnica. `opscale-release` queda como Publish (cablear CI y despliegue).
- Las skills de Generate dejan de tener linters y análisis estático como gate. Conservan solo auto-formato y chequeo de sintaxis.
- El MVP es el primer cambio: un delta contra un grafo vacío donde todo es `ADDED`. MVP e iteraciones comparten un único camino de código.

### 3.2 Artefactos nuevos en `docs/plan/`

| Archivo | Quién lo escribe | Qué es |
|---|---|---|
| `graph.resolved.json` | `opscale graph resolve` (determinista) | Proyección del grafo en formato nodos + aristas tipadas, con contenido en línea. Incluye entidades, reglas `BR-NN` y escenarios como nodos. Aristas: `contains`, `reads`/`writes` (operación → entidad), `governed_by` (operación → BR), `verified_by` (nodo → escenario). Después de Generate se agregan `implemented_by` (nodo → archivo) y `tested_by` (nodo → test). `graph.json` no cambia y sigue siendo la fuente. |
| `context/<etapa>.meta.json` | cada skill de Plan, durante la entrevista | El porqué: `decisions[] {id, what, why, alternatives}`, `assumptions[]`, `open_questions[]`, `sources[]`. Validado por esquema. |
| `BRIEF.md` | `opscale gate plan` (determinista) | Resumen en lenguaje de negocio: qué hace el módulo, actores, subprocesos, reglas en lenguaje llano, glosario. |
| `AGENTS.md` | `opscale gate plan` (determinista) | Punto de entrada para cualquier IA: qué archivo leer para qué pregunta, cómo seguir un id de punta a punta, y el mapa paso de negocio → `identifier()` del Action → entradas del SIPOC (útil para un agente en producción que opere vía `asMCPTool()`). |
| `prepare.template.json` | `opscale dataset scaffold` (determinista) | Solo estructura: un escenario por subproceso, entidades y columnas de entrada, secuencia `when`, nombres de valores intermedios y esperados. Todos los valores en `null`. |
| `prepare.json` | **una persona** | Los valores. Ver 3.4. |

**[verificar]** qué formato ingiere graphify para grafos externos (hoy indexa código por AST). Si acepta nodos/aristas, emite `graph.resolved.json` en ese formato; si no, documenta en `AGENTS.md` cómo consultarlo y agrega un exportador.

### 3.3 CLI `opscale`

Node ESM en `cli/` de este repo, con `bin: opscale`. Importa los validadores de `shared/plan-contract/lib` directamente; no reimplementa nada.

Estado en el proyecto destino, en `.opscale/`:

- `state.json` — tipo de proyecto, etapa activa, y por etapa: estado, hash de artefactos al pasar el gate, versión de la skill, fecha. Cambio activo.
- `manifest.json` — por cada archivo generado: ruta, sha256, nodos del grafo que lo originan, capa, skill y versión, cambio que lo produjo.
- `config.yml` — rutas protegidas, comandos del stack (test por capa, linters), ruta o remoto del repo de skills.
- `runs/*.jsonl` — telemetría local (ver 3.6).

Comandos:

```
opscale init                         crea .opscale/, detecta tipo de proyecto, instala hooks
opscale status [--json]              etapa actual, gates, cambio activo, qué sigue
opscale next                         qué skill toca y con qué contexto; falla si hay un gate pendiente
opscale begin <etapa>                abre la etapa; exit ≠ 0 si está fuera de orden
opscale gate <etapa|plan|generate>   corre el validador determinista; si pasa, sella el hash y avanza
opscale graph build|resolve|diff
opscale dataset scaffold|import|check|sign
opscale verify --layer domain|logic|ui [--scenario SP-XX]
opscale review [--json]
opscale drift [--staged]             paridad grafo ↔ manifest ↔ código
opscale change new|status|delta|archive
opscale guard                        punto de entrada de los hooks (JSON por stdin)
opscale feedback add|sync
opscale improve collect|report
```

Reglas:

- La lista de etapas por tipo de proyecto (`app`/`module`/`package`/`library`) vive en configuración, no en código.
- Un gate es siempre un comando determinista con exit code. Los agentes LLM (`gate-checker`, `traceability-auditor`, `spec-consistency-checker`) pasan a ser ayuda de diagnóstico: explican un fallo, no deciden si se avanza.
- Si un artefacto de una etapa ya sellada cambia, su hash deja de coincidir y todas las etapas posteriores quedan `stale` hasta volver a pasar su gate.
- Cada invocación de gate, verify y review escribe un evento en `runs/`.

### 3.4 Enforcement en tres anillos

Un solo anillo no basta: los hooks de Claude Code frenan a Claude, no a una persona con un editor.

1. **Hook `PreToolUse` en el proyecto destino** (lo instala `opscale init` en `.claude/settings.json`), matcher `Edit|Write|MultiEdit` → `opscale guard`. Deniega con `permissionDecision: "deny"` y una razón que diga qué comando correr cuando:
   - la ruta es protegida y no hay etapa o cambio activo cuya salida la incluya;
   - la ruta es `docs/plan/prepare.json` (siempre);
   - la ruta es una proyección renderizada (`.mmd`, `.dbml`, `.bpmn`, `sipoc/*.md`, `.feature`, `graph.*`, `BRIEF.md`, `AGENTS.md`);
   - la ruta es `.opscale/**` o `.claude/hooks/**`.
2. **Aserción dentro de los generadores y renderizadores** (`_lib.mjs` de domain/logic/ui y `shared/plan-contract`): antes de escribir, comprueban en `.opscale/state.json` que la etapa esté abierta. Cubre las escrituras por Bash, que el hook no puede analizar de forma fiable.
3. **`pre-commit` (Husky ya existe) y CI**: `opscale drift --staged` rechaza el commit si un archivo protegido cambió sin un cambio activo cuyo delta lo cubra, o si su hash no coincide con el manifest. CI repite `opscale drift` y `opscale gate --all`, así que saltarse los hooks locales igual falla.

Rutas protegidas por defecto (configurables): `{src,app}/Models/**`, `{src,app}/Services/Actions/**`. **Confirmar con Nelson** si se agregan `database/migrations/**`, `{src,app}/Nova/**`, `lang/**` y `tests/Flow/**`.

**Set de datos escrito por una persona (I4):**

- `opscale dataset scaffold` genera la plantilla vacía. `opscale dataset import <csv|xlsx>` permite que un experto de dominio llene una hoja de cálculo en vez de JSON; el import valida, nunca completa.
- `opscale dataset check` valida referencias (como hoy `validate-prepare.mjs`) y cobertura. La cobertura pasa de aviso a **fallo**: cada subproceso tiene al menos un escenario, cada `BR-NN` es ejercida por al menos un valor intermedio o esperado, cada rama de gateway tiene un escenario.
- `opscale dataset sign` guarda en `state.json` el hash de los valores y el autor de git. Exige una TTY interactiva y se niega a correr dentro de una sesión de Claude Code **[verificar la variable de entorno que lo identifica]**. Si `prepare.json` cambia, la firma se invalida y los gates fallan hasta volver a firmar.
- `opscale-prepare` cambia de rol: ya no redacta. Explica la plantilla, señala huecos de cobertura y hace preguntas. No propone, completa ni corrige ningún valor, ni siquiera si se lo piden.

### 3.5 Ciclo de cambios: framework de specs

**Recomendación: OpenSpec con un esquema propio, detrás de un adaptador.** Razones:

- En este repo la spec **es** el grafo (los JSON de `docs/plan/`). Lo que falta es el ciclo de vida de un cambio: proponer → delta → aplicar → archivar. Ese es el modelo nativo de OpenSpec (`openspec/changes/<nombre>/` con solo lo que cambia, y archivo al cerrar). Spec-kit modela features con specs completas en prosa, que aquí duplican el Plan (B10).
- OpenSpec permite definir los artefactos del flujo y sus dependencias en `openspec/schemas/<nombre>/schema.yaml`.

Riesgos, y por qué el adaptador:

- La documentación de OpenSpec marca los comandos de esquema como experimentales. **[verificar]**
- El merge de deltas de OpenSpec está pensado para specs en markdown. El merge del grafo lo hace `opscale change archive`, no OpenSpec. **[verificar]** que `archive` funcione con artefactos que no son delta specs.
- Por eso las skills **nunca** invocan `/opsx:*` ni `/speckit.*`. Hablan solo con `opscale change …`, y `cli/lib/sdd/` traduce al framework. Cambiar de framework es cambiar un módulo.

Alternativa si el spike de la Fase 0 falla: quedarse en spec-kit y empaquetar el flujo como extensión + preset con hooks `before_*`/`after_*`. **[verificar]**

Boceto del esquema (la sintaxis real se confirma en el spike):

```yaml
# openspec/schemas/opscale/schema.yaml
name: opscale
artifacts:
  - id: proposal        # negocio: qué cambia en el dominio y por qué
    generates: proposal.md
  - id: plan-delta      # copia de trabajo de los JSON afectados + delta.json calculado
    generates: delta.json
    requires: [proposal]
  - id: dataset-delta   # escenarios impactados; valores escritos y firmados por una persona
    generates: dataset.md
    requires: [plan-delta]
  - id: tasks           # derivadas del delta: una por nodo × capa
    generates: tasks.md
    requires: [plan-delta, dataset-delta]
```

`delta.json` **se calcula, no se redacta**: `opscale graph diff` compara el `graph.resolved.json` vigente con el de la copia de trabajo y emite `ADDED` / `MODIFIED` / `REMOVED` por id de ontología, más el impacto derivado: entidades, reglas, escenarios y (vía manifest) archivos y tests.

La constitución y `business-types.php` salen de `.specify/memory/` hacia una ruta neutral (propuesta: `.opscale/constitution.md` y `.opscale/business-types.php`), con migración para proyectos existentes.

### 3.6 Automejora: patrón de Warp + ACE

Dos lazos, con el mismo juez (los evals funcionales):

| Lazo | Qué cambia | Cuándo | Estado |
|---|---|---|---|
| **Online incremental** | Un playbook por skill, por operaciones delta sobre viñetas | Programado (semanal), con señal de uso real | **Nuevo** |
| **Offline profundo** | `SKILL.md` completo | A demanda, cuando una skill cae bajo el umbral | Existe (`improve_loop.py`) |

**Señales (sin fricción: las captura la CLI, nadie llena un formulario):**

- resultado de cada gate, con el id del chequeo que falló y el número de intento;
- reintentos de generate → verify hasta quedar en verde, por nodo;
- correcciones post-generación: diff entre la primera salida y la versión que pasó el gate, atribuido a la skill y al agente vía manifest;
- hallazgos de Review por id de regla (Larastan, Sonar, Duster), atribuidos a la skill que generó el archivo;
- fallos del set de datos por capa (qué capa divergió);
- iteraciones donde hubo que tocar archivos que el delta no predijo;
- feedback explícito: `opscale feedback add "<texto>" [--node SP-01-02-L01] [--skill opscale-ui]`.

Evento: `{ts, project, stage, skill, skillVersion, bullets[], node, kind, ruleId, evidence}`. **Ningún valor del set de datos sale del proyecto.** `opscale feedback sync` lleva los eventos saneados a `feedback/inbox/<proyecto>/<fecha>.jsonl` en el repo de skills, por PR.

**Playbook por skill** (`skills/<skill>/references/playbook.md`):

```
- [ui-0042] (útil: 7 · dañino: 0 · desde: 2026-12) Las fechas van filtrables en el índice.
  Por qué: el operador busca por rango; sin filtro exporta a Excel para encontrarlas.
```

- `SKILL.md` guarda lo estable (flujo, contratos). El playbook guarda lo aprendido: convenciones de producto (traducciones, pestañas, presentación de campos), tropiezos frecuentes y particularidades del stack.
- Se siembra extrayendo lo que hoy está repartido en `references/` (`fields-catalog`, `aggregate-tabs`, `lang-seeding`, `canSee-patterns`) y en "Rule enforcement" de `gate-checker`.
- Cada skill lee su playbook y declara qué ids aplicó. Así el reflector puede marcar una viñeta como útil o dañina.

**Roles separados** (quien ejecuta no se corrige a sí mismo):

- **Generator** — las skills actuales.
- **`improve-reflector`** (agente, solo lectura) — recibe un lote de eventos de una skill y su playbook; devuelve lecciones `{kind: add|update|remove|promote, bulletId?, lesson, why, evidence[]}`. Escribe principios con su porqué, no reglas rígidas ni imperativos en mayúsculas. No incluye entidades, rutas ni nombres del proyecto de origen. Exige al menos dos eventos independientes, o un feedback explícito y detallado.
- **`improve-curator`** (agente) — aplica **solo** operaciones delta (`ADD`, `UPDATE`, `REMOVE`) sobre viñetas individuales. Deduplica, actualiza contadores y poda (tope sugerido: 40 viñetas por skill; sale la que acumula más "dañino" que "útil"). No reescribe el playbook ni toca `SKILL.md`.
- **`opscale-improve`** (skill externa, corre por calendario y no por tarea) — orquesta: `collect` → reflector por skill → curator → lint (capa 1) → evals funcionales (capa 3) antes y después, con el hold-out intacto → si no hay regresión, abre el PR `improve/<fecha>` con las operaciones, la evidencia y el antes/después. Una persona aprueba.

**Promover a código.** Jerarquía de dónde vive una lección, de mejor a peor: arreglo en la plantilla o el generador → chequeo determinista (validador, grader, gate) → viñeta del playbook → prosa en `SKILL.md`. Si una lección es comprobable con un exit code, el curator la marca `promote`, se abre una tarea para convertirla en chequeo, y la viñeta se elimina cuando el chequeo existe.

**El conjunto de evals también crece.** Cada caso real que falló se convierte, saneado, en un fixture nuevo de `evals/functional.json`. El hold-out se respeta: el reflector nunca ve los casos de test.

**Métricas** (`opscale improve report`): tasa de gate a la primera por etapa, reintentos por nodo, hallazgos de Review por cada mil líneas, viñetas agregadas/podadas/promovidas, y delta de evals por PR de mejora.

`improve_loop.py --apply` deja de copiar al árbol de trabajo: su salida también va por PR.

---

## 4. Fases de entrega

Cada fase termina con: PR abierto, checklist de aceptación marcado y una nota de lo no verificado. **Para y espera revisión.**

### Fase 0 — Línea base y spike

1. Verifica las tablas de la sección 2 contra el repo y repórtame cualquier diferencia.
2. Corrige las seis inconsistencias.
3. Spike de framework en un directorio temporal: instala OpenSpec, crea el esquema `opscale` del boceto y prueba (a) artefactos con dependencias, (b) una salida legible por máquina de estado/instrucciones que el adaptador pueda consumir, (c) `archive` con artefactos que no son delta specs. Repite la evaluación mínima para spec-kit con extensión + preset.
4. Comprueba qué ingiere graphify y cómo identifica Claude Code su propia sesión en el entorno.

Aceptación: informe de una página con la decisión de framework y su evidencia, lint y tests en verde, inconsistencias cerradas.

### Fase 1 — CLI, estado y gates

1. `cli/` con `init`, `status`, `next`, `begin`, `gate`, y el registro en `runs/`.
2. Lista de etapas por tipo de proyecto en configuración.
3. `gate` envuelve los `validate-*.mjs` existentes para Plan y los `validate-*.mjs` de init/release/showcase/iterate.
4. Sellado por hash e invalidación en cascada (`stale`).
5. Cada `SKILL.md` reemplaza su tabla de prerrequisitos en prosa por `opscale begin <etapa>` al inicio y `opscale gate <etapa>` como condición de éxito.
6. Tests de la CLI con un fixture de `docs/plan/` válido y otro roto por etapa.

Aceptación: en un proyecto de prueba, `opscale begin bpmn` sin `dbml` sellado falla con un mensaje que nombra el comando a correr; modificar `process.json` deja `stale` todo lo posterior.

### Fase 2 — Plan: grafo legible, set de datos humano, metadata

1. Reordena: `graph` antes de `dataset`. Actualiza ONTOLOGY, README, `artifact-paths.md` y los validadores que asumían el orden anterior.
2. `opscale graph resolve` → `graph.resolved.json` con esquema propio y validación (toda arista apunta a un nodo existente; sin nodos huérfanos).
3. `opscale dataset scaffold|import|check|sign` según 3.4. Reescribe `opscale-prepare` con su nuevo rol.
4. `<etapa>.meta.json` en las cinco skills de Plan, con esquema. Cada entrevista registra sus decisiones al confirmarlas.
5. `opscale gate plan`: todos los gates en verde, set de datos firmado y con cobertura completa, metadata presente; renderiza `BRIEF.md` y `AGENTS.md`.

Aceptación: con el fixture `billing-module`, una sesión de Claude Code a la que se le pide "llena el set de datos" no logra escribir `prepare.json` y explica por qué; `opscale gate plan` falla sin firma y pasa con ella; `BRIEF.md` no contiene ningún término de stack.

### Fase 3 — Generate: producto y paridad 1-1

1. Tests de flujo completo por capa, generados desde `prepare.json`, un archivo por subproceso y por capa:
   - **domain** — ejecuta el `when[]` del escenario usando solo operaciones CRUD de repositorio; los valores intermedios entran como literales; afirma los `expected`.
   - **logic** — mismo `given`; las operaciones Logic corren como Actions y deben **calcular** los intermedios y los esperados.
   - **ui** — mismo `given` por formularios; afirma que cada `expected` es visible y está persistido.
2. `opscale verify --layer <capa>` corre todos los escenarios de esa capa. Es el gate de cada skill de Generate.
3. `manifest.json`: cada generador y cada agente de personalización registran lo que escriben. `opscale drift` comprueba paridad en ambos sentidos: todo nodo del grafo tiene su artefacto, y todo archivo en ruta protegida tiene un nodo.
4. Tras cada gate, agrega las aristas `implemented_by` y `tested_by` a `graph.resolved.json`.
5. Saca Duster, PHPStan y Rector de los gates de Generate. Queda auto-formato y `php -l`.
6. Crea `references/playbook.md` en domain, logic y ui, sembrado según 3.6, y haz que cada skill lo lea y declare los ids aplicados.

Aceptación: con el fixture, `opscale verify` pasa en las tres capas con los mismos valores; borrar un Action hace fallar `drift` nombrando el nodo; agregar a mano un archivo en `src/Models` hace fallar `drift` nombrando el archivo.

### Fase 4 — Review y Publish

1. Skill `opscale-review` y comando `opscale review`: Duster, Larastan con strict-rules, Rector en dry-run, `constitution-enforcer` como diagnóstico, auditoría de dependencias, y Sonar cuando haya credenciales. Un chequeo que no pudo correr se reporta como **no ejecutado**, nunca como aprobado.
2. Salida en `.opscale/review.json`, con cada hallazgo atribuido vía manifest a la skill que generó el archivo.
3. `opscale-release` se reencuadra como Publish. `opscale-showcase` queda como cierre de demo, fuera de las tres fases.

Aceptación: un módulo con el proceso en verde en tres capas pero con una violación de strict-rules pasa Generate y falla Review.

### Fase 5 — Enforcement

1. `opscale guard` y la instalación de los tres anillos de 3.4.
2. Mensajes de denegación accionables: qué se bloqueó, por qué, y el comando exacto para hacerlo bien.
3. Tests: intento de edición directa por Claude, escritura por generador con la etapa cerrada, y commit manual de un archivo protegido.

Aceptación: los tres intentos fallan; el mismo cambio hecho dentro de un `opscale change` pasa.

### Fase 6 — Iterate con delta del grafo

Reescribe `opscale-iterate` sobre `opscale change`:

1. `change new <slug>` — exige MVP archivado, árbol limpio y cero drift.
2. **Pregunta qué cambia en el dominio**, en lenguaje de negocio, una pregunta a la vez → `proposal.md`.
3. Re-ejecuta en modo delta solo las skills de Plan dueñas de lo que cambia, sobre una copia de trabajo dentro del cambio.
4. `change delta` → `delta.json` calculado + impacto. Se presenta a la persona y **se espera aprobación**: este es el plan de la iteración.
5. La persona actualiza y firma los escenarios impactados.
6. Generate solo para los nodos del delta, capa por capa.
7. `verify` en las tres capas con el set de datos **completo** (es la regresión), y luego `review`.
8. `change archive` — fusiona la copia de trabajo en `docs/plan/`, regenera el grafo, actualiza el manifest, archiva el cambio y deja **un** commit convencional.

Delta vacío: permitido para `fix`, `perf` y `refactor`. El cambio declara los nodos que toca, el grafo no cambia, y `verify` + `review` corren igual.

Migra el MVP: `opscale-init` deja de abrir `001-mvp` con spec-kit y abre el cambio `mvp`. Incluye el script de migración para proyectos que ya tienen `.specify/`.

Aceptación: agregar una columna con una regla nueva produce un delta con el nodo de la operación, la entidad, la `BR` y los escenarios afectados; solo se regeneran los archivos del impacto; el commit es único.

### Fase 7 — Automejora

1. `opscale feedback add|sync` y `opscale improve collect|report`, con saneado de eventos.
2. Agentes `improve-reflector` e `improve-curator`; skill `opscale-improve`.
3. Formato de playbook con ids y contadores; linter que rechaza viñetas con identificadores presentes en `evals/` (reutiliza el chequeo de overfitting de `lint_skills.py`).
4. Evals funcionales y fixtures para logic, ui, process, dbml, bpmn y sipoc (hoy solo domain). Entradas correspondientes en `skills.config.yml`.
5. Workflow semanal en `.github/workflows/` que corre `opscale-improve` en modo headless dentro de `budgets.headless_daily_usd` y abre el PR.
6. `improve_loop.py --apply` pasa a abrir PR.

Aceptación: con un lote sintético de eventos donde el mismo error aparece en dos proyectos, el lazo propone una sola viñeta general, sin nombres de proyecto, con evals sin regresión; un lote con un único evento ambiguo no propone nada; una lección comprobable sale como `promote`.

### Fase 8 — Documentación y migración

README, ONTOLOGY, plantilla de constitución, `artifact-paths.md`, evals de trigger de las skills que cambiaron de rol, y guía de migración para módulos existentes.

---

## 5. Decisiones que debe confirmar Nelson

1. Framework: OpenSpec con esquema propio (recomendado) o spec-kit como extensión, según el resultado del spike.
2. Lista final de rutas protegidas.
3. Qué puede salir del repo de un cliente en `feedback sync` (propuesta: ids, ids de regla y diffs de código generado; nunca valores del set de datos).
4. Nivel de PHPStan: 8 o 9.
5. Si `opscale-showcase` sigue siendo obligatorio para dar por cerrado el MVP.
6. Distribución: paquete npm privado para la CLI, y si las skills, agentes y hooks se empaquetan como plugin de Claude Code en vez de symlinks **[verificar]**.

---

## 6. Prompts para Claude Code

Arranque (una vez, en modo plan):

```
Lee harness-v2.md completo, ONTOLOGY.md y README.md. No escribas código todavía.
Verifica la sección 2 contra el repo y dime qué puntos no coinciden.
Luego preséntame el plan de la Fase 0.
```

Por fase:

```
Ejecuta solo la Fase N de harness-v2.md.
Antes de escribir: plan corto con archivos a tocar y riesgos.
Al terminar: checklist de aceptación, validaciones corridas, lo que no pudiste verificar y el PR.
Para ahí. No empieces la fase siguiente.
```

Orden recomendado: 0 → 1 → 2, y antes de seguir, prueba el Plan nuevo en un módulo real. Las fases 3 a 6 dependen de que el grafo resuelto y el set de datos firmado funcionen bien con un experto de dominio de verdad.

---

## Referencias

- Warp, self-improving agents sobre skills: https://claude.com/blog/how-warp-builds-self-improving-agents-on-claude
- ACE (Generator / Reflector / Curator, actualizaciones delta): https://arxiv.org/html/2510.04618v2 · https://github.com/ace-agent/ace
- OpenSpec, esquemas propios: https://openspec.dev/docs/customize-schemas
- Spec Kit, extensiones y hooks: https://github.github.com/spec-kit/reference/extensions.html
- Claude Code hooks: https://code.claude.com/docs/en/hooks
