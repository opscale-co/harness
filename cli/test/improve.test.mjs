// Self-improvement: event sanitization, feedback add/sync, improve report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizeEvent } from '../lib/feedback.mjs';
import { main } from '../lib/dispatch.mjs';

function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p)); }

test('sanitizeEvent keeps only the allowlist — no dataset value can leak', () => {
  const e = sanitizeEvent({
    ts: 't', skill: 'opscale-ui', node: 'SP-01', text: 'note',
    given: { rtn: 'secret' }, value: '230.00', expected: [{ v: 1 }],
  });
  assert.deepEqual(Object.keys(e).sort(), ['node', 'skill', 'text', 'ts']);
});

test('feedback add records, feedback sync emits a sanitized batch', async () => {
  const root = tmp('opscale-fb-');
  await main(['init', `--root=${root}`, '--type=module']);
  await main(['feedback', 'add', 'the dates should be filterable', '--skill=opscale-ui', '--node=SP-01', `--root=${root}`]);

  // an auto-captured event that (wrongly) carries dataset values — sync must strip them
  const fdir = path.join(root, '.opscale', 'feedback');
  fs.appendFileSync(path.join(fdir, 'inject.jsonl'),
    JSON.stringify({ ts: 't', skill: 'opscale-logic', kind: 'auto', value: '230.00', given: { rtn: 'secret' } }) + '\n');

  const inbox = tmp('opscale-inbox-');
  assert.equal(await main(['feedback', 'sync', `--out=${inbox}`, `--root=${root}`]), 0);
  const proj = path.basename(root);
  const file = fs.readdirSync(path.join(inbox, proj))[0];
  const events = fs.readFileSync(path.join(inbox, proj, file), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

  assert.ok(events.some((e) => e.text && e.skill === 'opscale-ui'), 'explicit feedback is synced');
  assert.ok(events.every((e) => e.value === undefined && e.given === undefined), 'no dataset values leave the project');
});

test('improve report computes gate pass-rate from telemetry', async () => {
  const root = tmp('opscale-rep-');
  await main(['init', `--root=${root}`, '--type=module']);
  const runsDir = path.join(root, '.opscale', 'runs');
  fs.writeFileSync(path.join(runsDir, 'seed.jsonl'), [
    { event: 'gate', stage: 'dbml', code: 1 },
    { event: 'gate', stage: 'dbml', code: 0 },
    { event: 'review', fail: 2 },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');

  const out = [];
  const log = console.log; console.log = (...a) => out.push(a.join(' '));
  let code;
  try { code = await main(['improve', 'report', '--json', `--root=${root}`]); }
  finally { console.log = log; }
  assert.equal(code, 0);
  const r = JSON.parse(out.join('\n'));
  assert.equal(r.gatePassRate.dbml, 0.5);
  assert.equal(r.reviewFindings, 2);
});
