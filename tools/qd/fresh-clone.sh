#!/usr/bin/env bash
set -euo pipefail
[ $# -ge 2 ] || { echo "usage: fresh-clone.sh <full 40-hex sha> <command> [args...]" >&2; exit 2; }
sha=$1
shift
[[ $sha =~ ^[0-9a-f]{40}$ ]] || { echo "fresh-clone.sh: '$sha' is not a full 40-hex sha" >&2; exit 2; }
work=$(mktemp -d "${TMPDIR:-/tmp}/tsnc-fresh.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
git clone -q https://github.com/Pandapip1/tsnc "$work/tsnc"
cd "$work/tsnc"
git checkout -q --detach "$sha"
head=$(git rev-parse HEAD)
[ "$head" = "$sha" ] || { echo "HEAD != $sha (HEAD is $head)" >&2; exit 1; }
git log --oneline -1
"$@"
