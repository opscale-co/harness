// The gate wraps each stage's existing deterministic validator
// (skills/opscale-<x>/scripts/validate-<x>.mjs, exit 0 pass / 1 fail / 2 review).
// The validator calls process.exit itself, so it is run as a subprocess and
// judged by its exit code — never imported.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stageDef } from './stages.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const cliRepoRoot = path.resolve(here, '..', '..'); // cli/ lives at <repo>/cli

function candidateRepos(cfg) {
  const repos = [];
  if (cfg.skillsRepo) repos.push(path.resolve(cfg.skillsRepo));
  repos.push(cliRepoRoot);
  return repos;
}

export function resolveValidator(skill, stageName, cfg) {
  const rel = path.join('skills', skill, 'scripts', `validate-${stageName}.mjs`);
  for (const repo of candidateRepos(cfg)) {
    const p = path.join(repo, rel);
    if (fs.existsSync(p)) return p;
  }
  const installed = path.join(os.homedir(), '.claude', 'skills', skill, 'scripts', `validate-${stageName}.mjs`);
  return fs.existsSync(installed) ? installed : null;
}

// Returns { ok, code, kind, output, reason }.
//   kind: 'pass' | 'fail' | 'review' | 'deferred' | 'no-validator'
export function runGate(stageName, planDir, cfg) {
  const gate = stageDef(stageName).gate || { type: 'deferred' };
  if (gate.type === 'deferred') {
    return { ok: false, code: 2, kind: 'deferred', output: '', reason: gate.reason || 'gate not wired yet' };
  }
  const validator = resolveValidator(gate.skill, stageName, cfg);
  if (!validator) {
    return {
      ok: false, code: 1, kind: 'no-validator', output: '',
      reason: `validator for '${stageName}' not found — set "skillsRepo" in .opscale/config.yml or install the skills`,
    };
  }
  const res = spawnSync(process.execPath, [validator, `--dir=${planDir}`], { encoding: 'utf8' });
  const output = (res.stdout || '') + (res.stderr || '');
  const code = res.status == null ? 1 : res.status;
  const kind = code === 0 ? 'pass' : code === 2 ? 'review' : 'fail';
  return { ok: code === 0, code, kind, output, reason: null };
}
