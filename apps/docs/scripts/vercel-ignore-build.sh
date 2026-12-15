#!/usr/bin/env bash
# Vercel "Ignored Build Step" for the docs project (ignoreCommand in apps/docs/vercel.json).
# Exit 0 skips the deployment, exit 1 builds it. Vercel runs this from apps/docs in a
# shallow clone, before anything is installed.
#
# Docs deploy only when Nx says @zitadel/docs is affected by the files changed since this
# branch's last docs deployment (or since main, on a branch's first one). Each production
# deployment empties the CDN cache in every region, and every miss after that re-reads the
# page from ISR storage, which Vercel bills as Fast Origin Transfer. Most merges to main do
# not touch the docs.
#
# Put "[docs deploy]" in a commit message to build anyway.
set -uo pipefail

build() { echo "Build: $1"; exit 1; }
skip() { echo "Skip: $1"; exit 0; }

# Branch pushes without a pull request get no preview (the dashboard rule this replaces).
if [ "${VERCEL_ENV:-}" = "preview" ] && [ -z "${VERCEL_GIT_PULL_REQUEST_ID:-}" ]; then
  skip "preview without a pull request"
fi
case "${VERCEL_GIT_COMMIT_MESSAGE:-}" in
  *"[docs deploy]"*) build "the commit message asks for a docs deployment" ;;
esac

root=$(git rev-parse --show-toplevel) || build "no git checkout"
cd "$root" || build "cannot enter $root"
repo="https://github.com/${VERCEL_GIT_REPO_OWNER:-zitadel}/${VERCEL_GIT_REPO_SLUG:-zitadel}.git"

# The clone is shallow, so fetch the one commit to compare with. A diff of two
# commits needs only their trees, not the history between them.
base="${VERCEL_GIT_PREVIOUS_SHA:-}"
if [ -n "$base" ]; then
  git cat-file -e "${base}^{commit}" 2>/dev/null || git fetch -q --depth=1 "$repo" "$base" ||
    build "cannot fetch the last deployed commit $base"
else
  # A branch's first deployment compares with where it left main, so changes that
  # landed on main since then do not count. Without enough history, main itself.
  git fetch -q --depth=200 "$repo" main || build "cannot fetch main"
  main=$(git rev-parse FETCH_HEAD)
  git fetch -q --depth=200 "$repo" "$(git rev-parse HEAD)" 2>/dev/null
  base=$(git merge-base HEAD "$main" 2>/dev/null) || base="$main"
fi
files=$(git diff --name-only "$base" HEAD) || build "cannot diff $base against HEAD"
[ -n "$files" ] || skip "nothing changed since $base"

# Nx decides from the docs project's inputs (apps/docs/project.json), with only Nx installed.
if [ ! -x node_modules/.bin/nx ]; then
  nx_version=$(node -p 'require("./package.json").devDependencies.nx') || build "cannot read the Nx version"
  # Nx reads pnpm-lock.yaml only next to a node_modules that pnpm installed.
  pnpm=(pnpm)
  command -v pnpm >/dev/null || pnpm=(npx -y "$(node -p 'require("./package.json").packageManager')")
  tmp=$(mktemp -d)
  echo '{"private":true}' > "$tmp/package.json"
  (cd "$tmp" && "${pnpm[@]}" add --silent "nx@$nx_version") >/dev/null ||
    build "cannot install nx@$nx_version"
  mv "$tmp/node_modules" node_modules || build "cannot place node_modules"
  # The real install runs after this step and must start clean.
  trap 'rm -rf "$root/node_modules"' EXIT
fi
affected=$(NX_DAEMON=false NX_NO_CLOUD=true node_modules/.bin/nx show projects --affected --json \
  --files="$(printf '%s\n' "$files" | paste -sd, -)" | tail -n 1) || build "nx failed"

if node -e 'process.exit(JSON.parse(process.argv[1]).includes("@zitadel/docs") ? 0 : 1)' "$affected"; then
  build "@zitadel/docs is affected by the changes since $base"
fi
skip "@zitadel/docs is not affected by the changes since $base"
