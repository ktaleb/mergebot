// mergebot.yml: what is project-specific. Read from the DEFAULT BRANCH only —
// never a PR's head — so a pull request cannot change the rules it is judged by.
// The workflows turn the YAML into JSON with `yq` (on every GitHub runner);
// this module gets plain objects.

import { matchesAny } from './glob.mjs';

/** Always on the never-list, whatever mergebot.yml says. */
export const BUILTIN_NEVER = [
  { reason: 'changes CI or GitHub settings', paths: ['.github/**'] },
  { reason: "changes the merge bot's own settings", paths: ['mergebot.yml', '.mergebot.yml'] },
  {
    reason: 'changes dependencies (a lockfile)',
    paths: ['**/package-lock.json', '**/yarn.lock', '**/pnpm-lock.yaml', '**/bun.lockb', '**/poetry.lock', '**/uv.lock',
      '**/Pipfile.lock', '**/Cargo.lock', '**/go.sum', '**/Gemfile.lock', '**/composer.lock'],
  },
];

export const DEFAULTS = Object.freeze({
  required_checks: [],
  ci_workflow: '',
  never: [],
  frozen_ordered: null,
  commands: { install: '', check: [] },
  review: {
    model: 'claude-sonnet-5-5',
    max_turns: 60,
    delta_max_turns: 30,
    delta_max_lines: 300,
    pieces: { split_files: 80, split_lines: 5000, files: 40, lines: 3000, max_files: 250, max_lines: 15000 },
    skip_paths: ['**/*.md'],
    low_risk_paths: ['**/*.md', 'docs/**', 'test/**', 'tests/**', '**/__tests__/**', '**/*.test.*', '**/*.spec.*', '**/test_*.py', '**/*_test.py', '**/*_test.go'],
    instructions: ['CLAUDE.md', 'AGENTS.md', 'CONTRIBUTING.md'],
  },
  fix: { model: 'claude-sonnet-5-5', max_turns: 60 },
  require_approval: true,
  approvers: [],
  auto_approve: true,
  notify: [],
  stacked: true,
  rerun_lost_runners: true,
  budgets: { reviews: 20, conflict_fixes: 5, auto_fixes: 4 },
  auto_fix: 'on_request',
  conflict_fix: 'automatic',
});

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
function merge(base, over) {
  if (!isObj(over)) return structuredClone(base);
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(over)) {
    if (v === null || v === undefined) continue;
    out[k] = isObj(base[k]) && isObj(v) ? merge(base[k], v) : v;
  }
  return out;
}

const strs = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]).map(String).filter(Boolean);

/**
 * The effective config, defaults filled in, plus the problems found (shown on
 * the board's health section; a problem never stops the bot from reading the
 * rest). Unknown keys are reported, not fatal.
 * @param {object|null} raw parsed mergebot.yml, or null when there is none
 */
export function loadConfig(raw) {
  const problems = [];
  if (raw != null && !isObj(raw)) { problems.push('mergebot.yml is not a mapping of settings; using the defaults'); raw = {}; }
  const known = new Set(Object.keys(DEFAULTS));
  for (const k of Object.keys(raw ?? {})) if (!known.has(k)) problems.push(`mergebot.yml has an unknown setting \`${k}\` (ignored)`);
  const c = merge(DEFAULTS, raw ?? {});
  c.required_checks = strs(c.required_checks);
  c.commands = { install: String(c.commands?.install ?? ''), check: strs(c.commands?.check) };
  c.never = (Array.isArray(c.never) ? c.never : []).flatMap((n, i) => {
    if (!isObj(n) || strs(n.paths).length === 0) { problems.push(`never[${i}] needs \`paths\``); return []; }
    return [{ reason: String(n.reason || 'is on the never-list'), paths: strs(n.paths) }];
  });
  if (c.frozen_ordered != null) {
    const f = c.frozen_ordered;
    try {
      if (!isObj(f) || !f.dir) throw new Error();
      c.frozen_ordered = { dir: String(f.dir).replace(/\/+$/, ''), pattern: new RegExp(String(f.pattern || '.')).source };
    } catch { problems.push('frozen_ordered needs `dir` and a valid `pattern`'); c.frozen_ordered = null; }
  }
  for (const k of ['skip_paths', 'low_risk_paths', 'instructions']) c.review[k] = strs(c.review[k]);
  for (const k of ['reviews', 'conflict_fixes', 'auto_fixes']) {
    const n = Number(c.budgets[k]);
    c.budgets[k] = Number.isInteger(n) && n >= 0 ? n : DEFAULTS.budgets[k];
  }
  if (!['on_request', 'automatic'].includes(c.auto_fix)) { problems.push('auto_fix must be on_request or automatic'); c.auto_fix = 'on_request'; }
  if (!['automatic', 'on_request', 'off'].includes(c.conflict_fix)) { problems.push('conflict_fix must be automatic, on_request or off'); c.conflict_fix = 'automatic'; }
  c.require_approval = c.require_approval !== false;
  c.auto_approve = c.auto_approve !== false;
  c.stacked = c.stacked !== false;
  c.rerun_lost_runners = c.rerun_lost_runners !== false;
  const logins = (k) => strs(c[k]).map((x) => x.replace(/^@/, '')).filter((x) => {
    if (/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(x)) return true;
    problems.push(`${k}: \`${x}\` is not a GitHub login (ignored)`);
    return false;
  });
  c.approvers = logins('approvers');
  c.notify = logins('notify');
  if (raw == null) problems.push('there is no mergebot.yml on the default branch yet: merge the "Set up mergebot" PR (no PR? run the `setup` task)');
  else if (c.required_checks.length === 0) problems.push('`required_checks` is empty: nothing proves a PR works before it merges');
  return { config: c, problems };
}

/** All never-list rules: the built-ins plus the repo's own. */
export const neverRules = (c) => [...BUILTIN_NEVER, ...(c.never ?? [])];

/**
 * The first changed file an automated decision may not cover alone.
 * @returns {{reason: string, file: string} | null}
 */
export function neverHit(files, c) {
  for (const f of files) for (const r of neverRules(c)) if (matchesAny(f, r.paths)) return { reason: r.reason, file: f };
  return null;
}

/**
 * The tier the FILES set (a reviewer may raise it, never lower it):
 * 0 = needs no review at all, 1 = low risk (tests/docs), 2 = everything else.
 */
export function tierFloor(files, c) {
  if (files.length === 0) return 2;
  if (files.every((f) => matchesAny(f, c.review.skip_paths))) return 0;
  if (files.every((f) => matchesAny(f, c.review.low_risk_paths))) return 1;
  return 2;
}

export const touchesWorkflows = (files) => files.some((f) => f.startsWith('.github/workflows/'));
