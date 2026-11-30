// Project location, type detection, and .opscale/ paths + config IO.
import fs from 'node:fs';
import path from 'node:path';

export const OPSCALE_DIR = '.opscale';

// Walk up from `start` looking for an existing .opscale/ dir. Returns the
// project root, or the resolved start when none is initialized yet.
export function resolveProjectRoot(start = process.cwd()) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, OPSCALE_DIR))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(start);
    dir = parent;
  }
}

export function paths(root) {
  const base = path.join(root, OPSCALE_DIR);
  return {
    root,
    base,
    state: path.join(base, 'state.json'),
    config: path.join(base, 'config.yml'),
    manifest: path.join(base, 'manifest.json'),
    runs: path.join(base, 'runs'),
    planDir: path.join(root, 'docs', 'plan'),
  };
}

export function isInitialized(root) {
  return fs.existsSync(paths(root).state);
}

// Best-effort project-type detection; always overridable with --type.
export function detectProjectType(root) {
  const composer = path.join(root, 'composer.json');
  if (fs.existsSync(composer)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(composer, 'utf8'));
      const deps = { ...(pkg.require || {}), ...(pkg['require-dev'] || {}) };
      const names = Object.keys(deps);
      if (names.some((d) => d.includes('nova'))) return 'module';
      if (deps['laravel/framework']) return 'module';
      return 'package';
    } catch {
      // unreadable composer.json — fall through to the default
    }
  }
  return 'module';
}

// config.yml is written as pretty-printed JSON, which is valid YAML: a YAML
// parser reads it unchanged, and we read it back with JSON.parse (no runtime
// dependency). If a human rewrites it in non-JSON YAML, re-run `opscale init
// --force` or keep it JSON-compatible.
export function loadConfig(p) {
  if (!fs.existsSync(p.config)) return {};
  const raw = fs.readFileSync(p.config, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error(`.opscale/config.yml is not JSON-compatible YAML: ${e.message}`);
  }
}

export function saveConfig(p, cfg) {
  fs.mkdirSync(p.base, { recursive: true });
  fs.writeFileSync(p.config, JSON.stringify(cfg, null, 2) + '\n');
}
