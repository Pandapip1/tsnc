work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git clone -q --no-checkout "$remote" "$work/repo" || { echo "merge-job: clone of $remote failed" >&2; exit 90; }
cd "$work/repo"
git checkout -q --detach "$commit" || { echo "merge-job: $commit not found in $remote (queue ref $queue)" >&2; exit 90; }
nix develop -c sh -c 'npm ci --no-audit --no-fund && npm test'
