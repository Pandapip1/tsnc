# Landing on main

Every merge to main goes through `tools/merge/merge.sh` (D202): main only receives a merge commit that was tested as it is. The tool never pushes main; it prints the landing push for the agent to run, so the PreToolUse guard sees every push to main.

```
tools/merge/merge.sh <branch>
```

What it does:

1. Clones origin into a temporary directory and reads `main` and `<branch>` there. The shared checkout and its worktrees are not touched.
2. Refuses the branch if its name is not a valid branch name, if it is already in main, if any commit between main and the branch has a `[WIP]` or `[UNTESTED]` title, or if it does not merge cleanly. Nothing is pushed in any of these cases.
3. Makes the merge commit (`Merge <branch>`, ending with `Assisted-by: Claude Code`), signed when `commit.gpgsign` is set, which the harness sets for PandapipBot. The merge is made on the machine running the tool because the signing key is there.
4. Pushes that commit to `merge-queue/<branch>` (replacing an older one with `--force-with-lease` on its old sha) and submits the test run to edamame's qd queue as a small-lane job, numbered `9<epoch seconds>` so ids keep growing and stay in a band of their own (`qsub -s`, with `QD_MEM_MB`, `QD_THREADS`, `QD_EST_MIN`, `QD_LIMIT_MIN` and `QD_PAUSE=rerun` headers; see the repo's AGENTS.md). The job clones the queue ref fresh, checks out the merge commit and runs `npm ci && npm test` inside the flake's dev shell (`nix develop`). qd admits it when memory and CPU allow; the tool waits with qd's `qwait --since <edamame's clock, read in the same ssh call just before qsub>`, so a job that finishes, or is refused by qd's lint, before the wait starts still ends the wait. `npm test` includes the census check. Every value that reaches the remote shell or the job script is shell-quoted; the job's name is the branch name reduced to letters, digits and dashes.
5. Ends in one of three ways:
   - **Pass:** the queue ref stays, and the tool prints the landing command on stdout and exits 0:

     ```
     git fetch origin merge-queue/<branch> && git push origin <sha>:main && git push --force-with-lease=merge-queue/<branch>:<sha> origin --delete merge-queue/<branch>
     ```

     The landing push is a plain push of the tested sha, so it is fast-forward only: if main moved after the test, it is rejected and nothing lands; run the tool again, which re-tests against the new main and replaces the queue ref.
   - **Test failure:** the tool prints the last 40 lines of the job's log, deletes the queue ref (with a lease on the tested sha), leaves main unchanged and exits 1.
   - **Infrastructure failure:** ssh or qsub failed, the job could not clone or check out the commit (rc 90), qd ended it for running past its expected time or idling (`rc=overrun` in done.log, rc 124 in its `.rc` file), or qd refused it (lint, blocked). The tool says which, prints the log tail when there is one, deletes the queue ref and exits 3. If the wait was lost, or edamame returned no valid time, the job may still run in qd with its own log (`done/<job>.log`), and the queue ref stays.

Interrupting the tool (Ctrl-C) leaves the queue ref and any submitted job in place; the job finishes in qd and keeps its log. The next run of the tool replaces the queue ref safely (`--force-with-lease` on the sha it finds).

Options: `--remote <url>` lands on another repository (for example a scratch copy); `--test-remote <url>` is the same repository as seen from the test host, when the two see it under different URLs (give an absolute path for a repository on the test host, since a qd job's working directory is not your home); `--host <ssh-host>` picks the test machine (default `edamame.local`); `--qd <dir>` names the queue directory on that host (default `$HOME/Projects/fpgacc-work/queue`).

Time and lane: the job is a small-lane job with `QD_EST_MIN=5`, so qd's runaway rule (max(2 × EST, EST + 10 min)) ends it at 15 minutes, the small lane's cap. Measured on edamame through qd (done.log and the jobs' logs, 2026-12-15): on a quiet machine a full run (`npm ci`, `npm test` with its census check) takes 1 to 2 minutes (`npm ci` 1 to 2 s, tests 23 to 30 s, census check under a minute). Under load the same job took far longer: job 91797303549 started with CPU 42 of 48 and swapping, spent 50 s in `npm ci` and 185 s in the tests, and was still in the census check when qd ended it at 13 minutes. The small lane cannot hold that case even at its cap, so a merge can still end in exit 3 when edamame is busy; run it again when the queue is quieter. Moving the job to the pending lane, with a larger estimate, would fit it, at the cost of waiting behind pending jobs and holds.

When GitHub Actions billing is fixed, CI runs the same `npm test` on every push as a second check (backlog).
