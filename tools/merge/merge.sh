#!/bin/sh
set -eu

usage() {
  echo "usage: tools/merge/merge.sh <branch> [--remote <url>] [--test-remote <url>] [--host <ssh-host>] [--qd <queue-dir-on-host>]" >&2
  exit 2
}

sq() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

[ $# -ge 1 ] || usage
here=$(cd "$(dirname "$0")" && pwd)
branch=$1
shift
remote=
land_remote=origin
host=edamame.local
test_remote=
qd='$HOME/Projects/fpgacc-work/queue'
while [ $# -gt 0 ]; do
  case $1 in
    --remote) [ $# -ge 2 ] || usage; remote=$2; land_remote=$2; shift 2 ;;
    --test-remote) [ $# -ge 2 ] || usage; test_remote=$2; shift 2 ;;
    --host) [ $# -ge 2 ] || usage; host=$2; shift 2 ;;
    --qd) [ $# -ge 2 ] || usage; qd=$(sq "$2"); shift 2 ;;
    *) usage ;;
  esac
done
git check-ref-format --branch "$branch" > /dev/null 2>&1 || { echo "merge: $branch is not a valid branch name" >&2; exit 2; }
[ -n "$remote" ] || remote=$(git -C "$here" remote get-url origin)
[ -n "$test_remote" ] || test_remote=$remote

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git clone -q --bare "$remote" "$work/repo.git"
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

drop_queue() {
  git push -q --force-with-lease="$queue:$commit" origin --delete "$queue" || true
}

job="9$(date +%s)-tsnc-merge-$(printf '%s' "$branch" | tr -c 'A-Za-z0-9\n' '-' | tr 'A-Z' 'a-z' | cut -c1-40)"
{
  printf '#!/bin/sh\n# QD_MEM_MB=3000\n# QD_THREADS=4\n# QD_EST_MIN=5\n# QD_LIMIT_MIN=15\n# QD_PAUSE=rerun\nset -eu\n'
  printf 'remote=%s\nqueue=%s\ncommit=%s\n' "$(sq "$test_remote")" "$(sq "$queue")" "$commit"
  cat "$here/job.sh"
} > "$work/job.sh"

echo "merge: candidate $commit (main $base + $branch $tip); submitting the test run to qd on $host" >&2
submission=$(ssh -o BatchMode=yes "$host" "date -u +%Y-%m-%dT%H:%M:%SZ && $qd/qsub -s $job" < "$work/job.sh") || {
  echo "merge: could not submit the test job to qd on $host (ssh or qsub failed); main is unchanged" >&2
  drop_queue
  exit 3
}
since=$(printf '%s\n' "$submission" | sed -n 1p)
submitted=$(printf '%s\n' "$submission" | sed -n 2p)
if ! printf '%s\n' "$since" | grep -Eqx '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z'; then
  echo "merge: $host did not report a UTC time before submitting (got: $since); the job may still run in qd as $submitted; main is unchanged" >&2
  exit 3
fi
name=$(basename "$submitted" .sh)
echo "merge: queued $name; waiting for its result (qd admits it when memory and CPU allow)" >&2
result=$(ssh -o BatchMode=yes "$host" "$qd/qwait --since $since $(sq "$name")") || {
  echo "merge: lost the wait for $name on $host; it keeps running in qd (done/$name.log); main is unchanged" >&2
  exit 3
}
rc=$(printf '%s\n' "$result" | sed -n 's/.* rc=\([^ ]*\).*/\1/p')
log=$(ssh -o BatchMode=yes "$host" "tail -n 40 $qd/done/$(sq "$name.log")" || true)

case $rc in
  0)
    short=${queue#refs/heads/}
    echo "merge: npm test passed at $commit ($name); land it with:" >&2
    echo "git fetch $(sq "$land_remote") $(sq "$short") && git push $(sq "$land_remote") $commit:main && git push --force-with-lease=$(sq "$short:$commit") $(sq "$land_remote") --delete $(sq "$short")"
    ;;
  90|124|overrun|lint|blocked)
    printf '%s\n' "$log" >&2
    echo "merge: the test job $name ended without a test result (rc=$rc: clone or checkout failure, ended by qd for running past its time or idling, or refused by the queue); main is unchanged" >&2
    drop_queue
    exit 3
    ;;
  *)
    printf '%s\n' "$log" >&2
    echo "merge: npm test failed in $name (rc=$rc); main is unchanged" >&2
    drop_queue
    exit 1
    ;;
esac
