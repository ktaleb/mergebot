# Troubleshooting

The board's **Needs you** section and the setup run's summary say what is
wrong in one line. This page covers each line, then each refusal the bot can
write on a PR.

The bot's own log is the `log.txt` file on the **`mergebot-state`** branch. It
has one line per thing it did, newest at the bottom. Each pass is also a
**mergebot** run in the Actions tab.

## Health-check lines

**No Claude token.** Add the secret `CLAUDE_CODE_OAUTH_TOKEN` (from
`claude setup-token`) or `ANTHROPIC_API_KEY`: Settings → Secrets and variables
→ Actions. Then run setup again.

**The Claude token is set but did not work.** Tokens expire and can be
revoked. Run `claude setup-token` again, replace the secret, and run setup.

**`.github/workflows/mergebot.yml` is missing.** Copy it from
[templates/mergebot.yml](../templates/mergebot.yml). It must be at exactly that
path.

**`ci_workflow: …` is not a file.** Use the filename (`ci.yml`), not the
workflow's display name.

**`…` must also run on `workflow_dispatch`.** Add `workflow_dispatch:` under
your CI's `on:`. Without it the bot can't test trains or its own fixes.

**`workflow_run: workflows:` should name your CI.** The line marked `EDIT` in
`.github/workflows/mergebot.yml` must hold your CI's `name:` (the line at the
top of the file, not the filename). Otherwise the bot wakes only on its
schedule.

**`required_checks` names `…`, which CI does not seem to produce.** Check
names are job names. Open any PR's Checks tab to see the exact names, including
matrix suffixes like `test (22)`.

**The default branch requires pull-request reviews.** The bot moves main to a
tested commit, and a "require a pull request / approvals" rule blocks that.
Use "require status checks" instead ([install step 5](install.md#5-branch-protection-recommended)).

**GitHub Actions may not open pull requests here.** Settings → Actions →
General → Workflow permissions: tick "Allow GitHub Actions to create and
approve pull requests", or copy the settings from the setup run's log into
`mergebot.yml` by hand.

**there is no mergebot.yml on the default branch yet.** Run setup and merge its
PR.

**A tick by @… was undone.** That person doesn't have write access. Give them
write access, or tick it yourself.

**❌ The last mergebot run failed.** Open the linked run. A one-off network
error clears on the next pass. If it repeats, the run's log names the
problem. Deleting the `mergebot-state` branch resets the bot's memory, but not
the board or the PRs.

## On a PR, under Needs you

**changes a workflow file: press Merge yourself.** GitHub doesn't allow the
job token to push workflow changes. Review the PR and merge it with its own
Merge button.

**the review request was lost twice / the automated review ended without a
verdict.** The review run crashed or ran out of turns. Tick **review again**.
If it keeps happening, the PR may be too large for `review.max_turns`. Raise it,
or split the PR.

**N reviews failed in a row.** The bot has stopped sending this PR for review.
Read the findings. If the reviewer is wrong, tick **review again**. If it's
right, the approach needs rethinking.

**too large for automated review, even in pieces.** Over 250 files or 15,000
lines. Review it yourself, or split it.

**failed CI when merged onto main.** The PR is green on its own but red with the
latest main. Merge main into it to see the failure on the PR, then fix it.

**today's … budget is spent.** It resets at 00:00 UTC. Raise it in
`budgets` if you mean to.

**depends on #N, which was closed without landing / part of a dependency
loop / targets a branch with no open PR.** See [stacked PRs](stacked-prs.md).
Remove the `Depends on` line, change the PR's base, or close it.

**auto-approve skipped it: … needs your own tick.** The PR touches the
never-list, or a fixer pushed to it. Read it and tick **approve** yourself.

**@someone ticked approve, but only the approvers in mergebot.yml may
approve.** `approvers:` names people and that person isn't one of them. Add
them, or approve it yourself.

## Commands answered with 👎

The reply says why. The usual reasons:

- **only people with write access …**: the commenter has read access only.
- **nothing to approve yet**: the PR hasn't passed its review at this commit.
  Wait for the verdict.
- **the PR moved since the board showed …**: there's a new commit, which needs
  its own review first.
- **not a mergebot command**: a typo. `/mergebot help` lists them.

No reply at all? Check that your `.github/workflows/mergebot.yml` has the
`issue_comment:` trigger (added in kit 1.1; see [upgrading](upgrading.md)).
Then open the comment: from **Git Bash on Windows**, `gh pr comment --body
"/mergebot review"` posts `C:/Program Files/Git/mergebot review`, because Git
Bash rewrites anything that looks like a path. Run it as
`MSYS_NO_PATHCONV=1 gh pr comment …`, or type the comment on GitHub.

## Refusals the fixers write on a PR

**a lockfile conflicts.** Merge main in yourself and reinstall
(`npm install`), which regenerates the lockfile.

**`<file>`: changed, but it had no conflict.** The conflict fixer touched a file
it shouldn't have. Nothing was pushed. Merge main in yourself.

**a conflict marker is left.** Claude couldn't resolve every conflict.
Resolve it yourself.

**`<file>`: … — a person resolves this conflict.** The conflict is in a
never-list file.

**main changed workflow files.** Merge main into the branch yourself. The job
token can't push workflow changes.

**`<name>` sorts before `<newest>`.** Rename the PR's new file so it sorts after
the newest one on main (`frozen_ordered`).

**the merged code / the fix does not pass the checks.** The verify job ran your
`commands` and they failed. The job's log shows why.

**removes assertions / skips or narrows tests / deletes a test file.** The
auto-fixer tried to make a test pass by weakening it. Nothing was pushed.

**`<file>`: … — the fixer may not change it.** The right fix touches a
never-list file, so it needs a person.

**the fixer changed nothing.** Claude didn't find a fix it was allowed to make.

**the branch moved while the fix ran.** Someone pushed. The bot looks at the
new head on its next pass.

**the push was refused.** A rule protects the PR's branch. Allow
`github-actions` to push to PR branches, or fix it yourself.

## Nothing happens at all

- Is the bot paused? See the top of the board.
- Is the PR a draft, from a fork, aimed at a branch other than the default, or
  labelled `hold`? Those are never acted on.
- Are its required checks still running? It is reviewed only once they're
  green.
- Actions tab: are **mergebot** runs appearing? If not, check the `on:`
  section of `.github/workflows/mergebot.yml`, and that Actions is enabled for
  the repo.
