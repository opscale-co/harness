// opscale change / graph diff tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { graphDiff } from '../lib/change.mjs';
import { main } from '../lib/dispatch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, 'fixtures', 'sample-module');

function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p)); }
function readJson(f) { return JSON.parse(fs.readFileSync(f, 'utf8')); }
function writeJson(f, o) { fs.writeFileSync(f, JSON.stringify(o, null, 2)); }

test('graphDiff classifies ADDED / MODIFIED / REMOVED by ontology kind', () => {
  const old = { nodes: [
    { id: 'widget', kind: 'entity', data: { fields: ['a'] } },
    { id: 'SP-01-02-L01', kind: 'operation', data: {} },
    { id: 'gone', kind: 'scenario', data: {} },
  ] };
  const neu = { nodes: [
    { id: 'widget', kind: 'entity', data: { fields: ['a', 'b'] } },   // MODIFIED (new column)
    { id: 'SP-01-02-L01', kind: 'operation', data: {} },              // unchanged
    { id: 'BR-02', kind: 'business-rule', data: { text: 'new rule' } }, // ADDED
    { id: 'SP-02-01-L01', kind: 'operation', data: {} },              // ADDED
    { id: 'SC-02', kind: 'scenario', data: {} },                      // ADDED
  ] };
  const d = graphDiff(old, neu);
  assert.equal(d.empty, false);
  assert.deepEqual(d.impact.entity, [{ id: 'widget', status: 'MODIFIED' }]);
  assert.deepEqual(d.impact['business-rule'], [{ id: 'BR-02', status: 'ADDED' }]);
  assert.deepEqual(d.impact.operation, [{ id: 'SP-02-01-L01', status: 'ADDED' }]);
  assert.deepEqual(d.impact.scenario, [{ id: 'SC-02', status: 'ADDED' }, { id: 'gone', status: 'REMOVED' }]);
});

test('graphDiff of identical graphs is empty', () => {
  const g = { nodes: [{ id: 'a', kind: 'entity', data: {} }] };
  assert.equal(graphDiff(g, g).empty, true);
});

test('change new → edit → delta → archive, delta names the changed entity', async () => {
  const root = tmp('opscale-change-');
  await main(['init', `--root=${root}`, '--type=module']);
  fs.cpSync(path.join(FIXTURE, 'docs'), path.join(root, 'docs'), { recursive: true });
  // pretend the MVP is already closed
  const sp = path.join(root, '.opscale', 'state.json');
  const st = readJson(sp); st.mvpArchived = true; writeJson(sp, st);

  assert.equal(await main(['change', 'new', 'add-widget-sku', '--force', `--root=${root}`]), 0);

  // edit the working copy: add a column to the widget entity
  const wcDbml = path.join(root, '.opscale', 'changes', 'add-widget-sku', 'plan', 'dbml.json');
  const dbml = readJson(wcDbml);
  dbml.entities.find((e) => e.code === 'widget').fields.push({ code: 'sku', type: 'code', description: 'Stock code.' });
  writeJson(wcDbml, dbml);

  assert.equal(await main(['change', 'delta', `--root=${root}`]), 0);
  const delta = readJson(path.join(root, '.opscale', 'changes', 'add-widget-sku', 'delta.json'));
  assert.ok(delta.impact.entity.some((e) => e.id === 'widget' && e.status === 'MODIFIED'));

  assert.equal(await main(['change', 'archive', `--root=${root}`]), 0);
  // docs/plan now carries the new column, and the change is cleared + archived
  const merged = readJson(path.join(root, 'docs', 'plan', 'dbml.json'));
  assert.ok(merged.entities.find((e) => e.code === 'widget').fields.some((f) => f.code === 'sku'));
  assert.equal(readJson(sp).activeChange, null);
  assert.ok(fs.existsSync(path.join(root, '.opscale', 'changes', 'archive')));
});

test('change new refuses a second active change', async () => {
  const root = tmp('opscale-change2-');
  await main(['init', `--root=${root}`, '--type=module']);
  const sp = path.join(root, '.opscale', 'state.json');
  const st = readJson(sp); st.mvpArchived = true; writeJson(sp, st);
  assert.equal(await main(['change', 'new', 'one', '--force', `--root=${root}`]), 0);
  const err = [];
  const log = console.error; console.error = (...a) => err.push(a.join(' '));
  let code;
  try { code = await main(['change', 'new', 'two', '--force', `--root=${root}`]); }
  finally { console.error = log; }
  assert.equal(code, 1);
  assert.match(err.join('\n'), /already active/);
});
