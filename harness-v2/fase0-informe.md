# Harness v2 — Fase 0: línea base y spike

Rama `feat/harness-v2`. Fecha: 2026-11-30.

## 1. Verificación de la sección 2 de `harness-v2.md`

La sección 2 (estado actual + brechas + inconsistencias) se comprobó contra el repo y es
**exacta en todos sus puntos**. Resumen:

- **Las 6 inconsistencias**: confirmadas (ver §2, todas corregidas).
- **Brechas B1–B10**: confirmadas. Evidencia clave:
  - Sin `cli/` ni `bin: opscale`. Orquestación en `tools/` (Python) + `.mjs` por skill; único
    acoplamiento al stack: `skills.config.yml`.
  - Orden Plan actual `process → dbml → bpmn → sipoc → prepare → graph` (prepare **antes** de
    graph), en el frontmatter de cada `SKILL.md` y en `artifact-paths.md`.
  - `prepare.json` lo autoría el agente `plan-generator`; es opcional; cobertura = REVIEW/exit 2
    (aviso), no fallo. (`opscale-prepare/SKILL.md`)
  - Sin hooks de protección: `.claude/settings.json` solo tiene 2 hooks de graphify.
  - `graph.schema.json` = jerarquía anidada `{id, ref}`, sin nodos de entity/enum/business-rule.
  - Metadata solo `context/{names,business-types,external-refs}.md`; sin "por qué".
  - `opscale-iterate` parte de user story + spec-kit, no de delta del grafo.
  - Evals: solo `opscale-domain` tiene `functional.json`; el resto solo `trigger.json`.

Sin diferencias que reportar: el plan de `harness-v2.md` puede construirse sobre esta base.

## 2. Corrección de las 6 inconsistencias

| # | Archivo(s) | Cambio |
|---|---|---|
| 1 | `skills/opscale-domain/evals/functional.json` | `ontology.mmd`→`graph.json`, `dbml.dbml`→`dbml.json` (líneas 7 y 59) |
| 2 | `agents/plan-generator.md` | añadido `prepare` a la lista de skills (2 ocurrencias) |
| 3 | `skills/opscale-sipoc/SKILL.md` | "Plan #4 of 5"→"Plan #4 of 6" |
| 4 | `README.md`, `opscale-release/SKILL.md`, `agents/quality-runner.md` (×2) | PHPStan unificado a **nivel 9** (decisión de Nelson); `gate-checker` ya estaba en 9 |
| 5 | `tools/lint_skills.py`, `package.json`, `.husky/pre-commit`; borrado `scripts/lint_skill.py` | **Un solo linter**: se fusionaron en `tools/lint_skills.py` los chequeos únicos del linter de scripts (§1-3 de estilo + prosa-en-inglés como error). `quick_validate.py` se conserva (lo usa `validate:skills` y `package_skill.py`) |
| 6 | `README.md` | "23 agents"→"39 agents" |

Nota: durante la fusión del linter se detectó que el nuevo skill `opscale-prepare` (untracked,
trabajo en curso) tenía una `description` de 626 chars (> límite duro 50-500) — se recortó a
rango. Era un fallo preexistente del WIP, no introducido aquí, pero bloqueaba el lint.

