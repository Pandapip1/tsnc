# tsnc rules for agents

These add to ~/.config/agents/AGENTS.md. Design: DESIGN.md and docs/ir.md. Plan: docs/codegen-slice.md. Open questions: docs/questions-pending.md. State: STATUS.md, BACKLOG.md.

## Heavy work runs through edamame's qd queue

Every heavy job on edamame goes through the qd queue in `~/Projects/fpgacc-work/queue` (read its README.md): builds, `npm test`, the TypeScript, LLVM and node-addon-api suites, test262 runs, and the merge gate's test run. Never run them directly over ssh.

- Submit a job script as `pending/<NNNN>-tsnc-<name>.sh` (at most 60 min) or, for quick checks, `small/<NNNN>-tsnc-<name>.sh` (at most 15 min). The script `cd`s to its checkout and runs one job.
- Put `# QD_MEM_MB=<n>` and `# QD_THREADS=<n>` in its first 15 lines; mark builds with `# QD_BUILD=1`.
- A job that proves a commit tests a fresh https clone of that pushed sha (qd jobs have no SSH agent), never a synced or reused worktree; report the sha it ran. Proof jobs run through `tools/qd/fresh-clone.sh <full 40-hex sha> <command...>` (anything else is refused with exit 2): it clones into a `mktemp -d` directory, checks the sha out detached, asserts `git rev-parse HEAD` (printing `HEAD != <sha>` when it differs), runs the command there, and removes only that directory when it exits.
- Results: `done/<job>.log`, `done/<job>.rc`, and a line in `done.log`. Wait for them with a monitor, not a polling loop.
- Interactive quick commands: `GATE_SMALL=1 queue/gate.sh <cmd>`.
- Principle 12: chain commands with `&&`, never `;`. Never match or kill processes by name or pattern; stop only your own processes by PID.
- Principle 13: use the machine fully, never thrash it.
- Nothing heavy on the Mac while the Mac restriction stands.

## Landing on main

Every change reaches main through `tools/merge/merge.sh` (D202, docs/landing.md), docs-only commits included: no direct pushes to main. Run the landing push it prints, so the guard sees it.

## Explicit exceptions to the principles (user decisions)

- Principle 4 (no switches for experiments): per-package race-check, order-check and strict-race settings in the package.json `tsm` field (D248) are package settings the user chose, not experiment switches.
- Principle 7 (one behaviour everywhere): calls that cannot be made nonblocking, and Windows I/O, go through platform-specific helper subpackages (D251, D252).
