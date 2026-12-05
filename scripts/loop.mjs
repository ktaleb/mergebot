#!/usr/bin/env node
// THE LOOP: one pass of the merge bot. Run by the `loop` reusable workflow on a
// schedule, when CI finishes, when someone ticks the board or comments a
// command. One at a time (an Actions concurrency group). Each pass:
//   1. reads the board and acts on new ticks (only from people with write access);
//   2. reads new `/mergebot …` comments and acts on them (the same rules);
//   3. assesses every open PR (assess.mjs), stacked PRs included (deps.mjs);
//   4. re-runs a check once when its runner was lost (rerun.mjs);
//   5. approves for a person while their auto-approve switch is on;
//   6. sends reviews, conflict fixes and auto-fixes (each its own workflow run);
//   7. advances the train (train.mjs);
//   8. redraws the board, @-mentions whoever asked to hear about new
//      decisions, and saves its state on the `mergebot-state` branch.
//
// Env: GITHUB_REPOSITORY, GH_TOKEN, CONFIG_JSON (path to mergebot.yml as JSON,
// containing `null` when there is none), HAS_CLAUDE.

import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { assess, autoApprovable, autoApproveOn, checkState } from './assess.mjs';
import { BOARD_LABEL, BOARD_TITLE, changedTicks, hashBody, parseTicks, plain, render, stepsFor } from './board.mjs';
import { approveHead, HELP, parseCommand, VERBS } from './commands.mjs';
import { loadConfig, neverHit } from './config.mjs';
import { declaredDeps, dependencies } from './deps.mjs';
import { gh, ghJson, REPO, defaultBranch, runUrl, todayUtc, RUN_ID } from './lib.mjs';
import { marker, records, summarize } from './markers.mjs';
import { jobIdOf, lostRunner } from './rerun.mjs';
import { pruneSent, readState, rollDay, sentFor, writeState } from './state.mjs';
import { step as trainStep } from './train.mjs';
import { gatherFacts, healthLines } from './setup.mjs';

export const IN_FLIGHT = { review: 2, conflicts: 1, fix: 1 };
const WRITERS = new Set(['admin', 'maintain', 'write']);
const AUTO_HOURS = 8;
const MAX_RERUNS_PER_PASS = 5;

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

/** A person's permission on this repo, cached for the pass. */
const perms = new Map();
function permissionOf(login) {
  if (!login) return 'none';
  if (!perms.has(login)) {
    let p = 'none';
    try { p = ghJson('api', `repos/${REPO}/collaborators/${login}/permission`).permission; } catch { /* not a collaborator */ }
    perms.set(login, p);
  }
  return perms.get(login);
}
const canWrite = (login) => WRITERS.has(permissionOf(login));
/** Approving (and the auto-approve switch): an approver when mergebot.yml names any, else anyone with write access. */
const canApprove = (login, config) => canWrite(login)
  && (config.approvers.length === 0 || config.approvers.some((a) => a.toLowerCase() === String(login).toLowerCase()));

/** Who made the latest edit to the board. */
function lastEditor(number) {
  const [owner, name] = REPO.split('/');
  const q = 'query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){issue(number:$n){editor{login}}}}';
  return ghJson('api', 'graphql', '-f', `query=${q}`, '-f', `o=${owner}`, '-f', `r=${name}`, '-F', `n=${number}`).data.repository.issue.editor?.login ?? null;
}

/** The open PRs with what assess() needs. */
function openPrs() {
  const fields = 'number,title,url,body,headRefOid,headRefName,isDraft,baseRefName,isCrossRepository,labels,mergeable,additions,deletions,changedFiles,files,commits,statusCheckRollup';
  const list = ghJson('pr', 'list', '-R', REPO, '--state', 'open', '--limit', '100', '--json', fields);
  return list.map((p) => {
    let files = (p.files ?? []).map((f) => f.path);
    if ((p.changedFiles ?? 0) > files.length) {
      files = gh('api', '--paginate', `repos/${REPO}/pulls/${p.number}/files?per_page=100`, '--jq', '.[].filename').split('\n').filter(Boolean);
    }
    return {
      number: p.number, title: p.title, url: p.url, body: p.body ?? '', head: p.headRefOid, headRef: p.headRefName,
      draft: p.isDraft, baseRef: p.baseRefName, isFork: p.isCrossRepository, labels: (p.labels ?? []).map((l) => l.name),
      mergeable: p.mergeable, additions: p.additions, deletions: p.deletions, files,
      commits: (p.commits ?? []).map((c) => c.oid),
      checks: (p.statusCheckRollup ?? []).map((c) => ({
        name: c.name ?? c.context,
        state: c.__typename === 'StatusContext' ? c.state : (c.status === 'COMPLETED' ? c.conclusion : c.status),
        url: c.detailsUrl ?? c.targetUrl ?? '',
      })),
    };
  });
}

