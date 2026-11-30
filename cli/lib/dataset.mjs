// opscale dataset — the TDD golden dataset (prepare.json) is written and signed
// by a person, never generated. These subcommands only scaffold the empty
// skeleton, validate references + coverage, and record a human signature.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolveValidator } from './gate.mjs';

function readJson(planDir, name) {
  return JSON.parse(fs.readFileSync(path.join(planDir, name), 'utf8'));
}

const AUDIT = new Set(['created_at', 'updated_at', 'deleted_at', 'created_by', 'updated_by']);

// Input columns a person fills: not the pk, not a foreign key, not an audit field.
function inputColumns(entity) {
  return (entity.fields || [])
    .filter((f) => f.type !== 'identifier' && !f.foreignKey && !AUDIT.has(f.code))
    .map((f) => f.code);
}

// Best-effort skeleton: one scenario per subprocess, every value null. The person
// completes it — this only lays out the shape (given entities + columns, the when
// sequence, and the intermediate/expected names it can infer).
export function scaffoldTemplate(planDir) {
  const process_ = readJson(planDir, 'process.json');
  const bpmn = readJson(planDir, 'bpmn.json');
  const dbml = readJson(planDir, 'dbml.json');
  const entityByCode = Object.fromEntries((dbml.entities || []).map((e) => [e.code, e]));

  const scenarios = (process_.subprocesses || []).map((sp) => {
    const steps = bpmn.operations?.[sp.code] || {};
    const topOps = [];
    for (const arr of Object.values(steps)) for (const op of arr) topOps.push(op);
    topOps.sort((a, b) => (a.position || 0) - (b.position || 0));

    // entities needing input: those a create op writes, plus their has_many children
    const created = new Set(topOps.filter((o) => o.type === 'crud' && o.action === 'create').map((o) => o.entity));
    const givenEntities = new Set(created);
    for (const code of created) {
      for (const rel of entityByCode[code]?.relationships || []) {
        if (rel.type === 'has_many' && rel.target) givenEntities.add(rel.target);
      }
    }
    const given = {};
    for (const code of givenEntities) {
      const e = entityByCode[code];
      if (e) given[code] = Object.fromEntries(inputColumns(e).map((c) => [c, null]));
    }

    const when = topOps.map((o) => (o.type === 'logic' ? { op: o.code, logic: o.id } : { op: o.code }));

    const intermediate = topOps
      .filter((o) => o.type === 'logic')
      .map((o) => ({ name: null, value: null, producedBy: o.code, rule: (o.rules || [])[0] || null }));

    // expected: one row per calculated column across the given entities
    const expected = [];
    for (const code of givenEntities) {
      for (const f of entityByCode[code]?.fields || []) {
        if (f.calculated) expected.push({ name: null, value: null, entity: code, column: f.code });
      }
    }

    return { subprocess: sp.code, title: null, given, when, then: { intermediate, expected } };
  });

  return { scenarios };
}

// Coverage is a hard failure (I4): every subprocess has a scenario and every
// BR-NN is exercised by at least one intermediate/expected row.
export function coverage(planDir) {
  const process_ = readJson(planDir, 'process.json');
  const sipoc = readJson(planDir, 'sipoc.json');
  let prepare = { scenarios: [] };
  try { prepare = readJson(planDir, 'prepare.json'); } catch { /* missing = everything uncovered */ }

  const failures = [];
  const covered = new Set(prepare.scenarios.map((s) => s.subprocess));
  for (const sp of process_.subprocesses || []) {
    if (!covered.has(sp.code)) failures.push(`subprocess ${sp.code} has no scenario`);
  }
  const citedRules = new Set();
  for (const s of prepare.scenarios) {
    for (const i of s.then?.intermediate || []) if (i.rule) citedRules.add(i.rule);
  }
  for (const s of sipoc.sipocs || []) {
    for (const br of s.businessRules || []) {
      if (!citedRules.has(br.code)) failures.push(`business rule ${br.code} is exercised by no scenario`);
    }
  }
  return failures;
}

// `check`: references (the existing validate-prepare.mjs gate) + coverage.
export function checkDataset(planDir, cfg) {
  const out = { errors: [], ran: { references: false } };
  const validator = resolveValidator('opscale-prepare', 'prepare', cfg);
  if (validator) {
    const res = spawnSync(process.execPath, [validator, `--dir=${planDir}`], { encoding: 'utf8' });
    out.ran.references = true;
    out.referencesOutput = (res.stdout || '') + (res.stderr || '');
    if ((res.status ?? 1) !== 0) out.errors.push(`prepare.json references/validation failed (exit ${res.status})`);
  } else {
    out.errors.push('validate-prepare.mjs not found — set skillsRepo in .opscale/config.yml');
  }
  for (const f of coverage(planDir)) out.errors.push(`coverage: ${f}`);
  return out;
}

function gitAuthor(root) {
  const name = spawnSync('git', ['config', 'user.name'], { cwd: root, encoding: 'utf8' }).stdout?.trim();
  const email = spawnSync('git', ['config', 'user.email'], { cwd: root, encoding: 'utf8' }).stdout?.trim();
  return name || email ? `${name || ''} <${email || ''}>`.trim() : null;
}

export function datasetHash(planDir) {
  const raw = fs.readFileSync(path.join(planDir, 'prepare.json'));
  return crypto.createHash('sha256').update(raw).digest('hex');
}

// `sign`: refuses inside a Claude Code session (CLAUDECODE) — the dataset is a
// person's work (I4). Requires an interactive TTY unless --unattended (CI). The
// Claude-session refusal is never bypassable.
export function signDataset(planDir, root, opts = {}) {
  if (process.env.CLAUDECODE) {
    return { ok: false, reason: 'refusing to sign inside a Claude Code session (CLAUDECODE set) — a person signs the dataset' };
  }
  if (!process.stdin.isTTY && !opts.unattended) {
    return { ok: false, reason: 'refusing to sign without an interactive terminal — run it yourself, or pass --unattended in CI' };
  }
  if (!fs.existsSync(path.join(planDir, 'prepare.json'))) {
    return { ok: false, reason: 'no prepare.json to sign' };
  }
  const author = opts.author || gitAuthor(root) || null;
  if (!author) return { ok: false, reason: 'no git author (set git config user.name/email)' };
  return { ok: true, signature: { hash: datasetHash(planDir), author, signedAt: new Date().toISOString() } };
}
