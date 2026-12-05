#!/usr/bin/env node
// SELF-SERVICE SETUP AND THE HEALTH CHECK.
//
//   node setup.mjs setup    labels, the board, the state branch, and — when the
//                           default branch has no mergebot.yml — a PR proposing one,
//                           filled in from what the repo already has. Then the
//                           health check. Safe to run any time.
//   node setup.mjs health   the health check alone (the loop runs it once a day).
//
// Env: GITHUB_REPOSITORY, GH_TOKEN, CONFIG_JSON, HAS_CLAUDE ("true"/"false"),
// CLAUDE_OK ("true"/"false"/"" — whether a one-turn test call worked).

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { loadConfig } from './config.mjs';
import { defaultBranch, fileAt, gh, ghIn, ghJson, REPO } from './lib.mjs';
import { CALLER_PATH } from './markers.mjs';
import { readState, writeState } from './state.mjs';

const LABELS = [
  ['urgent', 'D93F0B', 'mergebot: first in every queue'],
  ['hold', 'FBCA04', 'mergebot: never boards a train'],
  ['needs-decision', 'B60205', 'mergebot: a person decides'],
  ['merge-board', '0E8A16', "The merge bot's board"],
];

const yqJson = (text) => {
  try { return JSON.parse(execFileSync('yq', ['-o=json', '.'], { input: text, encoding: 'utf8' }) || 'null'); } catch { return null; }
};

/** Facts about the repo's CI, for the health check and for a proposed config. */
export function workflows() {
  let list = [];
  try { list = ghJson('api', `repos/${REPO}/contents/.github/workflows?ref=${defaultBranch()}`) ?? []; } catch { list = []; }
  return list.filter((f) => /\.ya?ml$/.test(f.name) && f.name !== 'mergebot.yml').map((f) => {
    const doc = yqJson(fileAt(`.github/workflows/${f.name}`, defaultBranch()) ?? '') ?? {};
    const on = doc.on ?? doc.true ?? {}; // YAML 1.1 reads a bare `on:` as true
    const events = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on ?? {});
    const jobs = Object.entries(doc.jobs ?? {}).map(([k, j]) => (typeof j?.name === 'string' && !j.name.includes('${{') ? j.name : k));
    return { file: f.name, name: doc.name ?? f.name, events, jobs };
  });
}

/**
 * The health check: one line per thing that is wrong, with what to do. Pure
 * over the facts it is given.
 */
export function healthLines(f) {
  const out = [];
  if (!f.hasClaude) out.push('No Claude token: add a repository secret `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or `ANTHROPIC_API_KEY`. Settings → Secrets and variables → Actions.');
  else if (f.claudeOk === false) out.push('The Claude token is set but did not work in a test call: create a new one and replace the secret.');
  if (!f.caller) out.push(`\`${CALLER_PATH}\` is missing on the default branch: copy it from the install guide.`);
  const c = f.config;
  if (c.ci_workflow) {
    const ci = f.workflows.find((w) => w.file === c.ci_workflow);
    if (!ci) out.push(`\`ci_workflow: ${c.ci_workflow}\` is not a file in .github/workflows on the default branch.`);
    else {
      if (!ci.events.includes('workflow_dispatch')) out.push(`\`${ci.file}\` must also run on \`workflow_dispatch\` (add it under \`on:\`), so the bot can test trains and its own fixes.`);
      if (f.callerWatches && !f.callerWatches.includes(ci.name)) out.push(`In \`${CALLER_PATH}\`, \`workflow_run: workflows:\` should name your CI, \`${ci.name}\` — so the bot wakes when CI finishes.`);
      const unknown = c.required_checks.filter((n) => !ci.jobs.includes(n) && !(f.seenChecks ?? []).includes(n));
      if (unknown.length) out.push(`\`required_checks\` names ${unknown.map((n) => `\`${n}\``).join(', ')}, which \`${ci.file}\` does not seem to produce. Check names are the jobs' names.`);
    }
  } else if (f.hasConfig) out.push('`ci_workflow` is not set in mergebot.yml: no train can run without it.');
  if (f.caller && f.callerCommands === false) out.push(`\`${CALLER_PATH}\` has no \`issue_comment\` trigger, so \`/mergebot\` commands wait for the next scheduled pass. Copy the \`issue_comment\` lines from the kit's template (CHANGELOG, 1.1).`);
  for (const x of f.approversWithoutWrite ?? []) out.push(`\`approvers\` names @${x}, who has no write access here, so cannot approve.`);
  if (f.requiresReviews) out.push(`The default branch requires pull-request reviews, so the bot cannot move it after a green train. Use "require status checks" instead (docs/install.md, step 5).`);
  if (f.prRefused) out.push('GitHub Actions may not open pull requests here. Settings → Actions → General → Workflow permissions: tick "Allow GitHub Actions to create and approve pull requests", then run setup again.');
  return out;
}

