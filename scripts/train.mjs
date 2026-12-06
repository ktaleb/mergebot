// THE TRAIN: ready PRs land on the default branch together, tested together.
//
// It never waits inside a job. One loop run builds `mergebot/train` (main +
// each PR, merged in order), starts the project's CI on it and ends; a later
// run (woken by that CI finishing, or the schedule) reads the result:
//   green → fast-forward the default branch to the EXACT commit CI tested
//           (GitHub marks each PR merged, since its head is now on main);
//   red   → halve the batch and try the first half; a PR that is red alone is
//           left open under Needs you, with the run;
//   main moved meanwhile → throw the train away and build a new one.
// Workflow-file changes never board: the job's token may not push them.

import { gh, ghIn, ghJson, git, REPO, log } from './lib.mjs';

export const TRAIN_BRANCH = 'mergebot/train';
export const MAX_BATCH = 8;
const CI_LOST_MS = 20 * 60 * 1000;

/** Which PRs board, in order: urgent first, then oldest. Pure. */
export function pickBatch(ready, queue) {
  const byNum = new Map(ready.map((p) => [p.number, p]));
  while (queue.length) {
    const next = queue[0].filter((n) => byNum.has(n));
    if (next.length) return next.map((n) => byNum.get(n));
    queue.shift();
  }
  return [...ready]
    .sort((a, b) => Number((b.labels ?? []).includes('urgent')) - Number((a.labels ?? []).includes('urgent')) || a.number - b.number)
    .slice(0, MAX_BATCH);
}

/** Halve a red batch: try the first half next, keep the second queued. Pure. */
export function split(numbers) {
  const mid = Math.ceil(numbers.length / 2);
  return [numbers.slice(0, mid), numbers.slice(mid)].filter((x) => x.length);
}

/**
 * Which required checks to restate as commit statuses on the train commit. Pure.
 * Branch protection does not count check runs from a dispatched workflow (the
 * only way the job token can start CI), so a green train could never move main.
 * A commit status of the same name does count. Only a check that PASSED in the
 * exact run the train read is restated; nothing else ever is.
 * @param {object[]} checkRuns GET /commits/{sha}/check-runs → check_runs
 * @param {number} suiteId the train run's check_suite_id
 * @param {string[]} required
 */
export function statusesToMirror(checkRuns, suiteId, required) {
  return (required ?? []).flatMap((name) => {
    const r = (checkRuns ?? []).find((c) => c.name === name && c.check_suite?.id === suiteId);
    return r && r.status === 'completed' && r.conclusion === 'success' ? [{ context: name, target_url: r.html_url ?? '' }] : [];
  });
}

function mirrorStatuses(sha, run, required) {
  const runs = ghJson('api', `repos/${REPO}/commits/${sha}/check-runs?per_page=100`).check_runs;
  for (const s of statusesToMirror(runs, run.check_suite_id, required)) {
    ghIn(JSON.stringify({ state: 'success', context: s.context, target_url: s.target_url, description: 'Passed in the train run (restated by mergebot)' }),
      'api', '-X', 'POST', `repos/${REPO}/statuses/${sha}`, '--input', '-');
  }
}

/** The CI run for a commit, newest first, or null. */
function ciRunFor(ciWorkflow, sha) {
  const runs = ghJson('api', `repos/${REPO}/actions/workflows/${encodeURIComponent(ciWorkflow)}/runs?head_sha=${sha}&per_page=10`).workflow_runs ?? [];
  return runs[0] ?? null;
}

const dispatchCi = (ciWorkflow, ref) => gh('workflow', 'run', ciWorkflow, '-R', REPO, '--ref', ref);

/**
 * Advance the train by one step. Mutates `state`; returns a short description
 * for the board ({ branch, prs, ci, runUrl } or null), and any PRs that went
 * red alone (`redAlone`) or clashed while building (`clashes`).
 */
