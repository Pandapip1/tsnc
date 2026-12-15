# Landing on main

Every merge to main goes through `tools/merge/merge.sh`: main only ever receives a merge commit that it has tested. The tool never pushes main itself; it prints the landing push.

```
tools/merge/merge.sh <branch>
```

What it does:

1. Clones origin into a temporary directory and reads `main` and `<branch>` there. The shared checkout and its worktrees are not touched.
2. Refuses the branch if it is already in main, if any commit between main and the branch has a `[WIP]` or `[UNTESTED]` title, or if it does not merge cleanly.
3. Makes the merge commit (`Merge <branch>`, ending with `Assisted-by: Claude Code`), signed when `commit.gpgsign` is set, which the harness sets for PandapipBot. The merge is made locally because the signing key is there.
4. Pushes that commit to `merge-queue/<branch>` and, on edamame, clones it fresh and runs `npm ci && npm test` inside the flake's dev shell (`nix develop`; edamame is NixOS, so nothing relies on `/bin/bash`). `npm test` includes the census check.
5. On a pass, the tool leaves `merge-queue/<branch>` in place and prints the command that lands the tested commit, then exits 0:

   ```
   git fetch origin merge-queue/<branch> && git push origin <sha>:main && git push origin --delete merge-queue/<branch>
   ```

   The landing push is run by hand (by the agent), so the PreToolUse guard sees every push to main. It is a plain push of the tested sha, so it is fast-forward only: if main moved after the test, it is rejected and nothing lands; run the tool again (it re-tests against the new main and replaces the queue ref). On a fail, the tool deletes the queue ref, leaves main unchanged, prints the last 40 lines of the test output and exits 1.

Options: `--remote <url>` lands on another repository (for example a scratch copy); `--test-remote <url>` is the same repository as seen from the test host, when the two see it under different URLs; `--host <ssh-host>` picks the test machine (default `edamame.local`).

One run takes about a minute on edamame (a fresh `npm ci` plus `npm test`).

When GitHub Actions billing is fixed, CI runs the same `npm test` on every push as a second check (backlog).
