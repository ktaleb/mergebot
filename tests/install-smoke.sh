#!/usr/bin/env bash
# Runs install.sh against a throwaway local repo, with a fake `gh` that answers
# from this checkout. Proves the file it writes, the CI edit and the PR it opens.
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
  "api repos/ktaleb/mergebot/contents/templates/mergebot.yml?ref=v1") cat "$KIT/templates/mergebot.yml" ;;
  "pr create") echo "\$*" > "$T/pr-args"; echo https://github.com/acme/app/pull/1 ;;
  "secret list") exit 0 ;;
  "secret set") echo "\$3" > "$T/secret" ;;
  *) echo "fake gh: unexpected \$*" >&2; exit 1 ;;
esac
FAKE
chmod +x "$T/bin/gh"
git init -q --bare "$T/origin.git"
git init -q -b main "$T/app"
cd "$T/app"
git config user.email t@example.com; git config user.name t
mkdir -p .github/workflows
printf 'name: Tests\non:\n  pull_request:\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps: [{run: "true"}]\n' > .github/workflows/tests.yml
git add -A; git commit -qm init
git remote add origin "$T/origin.git"; git push -q origin main
echo k | PATH="$T/bin:$PATH" bash "$KIT/install.sh" > "$T/out" 2>&1 || { cat "$T/out"; exit 1; }
fail() { echo "install smoke: $*"; cat "$T/out"; exit 1; }
grep -qF 'workflows: [Tests]' .github/workflows/mergebot.yml || fail "CI name not set"
grep -q '^  workflow_dispatch:' .github/workflows/tests.yml || fail "workflow_dispatch not added"
[ "$(git rev-parse --abbrev-ref HEAD)" = mergebot-install ] || fail "not on the install branch"
git ls-remote --exit-code origin refs/heads/mergebot-install >/dev/null || fail "branch not pushed"
[ "$(cat "$T/secret")" = ANTHROPIC_API_KEY ] || fail "the secret prompt did not follow the answer"
grep -q -- '--base main' "$T/pr-args" || fail "PR not opened against main"
git -C "$T/app" show --stat HEAD | grep -q 'mergebot.yml' || fail "commit lacks mergebot.yml"
echo "install smoke: ok"
