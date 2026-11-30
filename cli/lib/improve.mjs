// opscale improve — turns the captured signals into a per-skill batch the
// reflector agent reads (collect) and into metrics for a person (report).
import { loadEvents, loadRuns, sanitizeEvent } from './feedback.mjs';

// Group the sanitized signals by skill, for the improve-reflector to read.
export function collect(p, project) {
  const feedback = loadEvents(p);
  const runs = loadRuns(p);
  const bySkill = {};
  for (const e of feedback) {
    if (!e.skill) continue;
    (bySkill[e.skill] ||= { events: [] }).events.push(sanitizeEvent({ project, ...e }));
  }
  return { project, feedback: feedback.length, runs: runs.length, bySkill };
}

// Metrics from local telemetry: first-pass gate rate per stage, verify/review
// activity, review findings, and explicit feedback count.
export function report(p) {
  const runs = loadRuns(p);
  const gates = runs.filter((r) => r.event === 'gate');
  const gatesByStage = {};
  for (const g of gates) {
    const s = (gatesByStage[g.stage] ||= { attempts: 0, passed: 0 });
    s.attempts += 1;
    if (g.code === 0) s.passed += 1;
  }
  const gatePassRate = {};
  for (const [stage, s] of Object.entries(gatesByStage)) {
    gatePassRate[stage] = s.attempts ? Number((s.passed / s.attempts).toFixed(2)) : null;
  }
  const review = runs.filter((r) => r.event === 'review');
  return {
    gatesByStage,
    gatePassRate,
    verifyRuns: runs.filter((r) => r.event === 'verify').length,
    reviewRuns: review.length,
    reviewFindings: review.reduce((a, r) => a + (r.fail || 0), 0),
    feedback: loadEvents(p).length,
  };
}
