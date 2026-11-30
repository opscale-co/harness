// Stage definitions, loaded from cli/config/stages.json (data, not code).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const STAGES_FILE = path.resolve(here, '..', 'config', 'stages.json');

let _data = null;
export function stageData() {
  if (!_data) _data = JSON.parse(fs.readFileSync(STAGES_FILE, 'utf8'));
  return _data;
}

export function orderedStages(projectType) {
  const order = stageData().projectTypes[projectType];
  if (!order) {
    const known = Object.keys(stageData().projectTypes).join(', ');
    throw new Error(`unknown project type '${projectType}' (known: ${known})`);
  }
  return order;
}

export function stageDef(name) {
  const def = stageData().stages[name];
  if (!def) throw new Error(`unknown stage '${name}'`);
  return def;
}

export function priorStages(projectType, name) {
  const order = orderedStages(projectType);
  const i = order.indexOf(name);
  if (i < 0) throw new Error(`stage '${name}' is not part of a '${projectType}' project`);
  return order.slice(0, i);
}

export function laterStages(projectType, name) {
  const order = orderedStages(projectType);
  const i = order.indexOf(name);
  return i < 0 ? [] : order.slice(i + 1);
}
