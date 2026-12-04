#!/usr/bin/env node
// THE LOOP: one pass of the merge bot. Run by the `loop` reusable workflow on a
// schedule, when CI finishes, and when someone ticks the board. One at a time
// (an Actions concurrency group). Each pass:
//   1. reads the board and acts on new ticks (only from people with write access);
//   2. assesses every open PR (assess.mjs);
//   3. sends reviews, conflict fixes and auto-fixes (each its own workflow run);
//   4. advances the train (train.mjs);
//   5. redraws the board and saves its state on the `mergebot-state` branch.
//
// Env: GITHUB_REPOSITORY, GH_TOKEN, CONFIG_JSON (path to mergebot.yml as JSON,
// containing `null` when there is none), HEALTH_JSON (optional, from setup).

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { assess } from './assess.mjs';
import { BOARD_LABEL, BOARD_TITLE, changedTicks, hashBody, parseTicks, render } from './board.mjs';
import { loadConfig } from './config.mjs';
import { gh, ghJson, REPO, defaultBranch, runUrl, todayUtc, RUN_ID } from './lib.mjs';
import { marker, records, summarize } from './markers.mjs';
import { pruneSent, readState, rollDay, sentFor, writeState } from './state.mjs';
import { step as trainStep } from './train.mjs';
import { gatherFacts, healthLines } from './setup.mjs';

export const IN_FLIGHT = { review: 2, conflicts: 1, fix: 1 };
const WRITERS = new Set(['admin', 'maintain', 'write']);

const lines = [];
const say = (s) => { const l = `${new Date().toISOString().slice(0, 19)}Z ${s}`; lines.push(l); console.log(l); };

function readJson(path) {
  if (!path) return null;
  try { return JSON.parse(readFileSync(path, 'utf8') || 'null'); } catch { return null; }
}

/** The board issue's number, created and pinned the first time. */
function boardIssue(state) {
  if (state.board.number) {
    try {
      const i = ghJson('api', `repos/${REPO}/issues/${state.board.number}`);
      if (i.state === 'open') return state.board.number;
    } catch { /* gone: find or create */ }
  }
  const found = ghJson('issue', 'list', '-R', REPO, '--state', 'open', '--label', BOARD_LABEL, '--limit', '5', '--json', 'number');
  if (found.length) return (state.board.number = found[0].number);
  try { gh('label', 'create', BOARD_LABEL, '-R', REPO, '--color', '0E8A16', '--description', "The merge bot's board"); } catch { /* exists */ }
  const url = gh('issue', 'create', '-R', REPO, '--title', BOARD_TITLE, '--label', BOARD_LABEL, '--body', 'The merge bot draws this board on its next run.');
  const n = Number(url.trim().split('/').pop());
  try { gh('issue', 'pin', String(n), '-R', REPO); } catch { /* pinning is a nicety */ }
  say(`created the board, issue #${n}`);
  return (state.board.number = n);
}

/** Who made the latest edit to the board, and may they steer the bot? */
function lastEditor(number) {
  const [owner, name] = REPO.split('/');
  const q = 'query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){issue(number:$n){editor{login}}}}';
  const login = ghJson('api', 'graphql', '-f', `query=${q}`, '-f', `o=${owner}`, '-f', `r=${name}`, '-F', `n=${number}`).data.repository.issue.editor?.login ?? null;
  if (!login) return { login: null, canWrite: false };
  let perm = 'none';
  try { perm = ghJson('api', `repos/${REPO}/collaborators/${login}/permission`).permission; } catch { /* not a collaborator */ }
  return { login, canWrite: WRITERS.has(perm) };
}

/** The open PRs with what assess() needs. */
function openPrs() {
  const fields = 'number,title,url,headRefOid,isDraft,baseRefName,isCrossRepository,labels,mergeable,additions,deletions,changedFiles,files,statusCheckRollup';
  const list = ghJson('pr', 'list', '-R', REPO, '--state', 'open', '--limit', '100', '--json', fields);
  return list.map((p) => {
    let files = (p.files ?? []).map((f) => f.path);
    if ((p.changedFiles ?? 0) > files.length) {
      files = gh('api', '--paginate', `repos/${REPO}/pulls/${p.number}/files?per_page=100`, '--jq', '.[].filename').split('\n').filter(Boolean);
    }
    return {
      number: p.number, title: p.title, url: p.url, head: p.headRefOid, draft: p.isDraft, baseRef: p.baseRefName,
      isFork: p.isCrossRepository, labels: (p.labels ?? []).map((l) => l.name), mergeable: p.mergeable,
      additions: p.additions, deletions: p.deletions, files,
      checks: (p.statusCheckRollup ?? []).map((c) => ({
        name: c.name ?? c.context,
        state: c.__typename === 'StatusContext' ? c.state : (c.status === 'COMPLETED' ? c.conclusion : c.status),
      })),
    };
  });
}

