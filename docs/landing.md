# Landing on main

Every merge to main goes through `tools/merge/merge.sh`. Nobody pushes main by hand.

```
tools/merge/merge.sh <branch>
```

What it does:

1. Clones origin into a temporary directory and reads `main` and `<branch>` there. The shared checkout and its worktrees are not touched.
2. Refuses the branch if it is already in main, if any commit between main and the branch has a `[WIP]` or `[UNTESTED]` title, or if it does not merge cleanly.
3. Makes the merge commit (`Merge <branch>`, ending with `Assisted-by: Claude Code`), signed when `commit.gpgsign` is set, which the harness sets for PandapipBot. The merge is made locally because the signing key is there.
4. Pushes that commit to `merge-queue/<branch>` and, on edamame, clones it fresh and runs `npm ci && npm test` inside the flake's dev shell (`nix develop`; edamame is NixOS, so nothing relies on `/bin/bash`). `npm test` includes the census check.
5. On a pass, pushes the tested merge commit to main. If main moved meanwhile, the push is refused and nothing lands; run the tool again. On a fail, main is unchanged and the last 40 lines of the test output are printed. The `merge-queue/<branch>` ref is deleted either way.

Options: `--remote <url>` lands on another repository (for example a scratch copy); `--test-remote <url>` is the same repository as seen from the test host, when the two see it under different URLs; `--host <ssh-host>` picks the test machine (default `edamame.local`).

One run takes about a minute on edamame (a fresh `npm ci` plus `npm test`).

The PreToolUse guard cannot see the push to main inside the script; the script applies the same rule itself (no `[WIP]` or `[UNTESTED]` commits reach main).

When GitHub Actions billing is fixed, CI runs the same `npm test` on every push as a second check (backlog).
