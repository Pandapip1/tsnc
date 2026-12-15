set -eu
remote=$1
queue=$2
commit=$3
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git clone -q --no-checkout "$remote" "$work/repo"
cd "$work/repo"
git fetch -q origin "$queue"
git checkout -q --detach "$commit"
status=0
nix develop -c sh -c 'npm ci --no-audit --no-fund && npm test' > "$work/test.log" 2>&1 || status=$?
if [ "$status" -ne 0 ]; then
  echo "merge: npm test exited $status; last 40 lines:" >&2
  tail -n 40 "$work/test.log" >&2
  exit 1
fi
echo "merge: npm test passed at $commit" >&2
