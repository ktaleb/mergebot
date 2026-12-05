#!/usr/bin/env bash
# mergebot quick install — run it from a clone of YOUR repo:
#
#   curl -fsSLo install.sh https://raw.githubusercontent.com/ktaleb/mergebot/v1/install.sh
#   less install.sh        # read it first
#   bash install.sh
#
# It needs git and the GitHub CLI (`gh auth login` done). It:
#   1. finds your CI workflow and makes sure it accepts workflow_dispatch;
#   2. writes .github/workflows/mergebot.yml from the kit's template;
#   3. opens a PR "Install mergebot" with both (nothing is pushed to your main);
#   4. offers to store your Claude token as a repository secret — YOU paste it
#      into gh's own prompt; this script never sees or prints it;
#   5. prints the one command left once you have merged the PR.
# It changes nothing else, and stops at the first problem. Bash 3.2+ (macOS
# included), Linux, and Git Bash on Windows.

set -euo pipefail
KIT_REPO="${KIT_REPO:-ktaleb/mergebot}"
KIT_REF="${KIT_REF:-v1}"
BR="mergebot-install"
WF=.github/workflows/mergebot.yml

say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf '\033[31mmergebot install: %s\033[0m\n' "$*" >&2; exit 1; }

command -v git >/dev/null || die "git is not installed"
command -v gh >/dev/null || die "the GitHub CLI (gh) is not installed: https://cli.github.com"
gh auth status >/dev/null 2>&1 || die "run 'gh auth login' first"
git rev-parse --show-toplevel >/dev/null 2>&1 || die "run this inside a clone of your repo"
cd "$(git rev-parse --show-toplevel)"
REPO=$(gh repo view --json nameWithOwner --jq .nameWithOwner) || die "this clone has no GitHub remote gh can see"
DEF=$(gh repo view --json defaultBranchRef --jq .defaultBranchRef.name)
say "Installing mergebot on $REPO (default branch $DEF)"

[ -z "$(git status --porcelain)" ] || die "your working tree has changes; commit or stash them first"
ORIG=$(git symbolic-ref -q --short HEAD || git rev-parse HEAD)
git fetch -q origin "$DEF" || die "could not fetch $DEF"
git switch -q -c "$BR" "origin/$DEF" || die "could not create the branch $BR (left from an earlier try? delete it: git branch -D $BR)"
PUSHED=0
DONE=0
# Any failure before the PR exists puts your clone back as it was: your branch,
# no edited files, no install branch.
cleanup() {
  [ "$DONE" = 1 ] && return
  # The tree was clean when we started, so anything untracked now is ours.
  rm -f "$WF" "$WF.tmp" "${CI_FILE:-}.tmp" 2>/dev/null || true
  git reset -q --hard
  git switch -q "$ORIG" 2>/dev/null || git checkout -q "$ORIG"
  if [ "$PUSHED" = 0 ]; then git branch -q -D "$BR" 2>/dev/null || true; else
    echo "The branch $BR was pushed; delete it with: git push origin --delete $BR" >&2; fi
}
trap cleanup EXIT
say "Working on a new branch, $BR, from origin/$DEF"
[ ! -e "$WF" ] || die "$WF already exists. To upgrade, see https://github.com/$KIT_REPO/blob/main/docs/upgrading.md"

# 1. THE CI WORKFLOW.
CANDIDATES=()
for f in .github/workflows/*.yml .github/workflows/*.yaml; do
  [ -f "$f" ] || continue
  case "$f" in */mergebot.yml|*/mergebot.yaml) continue ;; esac
  CANDIDATES+=("$f")
done
[ "${#CANDIDATES[@]}" -gt 0 ] || die "no workflow in .github/workflows: add a CI workflow first (docs/install.md, step 0)"
if [ "${#CANDIDATES[@]}" -eq 1 ]; then
  CI_FILE="${CANDIDATES[0]}"
else
  say "Which workflow is your CI (the one that tests pull requests)?"
  CI_FILE=""
  select CI_FILE in "${CANDIDATES[@]}"; do [ -n "${CI_FILE:-}" ] && break; done
  [ -n "${CI_FILE:-}" ] || die "no workflow chosen"
fi
# The workflow's name: as YAML writes it — quoted (up to the closing quote) or
# plain (up to a comment).
LINE=$(grep -m1 '^name:' "$CI_FILE" || true)
V="${LINE#name:}"
V="${V#"${V%%[![:space:]]*}"}"
case "$V" in
  \"*) V="${V#\"}"; CI_NAME="${V%%\"*}" ;;
  \'*) V="${V#\'}"; CI_NAME="${V%%\'*}" ;;
  *) CI_NAME=$(printf '%s' "$V" | sed -e 's/[[:space:]]#.*$//' -e 's/[[:space:]]*$//') ;;
