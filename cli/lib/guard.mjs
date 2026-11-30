// opscale guard — ring 1 of enforcement. The target project installs it as a
// PreToolUse hook (matcher Edit|Write|MultiEdit) that denies Claude's writes to
// paths it must not hand-edit: the human dataset, rendered projections, the
// .opscale/.claude internals, and protected code outside an open stage/change.
import fs from 'node:fs';
import path from 'node:path';
import { stageDef } from './stages.mjs';

const toPosix = (p) => p.split(path.sep).join('/');

// Rendered, deterministic projections under docs/plan/ — edit the JSON source
// and re-render, never the output.
function isRenderedArtifact(rel) {
  if (!rel.startsWith('docs/plan/')) return false;
  const base = rel.slice('docs/plan/'.length);
  if (/\.(mmd|dbml|bpmn|feature)$/.test(base)) return true;
  if (base === 'graph.json' || base === 'graph.html' || base === 'graph.resolved.json') return true;
  if (base === 'BRIEF.md' || base === 'AGENTS.md') return true;
  if (base.startsWith('sipoc/') && base.endsWith('.md')) return true;
  return false;
}

function protectedBase(glob) {
  const star = glob.indexOf('*');
  return (star >= 0 ? glob.slice(0, star) : glob).replace(/\/$/, '');
}

export function isProtectedPath(rel, protectedPaths) {
  return (protectedPaths || []).some((g) => {
    const b = protectedBase(g);
    return rel === b || rel.startsWith(b + '/');
  });
}

// The pure decision. `rel` is POSIX, relative to the project root.
export function guardDecision(rel, state, protectedPaths) {
  const deny = (reason) => ({ decision: 'deny', reason });

  if (rel === 'docs/plan/prepare.json') {
    return deny('prepare.json is the human-authored TDD dataset (I4) — Claude cannot edit it. A person fills it and runs `opscale dataset sign`.');
  }
  if (isRenderedArtifact(rel)) {
    return deny(`${rel} is a rendered projection — edit its JSON source and re-render (the skill's render-*.mjs), never hand-edit the output.`);
  }
  if (rel === '.opscale' || rel.startsWith('.opscale/') || rel.startsWith('.claude/hooks/')) {
    return deny(`${rel} is managed by the opscale CLI — do not edit it directly.`);
  }
  if (isProtectedPath(rel, protectedPaths)) {
    if (state?.activeChange) return { decision: 'allow' };
    const active = state?.activeStage;
    const open = active && state.stages?.[active]?.status === 'open';
    let phase = null;
    try { phase = active ? stageDef(active).phase : null; } catch { /* unknown stage */ }
    if (open && phase === 'generate') return { decision: 'allow' };
    return deny(`${rel} is a protected path. Open its Generate stage (\`opscale begin <stage>\`) or start a change (\`opscale change new <slug>\`) before writing it.`);
  }
  return { decision: 'allow' };
}

// The PreToolUse hook response (stdout). Deny emits JSON; allow emits nothing.
export function hookResponse(decision) {
  if (decision.decision !== 'deny') return null;
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: decision.reason,
    },
  });
}

// Resolve the project root by walking up from a file path (the hook gives an
// absolute or cwd-relative path).
export function rootForFile(filePath, cwd = process.cwd()) {
  let dir = path.resolve(cwd, path.dirname(filePath));
  for (;;) {
    if (fs.existsSync(path.join(dir, '.opscale'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// Install the PreToolUse hook into the target project's .claude/settings.json,
// merge-safe (keeps any existing hooks). Returns true if it added the hook.
export function installGuardHook(root) {
  const dir = path.join(root, '.claude');
  const file = path.join(dir, 'settings.json');
  let settings = {};
  if (fs.existsSync(file)) {
    try { settings = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { settings = {}; }
  }
  settings.hooks = settings.hooks || {};
  settings.hooks.PreToolUse = settings.hooks.PreToolUse || [];
  const already = settings.hooks.PreToolUse.some(
    (h) => (h.hooks || []).some((x) => x.command === 'opscale guard'),
  );
  if (already) return false;
  settings.hooks.PreToolUse.push({
    matcher: 'Edit|Write|MultiEdit',
    hooks: [{ type: 'command', command: 'opscale guard' }],
  });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n');
  return true;
}

export { toPosix };
