#!/usr/bin/env bash
# Runs install.sh against throwaway local repos, with a fake `gh` that answers
# from this checkout. Proves the file it writes, the CI edit, the PR it opens,
# and that a failure leaves the clone exactly as it was.
set -euo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin"
cat > "$T/bin/gh" <<FAKE
#!/usr/bin/env bash
case "\$1 \$2" in
  "auth status") exit 0 ;;
  "repo view") case "\$*" in *nameWithOwner*) echo acme/app ;; *) echo main ;; esac ;;
  "api repos/ktaleb/mergebot/contents/templates/mergebot.yml?ref=v1") [ -n "\${FAIL_TEMPLATE:-}" ] && exit 1; cat "$KIT/templates/mergebot.yml" ;;
  "pr create") echo "\$*" > "$T/pr-args"; echo https://github.com/acme/app/pull/1 ;;
  "secret list") exit 0 ;;
  "secret set") echo "\$3" > "$T/secret" ;;
  *) echo "fake gh: unexpected \$*" >&2; exit 1 ;;
esac
FAKE
chmod +x "$T/bin/gh"

# A repo whose CI is $1 (file contents), on branch main, pushed to a bare origin.
repo() {
  rm -rf "$T/app" "$T/origin.git" "$T/secret" "$T/pr-args"
  git init -q --bare "$T/origin.git"
  git init -q -b main "$T/app"
  git -C "$T/app" config user.email t@example.com
  git -C "$T/app" config user.name t
  git -C "$T/app" config core.autocrlf false
  mkdir -p "$T/app/.github/workflows"
  printf '%s' "$1" > "$T/app/.github/workflows/tests.yml"
  git -C "$T/app" add -A
  git -C "$T/app" commit -qm init
  git -C "$T/app" remote add origin "$T/origin.git"
  git -C "$T/app" push -q origin main
}
fail() { echo "install smoke: $*"; cat "$T/out"; exit 1; }

# 1. The happy path, a 2-space CI with a quoted name and a comment.
repo $'name: "Tests" # the tests\non:\n  pull_request:\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps: [{run: "true"}]\n'
(cd "$T/app" && echo k | PATH="$T/bin:$PATH" bash "$KIT/install.sh" > "$T/out" 2>&1) || fail "install failed"
cd "$T/app"
grep -qF 'workflows: ["Tests"]' .github/workflows/mergebot.yml || fail "CI name not set"
grep -q '^  workflow_dispatch:' .github/workflows/tests.yml || fail "workflow_dispatch not added"
[ "$(git rev-parse --abbrev-ref HEAD)" = mergebot-install ] || fail "not on the install branch"
git ls-remote --exit-code origin refs/heads/mergebot-install >/dev/null || fail "branch not pushed"
[ "$(cat "$T/secret")" = ANTHROPIC_API_KEY ] || fail "the secret prompt did not follow the answer"
grep -q -- '--base main' "$T/pr-args" || fail "PR not opened against main"
git show --stat HEAD | grep -q 'mergebot.yml' || fail "commit lacks mergebot.yml"
cd "$T"

# 2. A 4-space CI keeps its shape; no terminal answers "later".
repo $'name: Unit tests\non:\n    pull_request:\n        branches: [main]\njobs: {}\n'
(cd "$T/app" && PATH="$T/bin:$PATH" bash "$KIT/install.sh" < /dev/null > "$T/out" 2>&1) || fail "install failed (4-space)"
grep -q '^    workflow_dispatch:' "$T/app/.github/workflows/tests.yml" || fail "workflow_dispatch not indented like its siblings"
grep -q '^    pull_request:' "$T/app/.github/workflows/tests.yml" || fail "pull_request moved"
grep -qF 'workflows: ["Unit tests"]' "$T/app/.github/workflows/mergebot.yml" || fail "plain name not set"
[ ! -e "$T/secret" ] || fail "a secret was set with no answer"

# 3. A failure leaves the clone as it was: on main, clean, no install branch.
repo $'name: CI\non:\n  pull_request:\njobs: {}\n'
if (cd "$T/app" && FAIL_TEMPLATE=1 PATH="$T/bin:$PATH" bash "$KIT/install.sh" < /dev/null > "$T/out" 2>&1); then fail "install should have failed"; fi
[ "$(git -C "$T/app" rev-parse --abbrev-ref HEAD)" = main ] || fail "not back on main"
[ -z "$(git -C "$T/app" status --porcelain)" ] || fail "left changes behind"
if git -C "$T/app" rev-parse -q --verify refs/heads/mergebot-install >/dev/null; then fail "left the install branch"; fi

# 4. A name YAML would misread is refused, nothing changed.
repo $'name: "CI: unit"\non:\n  pull_request:\njobs: {}\n'
if (cd "$T/app" && PATH="$T/bin:$PATH" bash "$KIT/install.sh" < /dev/null > "$T/out" 2>&1); then fail "a name with ': ' should be refused"; fi
[ "$(git -C "$T/app" rev-parse --abbrev-ref HEAD)" = main ] || fail "not back on main after a refusal"

echo "install smoke: ok"
