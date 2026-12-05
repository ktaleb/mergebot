// A CHECK THAT FAILED BECAUSE ITS RUNNER WENT AWAY IS NOT RED: re-run it once.
// GitHub-hosted runners are sometimes lost mid-job, and that says nothing about
// the PR. Only GitHub's own words count — a job cancelled by a timeout, by a
// matrix sibling's failure or by a person is NOT a lost runner. Pure.

/** The Actions job id behind a check's details link, or null. */
export const jobIdOf = (url) => {
  const m = /\/actions\/runs\/\d+\/job\/(\d+)/.exec(String(url ?? ''));
  return m ? m[1] : null;
};

// GitHub's annotations when the runner, not the code, ended the job.
export const LOST = /lost communication with the server|runner has received a shutdown signal|The runner has received a shutdown|for a higher priority waiting request|The hosted runner encountered an error|runner .* did not connect|could not acquire a runner/i;

/**
 * Did this job fail for a reason that is not the code's?
 * @param {object} job GET /repos/{repo}/actions/jobs/{id}
 * @param {{message?: string}[]} annotations GET /repos/{repo}/check-runs/{id}/annotations
 */
export function lostRunner(job, annotations = []) {
  if (!job || job.status !== 'completed' || !/^(failure|cancelled)$/.test(job.conclusion ?? '')) return false;
  if ((job.steps ?? []).some((s) => s.conclusion === 'failure')) return false;
  if ((job.steps ?? []).length === 0 && !job.runner_name) return true; // never got a runner
  return annotations.some((a) => LOST.test(String(a?.message ?? '')));
}
