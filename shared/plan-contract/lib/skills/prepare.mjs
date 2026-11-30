// skills/prepare.mjs — opscale-prepare JSON contract: schema + semantic rules +
// render orchestration. Mirrors skills/sipoc.mjs. The skill's thin scripts/
// wrappers call generate() and validate(); everything heavy (ajv, rendering,
// @cucumber/gherkin) resolves its deps from the shared contract's own
// node_modules because this module lives under it.
//
// prepare.json is the module's TDD golden dataset: one scenario per subprocess
// declaring input → intermediate (calculated) → expected output values, reused
// to verify the same flow at the domain / logic / UI layers. Its references are
// resolved against the four sibling Plan JSONs (process/bpmn/sipoc/dbml); none
// is reproduced here. The rendered prepare.feature is Gherkin — re-parsed with
// @cucumber/gherkin, the same way dbml.dbml is re-parsed with @dbml/core.
import fs from 'node:fs';
import path from 'node:path';
import { compileSchema, readJson, Reporter } from '../validate.mjs';
import { render } from '../render/prepare.mjs';

export const ARTIFACT = 'prepare.json';
const SCHEMA_REL = 'schema/prepare.schema.json';

// prepare derives its module (Feature title) from process.json, the single
// source. process is a hard prerequisite — a scenario references its subprocesses.
function readProcess(planDir) {
  const p = path.join(planDir, 'process.json');
  if (!fs.existsSync(p))
    throw new Error(`missing sibling process.json in ${planDir} — opscale-prepare references its subprocesses; run /opscale-process first`);
  return readJson(p);
}

// Flatten bpmn.json's nested operations map (subprocess → step → op array) into a
// flat list of first-level ops. CRUD ops carry no id; Logic ops carry id + composed operations[].
function bpmnOps(planDir) {
  const p = path.join(planDir, 'bpmn.json');
  if (!fs.existsSync(p)) return { ops: [], present: false };
  const bpmn = readJson(p);
  const ops = [];
  for (const steps of Object.values(bpmn.operations || {}))
    for (const arr of Object.values(steps))
      for (const o of arr) ops.push({ code: o.code, id: o.id, type: o.type });
  return { ops, present: true };
}

// logic id → Set of its SIPOC businessRules codes.
function sipocRules(planDir) {
  const p = path.join(planDir, 'sipoc.json');
  if (!fs.existsSync(p)) return { byId: null, present: false };
  const byId = new Map();
  for (const s of readJson(p).sipocs || [])
    byId.set(s.id, new Set((s.businessRules || []).map((b) => b.code)));
  return { byId, present: true };
}

// entity code → Set of its column codes (dbml.json).
function dbmlEntities(planDir) {
  const p = path.join(planDir, 'dbml.json');
  if (!fs.existsSync(p)) return { byCode: null, present: false };
  const byCode = new Map();
  for (const e of readJson(p).entities || [])
    byCode.set(e.code, new Set((e.fields || []).map((f) => f.code)));
  return { byCode, present: true };
}

// Rules ajv can't express — all cross-artifact.
function semantic(json, R, { planDir, proc } = {}) {
  const scenarios = json.scenarios || [];

  // subprocess codes resolve to process.json; warn on any subprocess with no scenario.
  const subCodes = new Set((proc.subprocesses || []).map((s) => s.code));
  const covered = new Set();
  for (const sc of scenarios) {
    if (!subCodes.has(sc.subprocess))
      R.fail(`scenario "${sc.title}": subprocess "${sc.subprocess}" is not a subprocess in process.json`);
    else covered.add(sc.subprocess);
  }
  for (const code of subCodes)
    if (!covered.has(code))
      R.warn(`subprocess "${code}" has no prepare scenario — its flow is not covered by the golden dataset`);

  // when ops resolve to bpmn ops; logic ids match; collect each scenario's logic-op codes.
  const { ops, present: bpmnPresent } = bpmnOps(planDir);
  const opByCode = new Map(ops.map((o) => [o.code, o]));
  if (!bpmnPresent) R.warn('bpmn.json absent — skipped when-op resolution and the logic-id cross-check');

  const { byId: rulesById, present: sipocPresent } = sipocRules(planDir);
  if (!sipocPresent) R.warn('sipoc.json absent — skipped the business-rule cross-check');

  const { byCode: entityCols, present: dbmlPresent } = dbmlEntities(planDir);
  if (!dbmlPresent) R.warn('dbml.json absent — skipped entity/column resolution of given + expected');

  for (const sc of scenarios) {
    const whenLogicCodes = new Set();
    for (const w of sc.when) {
      const op = opByCode.get(w.op);
      if (bpmnPresent && !op) {
        R.fail(`scenario "${sc.title}": when op "${w.op}" is not a BPMN operation`);
        continue;
      }
      if (op && op.type === 'logic') whenLogicCodes.add(op.code);
      if (w.logic !== undefined && op) {
        if (op.type !== 'logic')
          R.fail(`scenario "${sc.title}": op "${w.op}" has a logic id but is a ${op.type} op`);
        else if (op.id !== w.logic)
          R.fail(`scenario "${sc.title}": op "${w.op}" logic id is "${op.id}", not "${w.logic}"`);
      }
    }

    // producedBy ∈ this scenario's logic when-ops; rule ∈ that logic's SIPOC.
    const opLogicId = (code) => (opByCode.get(code) || {}).id;
    for (const it of sc.then.intermediate || []) {
      if (bpmnPresent && !whenLogicCodes.has(it.producedBy))
        R.fail(`scenario "${sc.title}": intermediate "${it.name}" producedBy "${it.producedBy}" is not a Logic op in this scenario's "when"`);
      if (it.rule && sipocPresent && bpmnPresent) {
        const lid = opLogicId(it.producedBy);
        const known = lid ? rulesById.get(lid) : null;
        if (lid && (!known || !known.has(it.rule)))
          R.fail(`scenario "${sc.title}": intermediate "${it.name}" cites rule "${it.rule}", not a business rule of logic "${lid}"`);
      }
    }

    // given keys + expected targets resolve to dbml entities / columns.
    if (dbmlPresent) {
      for (const [entity, attrs] of Object.entries(sc.given)) {
        if (!entityCols.has(entity)) {
          R.fail(`scenario "${sc.title}": given entity "${entity}" is not an entity in dbml.json`);
          continue;
        }
        const cols = entityCols.get(entity);
        for (const [field, val] of Object.entries(attrs))
          if (!Array.isArray(val) && !cols.has(field))
            R.warn(`scenario "${sc.title}": given "${entity}.${field}" is not a column in dbml.json (ok if set by logic / a nested input)`);
      }
      for (const ex of sc.then.expected || []) {
        if (!entityCols.has(ex.entity))
          R.fail(`scenario "${sc.title}": expected "${ex.name}" entity "${ex.entity}" is not an entity in dbml.json`);
        else if (!entityCols.get(ex.entity).has(ex.column))
          R.fail(`scenario "${sc.title}": expected "${ex.name}" column "${ex.entity}.${ex.column}" is not a column in dbml.json`);
      }
    }
  }

  if (!R.failures.length) R.pass(`${scenarios.length} scenario(s), ${covered.size}/${subCodes.size} subprocess(es) covered`);
}

