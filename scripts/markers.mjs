// What the bot writes on a PR, and how it reads it back.
//
// Every record is a comment whose first line is a machine marker:
//   <!-- mergebot:<kind> {"head":"<full sha>", …, "run":"<run id>"} -->
// followed by words for people. Kinds: verdict, no-verdict, approval, fix.
//
// A record counts only when it is TRUSTED: posted by github-actions[bot] AND
// its run is a run of .github/workflows/mergebot.yml on the DEFAULT branch.
// A pull request's own workflows also post as github-actions[bot]; a run of
// mergebot.yml started on the PR's branch, or by a pull_request event, is
// refused — so a PR cannot forge its own verdict or approval.

import { BOT_LOGIN, gh, ghJson, REPO, defaultBranch } from './lib.mjs';

export const CALLER_PATH = '.github/workflows/mergebot.yml';
const MARK = /^<!-- mergebot:(verdict|no-verdict|approval|fix) (\{[^\n]*?\}) -->/;

export const marker = (kind, data) => `<!-- mergebot:${kind} ${JSON.stringify(data).replace(/--/g, '\\u002d\\u002d')} -->`;

/** { kind, data } from a comment body, or null. Pure. */
export function parseMarker(body) {
  const m = MARK.exec(String(body ?? '').replace(/^﻿/, ''));
  if (!m) return null;
  try {
    const data = JSON.parse(m[2]);
    if (!/^[0-9a-f]{40}$/.test(data.head ?? '') || !/^\d+$/.test(String(data.run ?? ''))) return null;
    return { kind: m[1], data };
  } catch { return null; }
}

/** Is this run one of ours, on the default branch? Pure given the run object. */
export function isTrustedRun(run, branch) {
  return !!run && run.path === CALLER_PATH && run.head_branch === branch && !/^pull_request/.test(run.event ?? '');
}

const runCache = new Map();
function runTrusted(id) {
  if (!runCache.has(id)) {
    let ok = false;
    try { ok = isTrustedRun(ghJson('api', `repos/${REPO}/actions/runs/${id}`), defaultBranch()); } catch { ok = false; }
    runCache.set(id, ok);
  }
  return runCache.get(id);
}

/**
 * Every trusted record on a PR, oldest first: [{ kind, data, at, url }].
 * @param {number} pr
 * @param {(id: string) => boolean} [trust] for tests
 */
export function records(pr, trust = runTrusted) {
  const raw = gh('api', '--paginate', `repos/${REPO}/issues/${pr}/comments?per_page=100`,
    '--jq', `.[] | select(.user.login == "${BOT_LOGIN}") | {body, created_at, html_url} | @json`);
  return recordsFrom(raw.split('\n').filter(Boolean).map((l) => JSON.parse(l)), trust);
}

/** Pure part of `records`. */
export function recordsFrom(comments, trust) {
  const out = [];
  for (const c of comments) {
    const m = parseMarker(c.body);
    if (m && trust(String(m.data.run))) out.push({ ...m, at: c.created_at, url: c.html_url });
  }
  return out;
}

/**
 * What the records say about a head. Pure.
 * - verdict: the latest verdict or no-verdict AT this head (null if none);
 * - approval: the latest approval at this head (null if none);
 * - lastFull: the latest FULL PASS with 0 open, at any head (for a delta);
 * - failStreak: FAIL verdicts in a row at the end, across heads;
 * - fixes: fix records, newest last.
 */
export function summarize(recs, head) {
  const at = recs.filter((r) => r.data.head === head);
  const verdicts = recs.filter((r) => r.kind === 'verdict' || r.kind === 'no-verdict');
  let failStreak = 0;
  for (let i = verdicts.length - 1; i >= 0; i--) {
    if (verdicts[i].kind === 'verdict' && verdicts[i].data.verdict === 'FAIL') failStreak++; else break;
  }
  const lastFull = [...verdicts].reverse().find((r) => r.kind === 'verdict' && r.data.verdict === 'PASS' && r.data.open === 0 && r.data.mode !== 'delta')
    ?? null;
  const latestVerdict = verdicts.length ? verdicts[verdicts.length - 1] : null;
  return {
    verdict: [...at].reverse().find((r) => r.kind === 'verdict' || r.kind === 'no-verdict') ?? null,
    approval: [...at].reverse().find((r) => r.kind === 'approval') ?? null,
    lastFull,
    latestVerdict,
    failStreak,
    fixes: recs.filter((r) => r.kind === 'fix'),
  };
}
