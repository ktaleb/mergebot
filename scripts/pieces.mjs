#!/usr/bin/env node
// A LARGE PR IS REVIEWED IN PIECES: its files, in path order, packed into
// pieces of at most `files` files / `lines` changed lines; one reviewer per
// piece; ONE verdict — PASS only if every piece passed with nothing open.
//
//   node pieces.mjs plan    <files.ndjson> <config.json>                  → N (1 = one review of the whole PR)
//   node pieces.mjs piece   <files.ndjson> <config.json> <i> <all.diff> <outdir>   → piece.diff, piece-files.txt
//   node pieces.mjs combine <files.ndjson> <config.json> <head> <runUrl> <dir>     → the verdict comment, on stdout
// files.ndjson: one {"filename","changes"} per line (the PR files API).

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.mjs';
import { marker } from './markers.mjs';

/** Pack files into pieces. Pure. @returns {string[][]} */
export function plan(files, p) {
  const total = files.reduce((n, f) => n + (f.changes ?? 0), 0);
  if (files.length <= p.split_files && total <= p.split_lines) return [files.map((f) => f.filename)];
  const sorted = [...files].sort((a, b) => (a.filename < b.filename ? -1 : 1));
  const out = [];
  let cur = [], lines = 0;
  for (const f of sorted) {
    if (cur.length && (cur.length >= p.files || lines + (f.changes ?? 0) > p.lines)) { out.push(cur); cur = []; lines = 0; }
    cur.push(f.filename); lines += f.changes ?? 0;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** The part of a unified diff that touches `files`. Pure. */
export function pieceDiff(diff, files) {
  const want = new Set(files);
  const parts = String(diff).split(/^(?=diff --git )/m);
  return parts.filter((part) => {
    const m = /^diff --git a\/(.+?) b\/(.+)$/m.exec(part);
    return m && (want.has(m[2]) || want.has(m[1]));
  }).join('');
}

/**
 * One verdict from every piece's answer (null = that piece gave none). Pure.
 * @returns {string} the comment body
 */
export function combine(pieces, count, head, runUrl, runId) {
  const got = Array.from({ length: count }, (_, i) => pieces[i] ?? null);
  if (got.some((x) => !x)) {
    return `${marker('no-verdict', { head, run: runId })}\nNo verdict — ${got.filter((x) => !x).length} of ${count} pieces of this review did not finish. Tick **review again** on the board, or review it yourself. ([run](${runUrl}))`;
  }
  const open = got.reduce((n, x) => n + x.open, 0);
  const found = got.reduce((n, x) => n + x.found, 0);
  const fixed = got.reduce((n, x) => n + x.fixed, 0);
  const tier = Math.max(...got.map((x) => x.tier));
  const verdict = open === 0 && got.every((x) => x.verdict === 'PASS') ? 'PASS' : 'FAIL';
  const notes = got.map((x, i) => `**Piece ${i + 1} — ${x.verdict}.** ${x.note}`).join('\n\n');
  return [marker('verdict', { head, verdict, tier, found, fixed, open, mode: 'full', base: '', run: runId }),
    `**Review: ${verdict}** · Tier ${tier} · head \`${head.slice(0, 12)}\` · ${found} found, ${fixed} fixed, ${open} open · reviewed in ${count} pieces`,
    '', notes, '', (tier === 2 && verdict === 'PASS' ? 'Tick **approve** on the board to let it merge. ' : '') + `([run](${runUrl}))`].join('\n');
}

const readFiles = (p) => readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const readCfg = (p) => loadConfig(JSON.parse(readFileSync(p, 'utf8') || 'null')).config;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, filesPath, cfgPath, ...rest] = process.argv.slice(2);
  const pieces = plan(readFiles(filesPath), readCfg(cfgPath).review.pieces);
  if (cmd === 'plan') console.log(pieces.length);
  else if (cmd === 'piece') {
    const [i, allDiff, out] = rest;
    const files = pieces[Number(i)];
    writeFileSync(`${out}/piece.diff`, pieceDiff(readFileSync(allDiff, 'utf8'), files));
    writeFileSync(`${out}/piece-files.txt`, files.join('\n') + '\n');
  } else if (cmd === 'combine') {
    const [head, url, dir] = rest;
    const got = [];
    for (const f of readdirSync(dir)) {
      const m = /^piece-(\d+)\.json$/.exec(f);
      if (m) { try { got[Number(m[1])] = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')); } catch { /* no verdict */ } }
    }
    console.log(combine(got, pieces.length, head, url, process.env.GITHUB_RUN_ID));
  } else { console.error('usage: pieces.mjs plan|piece|combine …'); process.exit(2); }
}