function schemaFor(skillDir) {
  return compileSchema(path.join(skillDir, SCHEMA_REL));
}

export function writeRendered(json, planDir) {
  const proc = readProcess(planDir);
  const files = render(json, proc);
  for (const [rel, content] of Object.entries(files))
    fs.writeFileSync(path.join(planDir, rel), content);
  return Object.keys(files);
}

// generate: validate the authored JSON, then project the Gherkin feature.
export function generate({ planDir, skillDir }) {
  const R = new Reporter('generate-prepare');
  const jsonPath = path.join(planDir, ARTIFACT);
  if (!fs.existsSync(jsonPath)) { R.fail(`missing ${jsonPath}`); R.finish(); }
  const json = readJson(jsonPath);
  const validate = schemaFor(skillDir);
  if (!R.schema(validate, json, ARTIFACT)) R.finish();
  const proc = readProcess(planDir);
  semantic(json, R, { planDir, proc });
  if (R.failures.length) R.finish();
  const written = writeRendered(json, planDir);
  R.pass(`rendered ${written.join(', ')}`);
  R.finish();
}

// validate: schema + semantic, then re-render in memory, parse the Gherkin with
// @cucumber/gherkin (a parse throw is a FAIL), and confirm the on-disk
// prepare.feature matches the projection (no manual drift).
export async function validate({ planDir, skillDir }) {
  const R = new Reporter('validate-prepare');
  const jsonPath = path.join(planDir, ARTIFACT);
  if (!fs.existsSync(jsonPath)) { R.fail(`missing ${jsonPath}`); R.finish(); }
  const json = readJson(jsonPath);
  const check = schemaFor(skillDir);
  R.schema(check, json, ARTIFACT);

  const proc = readProcess(planDir);
  semantic(json, R, { planDir, proc });

  // Only project + parse once the JSON is structurally sound.
  if (!R.failures.length) {
    const files = render(json, proc);
    const feature = files['prepare.feature'];

    // Parse the rendered Gherkin with @cucumber/gherkin — a throw is a hard FAIL.
    try {
      const { Parser, AstBuilder, GherkinClassicTokenMatcher } = await import('@cucumber/gherkin');
      const { IdGenerator } = await import('@cucumber/messages');
      const parser = new Parser(new AstBuilder(IdGenerator.uuid()), new GherkinClassicTokenMatcher());
      const doc = parser.parse(feature);
      const count = (doc.feature?.children || []).filter((c) => c.scenario).length;
      if (count !== json.scenarios.length)
        R.fail(`@cucumber/gherkin parsed ${count} scenarios but prepare.json has ${json.scenarios.length}`);
      else R.pass(`@cucumber/gherkin parsed ${count} scenario(s)`);
    } catch (err) {
      R.fail(`@cucumber/gherkin could not parse the rendered prepare.feature: ${err.message || err}`);
    }

    const featPath = path.join(planDir, 'prepare.feature');
    if (fs.existsSync(featPath)) {
      if (fs.readFileSync(featPath, 'utf8') !== feature)
        R.fail('prepare.feature on disk differs from the projection of prepare.json — re-run render');
      else R.pass('prepare.feature matches the projection');
    } else R.warn('prepare.feature not yet rendered');
  }

  R.finish();
}