esac
[ -n "$CI_NAME" ] || die "$CI_FILE has no 'name:' line; give it one (for example: name: CI), commit, and run this again"
printf '%s' "$CI_NAME" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9 ._()-]*$' \
  || die "your CI's name ($CI_NAME) has characters this script won't write into YAML; follow docs/install.md by hand"
say "CI: $CI_FILE (name: $CI_NAME)"

# workflow_dispatch: the bot starts your CI on its train branch with it.
if ! grep -Eq '^[^#]*workflow_dispatch' "$CI_FILE"; then
  if grep -q '^on:[[:space:]]*$' "$CI_FILE"; then
    # Indented like the trigger already under on:, so the YAML stays what it was.
    IND=$(awk 'f && NF && $0 !~ /^[[:space:]]*#/ { match($0, /^[[:space:]]*/); print substr($0, 1, RLENGTH); exit } /^on:[[:space:]]*$/ { f=1 }' "$CI_FILE")
    [ -n "$IND" ] || IND="  "
    awk -v ind="$IND" 'BEGIN{d=0} {print} /^on:[[:space:]]*$/ && !d {print ind "workflow_dispatch:   # mergebot starts CI on its train branch"; d=1}' "$CI_FILE" > "$CI_FILE.tmp"
    mv "$CI_FILE.tmp" "$CI_FILE"
    say "Added workflow_dispatch to $CI_FILE"
  else
    die "$CI_FILE's 'on:' is on one line; add workflow_dispatch to it yourself (docs/install.md, step 2), then run this again"
  fi
fi

# 2. THE BOT'S WORKFLOW.
gh api "repos/$KIT_REPO/contents/templates/mergebot.yml?ref=$KIT_REF" -H 'Accept: application/vnd.github.raw' > "$WF" \
  || die "could not download the template from $KIT_REPO@$KIT_REF"
sed -e "s/^\(    workflows: \)\[CI\].*EDIT.*\$/\1[\"$CI_NAME\"]   # the name: of your CI workflow/" "$WF" > "$WF.tmp" && mv "$WF.tmp" "$WF"
grep -qF "workflows: [\"$CI_NAME\"]" "$WF" || die "could not set your CI's name in the template"
if [ "$KIT_REF" != v1 ]; then
  sed -e "s/@v1\$/@$KIT_REF/" -e "s/kit_ref: v1/kit_ref: $KIT_REF/" "$WF" > "$WF.tmp" && mv "$WF.tmp" "$WF"
fi

# 3. THE PR.
git add "$WF" "$CI_FILE"
git commit -q -m "Install mergebot" -m "The merge bot's workflow (https://github.com/$KIT_REPO). Everything it does runs on GitHub Actions."
git push -q -u origin "$BR" || die "could not push (does your gh login have the 'workflow' scope? run: gh auth refresh -s workflow)"
PUSHED=1
PR=$(gh pr create --base "$DEF" --head "$BR" --title "Install mergebot" --body "Adds \`$WF\` (the merge bot, https://github.com/$KIT_REPO), woken by the CI workflow \`$CI_NAME\`.

After merging, run the **setup** task once: Actions → mergebot → Run workflow → \`setup\`. It opens a second PR with \`mergebot.yml\`, filled in from this repo.")
[ -n "$PR" ] || die "could not open the pull request"
DONE=1
say "Opened $PR"

# 4. THE CLAUDE TOKEN.
if gh secret list -R "$REPO" 2>/dev/null | grep -Eq '^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)[[:space:]]'; then
  say "A Claude secret is already set."
else
  say "The bot needs your Claude token. Get one by running:  claude setup-token   (or use an Anthropic API key)"
  ans=n
  read -r -p "Store it now? [t = Claude token / k = API key / n = later] " ans || ans=n
  case "${ans:-t}" in
    [Tt]*|[Yy]*) gh secret set CLAUDE_CODE_OAUTH_TOKEN -R "$REPO" || say "Not stored. Add it later in Settings → Secrets and variables → Actions." ;;
    [Kk]*) gh secret set ANTHROPIC_API_KEY -R "$REPO" || say "Not stored. Add it later in Settings → Secrets and variables → Actions." ;;
    *) say "Skipped. Add it later: Settings → Secrets and variables → Actions → New repository secret." ;;
  esac
fi

# 5. WHAT IS LEFT.
say "Done. Two steps left:"
echo "  1. Merge $PR"
echo "  2. Run:  gh workflow run mergebot.yml -R $REPO -f task=setup"
echo "     It opens 'Set up mergebot' with your settings; read it and merge it."
echo "The board appears as a pinned issue. Guide: https://github.com/$KIT_REPO/blob/main/docs/install.md"