const dispatch = (task, fields) => gh('workflow', 'run', 'mergebot.yml', '-R', REPO, '--ref', defaultBranch(),
  '-f', `task=${task}`, ...Object.entries(fields).flatMap(([k, v]) => ['-f', `${k}=${v}`]));

function setLabel(pr, label, on) {
  try { gh('label', 'create', label, '-R', REPO, '--color', on && label === 'urgent' ? 'D93F0B' : 'FBCA04'); } catch { /* exists */ }
  gh('pr', 'edit', String(pr), '-R', REPO, on ? '--add-label' : '--remove-label', label);
}

export async function main() {
  const raw = readJson(process.env.CONFIG_JSON);
  const { config, problems } = loadConfig(raw);
  const { state, log: oldLog, sha: stateSha } = readState();
  rollDay(state);
  const branch = defaultBranch();
  const extraProblems = [];
  let error = null;
  let board = null;
  let processed = null; // the board body and ticks this run acted on

  try {
    board = boardIssue(state);
    // 1. THE BOARD'S TICKS.
    const body = ghJson('api', `repos/${REPO}/issues/${board}`).body ?? '';
    const ticksNow = parseTicks(body);
    const ticks = {}; // per PR: { reviewAgain, fixIt }
    let runNow = false;
    if (state.board.lastHash && hashBody(body) !== state.board.lastHash) {
      const who = lastEditor(board);
      const changes = changedTicks(state.board.lastTicks ?? {}, ticksNow);
      if (changes.length && !who.canWrite) {
        say(`ignored ${changes.length} tick(s) by @${who.login}: no write access`);
        extraProblems.push(`A tick by @${who.login ?? 'someone'} was undone: only people with write access steer the bot.`);
      } else {
        for (const { id, on } of changes) {
          const [kind, a, b] = id.split(':');
          if (kind === 'ctl' && a === 'pause') { state.paused = on; say(`${on ? 'paused' : 'resumed'} by @${who.login}`); }
          if (kind === 'ctl' && a === 'run-now' && on) { runNow = true; say(`train asked for by @${who.login}`); }
          if (kind !== 'pr') continue;
          const n = Number(a);
          if (b === 'urgent' || b === 'hold') { setLabel(n, b, on); say(`#${n}: ${on ? 'set' : 'cleared'} ${b} for @${who.login}`); }
          if (!on) continue;
          if (b === 'review') { (ticks[n] ??= {}).reviewAgain = true; say(`#${n}: review again, asked by @${who.login}`); }
          if (b === 'fix') { (ticks[n] ??= {}).fixIt = true; say(`#${n}: fix it, asked by @${who.login}`); }
          if (b === 'approve') {
            const head = state.board.heads?.[n];
            if (head) {
              gh('pr', 'comment', String(n), '-R', REPO, '--body',
                `${marker('approval', { head, by: who.login, run: RUN_ID })}\n✅ Approved by @${who.login} at \`${head.slice(0, 12)}\` from the board. It boards the next train once its checks are green.`);
              say(`#${n}: approved by @${who.login} at ${head.slice(0, 12)}`);
            }
          }
        }
      }
    }

    processed = { body, ticks: ticksNow };

    // 2. ASSESS.
    const prs = openPrs();
    pruneSent(state, prs.map((p) => p.number));
    const mainSha = ghJson('api', `repos/${REPO}/git/ref/heads/${branch}`).object.sha;
    const left = () => ({
      reviews: config.budgets.reviews - state.spent.reviews,
      conflict_fixes: config.budgets.conflict_fixes - state.spent.conflict_fixes,
      auto_fixes: config.budgets.auto_fixes - state.spent.auto_fixes,
    });
    const assessed = [];
    for (const p of prs) {
      const recs = p.isFork || p.isDraft ? { fixes: [] } : summarize(records(p.number), p.head);
      let a = assess(p, { config, defaultBranch: branch, mainSha, records: recs, sent: sentFor(state, p.number), budgetLeft: left(), ticks: ticks[p.number], now: Date.now() });
      const red = state.trainRed?.[p.number];
      if (red && red.head === p.head && (!red.main || red.main === mainSha) && a.ready) a = { ...a, ready: false, needsYou: true, who: 'you', status: 'train-red', why: `failed CI when merged onto ${branch} ([run](${red.run})): push a fix, or merge ${branch} into it to see the failure on the PR` };
      if (state.train?.prs.some((t) => t.number === p.number)) a = { ...a, ready: false, needsYou: false, who: 'bot', status: 'train', why: 'on the train' };
      assessed.push({ ...p, a });
    }

    // 3. SEND WORK — never while paused. Urgent first, then oldest.
    const inFlight = { review: 0, conflicts: 0, fix: 0 };
    for (const p of assessed) {
      if (p.a.status === 'reviewing' && !p.a.action) inFlight.review++;
      if (p.a.status === 'fixing' && !p.a.action) inFlight[/conflicts with main/.test(p.a.why) ? 'conflicts' : 'fix']++;
    }
    // Nothing goes to Claude, and nothing merges, until setup is finished: a
    // settings file on the default branch and a Claude token. The health lines
    // under Needs you say which is missing.
    const hasClaude = process.env.HAS_CLAUDE === 'true';
    const blocked = raw == null ? 'waiting: merge the "Set up mergebot" PR first'
      : !hasClaude ? 'waiting: no Claude token yet (see the top of the board)' : null;
    if (blocked) for (const p of assessed) if (p.a.action) p.a = { ...p.a, action: undefined, why: blocked };
    const order = [...assessed].sort((x, y) => Number(y.labels.includes('urgent')) - Number(x.labels.includes('urgent')) || x.number - y.number);
    if (!state.paused && !blocked) {
      for (const p of order) {
        const act = p.a.action;
        if (!act) continue;
        const s = sentFor(state, p.number);
        const at = new Date().toISOString();
        if (act.type === 'review') {
          if (inFlight.review >= IN_FLIGHT.review) { p.a = { ...p.a, action: undefined, why: 'green: queued for the reviewer' }; continue; }
          dispatch('review', { pr: p.number, head: p.head, mode: act.mode, base: act.base, force: String(act.force) });
          s.review.push({ head: p.head, at }); state.spent.reviews += act.cost; inFlight.review++;
          p.a = { ...p.a, why: act.mode === 'delta' ? 'being reviewed (delta)' : 'being reviewed' };
          say(`#${p.number}: sent for a ${act.mode} review at ${p.head.slice(0, 12)}`);
        } else if (act.type === 'conflicts') {
          if (inFlight.conflicts >= IN_FLIGHT.conflicts) { p.a = { ...p.a, action: undefined, why: 'conflicts with main: queued for the conflict fixer' }; continue; }
          dispatch('conflicts', { pr: p.number, head: p.head });
          s.conflicts.push({ key: act.key, at }); state.spent.conflict_fixes++; inFlight.conflicts++;
          p.a = { ...p.a, why: 'conflicts with main: being fixed' };
          say(`#${p.number}: sent to the conflict fixer at ${p.head.slice(0, 12)}`);
        } else if (act.type === 'fix') {
          if (inFlight.fix >= IN_FLIGHT.fix) { p.a = { ...p.a, action: undefined, why: `${p.a.why.split(':')[0]}: queued for the auto-fixer` }; continue; }
          dispatch('fix', { pr: p.number, head: p.head, kind: act.kind });
          s.fix.push({ head: p.head, at }); s.fixAttempts = (s.fixAttempts ?? 0) + 1; state.spent.auto_fixes++; inFlight.fix++;
          p.a = { ...p.a, why: `${p.a.why.split(':')[0]}: being fixed` };
          say(`#${p.number}: sent to the auto-fixer (${act.kind}) at ${p.head.slice(0, 12)}`);
        }
      }
    }

    // 4. THE TRAIN.
    const ready = assessed.filter((p) => p.a.ready);
    let trainView = null;
    if (!config.ci_workflow && ready.length) extraProblems.push('`ci_workflow` is not set in mergebot.yml, so no train can run.');
    // Paused means nothing merges: a train in flight is left as it is.
    const t = raw == null ? { view: null } : state.paused && !runNow
      ? { view: state.train ? { ...state.train, ci: 'paused' } : null }
      : trainStep({ state, config, ready, mainSha, defaultBranch: branch, paused: false, open: prs });
    // A red-alone mark lasts until the PR or main moves; closed PRs drop out.
    for (const n of Object.keys(state.trainRed ?? {})) { const p = prs.find((x) => String(x.number) === n); if (!p || p.head !== state.trainRed[n].head || (state.trainRed[n].main && state.trainRed[n].main !== mainSha)) delete state.trainRed[n]; }
    trainView = t.view ? { ...t.view } : null;
    if (t.problem) extraProblems.push(t.problem);
    if (t.landed) for (const n of t.landed) delete state.sent[n];

    // THE HEALTH CHECK, once a day (setup runs it at once).
    // Also at once when the token or the settings file appeared or went away,
    // so a fixed problem leaves the board on the next pass.
    const healthKey = `${hasClaude}/${raw != null}`;
    if (!state.health?.at || state.health.key !== healthKey || Date.now() - Date.parse(state.health.at) > 24 * 3600 * 1000) {
      try { state.health = { key: healthKey, at: new Date().toISOString(), lines: healthLines(gatherFacts({ config, hasConfig: raw != null })) }; say(`health: ${state.health.lines.length} problem(s)`); } catch (e) { say(`health check failed: ${String(e.message).slice(0, 200)}`); }
    }

    // 5. THE BOARD.
    const view = render({
      at: new Date().toISOString(), runUrl: runUrl(), paused: !!state.paused,
      prs: assessed.filter((p) => !(t.landed ?? []).includes(p.number)),
      train: trainView, departures: state.departures,
      budgets: { spent: state.spent, limits: config.budgets },
      problems: [...problems, ...(state.health?.lines ?? []), ...extraProblems],
    });
    // Someone edited the page while this run worked: leave it; their edit's own run redraws it.
    const again = ghJson('api', `repos/${REPO}/issues/${board}`).body ?? '';
    if (hashBody(again) !== hashBody(body)) say('the board was edited during this run; the next run redraws it');
    else if (hashBody(view.body) !== hashBody(body)) gh('issue', 'edit', String(board), '-R', REPO, '--body', view.body);
    // Edited meanwhile: remember what THIS run acted on, so the edit is still new to the next run.
    const edited = hashBody(again) !== hashBody(body);
    state.board.lastHash = hashBody(edited ? body : view.body);
    state.board.lastTicks = edited ? ticksNow : view.ticks;
    state.board.heads = { ...(state.board.heads ?? {}), ...view.heads };
    state.failures = 0;
  } catch (e) {
    error = String(e?.stderr || e?.message || e).split('\n')[0].slice(0, 300);
    state.failures = (state.failures ?? 0) + 1;
    say(`ERROR: ${error}`);
    console.error(e);
    // Say it on the board too, so a bot that stopped working never looks idle.
    if (board) {
      try {
        const cur = ghJson('api', `repos/${REPO}/issues/${board}`).body ?? '';
        const note = `> ❌ **The last mergebot run failed** (${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC): ${error.replace(/[\r\n<>]/g, ' ')} — [log](${runUrl()})\n\n`;
        const next = note + cur.replace(/^> ❌ \*\*The last mergebot run failed\*\*[^\n]*\n\n/, '');
        gh('issue', 'edit', String(board), '-R', REPO, '--body', next);
        // Only if this run already acted on the ticks; otherwise the next run must still see them.
        if (processed && hashBody(cur) === hashBody(processed.body)) { state.board.lastHash = hashBody(next); state.board.lastTicks = processed.ticks; }
      } catch { /* the run's red X is the last resort */ }
    }
  }

  const newLog = [oldLog.trimEnd(), `=== ${todayUtc()} run ${RUN_ID}`, ...lines].filter(Boolean).join('\n');
  writeState(state, newLog, stateSha, `mergebot: run ${RUN_ID}`);
  if (error) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
