# The condvar I/O design (D226)

The user, answering LIB1 and BM1 (and with them LB2): "Implement the condvar interface and move to the condvar implementation", for every target, hosted OSes included. This is the user's EL1 idea (BACKLOG; codegen-plan a19cbb8): an asynchronous operation issues its I/O and the program moves on; when no work is left, it sleeps until a completion wakes it. There is no Node-style event loop on any target.

This page says what D226 changes in earlier decisions and documents, and what it reopens. The reopened choices are CV1 to CV6 in [questions-pending.md](questions-pending.md); none of them is decided here.

## What is decided

- One condvar interface in the shim, the same on every target; one implementation of it per target family (hosted OSes, wasi, bare metal). The runtime sees only that interface.
- An async operation issues its I/O through the interface and returns to the runtime. When the runtime has no runnable work, it sleeps in the interface until at least one issued operation completes.
- I/O completions stay in raw memory until they are turned into cells (D185, unchanged).

## What is not decided

- What sits under the interface on hosted OSes: libuv or not (CV1).
- In what order woken completions resume their continuations: issue order or arrival order (CV2). EL1's idea and its analysis at a19cbb8 assumed a fixed, compiler-chosen order; D226 does not say.
- What happens when a completion waits on a younger task's continuation, the hang EL1 found (CV3).
- How Node's phases (nextTick, promise jobs, timers, I/O callbacks, setImmediate, close callbacks) map onto the loop (CV4).
- How sources with no end (servers, stdin, signals, child processes) and timers enter the loop (CV5).
- Whether D133's check changes now that tsnc's own runs fix the order (CV6).

## What changes in each earlier record

### D144 (EL1)

D144 said: one scheduler with arrival-order delivery, like Node; loop-and-wait compiled only where the deferred continuations do no I/O; docs/ir.md 19.5 updated for async programs.

- **Superseded:** "like Node" as a mechanism. There is no event loop; the condvar interface replaces it on every target.
- **Open:** "arrival-order delivery". If CV2 is issue order, it is superseded too, and so is the restriction of loop-and-wait to continuations without I/O: every fan-out becomes issue-all-then-wait, the form EL1 proposed. If CV2 is arrival order, D144's delivery rule stands and only the mechanism changed.
- **Unchanged:** D185 (completions in raw memory until after the wait, in issue order inside a loop-and-wait).

### docs/ir.md 19.5 (determinism)

19.5 says an asynchronous program's collection timing can vary between runs because completions arrive in arrival order (D144). Under D226 that sentence holds only if CV2 is arrival order. If CV2 is issue order, an asynchronous program with only issued requests runs the same increments and frees the same cells at the same points on every run with the same input, as a synchronous one does; only sources with no end (CV5) bring arrival order back. 19.5 now says this and points at CV2.

### The EL1 record, codegen-plan a19cbb8 and the BACKLOG EL1 line

- The Answered row for EL1 now points at D144 and D226.
- a19cbb8 (branch codegen-plan) is the EL1 analysis as it stood then: options A (full static scheduling), B (one scheduler, issue order, specialised where known) and C (arrival order), and the hang finding. It is history and is not edited; CV2 and CV3 reuse its analysis. Its later revision recommended C, which became D144; D226 now reopens that choice as CV2.
- The BACKLOG line that listed EL1 as "user idea to evaluate (not decided)" now says D226 decided the mechanism and CV1 to CV6 are open.

### D133 (commutativity)

D133 requires every pair of concurrently pending activities to commute in every order the scheduler allows; D142 counts as concurrent the orders that depend on the implementation or the environment.

- **The rule itself does not change.** With a fixed order (CV2 issue order) tsnc's own runs would never show a race as nondeterminism, but the user's definition of a race is a state that is "simultaneously correct depending on the implementation", and other implementations (Node, D17's differential tests) order the same program differently. So D142's implementation-dependent orders still count, and the check still proves commutativity under all of them.
- **What changes:** a racing program no longer flakes under tsnc; it differs from Node in D17's differential tests instead. Whether the user wants D133 narrowed to the orders tsnc itself can produce is CV6.