const dispatch = (task, fields) => gh('workflow', 'run', 'mergebot.yml', '-R', REPO, '--ref', defaultBranch(),
  '-f', `task=${task}`, ...Object.entries(fields).flatMap(([k, v]) => ['-f', `${k}=${v}`]));

function setLabel(pr, label, on) {
  try { gh('label', 'create', label, '-R', REPO, '--color', label === 'urgent' ? 'D93F0B' : 'FBCA04'); } catch { /* exists */ }
  gh('pr', 'edit', String(pr), '-R', REPO, on ? '--add-label' : '--remove-label', label);
}

function postApproval(n, head, by, extra = {}) {
  const words = extra.auto
    ? `✅ Approved at \`${head.slice(0, 12)}\` by the auto-approve switch @${by} turned on. It boards the next train once its checks are green.`
    : `✅ Approved by @${by} at \`${head.slice(0, 12)}\`. It boards the next train once its checks are green.`;
  gh('pr', 'comment', String(n), '-R', REPO, '--body', `${marker('approval', { head, by, run: RUN_ID, ...extra })}\n${words}`);
}

/** New `/mergebot …` comments since the last pass, oldest first. */
function newCommands(state) {
  const since = state.commands?.since ?? new Date(Date.now() - 3600_000).toISOString();
  const out = gh('api', '--paginate', `repos/${REPO}/issues/comments?since=${since}&sort=created&direction=asc&per_page=100`,
    '--jq', '.[] | select(.body | test("^\\\\s*/mergebot")) | {id, body, login: .user.login, type: .user.type, issue_url, created_at, html_url} | @json');
  const done = new Set(state.commands?.done ?? []);
  return out.split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .filter((c) => c.type !== 'Bot' && !done.has(c.id))
    .map((c) => ({ ...c, issue: Number(c.issue_url.split('/').pop()), cmd: parseCommand(c.body) }))
    .filter((c) => c.cmd);
}
const react = (id, content) => { try { gh('api', '-X', 'POST', `repos/${REPO}/issues/comments/${id}/reactions`, '-f', `content=${content}`); } catch { /* a nicety */ } };
const reply = (issue, text) => { try { gh('issue', 'comment', String(issue), '-R', REPO, '--body', text); } catch { /* the reaction says it */ } };

/** The facts deps.mjs needs about PRs that are not open. */
function depFacts(prs, branch) {
  const open = new Set(prs.map((p) => p.number));
  const branches = new Set(prs.map((p) => p.headRef));
  const closed = {};
  for (const n of new Set(prs.flatMap((p) => declaredDeps(p.body)))) {
    if (open.has(n)) continue;
    try { const q = ghJson('api', `repos/${REPO}/pulls/${n}`); closed[n] = { isPr: true, merged: !!q.merged_at }; } catch { closed[n] = { isPr: false, merged: false }; }
  }
  const mergedHeads = {};
  for (const p of prs) {
    if (p.baseRef === branch || branches.has(p.baseRef) || p.baseRef in mergedHeads) continue;
    try {
      const m = ghJson('pr', 'list', '-R', REPO, '--state', 'merged', '--head', p.baseRef, '--limit', '1', '--json', 'number');
      mergedHeads[p.baseRef] = m[0]?.number ?? null;
    } catch { mergedHeads[p.baseRef] = null; }
  }
  return { defaultBranch: branch, closed, mergedHeads };
}

