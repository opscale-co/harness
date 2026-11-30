// Command router for the opscale CLI. Flags use --key=value; positionals are
// bare. Every command returns a process exit code.
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveProjectRoot, paths, isInitialized, detectProjectType, loadConfig, saveConfig,
} from './project.mjs';
import { orderedStages, stageDef, priorStages, laterStages } from './stages.mjs';
import {
  emptyState, loadState, saveState, stageStatus, refreshStale, stageHash, firstUnsealed,
} from './state.mjs';
import { runGate } from './gate.mjs';
import { resolveGraph, validateResolved, mergeManifestEdges } from './resolve.mjs';
import { scaffoldTemplate, checkDataset, signDataset } from './dataset.mjs';
import { gatePlanFailures, renderBrief, renderAgents } from './plan.mjs';
import { loadManifest } from './manifest.mjs';
import { driftCheck, driftStaged } from './drift.mjs';
import { runReview, writeReview } from './review.mjs';
import { guardDecision, hookResponse, rootForFile, toPosix, installGuardHook } from './guard.mjs';
import { graphDiff, newChange, computeDelta, archiveChange, changeDir } from './change.mjs';
import { addFeedback, syncBatch } from './feedback.mjs';
import { collect as improveCollect, report as improveReport } from './improve.mjs';
import { spawnSync } from 'node:child_process';

const DEFAULT_PROTECTED = [
  'src/Models/**', 'app/Models/**',
  'src/Services/Actions/**', 'app/Services/Actions/**',
];

function parseFlags(args) {
  const flags = {};
  const rest = [];
  for (const a of args) {
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      flags[k] = v === undefined ? true : v;
    } else {
      rest.push(a);
    }
  }
  return { flags, rest };
}

function rootFrom(flags) {
  return flags.root ? path.resolve(flags.root) : undefined;
}