### Decisiones de Nelson resueltas en esta fase
- **D4 (nivel PHPStan): 9.**
- **Linter (#5): fusionar y dejar uno** (`tools/lint_skills.py`).

## 3. Validaciones corridas

- `python3 -m unittest discover tools/tests` → **17 tests OK**.
- `python3 tools/lint_skills.py` (14 skills) → **0 errores, 18 warnings** (todos preexistentes:
  overfit/size; ningún warning nuevo de los chequeos fusionados sobre skills reales).
- Chequeos nuevos del linter verificados con un skill sintético: `language` (error en
  frontmatter y body), `description-when/trigger/scope`, `imperative-phrasing`, `examples`
  (warnings) — **todos disparan correctamente**.
- `functional.json` sigue siendo JSON válido; `quick_validate.py` sigue pasando.

## 4. Checks de entorno (cierran marcas [verificar])

- **Identificación de sesión de Claude Code**: el entorno expone `CLAUDECODE=1`,
  `CLAUDE_CODE_SESSION_ID=<uuid>`, `CLAUDE_CODE_ENTRYPOINT=cli`, `AI_AGENT=claude-code_...`,
  `CLAUDE_CODE_SESSION_ATTENDED=1`. → `opscale dataset sign` (Fase 2, I4) debe **negarse cuando
  `CLAUDECODE` está presente** (y exigir TTY). Marca [verificar] cerrada.
- **Ingesta de graphify**: graphify es nativamente nodos+aristas en `graph.json`; sus comandos
  `merge-graphs` y `diagnose multigraph` consumen JSON con forma graph.json. → `graph.resolved.json`
  (Fase 2) debe emitirse en la forma `graph.json` de graphify para ser ingestible; falta confirmar
  el esquema exacto de nodos/aristas que espera (hacerlo al construir el resolver en Fase 2).

## 5. Spike de framework (OpenSpec vs spec-kit)

Ejecutado en un directorio temporal aislado; ambos frameworks se instalaron y se probaron con
comandos reales.

**Instalación (verificada):**
- OpenSpec real = **`@fission-ai/openspec@2.2.0`** (el npm `openspec` pelado es un placeholder
  muerto `0.0.0`). Instala por curl/brew/nix/npm.
- spec-kit = `uvx --from git+https://github.com/github/spec-kit.git specify` → CLI `1.4.6.dev0`.

**OpenSpec — evidencia:**
- **(a) Esquema propio con dependencias (`requires:`)** — **FUNCIONA, pero EXPERIMENTAL.** El
  CLI marca `schema` como experimental y `schema init` **rechaza IDs de artefacto propios**
  (solo acepta los 4 built-in). La vía soportada es `schema fork spec-driven opscale` +
  editar a mano `openspec/schemas/opscale/schema.yaml`. Con el boceto literal del plan
  (`plan-delta→delta.json requires:[proposal]`, etc.), `schema validate opscale --json` →
  `{"valid":true,"issues":[]}`.
- **(b) Salida legible por máquina** — **FUNCIONA, de primera clase.** `openspec status
  --change <id> --json` devuelve por artefacto `ready`/`blocked` + `missingDeps` + rutas de
  salida resueltas (incl. `delta.json` no-markdown) + `isPlanningComplete` + `nextSteps`
  literales. Es una máquina de estado parseable por el adaptador, derivada de las cadenas
  `requires:`.
- **(c) `archive` con artefactos que NO son delta-specs** — **FUNCIONA limpio.** Con
  `delta.json` + archivos copiados y un esquema **sin** artefacto `specs` (`skip_specs`),
  `archive` = mover el directorio del cambio a `changes/archive/<fecha>-<nombre>/` byte-a-byte,
  sin tocar `specs/`. La fusión de delta-specs (la única parte que asume markdown) se omite por
  esquema.

**spec-kit — evidencia:**
- **Mecanismo de extensión + hooks `before_*/after_*`** — **SÍ, estable y documentado.**
  `extension`/`preset`/`event`/`artifact` existen; instalar la extensión `git` registró 18
  hooks (`hook:before_specify:…`, `hook:after_plan:…`) declarados en YAML. Empaquetar el flujo
  como extensión + preset está directamente soportado.
- **Duplicación de specs en prosa — ALTA.** `spec-template.md` es una spec en prosa completa
  (User Stories P1/P2/P3, Given/When/Then); todo el flujo existe para *redactarla*. En Opscale
  el grafo (process/bpmn/sipoc) **ya es** la spec estructurada → esta capa la re-describiría en
  inglés (es exactamente la brecha B10).

**Recomendación del spike: OpenSpec** (coincide con la del documento), por 3 razones
verificadas: (1) el modelo nativo cambio→delta→archive calza 1:1 con el requisito y `archive`
preserva JSON computado + archivos copiados; (2) ya existe una máquina de estado parseable
(`status --json`); (3) los artefactos se declaran como archivos con dependencias, no como prosa,
así que el grafo sigue siendo la fuente. **Argumento en contra más fuerte:** el subsistema de
esquema propio es explícitamente experimental y obliga a fork + edición manual; además OpenSpec
**no tiene hooks**, así que el adaptador (`opscale change …`) debe orquestar los pasos pre/post
él mismo (calcular delta, copiar archivos, llamar a archive). spec-kit, al revés, tiene un
sistema de hooks estable — si pesara más el patrón de hooks que el de delta/archive, spec-kit
sería lo más seguro. La premisa "el grafo ES la spec" inclina a OpenSpec.

**Riesgos para Fase 5/6 (del spike):**
- Fijar `@fission-ai/openspec@2.2.0`; el esquema experimental podría renombrar campos
  (`requires`/`generates`/`apply.tracks`) — añadir test de contrato alrededor de `status --json`
  y `schema validate`.
- El instalador debe **enviar el directorio `schemas/opscale/`** ya hecho (no llamar a
  `schema init`).
- Mantener el esquema **sin artefacto `specs`** (o pasar siempre `--skip-specs`) para que
  `archive` no intente fusionar delta-specs markdown.
- OpenSpec no tiene hooks → el pre/post lo orquesta el adaptador (código propio).
- `OPENSPEC_TELEMETRY=0` en el entorno del adaptador (telemetría anónima activa por defecto).
- Sin ejercitar: `openspec instructions apply` y el parseo de checkboxes de `apply.tracks:
  tasks.md` — verificar antes de depender del tracking de progreso.

**→ Decisión D1 (de Nelson): FIJADA = OpenSpec con esquema propio tras adaptador** (confirmada
el 30 nov 2026). Las fases 5/6 se construyen sobre `@fission-ai/openspec` (pin 2.2.0), con el
esquema `opscale` enviado como `schemas/opscale/` (no `schema init`), sin artefacto `specs`
(`--skip-specs`), y el adaptador `opscale change …` orquestando los pasos pre/post.

## 6. Checklist de aceptación de la Fase 0

- [x] Verificación de sección 2 reportada (sin diferencias).
- [x] 6 inconsistencias cerradas.
- [x] Lint y tests en verde.
- [x] Checks de entorno (sesión + graphify) realizados.
- [x] Informe con decisión de framework + evidencia (OpenSpec, §5).

## 7. Lo que no se pudo verificar

- **Eval funcional de `opscale-domain`** tras arreglar `functional.json`: requiere credencial
  headless (`ANTHROPIC_API_KEY`), el fixture `nova-template` y la cadena PHP; no se corrió aquí.
- **Esquema exacto de nodos/aristas de graphify** para grafos externos: confirmar en Fase 2.
- **D1**: FIJADA = OpenSpec (§5), confirmada por Nelson el 30 nov 2026.
- **OpenSpec `apply`/`instructions`** y el parseo de checkboxes de `apply.tracks`: no se
  ejercitaron en el spike — verificar antes de depender del tracking de progreso (Fase 6).
