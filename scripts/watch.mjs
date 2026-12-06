// WAKE WHEN THE BOT'S OWN CI FINISHES.
//
// GitHub does not start a workflow for an event the job token caused, with one
// exception: workflow_dispatch. So CI the bot starts itself (a train, or after a
// fixer's push) runs, but its `workflow_run: completed` never wakes the loop,
// and the train would wait for the hourly schedule. The loop names those runs,
// and its `watch` job (loop.yml) waits for the first to finish and wakes it.

/** The CI runs the bot started that are still going: ids, oldest first. Pure. */
export function botStartedRuns(runs, botLogin) {
  return (runs ?? [])
    .filter((r) => r.event === 'workflow_dispatch' && r.status !== 'completed')
    .filter((r) => (r.triggering_actor?.login ?? r.actor?.login) === botLogin)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    .map((r) => r.id);
}

/**
 * Should the loop look again in a minute? Pure. After a train lands, GitHub
 * takes a moment to work out whether the other PRs still merge cleanly, and a
 * PR it has not decided yet (UNKNOWN) is neither sent to the conflict fixer nor
 * left alone on purpose. Nothing else wakes the loop then, so it would wait for
 * the hourly schedule. At most three looks in a row, so a PR GitHub never
 * decides cannot keep the bot awake.
 */
export function recheckSoon({ landed, prs, streak }) {
  if ((streak ?? 0) >= 3) return false;
  return Boolean(landed?.length) || (prs ?? []).some((p) => !p.draft && p.mergeable === 'UNKNOWN');
}
