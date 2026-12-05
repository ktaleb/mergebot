// THE BOARD: one pinned issue — the only place a person watches and steers the
// bot, on a desktop or in the GitHub phone app (task-list boxes tick there).
//
// Rendering and reading ticks are pure; the loop does the GitHub calls.
// Every tick is a task-list line ending in a hidden id: `- [ ] approve <!-- mb:pr:12:approve -->`.
// Lines are split on "\n" only, so a PR title cannot forge a tick on its own line.

import { createHash } from 'node:crypto';

export const BOARD_LABEL = 'merge-board';
export const BOARD_TITLE = '🚆 mergebot board';
export const hashBody = (s) => createHash('sha256').update(String(s).replace(/\r\n/g, '\n').trim()).digest('hex');

const TICK = /^\s*[-*] \[([ xX])\] .*<!-- mb:([a-z0-9:-]+) -->\s*$/;

/** Every tick on the page: { 'ctl:pause': true, 'pr:12:approve': false, … }. Pure. */
export function parseTicks(body) {
  const out = {};
  for (const line of String(body ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const m = TICK.exec(line);
    if (m) out[m[2]] = m[1] !== ' ';
  }
  return out;
}

/**
 * What a person changed since the board was drawn: the ids whose tick differs
 * from what the bot rendered. Pure.
 * @returns {{ id: string, on: boolean }[]}
 */
export function changedTicks(before, now) {
  return Object.entries(now).filter(([id, on]) => id in before && before[id] !== on).map(([id, on]) => ({ id, on }));
}

// Plain text from a PR title: no markup, no comment, no mention, no line break.
export const plain = (s) => String(s ?? '').replace(/<!--|-->/g, '').replace(/[\r\n\u2028\u2029]+/g, ' ')
  .replace(/[<>[\]`*_|]/g, (c) => '\\' + c).replace(/@/g, '@\u200b').slice(0, 120);

const box = (on, label, id) => `- [${on ? 'x' : ' '}] ${label} <!-- mb:${id} -->`;

/**
 * The page. Pure.
 * @param {object} v { repo, runUrl, at, paused, health: string[], prs: [{ number, title, url, head, a: assess() result, labels }],
 *                     train, departures, budgets: { spent, limits }, problems: string[], error }
 * @returns {{ body: string, ticks: Record<string, boolean>, heads: Record<string, string> }}
 */
export function render(v) {
  const L = [];
  const ticks = {};
  const heads = {};
  const tick = (on, label, id) => { ticks[id] = on; return box(on, label, id); };
  const prLink = (p) => `[#${p.number}](${p.url}) ${plain(p.title)}`;

  L.push('<!-- mergebot:board -->');
  L.push(`**mergebot** · last run ${v.at.replace('T', ' ').slice(0, 16)} UTC · [log](${v.runUrl})${v.paused ? ' · ⏸️ **paused**' : ''}`);
  L.push('');
  L.push(tick(!!v.paused, '**Pause the bot** (nothing is reviewed, fixed or merged while ticked)', 'ctl:pause'));
  L.push(tick(false, '**Run a train now**', 'ctl:run-now'));
  if (v.auto?.offered) {
    if (v.auto.on) {
      L.push(tick(true, `**Auto-approve is ON** ${v.auto.until ? `until ${v.auto.until.replace('T', ' ').slice(0, 16)} UTC` : 'until switched off'}, switched on by @${v.auto.by} — untick to switch it off`, 'ctl:auto-on'));
    } else {
      L.push(tick(false, '**Auto-approve for 8 hours** (approves what passed review for you; never the never-list or a fixer\'s commit)', 'ctl:auto-8h'));
      L.push(tick(false, '**Auto-approve until switched off**', 'ctl:auto-forever'));
    }
  }
  L.push('');
  if (v.auto?.approved?.length) {
    L.push(`### Approved while you were away (${v.auto.approved.length})`);
    for (const x of v.auto.approved.slice(0, 20)) L.push(`- ${x.at.replace('T', ' ').slice(0, 16)} UTC — [#${x.number}](${x.url}) ${plain(x.title)} at \`${x.head.slice(0, 12)}\``);
    L.push(tick(false, 'clear this list', 'ctl:auto-seen'), '');
  }

  const problems = [...(v.error ? [`❌ The last run failed: ${plain(v.error)}`] : []), ...(v.problems ?? []).map((p) => `⚠️ ${p}`)];
  const needs = v.prs.filter((p) => p.a.needsYou);
  L.push(`### Needs you (${needs.length + problems.length})`);
  if (needs.length + problems.length === 0) L.push('_Nothing. The bot has it._');
  for (const p of problems) L.push(`- ${p}`);
  for (const p of needs) {
    L.push(`- ${prLink(p)} — ${p.a.why}`);
    heads[p.number] = p.head;
    const acts = actionsFor(p);
    for (const [label, id] of acts) L.push('  ' + tick(false, label, `pr:${p.number}:${id}`));
  }
  L.push('');

  L.push('### On the platform');
  if (v.train) {
    L.push(`Train \`${v.train.branch}\` with ${v.train.prs.map((x) => `#${x.number}`).join(', ')} — CI ${v.train.ci ?? 'starting'}${v.train.runUrl ? ` ([run](${v.train.runUrl}))` : ''}.`);
  } else L.push('_No train running._');
  const ready = v.prs.filter((p) => p.a.ready);
  L.push('');
  L.push(`### Boards next (${ready.length})`);
  if (ready.length === 0) L.push('_Nothing ready._');
  for (const p of ready) {
    L.push(`- ${prLink(p)} — ${p.a.why}`);
    L.push(...labelTicks(p, tick));
  }
  L.push('');

  const busy = v.prs.filter((p) => !p.a.needsYou && !p.a.ready && p.a.who === 'bot');
  L.push(`### The bot is on it (${busy.length})`);
  if (busy.length === 0) L.push('_Nothing in progress._');
  for (const p of busy) { L.push(`- ${prLink(p)} — ${p.a.why}`); L.push(...labelTicks(p, tick)); }
  L.push('');

  const rest = v.prs.filter((p) => !p.a.needsYou && !p.a.ready && p.a.who !== 'bot' && p.a.status !== 'ignored');
  if (rest.length) {
    L.push(`<details><summary>Drafts, held and waiting on the author (${rest.length})</summary>`, '');
    for (const p of rest) { L.push(`- ${prLink(p)} — ${p.a.why}`); L.push(...labelTicks(p, tick)); }
    L.push('', '</details>', '');
  }

  L.push('### Last departures');
  if (!v.departures?.length) L.push('_None yet._');
  for (const d of (v.departures ?? []).slice(0, 10)) {
    L.push(`- ${d.at.replace('T', ' ').slice(0, 16)} UTC — ${d.prs.map((n) => `#${n}`).join(', ')} → \`${d.sha.slice(0, 12)}\``);
  }
  L.push('');
  const rows = v.prs.filter((p) => p.a.status !== 'ignored' && p.steps);
  if (rows.length) {
    L.push(`<details><summary>Every open PR, step by step (${rows.length})</summary>`, '');
    L.push('| PR | Checks | Review | Your OK | Train | Who has it | Now |', '|---|:-:|:-:|:-:|:-:|---|---|');
    for (const p of rows) {
      const st = p.steps;
      L.push(`| [#${p.number}](${p.url}) ${plain(p.title).replace(/\|/g, '\\|').slice(0, 50)} | ${st.checks} | ${st.review} | ${st.ok} | ${st.train} | ${WHO[p.a.who] ?? p.a.who} | ${String(p.a.why).replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`);
    }
    L.push('', '✅ done · ❌ failed · ⏳ running · 👉 waits for you · ⏸ waiting · — not needed · · not yet', '', '</details>', '');
  }
  const s = v.budgets;
  L.push(`<sub>Today (UTC): ${s.spent.reviews}/${s.limits.reviews} reviews · ${s.spent.conflict_fixes}/${s.limits.conflict_fixes} conflict fixes · ${s.spent.auto_fixes}/${s.limits.auto_fixes} auto-fixes. `
    + 'Tick a box and the bot acts within a minute or two. Only people with write access to this repo can steer it; other ticks are undone. Or comment `/mergebot help` on a PR. '
    + '[How this board works](https://github.com/ktaleb/mergebot/blob/main/docs/board.md)</sub>');
  return { body: L.join('\n'), ticks, heads };
}

const WHO = { bot: '🤖 bot', you: '👉 you', author: '✍️ author', nobody: '—' };

/**
 * The step columns of the per-PR table. Pure.
 * @param {object} p   the PR with `a` (assess) and `files`
 * @param {{state: string}} cs checkState() on its head
 * @param {object} rec summarize() at its head
 * @param {{ onTrain: boolean, approvalNeeded: boolean }} f
 */
export function stepsFor(p, cs, rec, f) {
  const s = p.a.status;
  const checks = { green: '✅', red: '❌', pending: '⏳' }[cs.state] ?? '·';
  const v = rec?.verdict;
  const review = p.a.tier === 0 && s === 'ready' ? '—'
    : v?.kind === 'verdict' ? (v.data.verdict === 'PASS' && v.data.open === 0 ? '✅' : '❌')
    : v?.kind === 'no-verdict' ? '❌'
    : s === 'reviewing' ? '⏳' : s === 'review' ? '👉' : '·';
  const ok = rec?.approval ? '✅' : s === 'approve' ? '👉' : !f.approvalNeeded || s === 'ready' ? '—' : '·';
  const train = f.onTrain ? '⏳' : s === 'ready' ? '⏸' : s === 'train-red' ? '❌' : '·';
  return { checks: s === 'waiting' || s === 'draft' ? '·' : checks, review, ok, train };
}

/** The ticks a PR under Needs you offers: only what can be done now. */
export function actionsFor(p) {
  const a = [];
  if (p.a.status === 'approve') a.push(['**approve** — let it merge', 'approve']);
  if (p.a.status === 'review') a.push(['**review again**', 'review']);
  if (p.a.status === 'red' || p.a.status === 'conflict') a.push(['**fix it** — send it to the bot', 'fix']);
  if (p.a.status === 'retarget') a.push(['**move it to the default branch**', 'retarget']);
  return a;
}

const labelTicks = (p, tick) => [
  '  ' + tick((p.labels ?? []).includes('urgent'), 'urgent', `pr:${p.number}:urgent`),
  '  ' + tick((p.labels ?? []).includes('hold'), 'hold', `pr:${p.number}:hold`),
];
