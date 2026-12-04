// THE ASSESSMENT: for each open PR, where it stands, who has it, and what the
// bot does next. Pure — every fact comes in as an argument — so every rule here
// is tested without GitHub.

import { neverHit, tierFloor, touchesWorkflows } from './config.mjs';

export const LOST_AFTER_MS = 90 * 60 * 1000; // a sent task with no answer this long was lost
export const MAX_CONFLICT_TRIES_PER_HEAD = 3;
export const MAX_AUTO_FIX_ATTEMPTS = 2;
export const MAX_FAIL_STREAK = 3;
export const DELTA_COST = 0.25;

/**
 * The required checks on a head, in one word.
 * @param {{name: string, state: string}[]} checks every check on the head (state: SUCCESS, FAILURE, PENDING …)
 * @param {string[]} required
 */
export function checkState(checks, required) {
  // No required checks named: every check the PR has must pass (and one still
  // running, or waiting for approval, is not a pass). None at all is green; the
  // health check warns that nothing proves the PR works.
  if (required.length === 0) required = [...new Set(checks.map((c) => c.name))];
  const byName = new Map();
  for (const c of checks) {
    const prev = byName.get(c.name);
    // The same name twice (a re-run, a second event): a pass anywhere is not
    // undone by an older failure, but a running one is still running.
    if (!prev || rank(c.state) > rank(prev.state)) byName.set(c.name, c);
  }
  const missing = required.filter((n) => !byName.has(n));
  const failing = required.filter((n) => byName.has(n) && /^(FAILURE|CANCELLED|TIMED_OUT|STARTUP_FAILURE|ERROR)$/.test(byName.get(n).state));
  const pending = required.filter((n) => byName.has(n) && !/^(SUCCESS|SKIPPED|NEUTRAL)$/.test(byName.get(n).state) && !failing.includes(n));
  const state = failing.length ? 'red' : missing.length || pending.length ? 'pending' : 'green';
  return { state, failing, missing };
}
const rank = (s) => (/^(SUCCESS|SKIPPED|NEUTRAL)$/.test(s) ? 3 : /^(PENDING|QUEUED|IN_PROGRESS|EXPECTED|WAITING|REQUESTED)$/.test(s) ? 2 : 1);

const ago = (iso, now) => (iso ? now - Date.parse(iso) : Infinity);

/**
 * @param {object} pr   { number, title, head, draft, baseRef, isFork, labels, files, mergeable, checks, additions, deletions }
 * @param {object} ctx  { config, defaultBranch, mainSha, records (summarize()), sent (state.sent[pr]),
 *                        budgetLeft: { reviews, conflict_fixes, auto_fixes }, ticks: { reviewAgain, fixIt }, now }
 * @returns {{ status: string, who: 'bot'|'you'|'author'|'nobody', why: string, needsYou: boolean,
 *             ready: boolean, action?: object, tier: number }}
 */
