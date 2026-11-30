// graph resolve tests — against the valid sample-module fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveGraph, validateResolved } from '../lib/resolve.mjs';
import { main } from '../lib/dispatch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PLAN = path.join(here, 'fixtures', 'sample-module', 'docs', 'plan');

function edgeSet(resolved) {
  return new Set(resolved.edges.map((e) => `${e.from}|${e.type}|${e.to}`));
}

test('resolveGraph flattens the hierarchy with the expected nodes', () => {
  const r = resolveGraph(PLAN);
  const kinds = {};
  for (const n of r.nodes) kinds[n.kind] = (kinds[n.kind] || 0) + 1;
  assert.deepEqual(kinds, {
    module: 1, subprocess: 1, step: 2, operation: 5, entity: 2, 'business-rule': 1, scenario: 1,
  });
  assert.equal(r.module.id, 'ops/widget');
  // operation content is inlined
  const logic = r.nodes.find((n) => n.id === 'SP-01-02-L01');
  assert.equal(logic.opType, 'logic');
  assert.equal(logic.data.id, 'activate-widget');
});

test('resolveGraph emits the typed edges', () => {
  const es = edgeSet(resolveGraph(PLAN));
  assert.ok(es.has('ops/widget|contains|SP-01'));
  assert.ok(es.has('SP-01-01-C01|writes|widget'));         // create ⇒ writes
  assert.ok(es.has('SP-01-02-L01-C01|reads|widget'));       // read ⇒ reads
  assert.ok(es.has('SP-01-02-L01|governed_by|BR-01'));      // logic ⇒ rule
  assert.ok(es.has('SP-01|verified_by|SC-01'));             // scenario covers subprocess
  assert.ok(es.has('SP-01-01-C01|verified_by|SC-01'));      // scenario exercises the op
});

test('validateResolved: no errors, orphan entity is only a warning', () => {
  const { errors, warnings } = validateResolved(resolveGraph(PLAN));
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => w.includes("'widget-line'")), 'untouched entity is an orphan warning');
});

test('validateResolved flags a dangling edge as an error', () => {
  const broken = {
    module: { id: 'm', ref: 'process.json#/module' },
    nodes: [{ id: 'm', kind: 'module', ref: 'process.json#/module' }],
    edges: [{ from: 'm', to: 'ghost', type: 'contains' }],
  };
  const { errors } = validateResolved(broken);
  assert.ok(errors.some((e) => e.includes("unknown node 'ghost'")));
});

test('opscale graph resolve --stdout exits 0 and prints the graph', async () => {
  const out = [];
  const log = process.stdout.write.bind(process.stdout);
  process.stdout.write = (s) => { out.push(s); return true; };
  let code;
  try {
    code = await main(['graph', 'resolve', `--dir=${PLAN}`, '--stdout']);
  } finally {
    process.stdout.write = log;
  }
  assert.equal(code, 0);
  const parsed = JSON.parse(out.join(''));
  assert.ok(parsed.nodes.length === 13 && parsed.edges.length === 15);
});
