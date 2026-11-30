// render/prepare.mjs — deterministic projection of prepare.json → prepare.feature.
//
// A single Gherkin feature file for the whole module (one Feature, one Scenario
// per prepare.json scenario — Gherkin allows exactly one Feature per file). Each
// Scenario reproduces one subprocess flow:
//   Given  — the input records (`given`), keyed by entity: scalar attributes as a
//            {field,value} data table, each nested collection as its own table;
//   When   — the ordered crud+logic operations (`when`);
//   Then   — the calculated `intermediate` values, then the `expected` final
//            values, each as a `<kind> "<name>" = "<value>"` assertion step.
// render(json, proc) returns the map { 'prepare.feature': '<gherkin>' }. The
// Feature title is the module subdomain, derived from the sibling process.json.

// A value is a leaf (rendered inline) unless it is an object/array (a table/JSON).
const isScalar = (v) => v === null || typeof v !== 'object';

// Data-table cell: collapse newlines, escape pipes, trim.
const cell = (s) => String(s ?? '').replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim();

// Step argument: scalars verbatim, composites as compact JSON; quotes escaped.
const arg = (v) => (isScalar(v) ? String(v) : JSON.stringify(v)).replace(/"/g, '\\"');

function table(headers, rows) {
  const line = (cols) => `      | ${cols.map(cell).join(' | ')} |`;
  return [line(headers), ...rows.map(line)].join('\n');
}

function givenSteps(given) {
  const out = [];
  let first = true;
  const kw = () => (first ? ((first = false), 'Given') : 'And');
  for (const [entity, attrs] of Object.entries(given)) {
    const scalars = Object.entries(attrs).filter(([, v]) => isScalar(v));
    const collections = Object.entries(attrs).filter(([, v]) => Array.isArray(v));
    if (scalars.length) {
      out.push(`    ${kw()} "${entity}" has:`);
      out.push(table(['field', 'value'], scalars.map(([k, v]) => [k, arg(v)])));
    }
    for (const [field, items] of collections) {
      const keys = items.length ? Object.keys(items[0]) : [];
      out.push(`    ${kw()} "${entity}" ${field}:`);
      out.push(table(keys, items.map((it) => keys.map((k) => arg(it[k])))));
    }
    if (!scalars.length && !collections.length) out.push(`    ${kw()} "${entity}" exists`);
  }
  return out;
}

function whenSteps(when) {
  return when.map((w, i) => {
    const kw = i === 0 ? 'When' : 'And';
    return w.logic
      ? `    ${kw} ${w.op} runs logic "${w.logic}"`
      : `    ${kw} ${w.op} runs`;
  });
}

function thenSteps(then) {
  const out = [];
  let first = true;
  const kw = () => (first ? ((first = false), 'Then') : 'And');
  for (const it of then.intermediate || []) {
    const by = it.rule ? ` (${it.producedBy}, ${it.rule})` : ` (${it.producedBy})`;
    out.push(`    ${kw()} intermediate "${it.name}" = "${arg(it.value)}"${by}`);
  }
  for (const ex of then.expected || [])
    out.push(`    ${kw()} expected "${ex.name}" = "${arg(ex.value)}" on ${ex.entity}.${ex.column}`);
  return out;
}

export function renderScenario(sc) {
  return [
    `  Scenario: ${sc.subprocess} — ${cell(sc.title)}`,
    ...givenSteps(sc.given),
    ...whenSteps(sc.when),
    ...thenSteps(sc.then),
  ].join('\n');
}

export function render(json, proc) {
  const subdomain = proc?.module?.subdomain || 'module';
  const head = [
    `Feature: ${subdomain} — golden dataset`,
    '',
    '  The TDD golden dataset: one scenario per subprocess, each declaring input',
    '  values, the intermediate values the logic computes, and the expected final',
    '  values. The same data verifies the flow at the domain, logic and UI layers.',
  ].join('\n');
  const scenarios = (json.scenarios || []).map(renderScenario).join('\n\n');
  return { 'prepare.feature': `${head}\n\n${scenarios}\n` };
}
