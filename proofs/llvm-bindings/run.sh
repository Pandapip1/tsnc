#!/usr/bin/env bash
set -euo pipefail
[ $# -eq 1 ] || { echo "usage: run.sh <threads>: the build threads the job may use (for example its QD_THREADS)" >&2; exit 2; }
export CMAKE_BUILD_PARALLEL_LEVEL=$1
cd "$(dirname "$0")"
npm ci
npm run typecheck
npm run proof