/** Gather the facts healthLines needs. */
export function gatherFacts({ config, hasConfig }) {
  const branch = defaultBranch();
  const wfs = workflows();
  const callerText = fileAt(CALLER_PATH, branch);
  const caller = callerText ? yqJson(callerText) : null;
  const callerOn = caller ? caller.on ?? caller.true ?? {} : {};
  const callerWatches = caller ? [].concat(callerOn?.workflow_run?.workflows ?? []) : null;
  const callerCommands = caller ? !!callerOn && typeof callerOn === 'object' && 'issue_comment' in callerOn : null;
  const approversWithoutWrite = (config.approvers ?? []).filter((x) => {
    try { return !['admin', 'maintain', 'write'].includes(ghJson('api', `repos/${REPO}/collaborators/${x}/permission`).permission); } catch { return true; }
  });
  let requiresReviews = false;
  try {
    const rules = ghJson('api', `repos/${REPO}/rules/branches/${branch}`) ?? [];
    requiresReviews = rules.some((r) => r.type === 'pull_request');
  } catch { /* no rulesets */ }
  try {
    const p = ghJson('api', `repos/${REPO}/branches/${branch}/protection`);
    if (p?.required_pull_request_reviews) requiresReviews = true;
  } catch { /* unprotected, or not readable with this token */ }
  let seenChecks = [];
  try {
    const sha = ghJson('api', `repos/${REPO}/git/ref/heads/${branch}`).object.sha;
    seenChecks = (ghJson('api', `repos/${REPO}/commits/${sha}/check-runs?per_page=100`).check_runs ?? []).map((r) => r.name);
  } catch { /* none */ }
  return {
    hasClaude: process.env.HAS_CLAUDE === 'true',
    claudeOk: process.env.CLAUDE_OK === 'true' ? true : process.env.CLAUDE_OK === 'false' ? false : null,
    caller: !!callerText, callerWatches, callerCommands, approversWithoutWrite, config, hasConfig, workflows: wfs, requiresReviews, seenChecks,
  };
}

/** A first mergebot.yml, from what the repo has. Pure over its inputs. */
export function proposeConfig({ workflows: wfs, files, actor }) {
  const ci = wfs.find((w) => w.events.includes('pull_request')) ?? wfs[0] ?? null;
  const install = [];
  const check = [];
  const has = (f) => files.includes(f);
  if (has('package.json')) {
    install.push(has('package-lock.json') ? 'npm ci' : has('pnpm-lock.yaml') ? 'corepack enable && pnpm install --frozen-lockfile' : has('yarn.lock') ? 'corepack enable && yarn install --immutable' : 'npm install');
    let scripts = {};
    try { scripts = JSON.parse(files.packageJson ?? '{}').scripts ?? {}; } catch { scripts = {}; }
    const run = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : 'npm run';
    for (const s of ['typecheck', 'lint', 'build']) if (scripts[s]) check.push(`${run} ${s}`);
    if (scripts.test) check.push(run === 'npm run' ? 'npm test' : `${run} test`);
  } else if (has('pyproject.toml') || has('requirements.txt')) {
    install.push(has('requirements.txt') ? 'pip install -r requirements.txt' : 'pip install -e .');
    check.push('python -m pytest -q');
  } else if (has('go.mod')) {
    check.push('go build ./...', 'go test ./...');
  } else if (has('Cargo.toml')) {
    check.push('cargo test');
  }
  const y = (s) => JSON.stringify(s);
  return [
    '# mergebot settings — read from the default branch only. Every key has a default;',
    '# see https://github.com/ktaleb/mergebot/blob/main/docs/config.md',
    '',
    '# The checks that must be green before a PR is reviewed or merged: your CI jobs\' names.',
    `required_checks: [${(ci?.jobs ?? []).map(y).join(', ')}]`,
    '',
    '# The workflow that runs them. It must ALSO accept `workflow_dispatch`.',
    `ci_workflow: ${ci ? y(ci.file) : '""'}`,
    '',
    '# Paths an automated decision never covers alone (the bot always adds .github/**,',
    '# mergebot.yml and lockfiles). Example:',
    '# never:',
    '#   - reason: changes the database',
    '#     paths: ["db/migrations/**"]',
    'never: []',
    '',
    '# How the fixers check their work (run on a machine with no token or secret).',
    'commands:',
    `  install: ${y(install[0] ?? '')}`,
    `  check: [${check.map(y).join(', ')}]`,
    '',
    '# A person ticks "approve" on the board before a reviewed PR merges.',
    'require_approval: true',
    '',
    '# Who may approve and switch auto-approve on. Empty: anyone with write access.',
    'approvers: []',
    '',
    '# Who gets an @-mention on the board when something new needs a person.',
    `notify: [${/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(actor ?? '') ? y(actor) : ''}]`,
    '',
    '# Per UTC day. Your own Claude plan or API key pays for these.',
    'budgets: { reviews: 20, conflict_fixes: 5, auto_fixes: 4 }',
    '',
    '# on_request: only when you tick "fix it" · automatic: red PRs are sent by themselves',
    'auto_fix: on_request',
    '',
  ].join('\n');
}

