// drift / manifest / verify tests — synthetic artifacts against the fixture graph.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveGraph, validateResolved, mergeManifestEdges } from '../lib/resolve.mjs';
import { emptyManifest, recordArtifact, saveManifest } from '../lib/manifest.mjs';
import { paths } from '../lib/project.mjs';
import { main } from '../lib/dispatch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, 'fixtures', 'sample-module');
const FIXTURE_PLAN = path.join(FIXTURE, 'docs', 'plan');

function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p)); }
function write(root, rel, body) {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, body);
}
async function run(args) {
  const err = [];
  const log = console.error; console.error = (...a) => err.push(a.join(' '));
  try { return { code: await main(args), err: err.join('\n') }; }
  finally { console.error = log; }
}

// A project with the fixture plan, init'd, with Models + the Action generated
// and recorded in the manifest (so drift is clean).
async function generatedProject() {
  const root = tmp('opscale-drift-');
  fs.cpSync(path.join(FIXTURE, 'docs'), path.join(root, 'docs'), { recursive: true });
  await main(['init', `--root=${root}`, '--type=module']);
  write(root, 'src/Models/Widget.php', '<?php class Widget {}');
  write(root, 'src/Models/WidgetLine.php', '<?php class WidgetLine {}');
  write(root, 'src/Services/Actions/ActivateWidget.php', '<?php class ActivateWidget {}');
  const m = emptyManifest();
  recordArtifact(m, root, { path: 'src/Models/Widget.php', nodes: ['widget'], layer: 'domain', skill: 'opscale-domain' });
  recordArtifact(m, root, { path: 'src/Models/WidgetLine.php', nodes: ['widget-line'], layer: 'domain', skill: 'opscale-domain' });
  recordArtifact(m, root, { path: 'src/Services/Actions/ActivateWidget.php', nodes: ['SP-01-02-L01'], layer: 'logic', skill: 'opscale-logic' });
  saveManifest(paths(root), m);
  return root;
}

test('mergeManifestEdges adds file nodes and implemented_by/tested_by edges', () => {
  const resolved = resolveGraph(FIXTURE_PLAN);
  mergeManifestEdges(resolved, { files: [
    { path: 'src/Services/Actions/ActivateWidget.php', nodes: ['SP-01-02-L01'], kind: 'code' },
    { path: 'tests/Feature/ActivateWidgetTest.php', nodes: ['SP-01-02-L01'], kind: 'test' },
  ] });
  const es = new Set(resolved.edges.map((e) => `${e.from}|${e.type}|${e.to}`));
  assert.ok(es.has('SP-01-02-L01|implemented_by|file:src/Services/Actions/ActivateWidget.php'));
  assert.ok(es.has('SP-01-02-L01|tested_by|file:tests/Feature/ActivateWidgetTest.php'));
  assert.deepEqual(validateResolved(resolved).errors, []); // file nodes are not orphans
});

test('drift passes when the manifest matches the graph and the code', async () => {
  const root = await generatedProject();
  const r = await run(['drift', `--root=${root}`]);
  assert.equal(r.code, 0, r.err);
});

test('deleting an Action fails drift, naming the node', async () => {
  const root = await generatedProject();
  fs.rmSync(path.join(root, 'src/Services/Actions/ActivateWidget.php'));
  const r = await run(['drift', `--root=${root}`]);
  assert.equal(r.code, 1);
  assert.match(r.err, /SP-01-02-L01/);
});

test('a hand-added file under a protected path fails drift, naming the file', async () => {
  const root = await generatedProject();
  write(root, 'src/Models/Rogue.php', '<?php class Rogue {}');
  const r = await run(['drift', `--root=${root}`]);
  assert.equal(r.code, 1);
  assert.match(r.err, /Rogue\.php/);
});

test('verify runs the configured per-layer command', async () => {
  const root = tmp('opscale-verify-');
  await main(['init', `--root=${root}`, '--type=module']);
  const p = paths(root);
  const cfg = JSON.parse(fs.readFileSync(p.config, 'utf8'));
  cfg.stackCommands = { domain: 'exit 0', logic: 'exit 1' };
  fs.writeFileSync(p.config, JSON.stringify(cfg, null, 2));
  assert.equal(await main(['verify', '--layer=domain', `--root=${root}`]), 0);
  assert.notEqual(await main(['verify', '--layer=logic', `--root=${root}`]), 0);
  const missing = await run(['verify', '--layer=ui', `--root=${root}`]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /no verify command/);
});