function logRun(p, event) {
  try {
    fs.mkdirSync(p.runs, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    fs.appendFileSync(path.join(p.runs, `${day}.jsonl`),
      JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n');
  } catch {
    // telemetry is best-effort — never fail a command because a run couldn't log
  }
}

function requireInit(root) {
  if (!isInitialized(root)) {
    console.error('not an opscale project — run `opscale init` first');
    return false;
  }
  return true;
}

function cmdInit(args) {
  const { flags } = parseFlags(args);
  const root = flags.root ? path.resolve(flags.root) : process.cwd();
  const p = paths(root);
  if (isInitialized(root) && !flags.force) {
    console.error(`.opscale/ already initialized at ${root} (use --force to re-init)`);
    return 1;
  }
  const projectType = flags.type || detectProjectType(root);
  const order = orderedStages(projectType); // validates the type
  fs.mkdirSync(p.base, { recursive: true });
  saveState(p, emptyState(projectType));
  saveConfig(p, {
    skillsRepo: flags.skillsRepo ? path.resolve(flags.skillsRepo) : null,
    protectedPaths: DEFAULT_PROTECTED,
    stackCommands: {},
  });
  fs.mkdirSync(p.runs, { recursive: true });
  if (!flags.noHooks) installGuardHook(root); // ring 1: PreToolUse → opscale guard
  logRun(p, { event: 'init', projectType });
  console.log(`Initialized .opscale/ at ${root} (type: ${projectType})`);
  console.log(`Stages: ${order.join(' → ')}`);
  return 0;
}

function loadLive(root) {
  // load + refresh staleness + persist, so every read reflects current artifacts
  const p = paths(root);
  const state = loadState(p);
  refreshStale(state, p.planDir);
  saveState(p, state);
  return { p, state };
}

function cmdStatus(args) {
  const { flags } = parseFlags(args);
  const root = resolveProjectRoot(rootFrom(flags));
  if (!requireInit(root)) return 1;
  const { state } = loadLive(root);
  const order = orderedStages(state.projectType);
  const next = firstUnsealed(state);
  if (flags.json) {
    console.log(JSON.stringify({
      projectType: state.projectType,
      activeStage: state.activeStage,
      next,
      stages: order.map((n) => ({ name: n, phase: stageDef(n).phase, status: stageStatus(state, n) })),
    }, null, 2));
    return 0;
  }
  console.log(`project: ${state.projectType}`);
  for (const n of order) {
    const st = stageStatus(state, n);
    const mark = st === 'sealed' ? '✓' : st === 'stale' ? '~' : st === 'open' ? '→' : '·';
    console.log(`  ${mark} ${n.padEnd(10)} ${st}`);
  }
  console.log(next ? `next: ${next}` : 'all stages sealed');
  return 0;
}

function cmdNext(args) {
  const { flags } = parseFlags(args);
  const root = resolveProjectRoot(rootFrom(flags));
  if (!requireInit(root)) return 1;
  const { state } = loadLive(root);
  const order = orderedStages(state.projectType);
  const stale = order.find((n) => stageStatus(state, n) === 'stale');
  if (stale) {
    console.error(`stage '${stale}' is stale — re-run \`opscale gate ${stale}\` before continuing`);
    return 1;
  }
  const open = order.find((n) => stageStatus(state, n) === 'open');
  if (open) {
    console.error(`stage '${open}' is open but not gated — run \`opscale gate ${open}\``);
    return 1;
  }
  const next = firstUnsealed(state);
  if (!next) {
    console.log('all stages sealed — nothing next');
    return 0;
  }
  console.log(next);
  return 0;
}

function blockingPrior(state, stage) {
  const prior = priorStages(state.projectType, stage);
  return prior.find((n) => stageStatus(state, n) !== 'sealed') || null;
}

function cmdBegin(args) {
  const { flags, rest } = parseFlags(args);
  const stage = rest[0];
  if (!stage) { console.error('usage: opscale begin <stage>'); return 2; }
  const root = resolveProjectRoot(rootFrom(flags));
  if (!requireInit(root)) return 1;
  const { p, state } = loadLive(root);
  const order = orderedStages(state.projectType);
  if (!order.includes(stage)) {
    console.error(`stage '${stage}' is not part of a '${state.projectType}' project (stages: ${order.join(', ')})`);
    return 2;
  }
  const blocker = blockingPrior(state, stage);
  if (blocker) {
    const st = stageStatus(state, blocker);
    const cmd = st === 'pending' ? `opscale begin ${blocker}` : `opscale gate ${blocker}`;
    console.error(`cannot begin '${stage}': earlier stage '${blocker}' is ${st}, not sealed. Run \`${cmd}\` first.`);
    logRun(p, { event: 'begin', stage, result: 'blocked', blocker });
    return 1;
  }
  state.stages[stage] = {
    status: 'open', hash: null, skillVersion: null, sealedAt: null,
    openedAt: new Date().toISOString(),
  };
  state.activeStage = stage;
  saveState(p, state);
  logRun(p, { event: 'begin', stage, result: 'open' });
  console.log(`begun '${stage}' — produce its artifacts, then run \`opscale gate ${stage}\``);
  return 0;
}

function cmdGate(args) {
  const { flags, rest } = parseFlags(args);
  const stage = rest[0];
  if (!stage) { console.error('usage: opscale gate <stage|plan>'); return 2; }
  const root = resolveProjectRoot(rootFrom(flags));
  if (!requireInit(root)) return 1;
  if (stage === 'plan') return gatePlanPhase(root);
  if (stage === 'generate') {
    console.error('`opscale gate generate` is not wired yet (opscale verify — Fase 3)');
    return 2;
  }
  const { p, state } = loadLive(root);
  const order = orderedStages(state.projectType);
  if (!order.includes(stage)) {
    console.error(`stage '${stage}' is not part of a '${state.projectType}' project`);
    return 2;
  }
  const blocker = blockingPrior(state, stage);
  if (blocker) {
    console.error(`cannot gate '${stage}': earlier stage '${blocker}' is ${stageStatus(state, blocker)}, not sealed. Run \`opscale gate ${blocker}\` first.`);
    return 1;
  }
  const cfg = loadConfig(p);
  const res = runGate(stage, p.planDir, cfg);
  logRun(p, { event: 'gate', stage, code: res.code, kind: res.kind });
  if (res.output.trim()) console.log(res.output.trim());
  if (!res.ok) {
    if (res.kind === 'deferred') console.error(`gate '${stage}' is not wired yet: ${res.reason}`);
    else if (res.kind === 'no-validator') console.error(res.reason);
    else if (res.kind === 'review') console.error(`gate '${stage}' returned review warnings (exit 2) — treated as a failure in Fase 1; resolve them and re-run.`);
    else console.error(`gate '${stage}' failed (exit ${res.code}).`);
    return res.code || 1;
  }
  const newHash = stageHash(p.planDir, stage);
  const oldHash = state.stages[stage]?.hash;
  state.stages[stage] = {
    status: 'sealed', hash: newHash,
    skillVersion: flags.skillVersion || null,
    sealedAt: new Date().toISOString(),
  };
  // Re-sealing a stage whose content actually changed invalidates every later
  // sealed stage (they were gated against the old content).
  if (oldHash && oldHash !== newHash) {
    for (const n of laterStages(state.projectType, stage)) {
      if (state.stages[n]?.status === 'sealed') state.stages[n].status = 'stale';
    }
  }
  refreshStale(state, p.planDir);
  state.activeStage = firstUnsealed(state);
  saveState(p, state);
  console.log(`✓ gate '${stage}' passed — sealed.`);
  return 0;
}

function planDirFrom(flags) {
  if (flags.dir) return path.resolve(flags.dir);
  const root = resolveProjectRoot(rootFrom(flags));
  return paths(root).planDir;
}

function cmdGraph(args) {
  const { flags, rest } = parseFlags(args);
  const sub = rest[0];
  if (sub === 'diff') {
    const from = flags.from;
    const to = flags.to;
    if (!from || !to) { console.error('usage: opscale graph diff --from=<planDir> --to=<planDir> [--stdout]'); return 2; }
    const res = (d) => fs.existsSync(path.join(d, 'graph.json')) ? resolveGraph(d) : { nodes: [], edges: [] };
    const delta = graphDiff(res(path.resolve(from)), res(path.resolve(to)));
    if (flags.stdout) { process.stdout.write(JSON.stringify(delta, null, 2) + '\n'); return 0; }
    for (const [kind, items] of Object.entries(delta.impact)) {
      console.log(`${kind}: ${items.map((i) => `${i.id} (${i.status})`).join(', ')}`);
    }
    console.log(delta.empty ? 'delta is empty' : `${delta.nodes.length} changed node(s)`);
    return 0;
  }
  if (sub !== 'resolve') {
    console.error('usage: opscale graph resolve|diff ...');
    return 2;
  }
  const planDir = planDirFrom(flags);
  if (!fs.existsSync(path.join(planDir, 'graph.json'))) {
    console.error(`no graph.json in ${planDir} — run the Plan up to opscale-graph first`);
    return 1;
  }
  const resolved = resolveGraph(planDir);
  // after Generate, fold implemented_by/tested_by from the project manifest
  if (!flags.dir) {
    const root = resolveProjectRoot(rootFrom(flags));
    if (isInitialized(root)) {
      const m = loadManifest(paths(root));
      if (m.files.length) mergeManifestEdges(resolved, m);
    }
  }
  const { errors, warnings } = validateResolved(resolved);
  for (const w of warnings) console.error(`warning: ${w}`);
  if (errors.length) {
    for (const e of errors) console.error(`error: ${e}`);
    console.error(`graph.resolved is invalid (${errors.length} error(s))`);
    return 1;
  }
  const json = JSON.stringify(resolved, null, 2) + '\n';
  if (flags.stdout) {
    process.stdout.write(json);
  } else {
    fs.writeFileSync(path.join(planDir, 'graph.resolved.json'), json);
    console.log(`✓ wrote graph.resolved.json — ${resolved.nodes.length} nodes, ${resolved.edges.length} edges`);
  }
  return 0;
}

function cmdDataset(args) {
  const { flags, rest } = parseFlags(args);
  const sub = rest[0];
  if (sub === 'scaffold') {
    const planDir = planDirFrom(flags);
    const tmpl = scaffoldTemplate(planDir);
    const json = JSON.stringify(tmpl, null, 2) + '\n';
    if (flags.stdout) { process.stdout.write(json); return 0; }
    fs.writeFileSync(path.join(planDir, 'prepare.template.json'), json);
    console.log(`✓ wrote prepare.template.json — ${tmpl.scenarios.length} scenario(s), all values null. A person fills and signs it.`);
    return 0;
  }
  if (sub === 'check') {
    const planDir = planDirFrom(flags);
    const root = resolveProjectRoot(rootFrom(flags));
    const res = checkDataset(planDir, isInitialized(root) ? loadConfig(paths(root)) : {});
    if (res.referencesOutput?.trim()) console.log(res.referencesOutput.trim());
    if (res.errors.length) {
      for (const e of res.errors) console.error(`✗ ${e}`);
      return 1;
    }
    console.log('✓ dataset check passed — references resolve and coverage is complete');
    return 0;
  }
  if (sub === 'sign') {
    const root = resolveProjectRoot(rootFrom(flags));
    if (!requireInit(root)) return 1;
    const p = paths(root);
    const res = signDataset(p.planDir, root, { unattended: !!flags.unattended, author: flags.author });
    if (!res.ok) { console.error(`✗ ${res.reason}`); return 1; }
    const state = loadState(p);
    state.datasetSignature = res.signature;
    saveState(p, state);
    logRun(p, { event: 'dataset-sign', author: res.signature.author });
    console.log(`✓ dataset signed by ${res.signature.author}`);
    return 0;
  }
  if (sub === 'import') {
    console.error('opscale dataset import is not implemented yet (CSV/XLSX import — Fase 2 follow-up). Fill prepare.json from prepare.template.json by hand for now.');
    return 2;
  }
  console.error('usage: opscale dataset scaffold|check|sign [--dir=docs/plan] [--unattended]');
  return 2;
}

function gatePlanPhase(root) {
  const { p, state } = loadLive(root);
  const failures = gatePlanFailures(p.planDir, state);
  if (failures.length) {
    for (const f of failures) console.error(`✗ ${f}`);
    console.error(`gate plan failed (${failures.length} issue(s)) — the Plan phase is not closed`);
    logRun(p, { event: 'gate-plan', result: 'fail', issues: failures.length });
    return 1;
  }
  fs.writeFileSync(path.join(p.planDir, 'BRIEF.md'), renderBrief(p.planDir) + '\n');
  fs.writeFileSync(path.join(p.planDir, 'AGENTS.md'), renderAgents(p.planDir) + '\n');
  logRun(p, { event: 'gate-plan', result: 'pass' });
  console.log('✓ gate plan passed — all stages sealed, dataset signed, metadata present.');
  console.log('  rendered docs/plan/BRIEF.md and docs/plan/AGENTS.md');
  return 0;
}

function cmdGuard() {
  // ring 1: read the PreToolUse payload from stdin, emit a deny response when a
  // protected/rendered/internal path is being written. Fails open on bad input.
  let payload;
  try { payload = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { return 0; }
  const ti = payload.tool_input || payload.toolInput || {};
  const filePath = ti.file_path || ti.filePath || ti.path;
  if (!filePath) return 0;
  const root = rootForFile(filePath);
  if (!root) return 0;
  const rel = toPosix(path.relative(root, path.resolve(root, filePath)));
  const p = paths(root);
  const state = isInitialized(root) ? loadState(p) : { stages: {} };
  const cfg = isInitialized(root) ? loadConfig(p) : {};
  const out = hookResponse(guardDecision(rel, state, cfg.protectedPaths || []));
  if (out) process.stdout.write(out);
  return 0;
}

function cmdDrift(args) {
  const { flags } = parseFlags(args);
  const root = resolveProjectRoot(rootFrom(flags));
  if (!requireInit(root)) return 1;
  const p = paths(root);
  const cfg = loadConfig(p);
  if (flags.staged) {
    const errors = driftStaged(root, loadState(p), cfg.protectedPaths || []);
    logRun(p, { event: 'drift', staged: true, issues: errors.length });
    if (errors.length) { for (const e of errors) console.error(`✗ ${e}`); return 1; }
    console.log('✓ no staged drift');
    return 0;
  }
  const errors = driftCheck(root, p.planDir, loadManifest(p), cfg.protectedPaths || []);
  logRun(p, { event: 'drift', issues: errors.length });
  if (errors.length) {
    for (const e of errors) console.error(`✗ ${e}`);
    console.error(`drift: ${errors.length} parity issue(s) between the graph, the manifest and the code`);
    return 1;
  }
  console.log('✓ no drift — graph, manifest and code are in parity');
  return 0;
}

function cmdVerify(args) {
  const { flags } = parseFlags(args);
  const layer = flags.layer;
  if (!layer || layer === true) { console.error('usage: opscale verify --layer=domain|logic|ui [--scenario=SP-XX]'); return 2; }
  const root = resolveProjectRoot(rootFrom(flags));
  if (!requireInit(root)) return 1;
  const p = paths(root);
  const cfg = loadConfig(p);
  const cmd = cfg.stackCommands?.[layer];
  if (!cmd) {
    console.error(`no verify command for layer '${layer}' — set stackCommands.${layer} in .opscale/config.yml (e.g. the flow-test command for that layer)`);
    return 1;
  }
  const full = flags.scenario ? `${cmd} ${flags.scenario}` : cmd;
  const res = spawnSync(full, { cwd: root, shell: true, stdio: 'inherit' });
  const code = res.status == null ? 1 : res.status;
  logRun(p, { event: 'verify', layer, scenario: flags.scenario || null, code });
  if (code !== 0) { console.error(`✗ verify --layer ${layer} failed (exit ${code})`); return code; }
  console.log(`✓ verify --layer ${layer} passed`);
  return 0;
}

function cmdReview(args) {
  const { flags } = parseFlags(args);
  const root = resolveProjectRoot(rootFrom(flags));
  if (!requireInit(root)) return 1;
  const p = paths(root);
  const report = runReview(root, loadConfig(p));
  writeReview(p, report);
  logRun(p, { event: 'review', ...report.summary });
  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const c of report.checks) {
      const mark = c.status === 'pass' ? '✓' : c.status === 'fail' ? '✗' : '–';
      console.log(`  ${mark} ${c.id.padEnd(16)} ${c.status}${c.reason ? ` (${c.reason})` : ''}`);
    }
    const { pass, fail, notExecuted } = report.summary;
    console.log(`review: ${pass} passed, ${fail} failed, ${notExecuted} not executed → .opscale/review.json`);
  }
  // Review never approves what it did not run: fail ⇒ 1, any not-executed ⇒ 2.
  if (report.summary.fail) return 1;
  if (report.summary.notExecuted) return 2;
  console.log('✓ review passed — every check ran and passed');
  return 0;
}

function cmdChange(args) {
  const { flags, rest } = parseFlags(args);
  const sub = rest[0];
  const root = resolveProjectRoot(rootFrom(flags));
  if (!requireInit(root)) return 1;
  const p = paths(root);
  const state = loadState(p);

  if (sub === 'new') {
    const slug = rest[1];
    if (!slug) { console.error('usage: opscale change new <slug> [--force]'); return 2; }
    const r = newChange(p, root, slug, state, { force: !!flags.force });
    if (!r.ok) { console.error(`✗ ${r.reason}`); return 1; }
    saveState(p, state);
    logRun(p, { event: 'change-new', slug });
    console.log(`✓ change '${slug}' opened — working copy at ${path.relative(root, r.planDir)}. Edit the Plan there, then \`opscale change delta\`.`);
    return 0;
  }
  if (sub === 'delta') {
    const r = computeDelta(p, root, state);
    if (!r.ok) { console.error(`✗ ${r.reason}`); return 1; }
    logRun(p, { event: 'change-delta', slug: r.slug, changed: r.delta.nodes.length });
    for (const [kind, items] of Object.entries(r.delta.impact)) {
      console.log(`  ${kind}: ${items.map((i) => `${i.id} (${i.status})`).join(', ')}`);
    }
    console.log(r.delta.empty ? "delta is empty (allowed for fix/perf/refactor)" : `delta: ${r.delta.nodes.length} changed node(s) → ${path.relative(root, path.join(changeDir(p, r.slug), 'delta.json'))}`);
    console.log('Present this to the person for approval — it is the plan of the iteration.');
    return 0;
  }
  if (sub === 'status') {
    if (!state.activeChange) { console.log('no active change'); return 0; }
    console.log(`active change: ${state.activeChange}`);
    const dj = path.join(changeDir(p, state.activeChange), 'delta.json');
    if (fs.existsSync(dj)) {
      const d = JSON.parse(fs.readFileSync(dj, 'utf8'));
      console.log(`delta: ${d.empty ? 'empty' : `${d.nodes.length} changed node(s)`}`);
    } else {
      console.log('delta not computed yet — run `opscale change delta`');
    }
    return 0;
  }
  if (sub === 'archive') {
    const r = archiveChange(p, root, state);
    if (!r.ok) { console.error(`✗ ${r.reason}`); return 1; }
    saveState(p, state);
    logRun(p, { event: 'change-archive', slug: r.slug });
    console.log(`✓ change '${r.slug}' merged into docs/plan and archived as ${r.archivedAs}. Commit the result as one conventional commit.`);
    return 0;
  }
  console.error('usage: opscale change new|status|delta|archive');
  return 2;
}

function projectName(root) { return path.basename(path.resolve(root)); }

function cmdFeedback(args) {
  const { flags, rest } = parseFlags(args);
  const sub = rest[0];
  const root = resolveProjectRoot(rootFrom(flags));
  if (!requireInit(root)) return 1;
  const p = paths(root);
  if (sub === 'add') {
    const text = rest.slice(1).join(' ').trim();
    if (!text) { console.error('usage: opscale feedback add "<text>" [--node=ID] [--skill=opscale-ui]'); return 2; }
    const ev = addFeedback(p, projectName(root), { text, node: flags.node, skill: flags.skill, stage: flags.stage });
    console.log(`✓ feedback recorded${ev.skill ? ` for ${ev.skill}` : ''}${ev.node ? ` (node ${ev.node})` : ''}`);
    return 0;
  }
  if (sub === 'sync') {
    const batch = syncBatch(p, projectName(root));
    if (flags.out) {
      const dir = path.join(path.resolve(flags.out), projectName(root));
      fs.mkdirSync(dir, { recursive: true });
      const day = new Date().toISOString().slice(0, 10);
      fs.writeFileSync(path.join(dir, `${day}.jsonl`), batch.map((e) => JSON.stringify(e)).join('\n') + '\n');
      console.log(`✓ synced ${batch.length} sanitized event(s) → ${path.join(flags.out, projectName(root), `${day}.jsonl`)}`);
    } else {
      process.stdout.write(batch.map((e) => JSON.stringify(e)).join('\n') + (batch.length ? '\n' : ''));
    }
    return 0;
  }
  console.error('usage: opscale feedback add|sync');
  return 2;
}

function cmdImprove(args) {
  const { flags, rest } = parseFlags(args);
  const sub = rest[0];
  const root = resolveProjectRoot(rootFrom(flags));
  if (!requireInit(root)) return 1;
  const p = paths(root);
  if (sub === 'collect') {
    console.log(JSON.stringify(improveCollect(p, projectName(root)), null, 2));
    return 0;
  }
  if (sub === 'report') {
    const r = improveReport(p);
    if (flags.json) { console.log(JSON.stringify(r, null, 2)); return 0; }
    console.log('gate pass-rate by stage:');
    for (const [stage, rate] of Object.entries(r.gatePassRate)) {
      console.log(`  ${stage.padEnd(10)} ${(rate * 100).toFixed(0)}% (${r.gatesByStage[stage].passed}/${r.gatesByStage[stage].attempts})`);
    }
    console.log(`verify runs: ${r.verifyRuns} · review runs: ${r.reviewRuns} · review findings: ${r.reviewFindings} · feedback: ${r.feedback}`);
    return 0;
  }
  console.error('usage: opscale improve collect|report [--json]');
  return 2;
}

function printHelp() {
  console.log(`opscale — Opscale harness stage controller

Usage:
  opscale init [--type=app|module|package|library] [--skillsRepo=PATH] [--force]
  opscale status [--json]
  opscale next
  opscale begin <stage>
  opscale gate <stage>
  opscale graph resolve [--dir=docs/plan] [--stdout]
  opscale graph diff --from=<planDir> --to=<planDir> [--stdout]
  opscale change new <slug> | delta | status | archive
  opscale feedback add "<text>" [--node=ID] [--skill=opscale-ui] | sync [--out=DIR]
  opscale improve collect | report [--json]
  opscale dataset scaffold|check|sign [--dir=docs/plan] [--unattended]
  opscale verify --layer=domain|logic|ui [--scenario=SP-XX]
  opscale drift [--staged]
  opscale review [--json]
  opscale guard                  (PreToolUse hook entry point; reads JSON on stdin)

A stage opens with \`begin\` (refused if an earlier stage is not sealed), and
seals with \`gate\` (runs the stage's deterministic validator, then hashes its
artifacts). Changing a sealed artifact marks that stage and every later one
\`stale\` until re-gated.`);
}

export async function main(argv) {
  const [cmd, ...rest] = argv;
  try {
    switch (cmd) {
      case 'init': return cmdInit(rest);
      case 'status': return cmdStatus(rest);
      case 'next': return cmdNext(rest);
      case 'begin': return cmdBegin(rest);
      case 'gate': return cmdGate(rest);
      case 'graph': return cmdGraph(rest);
      case 'dataset': return cmdDataset(rest);
      case 'drift': return cmdDrift(rest);
      case 'verify': return cmdVerify(rest);
      case 'review': return cmdReview(rest);
      case 'guard': return cmdGuard();
      case 'change': return cmdChange(rest);
      case 'feedback': return cmdFeedback(rest);
      case 'improve': return cmdImprove(rest);
      case undefined:
      case 'help':
      case '-h':
      case '--help': printHelp(); return 0;
      default:
        console.error(`unknown command '${cmd}' — run \`opscale help\``);
        return 2;
    }
  } catch (e) {
    console.error(e?.message || String(e));
    return 1;
  }
}
