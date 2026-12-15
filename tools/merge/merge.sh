#!/bin/sh
set -eu

usage() {
  echo "usage: tools/merge/merge.sh <branch> [--remote <url>] [--test-remote <url>] [--host <ssh-host>]" >&2
  exit 2
}

[ $# -ge 1 ] || usage
here=$(cd "$(dirname "$0")" && pwd)
branch=$1
shift
remote=$(git -C "$here" remote get-url origin)
land_remote=origin
host=edamame.local
test_remote=
while [ $# -gt 0 ]; do
  case $1 in
    --remote) [ $# -ge 2 ] || usage; remote=$2; land_remote=$2; shift 2 ;;
    --test-remote) [ $# -ge 2 ] || usage; test_remote=$2; shift 2 ;;
    --host) [ $# -ge 2 ] || usage; host=$2; shift 2 ;;
    *) usage ;;
  esac
done
[ -n "$test_remote" ] || test_remote=$remote

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git clone -q --bare --filter=blob:none "$remote" "$work/repo.git"
cd "$work/repo.git"
base=$(git rev-parse "refs/heads/main")
tip=$(git rev-parse --verify -q "refs/heads/$branch") || { echo "merge: no branch $branch on $remote" >&2; exit 1; }

if git merge-base --is-ancestor "$tip" "$base"; then
  echo "merge: $branch ($tip) is already in main ($base); nothing to land" >&2
  exit 1
fi

marked=$(git log --format='%h %s' "$base..$tip" | grep -E '^[0-9a-f]+ \[(WIP|UNTESTED)\]' || true)
if [ -n "$marked" ]; then
  echo "merge: refusing $branch, it carries [WIP] or [UNTESTED] commits:" >&2
  echo "$marked" >&2
  exit 1
fi

if ! tree=$(git merge-tree --write-tree "$base" "$tip"); then
  echo "merge: $branch does not merge cleanly into main:" >&2
  echo "$tree" >&2
  exit 1
fi

message=$(printf 'Merge %s\n\nAssisted-by: Claude Code\n' "$branch")
sign=
if [ "$(git config --bool commit.gpgsign || true)" = true ]; then sign=-S; fi
commit=$(printf '%s\n' "$message" | git commit-tree $sign "$tree" -p "$base" -p "$tip")
queue="refs/heads/merge-queue/$branch"
old=$(git rev-parse -q --verify "$queue" || true)
if [ -n "$old" ]; then
  git push -q --force-with-lease="$queue:$old" origin "$commit:$queue"
else
  git push -q origin "$commit:$queue"
fi
echo "merge: candidate $commit (main $base + $branch $tip), testing on $host" >&2

status=0
ssh -A -o BatchMode=yes "$host" sh -s -- "$test_remote" "$queue" "$commit" < "$here/test-remote.sh" || status=$?

if [ "$status" -ne 0 ]; then
  git push -q origin --delete "$queue" || true
  echo "merge: the test run on $host failed (output above); main is unchanged" >&2
  exit 1
fi

short=${queue#refs/heads/}
echo "merge: npm test passed at $commit; land it with:" >&2
echo "git fetch $land_remote $short && git push $land_remote $commit:main && git push $land_remote --delete $short"
