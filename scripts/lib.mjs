// Shared by every mergebot script: the gh / git wrappers, and where we are.
//
// Everything runs on a GitHub-hosted runner, inside a workflow the project repo
// called. GITHUB_REPOSITORY is the PROJECT's repo; GH_TOKEN is the job's own
// GITHUB_TOKEN with the permissions the calling job granted. No personal token.

import { execFileSync } from 'node:child_process';

export const REPO = process.env.GITHUB_REPOSITORY || '';
export const RUN_ID = process.env.GITHUB_RUN_ID || '';
export const SERVER = process.env.GITHUB_SERVER_URL || 'https://github.com';
export const BOT_LOGIN = 'github-actions[bot]';
export const runUrl = (id = RUN_ID) => `${SERVER}/${REPO}/actions/runs/${id}`;

export const sh = (cmd, argv, opts = {}) =>
  execFileSync(cmd, argv, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, ...opts }).trim();

// A dropped call is not a verdict: network-shaped failures are retried with a
// growing pause; a real refusal is not.
const NETWORK = /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|error connecting to|timed out|TLS handshake|HTTP 50[0234]|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout|connection reset/i;
export const isNetworkError = (e) => NETWORK.test(`${e?.stderr ?? ''} ${e?.message ?? ''}`);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function gh(...argv) {
  for (let attempt = 1; ; attempt++) {
    try { return sh('gh', argv); } catch (e) {
      if (attempt < 5 && isNetworkError(e)) { pause(5_000 * attempt); continue; }
      throw e;
    }
  }
}
/** gh with a body on stdin (for `gh api --input -`). */
export function ghIn(input, ...argv) {
  for (let attempt = 1; ; attempt++) {
    try { return sh('gh', argv, { input }); } catch (e) {
      if (attempt < 5 && isNetworkError(e)) { pause(5_000 * attempt); continue; }
      throw e;
    }
  }
}
export const ghJson = (...argv) => JSON.parse(gh(...argv) || 'null');
export const git = (...argv) => sh('git', argv);

/** The repo's default branch (main, master, …). */
let defaultBranchCache = null;
export function defaultBranch() {
  if (!defaultBranchCache) defaultBranchCache = ghJson('api', `repos/${REPO}`).default_branch;
  return defaultBranchCache;
}

/** A file's text on a ref, or null when it is not there. */
export function fileAt(path, ref) {
  try {
    return gh('api', `repos/${REPO}/contents/${path}?ref=${encodeURIComponent(ref)}`, '-H', 'Accept: application/vnd.github.raw');
  } catch (e) {
    if (/404|Not Found/.test(`${e.stderr} ${e.message}`)) return null;
    throw e;
  }
}

export const log = (...a) => console.log(`[mergebot] ${a.join(' ')}`);
export const todayUtc = (now = new Date()) => now.toISOString().slice(0, 10);