export function step({ state, config, ready, mainSha, defaultBranch, paused, open, now = Date.now() }) {
  const t = state.train;
  if (t) {
    if (mainSha !== t.base) {
      log(`train ${t.sha.slice(0, 12)}: ${defaultBranch} moved (${t.base.slice(0, 12)} → ${mainSha.slice(0, 12)}); rebuilding`);
      state.train = null;
      return step({ state, config, ready, mainSha, defaultBranch, paused, open, now });
    }
    const run = ciRunFor(config.ci_workflow, t.sha);
    if (!run) {
      if (now - Date.parse(t.started) > CI_LOST_MS) {
        if (!t.redispatched) { dispatchCi(config.ci_workflow, TRAIN_BRANCH); t.redispatched = true; t.started = new Date(now).toISOString(); log('train CI never started; asked again'); }
        else { log('train CI never started twice; dropping the train'); state.train = null; return { view: null, problem: `CI (\`${config.ci_workflow}\`) did not start on the train branch. Does it accept \`workflow_dispatch\`?` }; }
      }
      return { view: { ...t, ci: 'starting' } };
    }
    const runUrl = run.html_url;
    if (run.status !== 'completed') return { view: { ...t, ci: run.status.replace('_', ' '), runUrl } };
    if (run.conclusion === 'success') {
      // A PR closed, held or pushed to after it boarded must not land with the train.
      const gone = open ? t.prs.filter((b) => { const p = open.find((x) => x.number === b.number); return !p || p.head !== b.head || p.draft || p.labels.some((l) => l === 'hold' || l === 'needs-decision'); }) : [];
      if (gone.length) {
        log(`train ${t.sha.slice(0, 12)}: ${gone.map((p) => `#${p.number}`).join(', ')} closed, held or changed while on it; rebuilding without it`);
        state.train = null;
        return { view: null };
      }
      let noStatuses = false;
      try { mirrorStatuses(t.sha, run, config.required_checks); } catch (e) {
        noStatuses = /403|Resource not accessible/.test(String(e.stderr || e.message));
        log(`could not restate the train's checks as statuses: ${String(e.stderr || e.message).slice(0, 200)}`);
      }
      try {
        ghIn(JSON.stringify({ sha: t.sha, force: false }), 'api', '-X', 'PATCH', `repos/${REPO}/git/refs/heads/${defaultBranch}`, '--input', '-');
      } catch (e) {
        log(`could not fast-forward ${defaultBranch}: ${String(e.stderr || e.message).slice(0, 300)}`);
        state.train = null;
        return { view: null, problem: noStatuses
          ? `The train was green but ${defaultBranch} could not be moved to it: the bot needs \`statuses: write\` in \`.github/workflows/mergebot.yml\` (see the 1.1.2 changelog). Until then, merge PRs by hand.`
          : `The train was green but ${defaultBranch} could not be moved to it (branch protection?). See docs/troubleshooting.md.` };
      }
      log(`landed ${t.prs.map((p) => `#${p.number}`).join(', ')} as ${t.sha.slice(0, 12)}`);
      state.departures = [{ at: new Date(now).toISOString(), prs: t.prs.map((p) => p.number), sha: t.sha }, ...(state.departures ?? [])].slice(0, 10);
      state.train = null;
      try { gh('api', '-X', 'DELETE', `repos/${REPO}/git/refs/heads/${TRAIN_BRANCH}`); } catch { /* next build overwrites it */ }
      return { view: null, landed: t.prs.map((p) => p.number) };
    }
    // RED.
    const nums = t.prs.map((p) => p.number);
    state.train = null;
    if (nums.length === 1) {
      state.trainRed ??= {};
      state.trainRed[nums[0]] = { head: t.prs[0].head, main: t.base, run: runUrl };
      log(`#${nums[0]} is red on top of ${defaultBranch} alone; left open`);
      return { view: null };
    }
    state.queue = [...split(nums), ...(state.queue ?? [])];
    log(`train red with ${nums.length} PRs; trying ${state.queue[0].map((n) => `#${n}`).join(', ')} next`);
    return step({ state, config, ready, mainSha, defaultBranch, paused, open, now });
  }

  if (paused || !config.ci_workflow) return { view: null };
  const batch = pickBatch(ready, state.queue ?? []);
  if (batch.length === 0) return { view: null };
  return build({ state, config, batch, mainSha, defaultBranch, now });
}

function build({ state, config, batch, mainSha, defaultBranch, now }) {
  git('config', 'user.name', 'github-actions[bot]');
  git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com');
  git('fetch', '--quiet', '--no-tags', 'origin', defaultBranch, ...batch.map((p) => `+refs/pull/${p.number}/head:refs/mergebot/pr/${p.number}`));
  git('checkout', '--quiet', '--force', '-B', TRAIN_BRANCH, mainSha);
  const boarded = [];
  const clashes = [];
  for (const p of batch) {
    const got = git('rev-parse', `refs/mergebot/pr/${p.number}`);
    if (got !== p.head) { log(`#${p.number} moved while building (${got.slice(0, 12)}); it waits for the next train`); continue; }
    try {
      git('merge', '--no-ff', '--no-edit', '-m', `Merge #${p.number}: ${p.title.replace(/[\r\n]+/g, ' ').slice(0, 120)} (mergebot)`, p.head);
      boarded.push({ number: p.number, head: p.head });
    } catch {
      try { git('merge', '--abort'); } catch { /* nothing to abort */ }
      clashes.push(p.number);
      log(`#${p.number} clashes with the PRs ahead of it in this train; it waits`);
    }
  }
  if (state.queue?.length) state.queue.shift();
  if (boarded.length === 0) return { view: null, clashes };
  const sha = git('rev-parse', 'HEAD');
  git('push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${TRAIN_BRANCH}`);
  dispatchCi(config.ci_workflow, TRAIN_BRANCH);
  state.train = { branch: TRAIN_BRANCH, sha, base: mainSha, prs: boarded, started: new Date(now).toISOString() };
  log(`train ${sha.slice(0, 12)} boarded ${boarded.map((b) => `#${b.number}`).join(', ')}; CI started`);
  return { view: { ...state.train, ci: 'starting' }, clashes };
}
