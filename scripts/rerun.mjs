// A CHECK THAT FAILED BECAUSE ITS RUNNER WENT AWAY IS NOT RED: re-run it once.
// GitHub-hosted runners are sometimes lost mid-job ("The runner has received a
// shutdown signal", "lost communication with the server"), and a job can be
// cancelled with no step having failed. That says nothing about the PR. Pure.

/** The Actions job id behind a check's details link, or null. */
export const jobIdOf = (url) => {
  const m = /\/actions\/runs\/\d+\/job\/(\d+)/.exec(String(url ?? ''));
  return m ? m[1] : null;
};

/**
 * Did this job fail for a reason that is not the code's?
 * @param {object} job GET /repos/{repo}/actions/jobs/{id}
 */
export function lostRunner(job) {
  if (!job || job.status !== 'completed' || !/^(failure|cancelled)$/.test(job.conclusion ?? '')) return false;
  const steps = job.steps ?? [];
  if (steps.length === 0) return true; // it never started a step
  return !steps.some((s) => s.conclusion === 'failure');
}