function ensureLabels() {
  for (const [name, color, description] of LABELS) {
    try { gh('label', 'create', name, '-R', REPO, '--color', color, '--description', description); } catch { /* exists */ }
  }
}

/** Open the setup PR, or say why not. Returns { url } | { refused: true, text }. */
function proposePr(text) {
  const branch = defaultBranch();
  const head = 'mergebot/setup';
  const open = ghJson('pr', 'list', '-R', REPO, '--head', head, '--state', 'open', '--json', 'url');
  if (open.length) return { url: open[0].url };
  const sha = ghJson('api', `repos/${REPO}/git/ref/heads/${branch}`).object.sha;
  try { ghIn(JSON.stringify({ ref: `refs/heads/${head}`, sha }), 'api', `repos/${REPO}/git/refs`, '--input', '-'); } catch {
    ghIn(JSON.stringify({ sha, force: true }), 'api', '-X', 'PATCH', `repos/${REPO}/git/refs/heads/${head}`, '--input', '-');
  }
  ghIn(JSON.stringify({ message: 'Add mergebot.yml (mergebot setup)', content: Buffer.from(text).toString('base64'), branch: head }),
    'api', '-X', 'PUT', `repos/${REPO}/contents/mergebot.yml`, '--input', '-');
  try {
    const url = gh('pr', 'create', '-R', REPO, '--base', branch, '--head', head, '--title', 'Set up mergebot',
      '--body', 'mergebot setup proposes these settings, filled in from what this repo already has. Read them, change what is wrong, and **merge this PR yourself** (the bot never merges its own settings).\n\nEvery key is explained in [docs/config.md](https://github.com/ktaleb/mergebot/blob/main/docs/config.md).');
    return { url };
  } catch (e) {
    if (/not permitted to create or approve pull requests/i.test(`${e.stderr} ${e.message}`)) return { refused: true };
    throw e;
  }
}

export async function main(cmd) {
  const raw = (() => { try { return JSON.parse(readFileSync(process.env.CONFIG_JSON, 'utf8') || 'null'); } catch { return null; } })();
  const { config } = loadConfig(raw);
  const { state, log, sha } = readState();
  const notes = [];
  let prRefused = false;
  if (cmd === 'setup') {
    ensureLabels();
    notes.push('labels ready');
    if (raw == null) {
      const branch = defaultBranch();
      const tree = ghJson('api', `repos/${REPO}/git/trees/${branch}`).tree.map((t) => t.path);
      const files = Object.assign([...tree], { packageJson: tree.includes('package.json') ? fileAt('package.json', branch) : null });
      const text = proposeConfig({ workflows: workflows(), files, actor: process.env.GITHUB_ACTOR });
      const r = proposePr(text);
      if (r.url) notes.push(`proposed mergebot.yml in ${r.url}`);
      else { prRefused = true; notes.push('could not open the setup PR (Actions may not create PRs here)'); console.log(`\n--- mergebot.yml to add by hand ---\n${text}`); }
    }
  }
  const lines = healthLines({ ...gatherFacts({ config, hasConfig: raw != null }), prRefused });
  state.health = { key: `${process.env.HAS_CLAUDE === 'true'}/${raw != null}`, at: new Date().toISOString(), lines };
  const stamp = new Date().toISOString().slice(0, 19);
  writeState(state, `${log.trimEnd()}\n${stamp}Z ${cmd}: ${[...notes, lines.length ? `${lines.length} health problem(s)` : 'healthy'].join('; ')}`, sha, `mergebot: ${cmd}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import('node:fs');
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## mergebot ${cmd}\n\n${notes.map((n) => `- ${n}`).join('\n')}\n\n### Health\n${lines.length ? lines.map((l) => `- ⚠️ ${l}`).join('\n') : '- ✅ Everything the bot needs is in place.'}\n`);
  }
  console.log(lines.length ? lines.map((l) => `HEALTH: ${l}`).join('\n') : 'HEALTH: ok');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv[2] ?? 'health');
