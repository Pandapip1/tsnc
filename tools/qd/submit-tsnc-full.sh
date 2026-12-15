#!/usr/bin/env bash
set -eo pipefail
[ $# -eq 5 ] || { echo "usage: submit-tsnc-full.sh <job id> <worktree> <branch> <test262 checkout> <results dir>" >&2; exit 2; }
id=$1; shift
queue=${QUEUE:-$HOME/Projects/fpgacc-work/queue}
printf '%s\n' '#!/usr/bin/env bash' '# QD_MEM_MB=4000' '# QD_THREADS=4' '# QD_EST_MIN=20' '# QD_PAUSE=rerun' 'set -eo pipefail' \
  "exec bash $(printf '%q ' "$1/tools/qd/tsnc-full.sh" "$@")" | "$queue/qsub" "$id-tsnc-full"
