#!/usr/bin/env bash
set -eo pipefail
[ $# -eq 4 ] || { echo "usage: tsnc-full.sh <worktree> <branch> <test262 checkout> <results dir>" >&2; exit 2; }
worktree=$1 branch=$2 suite=$3 results=$4
[ -d "$suite/test" ]
cd "$worktree"
git checkout -q -- .
git fetch -q https://github.com/Pandapip1/tsnc.git "$branch"
git checkout -q -B "$branch" FETCH_HEAD
git log --oneline -1
mkdir -p "$results"
nix shell nixpkgs#nodejs_latest -c bash -eo pipefail -c '
suite=$1 results=$2
npm ci --silent
npx tsc -b
nice node harness/test262/negative-gap.ts --suite "$suite" --update || echo "gap update exit $?"
cp harness/test262/negative-gap.json "$results/negative-gap.json"
node -e "const d=require(\"./harness/test262/negative-gap.json\");const p=d.positives;console.log(JSON.stringify({variants:d.variants,rejected:d.rejected,gaps:d.gaps.length,divergences:d.divergences.length,falsePositives:p.falsePositives.length,proposalRejections:p.proposalRejections.length,unowned:d.unownedTableCodes.length}))"
status=0; nice node harness/test262/negative-gap.ts --suite "$suite" || status=$?; echo "gap check exit $status"
status=0; nice npm test > "$results/npmtest.log" 2>&1 || status=$?; echo "npm test exit $status"
grep -E "^ℹ (tests|pass|fail)|  ✖|AssertionError|out of date" "$results/npmtest.log" || true
' tsnc-full "$suite" "$results"