export async function main() {
  const raw = readJson(process.env.CONFIG_JSON);
  const { config, problems } = loadConfig(raw);
  const { state, log: oldLog, sha: stateSha } = readState();
  rollDay(state);
  const branch = defaultBranch();
  const started = new Date();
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
      if (changes.length && !canWrite(who)) {
        say(`ignored ${changes.length} tick(s) by @${who}: no write access`);
        extraProblems.push(`A tick by @${who ?? 'someone'} was undone: only people with write access steer the bot.`);
      } else {
        for (const { id, on } of changes) {
          const [kind, a, b] = id.split(':');
          if (kind === 'ctl') {
            if (a === 'pause') { state.paused = on; say(`${on ? 'paused' : 'resumed'} by @${who}`); }
            if (a === 'run-now' && on) { runNow = true; say(`train asked for by @${who}`); }
            if ((a === 'auto-8h' || a === 'auto-forever') && on) {
              if (!config.auto_approve) continue;
              if (!canApprove(who, config)) { extraProblems.push(`@${who} tried to switch auto-approve on, but only ${config.approvers.length ? 'the approvers in mergebot.yml' : 'people with write access'} may.`); continue; }
              state.auto = { by: who, at: started.toISOString(), until: a === 'auto-8h' ? new Date(started.getTime() + AUTO_HOURS * 3600_000).toISOString() : null };
              say(`auto-approve switched on by @${who}${state.auto.until ? ` until ${state.auto.until}` : ''}`);
            }
            if (a === 'auto-on' && !on && state.auto) { state.auto = null; say(`auto-approve switched off by @${who}`); }
            if (a === 'auto-seen' && on) state.autoApproved = [];
            continue;
          }
          if (kind !== 'pr') continue;
          const n = Number(a);
          if (b === 'urgent' || b === 'hold') { setLabel(n, b, on); say(`#${n}: ${on ? 'set' : 'cleared'} ${b} for @${who}`); }
          if (!on) continue;
          if (b === 'review') { (ticks[n] ??= {}).reviewAgain = true; say(`#${n}: review again, asked by @${who}`); }
          if (b === 'fix') { (ticks[n] ??= {}).fixIt = true; say(`#${n}: fix it, asked by @${who}`); }
          if (b === 'approve') {
            const head = state.board.heads?.[n];
            if (!canApprove(who, config)) { extraProblems.push(`@${who} ticked approve on #${n}, but only the approvers in mergebot.yml may approve.`); continue; }
            if (head) { postApproval(n, head, who); say(`#${n}: approved by @${who} at ${head.slice(0, 12)}`); }
          }
        }
      }
    }
    processed = { body, ticks: ticksNow };

    // 2. THE OPEN PRs, and the commands typed on them.
    const prs = openPrs();
    const byNum = new Map(prs.map((p) => [p.number, p]));
    pruneSent(state, prs.map((p) => p.number));
    const approveCmds = [];
    let cmds = [];
    try { cmds = newCommands(state); } catch (e) { say(`could not read comments: ${String(e.message).slice(0, 200)}`); }
    for (const c of cmds) {
      const { verb, arg } = c.cmd;
      const p = byNum.get(c.issue);
      const no = (why) => { react(c.id, '-1'); reply(c.issue, `@${c.login} ${why}`); say(`#${c.issue}: refused /mergebot ${verb} by @${c.login}: ${why}`); };
      if (verb === 'help') { reply(c.issue, HELP); continue; }
      if (verb === 'unknown') { no(`\`${arg}\` is not a mergebot command. \`/mergebot help\` lists them.`); continue; }
      if (!canWrite(c.login)) { no('only people with write access to this repo can steer the bot.'); continue; }
      if (VERBS[verb] === 'pr' && !p) { no('that command works on an open pull request.'); continue; }
      if (verb === 'pause' || verb === 'resume') { state.paused = verb === 'pause'; say(`${verb}d by @${c.login} (comment)`); }
      else if (verb === 'train') { runNow = true; say(`train asked for by @${c.login} (comment)`); }
      else if (verb === 'hold' || verb === 'unhold') { setLabel(p.number, 'hold', verb === 'hold'); p.labels = verb === 'hold' ? [...new Set([...p.labels, 'hold'])] : p.labels.filter((l) => l !== 'hold'); }
      else if (verb === 'urgent' || verb === 'normal') { setLabel(p.number, 'urgent', verb === 'urgent'); p.labels = verb === 'urgent' ? [...new Set([...p.labels, 'urgent'])] : p.labels.filter((l) => l !== 'urgent'); }
      else if (verb === 'review') (ticks[p.number] ??= {}).reviewAgain = true;
      else if (verb === 'fix') (ticks[p.number] ??= {}).fixIt = true;
      else if (verb === 'approve') {
        if (!canApprove(c.login, config)) { no('only the approvers in mergebot.yml may approve.'); continue; }
        approveCmds.push(c);
        continue; // answered once the PR is assessed
      }
      react(c.id, '+1');
      if (verb !== 'pause' && verb !== 'resume' && verb !== 'train') say(`#${c.issue}: /mergebot ${verb} by @${c.login}`);
    }
    state.commands = {
      since: new Date(started.getTime() - 5 * 60_000).toISOString(),
      done: [...(state.commands?.done ?? []), ...cmds.map((c) => c.id)].slice(-300),
    };

    // 3. ASSESS.
    const mainSha = ghJson('api', `repos/${REPO}/git/ref/heads/${branch}`).object.sha;
    const deps = config.stacked ? dependencies(prs, depFacts(prs, branch)) : {};
    const left = () => ({
      reviews: config.budgets.reviews - state.spent.reviews,
      conflict_fixes: config.budgets.conflict_fixes - state.spent.conflict_fixes,
      auto_fixes: config.budgets.auto_fixes - state.spent.auto_fixes,
    });
    // 4. A check that failed because its runner went away is re-run once per head.
    let reruns = 0;
    if (config.rerun_lost_runners && !state.paused) {
      for (const p of prs) {
        if (p.isFork || p.draft) continue;
        const cs = checkState(p.checks, config.required_checks);
        for (const name of cs.failing) {
          const c = p.checks.find((x) => x.name === name && /^(FAILURE|CANCELLED|TIMED_OUT|STARTUP_FAILURE)$/.test(x.state));
          const job = jobIdOf(c?.url);
          const s = sentFor(state, p.number);
          const key = `${p.head}:${name}`;
          if (!job || (s.reruns ?? []).includes(key) || reruns >= MAX_RERUNS_PER_PASS) continue;
          try {
            if (!lostRunner(ghJson('api', `repos/${REPO}/actions/jobs/${job}`))) continue;
            gh('api', '-X', 'POST', `repos/${REPO}/actions/jobs/${job}/rerun`);
            (s.reruns ??= []).push(key); reruns++;
            for (const x of p.checks) if (x.name === name) x.state = 'QUEUED';
            say(`#${p.number}: ${name} failed with no failing step (runner lost?): re-run once`);
          } catch (e) { say(`#${p.number}: could not re-run ${name}: ${String(e.message).slice(0, 150)}`); }
        }
      }
    }

    const hasClaude = process.env.HAS_CLAUDE === 'true';
    const blocked = raw == null ? 'waiting: merge the "Set up mergebot" PR first'
      : !hasClaude ? 'waiting: no Claude token yet (see the top of the board)' : null;
    const assessed = [];
    const recsOf = {};
    const assessOne = (p) => {
      const recs = p.isFork || p.draft ? summarize([], p.head) : (recsOf[p.number] ??= summarize(records(p.number), p.head));
      let a = assess(p, { config, defaultBranch: branch, mainSha, records: recs, deps: deps[p.number], sent: sentFor(state, p.number), budgetLeft: left(), ticks: ticks[p.number], now: Date.now() });
      const red = state.trainRed?.[p.number];
      if (red && red.head === p.head && (!red.main || red.main === mainSha) && a.ready) a = { ...a, ready: false, needsYou: true, who: 'you', status: 'train-red', why: `failed CI when merged onto ${branch} ([run](${red.run})): push a fix, or merge ${branch} into it to see the failure on the PR` };
      if (state.train?.prs.some((t) => t.number === p.number)) a = { ...a, ready: false, needsYou: false, who: 'bot', status: 'train', why: 'on the train' };
      return { a, recs };
    };
    for (const p of prs) assessed.push({ ...p, a: assessOne(p).a });

    // 5. APPROVALS: typed ones, then the auto-approve switch.
    for (const c of approveCmds) {
      const p = assessed.find((x) => x.number === c.issue);
      if (p.a.status !== 'approve') { react(c.id, '-1'); reply(c.issue, `@${c.login} nothing to approve yet: ${p.a.why}`); continue; }
      const h = approveHead(c.cmd.arg, state.board.heads?.[p.number], p.head);
      if (!h.head) { react(c.id, '-1'); reply(c.issue, `@${c.login} not approved: ${h.why}`); continue; }
      postApproval(p.number, h.head, c.login);
      react(c.id, '+1');
      say(`#${p.number}: approved by @${c.login} at ${h.head.slice(0, 12)} (comment)`);
      delete recsOf[p.number];
      p.a = assessOne(p).a;
    }
    if (state.auto && !autoApproveOn(state.auto)) { say('auto-approve switched itself off (its time ran out)'); state.auto = null; }
    if (config.auto_approve && state.auto && !state.paused && !blocked) {
      for (const p of assessed) {
        if (p.a.status !== 'approve') continue;
        const e = autoApprovable(p, p.a, recsOf[p.number], config);
        if (!e.ok) { p.a = { ...p.a, why: `${p.a.why} · auto-approve skipped it: ${e.why}` }; continue; }
        postApproval(p.number, p.head, state.auto.by, { auto: true });
        state.autoApproved = [{ number: p.number, title: p.title, url: p.url, head: p.head, at: new Date().toISOString() }, ...(state.autoApproved ?? [])].slice(0, 50);
        say(`#${p.number}: auto-approved at ${p.head.slice(0, 12)} (switch on by @${state.auto.by})`);
        delete recsOf[p.number];
        p.a = assessOne(p).a;
      }
    }

    // 6. SEND WORK — never while paused. Urgent first, then oldest.
    const inFlight = { review: 0, conflicts: 0, fix: 0 };
    for (const p of assessed) {
      if (p.a.status === 'reviewing' && !p.a.action) inFlight.review++;
      if (p.a.status === 'fixing' && !p.a.action) inFlight[/conflicts with main/.test(p.a.why) ? 'conflicts' : 'fix']++;
    }
    // Nothing goes to Claude, and nothing merges, until setup is finished: a
    // settings file on the default branch and a Claude token. The health lines
    // under Needs you say which is missing.
    if (blocked) for (const p of assessed) if (p.a.action && p.a.action.type !== 'retarget') p.a = { ...p.a, action: undefined, why: blocked };
    const order = [...assessed].sort((x, y) => Number(y.labels.includes('urgent')) - Number(x.labels.includes('urgent')) || x.number - y.number);
    if (!state.paused) {
      for (const p of order) {
        const act = p.a.action;
        if (!act) continue;
        const s = sentFor(state, p.number);
        const at = new Date().toISOString();
        if (act.type === 'retarget') {
          try {
            gh('pr', 'edit', String(p.number), '-R', REPO, '--base', branch);
            p.a = { ...p.a, why: `moved to \`${branch}\`: its checks run again` };
            say(`#${p.number}: the PR it was built on landed; moved it to ${branch}`);
          } catch (e) { p.a = { ...p.a, who: 'you', needsYou: true, why: `the PR it was built on landed, but it could not be moved to \`${branch}\`: change its base yourself` }; say(`#${p.number}: retarget failed: ${String(e.message).slice(0, 150)}`); }
        } else if (act.type === 'review') {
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

    // 7. THE TRAIN.
    const ready = assessed.filter((p) => p.a.ready);
    let trainView = null;
    if (!config.ci_workflow && ready.length) extraProblems.push('`ci_workflow` is not set in mergebot.yml, so no train can run.');
    // Paused means nothing merges: a train in flight is left as it is.
    const t = raw == null || blocked ? { view: null } : state.paused && !runNow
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

    // 8. THE BOARD.
    const onTrain = new Set((state.train?.prs ?? []).map((x) => x.number));
    const shown = assessed.filter((p) => !(t.landed ?? []).includes(p.number));
    for (const p of shown) {
      p.steps = stepsFor(p, checkState(p.checks, config.required_checks), recsOf[p.number] ?? null,
        { onTrain: onTrain.has(p.number), approvalNeeded: config.require_approval || !!neverHit(p.files, config) });
    }
    const allProblems = [...problems, ...(state.health?.lines ?? []), ...extraProblems];
    const view = render({
      at: new Date().toISOString(), runUrl: runUrl(), paused: !!state.paused,
      prs: shown,
      train: trainView, departures: state.departures,
      budgets: { spent: state.spent, limits: config.budgets },
      problems: allProblems,
      auto: { offered: config.auto_approve, on: autoApproveOn(state.auto), until: state.auto?.until ?? null, by: state.auto?.by, approved: state.autoApproved ?? [] },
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

    // NEW DECISIONS: one comment on the board @-mentioning whoever asked
    // (`notify:` in mergebot.yml), only for what was not there last pass.
    const keys = Object.fromEntries([
      ...shown.filter((p) => p.a.needsYou).map((p) => [`pr:${p.number}:${p.a.status}:${p.head}`, `[#${p.number}](${p.url}) ${plain(p.title)} — ${p.a.why}`]),
      ...allProblems.map((x) => [`p:${hashBody(x).slice(0, 16)}`, `⚠️ ${x}`]),
    ]);
    const fresh = Object.keys(keys).filter((k) => state.notified && !state.notified.includes(k));
    if (config.notify.length && fresh.length) {
      try {
        gh('issue', 'comment', String(board), '-R', REPO, '--body',
          `${config.notify.map((x) => `@${x}`).join(' ')} — new under **Needs you**:\n${fresh.map((k) => `- ${keys[k]}`).join('\n')}`);
        say(`notified ${config.notify.join(', ')} of ${fresh.length} new item(s)`);
      } catch (e) { say(`could not notify: ${String(e.message).slice(0, 150)}`); }
    }
    state.notified = Object.keys(keys);

    if (process.env.GITHUB_STEP_SUMMARY) { try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${view.body}\n\n<details><summary>This run</summary>\n\n\`\`\`\n${lines.join('\n')}\n\`\`\`\n</details>\n`); } catch { /* a nicety */ } }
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
