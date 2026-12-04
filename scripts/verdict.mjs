#!/usr/bin/env node
// THE READER OF THE REVIEWER'S ANSWER: the kit's code, never the PR's. It
// writes the comment body; the workflow posts it. Run once on the review and,
// when no valid block was found, once more on the follow-up turn.
//
// Env: EXECUTION_FILES (colon-separated Claude execution logs, oldest first),
// HEAD_SHA, TIER_FLOOR (1|2), DELTA_BASE, VERDICT_FILE, PIECE_FILE (a piece of a
// large PR), SUMMARY_FILE, REVIEW_DATA (the PR's own data, to refuse planted
// blocks), PHASE (review|followup), GITHUB_* for the run link.

import { appendFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { marker } from './markers.mjs';

const int = (x) => (Number.isInteger(x) && x >= 0 && x < 1000 ? x : null);
export const valid = (x) => x && ['PASS', 'FAIL'].includes(x.verdict) && [1, 2].includes(x.tier) && [x.found, x.fixed, x.open].every((n) => int(n) !== null);

// Compared with diff markers, JSON escapes and all whitespace squeezed out.
export const squash = (t) => String(t).replace(/^[+\- ]/gm, '').replace(/\\"/g, '"').replace(/\\[nrt]/g, '').replace(/\s+/g, '');

const textsOf = (l) => l.filter((m) => m && m.type === 'assistant' && Array.isArray(m.message?.content))
  .map((m) => m.message.content.filter((c) => c && c.type === 'text').map((c) => String(c.text ?? '')).join('\n'))
  .filter((t) => t.trim());

/**
 * Find the verdict in the reviewer's own words. Pure.
 * A block that also sits in the PR's own data was PLANTED, not written: refused.
 * @returns {{ v: object|null, fromFinal: boolean }}
 */
export function findVerdict(logs, data) {
  const log = [].concat(...logs);
  const results = log.filter((m) => m && m.type === 'result');
  const r = results[results.length - 1];
  const texts = [String(r?.result ?? ''), ...[...textsOf(log)].reverse()];
  const planted = (raw) => { const k = squash(raw); return k.length > 0 && data.includes(k); };
  for (const [i, t] of texts.entries()) {
    for (const b of [...t.matchAll(/```json[ \t]*\n?([\s\S]*?)```/gi)].reverse()) {
      let x; try { x = JSON.parse(b[1]); } catch { continue; }
      if (valid(x) && !planted(b[1])) return { v: x, fromFinal: i === 0 };
    }
  }
  return { v: null, fromFinal: false };
}

/** Plain text: nothing that could forge a record, a tick or a mention. */
export const plainNote = (s) => String(s ?? '').replace(/<!--|-->/g, '').replace(/[\r\n\u2028\u2029]/g, ' ').replace(/@/g, '@\u200b').slice(0, 4000);

/** The comment body (and the piece record). Pure. */
export function verdictBody({ v, fromFinal, head, floor, deltaBase, runUrl, runId }) {
  if (!v) {
    return { body: `${marker('no-verdict', { head, run: runId })}\nNo verdict — the automated review didn't finish. Tick **review again** on the board, or review it yourself. ([run](${runUrl}))`, piece: null };
  }
  // A verdict from anywhere but the final message is Tier 2 whatever the files
  // say, so it never boards without a person's approval.
  const verdict = v.open > 0 ? 'FAIL' : v.verdict;
  const tier = Math.max(v.tier, floor === 1 ? 1 : 2, fromFinal ? 1 : 2);
  const note = (fromFinal ? '' : '(Read from an earlier message, not the final one, so it needs your approval.) ') + plainNote(v.note);
  const base = /^[0-9a-f]{40}$/.test(deltaBase || '') ? deltaBase : '';
  const body = [marker('verdict', { head, verdict, tier, found: v.found, fixed: v.fixed, open: v.open, mode: base ? 'delta' : 'full', base, run: runId }),
    `**Review: ${verdict}** · Tier ${tier} · head \`${head.slice(0, 12)}\` · ${v.found} found, ${v.fixed} fixed, ${v.open} open`,
    ...(base ? [`Delta review of \`${base.slice(0, 12)}\`..\`${head.slice(0, 12)}\`: only what changed since the last full review.`] : []),
    '', note, '', (tier === 2 && verdict === 'PASS' ? 'Tick **approve** on the board to let it merge. ' : '') + `([run](${runUrl}))`].join('\n');
  return { body, piece: { verdict, tier, found: v.found, fixed: v.fixed, open: v.open, note } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const files = String(env.EXECUTION_FILES || '').split(':').filter(Boolean);
  const logs = files.map((f) => { try { return [].concat(JSON.parse(readFileSync(f, 'utf8'))); } catch { return []; } });
  let data = '';
  try {
    for (const f of readdirSync(env.REVIEW_DATA)) {
      if (/^(pr\.(diff|json)|pr-all\.diff|issue-\d+\.json|delta\.diff|prev-verdict\.md)$/.test(f)) data += '\n' + squash(readFileSync(`${env.REVIEW_DATA}/${f}`, 'utf8'));
    }
  } catch { /* no data: the tier rules still hold */ }
  const { v, fromFinal } = findVerdict(logs, data);
  // What the reviewer said in this phase, on the run's summary page, fenced as text.
  const mine = textsOf(logs[logs.length - 1] ?? []);
  const reply = mine.join('\n\n---\n\n').slice(-60000);
  const fence = '`'.repeat(Math.max(3, ...[...reply.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  if (env.SUMMARY_FILE) appendFileSync(env.SUMMARY_FILE, `### What the reviewer said${env.PHASE === 'followup' ? ' when asked for its verdict' : ''}\n\n${fence}text\n${reply}\n${fence}\n`);
  const runUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
  const { body, piece } = verdictBody({ v, fromFinal, head: env.HEAD_SHA, floor: Number(env.TIER_FLOOR), deltaBase: env.DELTA_BASE, runUrl, runId: env.GITHUB_RUN_ID });
  writeFileSync(env.VERDICT_FILE, body);
  if (env.PIECE_FILE) writeFileSync(env.PIECE_FILE, JSON.stringify(piece));
  console.log(v ? body.split('\n')[1] : 'no verdict recorded');
}
