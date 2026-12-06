/**
 * GitHub's PR check summary (statusCheckRollup) leaves out check runs from a
 * workflow_dispatch run: they belong to the commit, not to the pull request.
 * The bot starts CI by dispatch after its own fixes, so without this a fixed
 * PR reads "waiting for test, lint" for ever. When a required check is missing
 * from the summary, the commit's own check runs fill the gap.
 */

/** The required checks the summary does not name at all. */
export function missingRequired(checks, required) {
  const seen = new Set(checks.map((c) => c.name));
  return (required ?? []).filter((n) => !seen.has(n));
}

/**
 * @param {{name: string, state: string, url: string}[]} checks from the summary
 * @param {object[]} runs GET /repos/{repo}/commits/{sha}/check-runs → check_runs
 * @returns the summary plus every commit check run it did not already name
 */
export function withCommitRuns(checks, runs) {
  const seen = new Set(checks.map((c) => c.name));
  const extra = (runs ?? [])
    .filter((r) => !seen.has(r.name))
    .map((r) => ({
      name: r.name,
      state: String(r.status === 'completed' ? (r.conclusion ?? 'failure') : r.status).toUpperCase(),
      url: r.html_url ?? r.details_url ?? '',
    }));
  return [...checks, ...extra];
}