export function assess(pr, ctx) {
  const c = ctx.config;
  const now = ctx.now ?? Date.now();
  const sent = ctx.sent ?? { review: [], conflicts: [], fix: [], fixAttempts: 0 };
  const rec = ctx.records;
  const ticks = ctx.ticks ?? {};
  const floor = tierFloor(pr.files, c);
  const out = (status, who, why, extra = {}) => ({ status, who, why, needsYou: who === 'you', ready: false, tier: floor, ...extra });
  const labels = new Set(pr.labels ?? []);

  if (pr.baseRef !== ctx.defaultBranch) return out('ignored', 'nobody', `targets \`${pr.baseRef}\`, not \`${ctx.defaultBranch}\``);
  if (pr.isFork) return out('ignored', 'you', 'comes from a fork: the bot never acts on a fork — review and merge it yourself');
  if (pr.draft) return out('draft', 'author', 'a draft');
  if (labels.has('needs-decision')) return out('decision', 'you', 'labelled `needs-decision`');
  if (labels.has('hold')) return out('held', 'nobody', 'on hold');

  // CONFLICTS WITH MAIN: the conflict fixer's, or a person's.
  if (pr.mergeable === 'CONFLICTING') {
    const key = `${pr.head}@${ctx.mainSha}`;
    const tries = sent.conflicts.filter((s) => s.key.startsWith(`${pr.head}@`));
    const thisOne = sent.conflicts.find((s) => s.key === key);
    const result = rec.fixes.filter((f) => f.data.kind === 'conflicts' && f.data.head === pr.head).pop();
    if (thisOne && !ticks.fixIt) {
      if (result?.data.result === 'refused') return out('conflict', 'you', `conflicts with main; the automatic fix could not: ${result.data.reason ?? 'see the PR'}`);
      if (ago(thisOne.at, now) < LOST_AFTER_MS) return out('fixing', 'bot', 'conflicts with main: being fixed');
      return out('conflict', 'you', 'conflicts with main; the automatic fix ended without a result — merge main in yourself, or tick fix it');
    }
    if (c.conflict_fix === 'off') return out('conflict', 'you', 'conflicts with main: merge main into it');
    if (c.conflict_fix === 'on_request' && !ticks.fixIt) return out('conflict', 'you', 'conflicts with main: tick **fix it**, or merge main in yourself');
    if (tries.length >= MAX_CONFLICT_TRIES_PER_HEAD && !ticks.fixIt) return out('conflict', 'you', `conflicts with main; the automatic fix tried ${tries.length} times`);
    if (ctx.budgetLeft.conflict_fixes < 1) return out('conflict', 'you', "conflicts with main; today's conflict-fix budget is spent");
    return out('fixing', 'bot', 'conflicts with main: sending it to the conflict fixer', { action: { type: 'conflicts', key } });
  }

  const cs = checkState(pr.checks ?? [], c.required_checks);
  if (cs.state === 'pending') return out('checks', 'bot', cs.missing.length ? `waiting for ${cs.missing.join(', ')}` : 'checks running');
  if (cs.state === 'red') return fixFlow(pr, ctx, out, 'check', `red: ${cs.failing.join(', ')}`);

  // GREEN.
  if (floor === 0) return { ...out('ready', 'bot', 'green; needs no review (documentation only)'), ready: true };

  const v = rec.verdict;
  if (!v || ticks.reviewAgain) {
    const asked = sent.review.filter((s) => s.head === pr.head);
    const pending = asked.length > 0 && !ticks.reviewAgain;
    if (pending && ago(asked[asked.length - 1].at, now) < LOST_AFTER_MS) return out('reviewing', 'bot', 'being reviewed');
    if (pending && asked.length >= 2) return out('review', 'you', 'the review request was lost twice: tick **review again**');
    if (rec.failStreak >= MAX_FAIL_STREAK && !ticks.reviewAgain) return out('review', 'you', `${rec.failStreak} reviews failed in a row: the approach needs a person (tick **review again** to send another)`);
    const size = (pr.additions ?? 0) + (pr.deletions ?? 0);
    const p = c.review.pieces;
    if ((pr.files.length > p.max_files || size > p.max_lines) && !ticks.reviewAgain) return out('review', 'you', `too large for automated review, even in pieces (${pr.files.length} files, ${size} lines)`);
    // DELTA: the latest verdict is a clean PASS at an older head, and nothing on
    // the never-list moved. The review workflow measures it again and falls back
    // to a full review on any doubt (a merge commit, too many lines).
    const latest = rec.latestVerdict;
    const deltaBase = !ticks.reviewAgain && latest?.kind === 'verdict' && latest.data.verdict === 'PASS' && latest.data.open === 0 && latest.data.head !== pr.head
      ? (latest.data.mode === 'delta' ? latest.data.base : latest.data.head) : null;
    const cost = deltaBase ? DELTA_COST : 1;
    if (ctx.budgetLeft.reviews < cost) return out('review', 'you', "green; today's review budget is spent (it resets at 00:00 UTC)");
    return out('reviewing', 'bot', deltaBase ? 'green: sending it for a delta review' : 'green: sending it for review',
      { action: { type: 'review', mode: deltaBase ? 'delta' : 'full', base: deltaBase ?? '', cost, force: !!ticks.reviewAgain } });
  }
  if (v.kind === 'no-verdict') return out('review', 'you', 'the automated review ended without a verdict: tick **review again**, or review it yourself');
  if (v.data.verdict !== 'PASS' || v.data.open > 0) return fixFlow(pr, ctx, out, 'review', `review failed (${v.data.open} open)`);

  const tier = Math.max(v.data.tier ?? 2, floor);
  if (touchesWorkflows(pr.files)) {
    return { ...out('merge-yourself', 'you', "passed review, but it changes a workflow file, which the bot's token may not merge: press Merge on the PR yourself"), tier };
  }
  const never = neverHit(pr.files, c);
  if ((c.require_approval && tier >= 2) || never) {
    if (!rec.approval) return { ...out('approve', 'you', `passed review${never ? ` — ${never.reason} (\`${never.file}\`)` : ''}: tick **approve** to let it merge`), tier };
  }
  return { ...out('ready', 'bot', rec.approval ? `approved by @${rec.approval.data.by}` : 'passed review'), ready: true, tier };
}

function fixFlow(pr, ctx, out, kind, what) {
  const c = ctx.config;
  const now = ctx.now ?? Date.now();
  const sent = ctx.sent ?? { fix: [], fixAttempts: 0 };
  const ticks = ctx.ticks ?? {};
  const asked = sent.fix.find((s) => s.head === pr.head);
  const result = ctx.records.fixes.filter((f) => f.data.kind === kind && f.data.head === pr.head).pop();
  if (asked && !ticks.fixIt) {
    if (result?.data.result === 'refused') return out('red', 'you', `${what}; the auto-fixer could not: ${result.data.reason ?? 'see the PR'}`);
    if (ago(asked.at, now) < LOST_AFTER_MS) return out('fixing', 'bot', `${what}: being fixed`);
    return out('red', 'you', `${what}; the auto-fix ended without a result — tick **fix it** to try again`);
  }
  const allNever = pr.files.length > 0 && pr.files.every((f) => neverHit([f], c));
  if (allNever) return out('red', 'you', `${what}; every file it changes is on the never-list, so the auto-fixer cannot help`);
  if (!ticks.fixIt) {
    if (c.auto_fix !== 'automatic') return out('red', 'you', `${what}: fix it, or tick **fix it** to send it to the auto-fixer`);
    if ((sent.fixAttempts ?? 0) >= MAX_AUTO_FIX_ATTEMPTS) return out('red', 'you', `${what}; the auto-fixer tried twice — tick **fix it** for another try`);
  }
  if (ctx.budgetLeft.auto_fixes < 1) return out('red', 'you', `${what}; today's auto-fix budget is spent`);
  return out('fixing', 'bot', `${what}: sending it to the auto-fixer`, { action: { type: 'fix', kind } });
}
