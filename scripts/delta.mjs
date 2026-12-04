#!/usr/bin/env node
// RE-REVIEW ONLY WHAT CHANGED — decided again inside the review job, with the
// kit's code and the default branch's mergebot.yml, never the PR's.
//
//   node delta.mjs --base <sha> --head <sha> --config <config.json> --out <dir>
// prints `mode=delta` or `mode=full`, and `why=…`. In a git checkout of the PR
// with full history. Any doubt is a full review:
//   - base is not an ancestor of head (a force-push);
//   - a merge commit since base (a merge of main hides hand-written changes);
//   - more than review.delta_max_lines changed lines;
//   - a changed file on the never-list.

import { writeFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadConfig, neverHit } from './config.mjs';
import { git } from './lib.mjs';

/** Pure: the decision from measured facts. */
export function decide({ ancestor, merges, lines, files, config }) {
  if (!ancestor) return { mode: 'full', why: 'the last reviewed head is not in this branch any more (force-push)' };
  if (merges > 0) return { mode: 'full', why: 'a merge commit since the last full review' };
  if (files.length === 0) return { mode: 'full', why: 'nothing changed since the last full review' };
  if (lines > config.review.delta_max_lines) return { mode: 'full', why: `${lines} changed lines since the last full review (over ${config.review.delta_max_lines})` };
  const hit = neverHit(files, config);
  if (hit) return { mode: 'full', why: `${hit.file}: ${hit.reason}` };
  return { mode: 'delta', why: `${files.length} files, ${lines} lines since the last full review` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (k) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : ''; };
  const base = arg('base'), head = arg('head'), out = arg('out');
  let d = { mode: 'full', why: 'could not measure the delta' };
  try {
    if (!/^[0-9a-f]{40}$/.test(base) || !/^[0-9a-f]{40}$/.test(head)) throw new Error('bad sha');
    const config = loadConfig(JSON.parse(readFileSync(arg('config'), 'utf8') || 'null')).config;
    let ancestor = true;
    try { git('merge-base', '--is-ancestor', base, head); } catch { ancestor = false; }
    const merges = ancestor ? git('rev-list', '--merges', `${base}..${head}`).split('\n').filter(Boolean).length : 0;
    const numstat = ancestor ? git('diff', '-z', '--no-renames', '--numstat', base, head).split('\0').filter(Boolean) : [];
    // -z --no-renames: one "added<TAB>deleted<TAB>path" record per file, the path unquoted.
    const files = numstat.map((l) => l.split('\t').slice(2).join('\t'));
    const lines = numstat.reduce((n, l) => { const [a, b] = l.split('\t'); return n + (a === '-' ? 1e6 : Number(a) + Number(b)); }, 0);
    d = decide({ ancestor, merges, lines, files, config });
    if (d.mode === 'delta') {
      writeFileSync(`${out}/delta.diff`, git('diff', base, head));
      writeFileSync(`${out}/delta-files.txt`, files.join('\n') + '\n');
    }
  } catch (e) { d = { mode: 'full', why: `could not measure the delta (${String(e.message).slice(0, 100)})` }; }
  console.log(`mode=${d.mode}\nwhy=${d.why.replace(/\n/g, ' ')}\nbase=${base}`);
}
