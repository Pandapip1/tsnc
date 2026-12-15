# The condvar I/O design (D226)

The user, answering LIB1 and BM1 (and with them LB2): "Implement the condvar interface and move to the condvar implementation", for every target, hosted OSes included. This is the user's EL1 idea (BACKLOG; codegen-plan a19cbb8): an asynchronous operation issues its I/O and the program moves on; when no work is left, it sleeps until a completion wakes it. There is no Node-style event loop on any target.

This page says what D226 changes in earlier decisions and documents, and what it reopens. The reopened choices are CV1 to CV6 in [questions-pending.md](questions-pending.md); none of them is decided here.

## What is decided

- One condvar interface in the shim, the same on every target; one implementation of it per target family (hosted OSes, wasi, bare metal). The runtime sees only that interface.
- An async operation issues its I/O through the interface and returns to the runtime. When the runtime has no runnable work, it sleeps in the interface until at least one issued operation completes.
- I/O completions stay in raw memory until they are turned into cells (D185, unchanged).

## Answered since (D231 to D236)

- CV1 (D231): plain libc under the interface on hosted OSes; libuv goes.
- CV2 (D232): woken completions resume in arrival order. D144's arrival-order delivery stands; only its mechanism changed.
- CV3 (D233): not needed, since arrival order cannot hang where Node finishes.
- CV4 (D234): the simplest order ECMA-262 permits, below.
- CV5 (D235): endless sources and timers are one-shot operations, re-issued after each event.
- CV6 (D236): D133 unchanged.

Still open: CV7 (Windows) and CV8 (libc calls that block), below and in questions-pending.md.

## libc under the interface, per OS (D231)

The interface is an operation interface (D250): the runtime issues `read`, `write`, `accept`, `connect`, `timer` or `child`, each with its arguments and buffers (raw memory, D185); when nothing is runnable it calls `wait`, which sleeps until at least one issued operation completes or the earliest timer is due, and returns the completions, which the runtime takes in arrival order (D232). The shim does the I/O calls; the runtime never sees file descriptors being polled.

### Linux, macOS, FreeBSD, NetBSD, OpenBSD

- **Sleeping:** `poll` (or `ppoll`, where available, to unblock signals atomically) over the descriptors of every pending operation, with the earliest timer deadline as the timeout. One wake-up handles every descriptor `poll` reports ready.
- **Sockets, pipes, terminals:** set nonblocking (`fcntl(O_NONBLOCK)`). An operation issues its `read`/`write`/`accept`/`connect`; on `EAGAIN` it waits in `poll` and is retried when ready. A completion is the moment the call succeeds or fails.
- **Regular files:** `poll` always reports regular files ready, so a file operation never waits in `poll`: its `read`/`write`/`open`/`stat` runs at issue time and completes immediately, as a blocking call, unless it goes to a helper subpackage (D251, below).
- **Timers:** a timer is an operation completing at a deadline (D235) on the monotonic clock (`clock_gettime(CLOCK_MONOTONIC)`); the sleep's timeout is the earliest pending deadline.
- **Signals:** `sigaction` handlers write the signal number to a self-pipe whose read end is one of the `poll` descriptors; a signal wait is a one-shot read of that pipe (D235). With `ppoll`, signals are unblocked only during the sleep.
- **Child processes:** `posix_spawn`; `SIGCHLD` arrives through the self-pipe, and a child-exit operation completes when `waitpid(pid, WNOHANG)` reports it. Child stdio pipes are ordinary nonblocking descriptors.
- **DNS:** `getaddrinfo` has no nonblocking form in libc; it goes to a helper subpackage (D251, below).

### Windows

The C runtime (D190: msvcrt on windows-gnu; the MSVC runtime on windows-msvc) has no `poll`, and its file, pipe and console handles are not waitable through libc. Winsock's `WSAPoll` covers sockets only. libc alone cannot implement the interface on Windows; Windows implements it through a helper subpackage (D252, below).

### wasi and bare metal

wasi-libc provides `poll` on top of `poll_oneoff`, which covers its file descriptors, sockets (preview 2) and clocks, so wasi follows the POSIX description where wasi-libc implements the calls. Bare metal has no OS: the interface's implementation there is the linker-provided heap and board hooks of D191, with timers only (no descriptors).

### What D231 changes elsewhere

- **D181** (libuv through pkg-config) is superseded: libuv is no longer linked anywhere.
- **The link step** (U1h) drops libuv and its pkg-config lookup; it links the shim and the C runtime only. ICU stays found through pkg-config (D21, D149). The `u1h-shim-link` libuv glue is replaced by the libc implementation.
- **The shim** gains the descriptor set, the self-pipe and the timer heap the interface needs; still OS glue only (D210).

## The CV4 order (D234)

ECMA-262 fixes only the order of promise jobs (FIFO, in enqueue order) and leaves everything else to the host. `process.nextTick`, `setTimeout`, `setImmediate` and I/O callbacks are Node's, not ECMA-262's. The simplest order that keeps promise jobs per spec:

1. **Two job queues, Node's order (D257):** after each task, run every queued `process.nextTick` callback, then promise jobs in their spec order; if promise jobs queued new nextTick callbacks, run those, then any new promise jobs, until both are empty. This is Node's order and spec-compliant (nextTick callbacks are host jobs run before the promise job queue).
2. **One task queue** for everything else, in the order each item became ready: an I/O completion when it arrives (D232), a timer when its deadline passes (timers due at the same moment in deadline order, then creation order), a `setImmediate` callback when it is called.
3. Run one task, then drain the job queue completely; repeat. When the task queue is empty and jobs are drained, sleep in the interface (D231) until a completion or the earliest timer deadline.

There are no phases: timers, completions, immediates and close callbacks share one FIFO.

### Node ordering tests that diverge by this decision

Node's own tests count normally (D16); these kinds fail by the user's decision:

- **Phase order within one loop turn:** Node runs all expired timers, then pending I/O callbacks, then poll, then `setImmediate` (check), then close callbacks. Tests that check, for example, that every timer due in a turn runs before an I/O callback that arrived earlier, or that close callbacks run after immediates, diverge.
- **`setImmediate` against `setTimeout(0)` inside an I/O callback:** Node always runs the immediate first (check phase before the next timers phase). Here the immediate is ready at once and the timer only after its 1 ms clamp, so the immediate usually runs first too, but the order follows readiness, not a phase, so tests that rely on the guarantee can fail.
- **Immediates queued from an immediate:** Node defers them to the next turn's check phase, after that turn's timers and I/O; here they join the one FIFO behind whatever is already ready.
- **`unref`ed handles, `setImmediate` starvation and phase-specific hooks** (`async_hooks`, `perf_hooks` loop-utilisation counters) that assume libuv's phases.

### What this does to D142 and D133

D142 counts as sequential the orders fixed by ECMA-262 or by Node, including "nextTick before promise jobs". D257 keeps Node's nextTick-first order, so that order stays sequential for the race check (D133, D236), as do same-deadline timers in creation order. (An earlier version of D234 interleaved nextTick callbacks with promise jobs, which would have made them concurrent; D257 replaced it.)

## Helper subpackages (D251, D252)

The user: "Platform-specific helper subpackages (explicit exception to rule)", an explicit exception to principle 7. Calls that cannot be made nonblocking under libc (regular-file I/O and `getaddrinfo` on POSIX), and the whole interface on Windows, go through a helper subpackage.

What the decisions settle:
- A helper subpackage is a tsm package per platform family (for example one for POSIX's blocking calls, one for Windows), a dependency of the runtime chosen by the target, so the platform code is a package of its own and not a branch inside shared code.
- It implements the D250 operation interface for the operations it covers: the runtime issues the same `read`, `write` and so on, and `wait` returns their completions alongside the shim's own.
- Completion data stays in raw memory until it becomes cells after the wait (D185, D232).

What they do not settle: whether a helper is C or TS on intrinsics, whether it uses threads (a pool, or one per operation) and how a completion made on another thread wakes `wait` (a self-pipe on POSIX; `PostQueuedCompletionStatus` or an event on Windows), and so how D185's raw-memory handoff crosses threads. That is CV9 in questions-pending.md.

## Still open

- CV9: the shape of a helper subpackage (language, threads, completion handoff).

## What changes in each earlier record

### D144 (EL1)

D144 said: one scheduler with arrival-order delivery, like Node; loop-and-wait compiled only where the deferred continuations do no I/O; docs/ir.md 19.5 updated for async programs.

- **Superseded:** "like Node" as a mechanism. There is no event loop; the condvar interface replaces it on every target.
- **Kept (D232):** arrival-order delivery, and with it the restriction of loop-and-wait to continuations without I/O.
- **Unchanged:** D185 (completions in raw memory until after the wait, in issue order inside a loop-and-wait).

### docs/ir.md 19.5 (determinism)

19.5 says an asynchronous program's collection timing can vary between runs because completions arrive in arrival order. With D232 (arrival order) that stays true under the condvar loop; 19.5 says so and cites D226 and D232.

### The EL1 record, codegen-plan a19cbb8 and the BACKLOG EL1 line

- The Answered row for EL1 now points at D144 and D226.
- a19cbb8 (branch codegen-plan) is the EL1 analysis as it stood then: options A (full static scheduling), B (one scheduler, issue order, specialised where known) and C (arrival order), and the hang finding. It is history and is not edited; CV2 and CV3 reuse its analysis. Its later revision recommended C, which became D144; D226 now reopens that choice as CV2.
- The BACKLOG line that listed EL1 as "user idea to evaluate (not decided)" now says D226 decided the mechanism and CV1 to CV6 are open.

### D133 (commutativity)

D133 requires every pair of concurrently pending activities to commute in every order the scheduler allows; D142 counts as concurrent the orders that depend on the implementation or the environment.

- **The rule itself does not change.** With a fixed order (CV2 issue order) tsnc's own runs would never show a race as nondeterminism, but the user's definition of a race is a state that is "simultaneously correct depending on the implementation", and other implementations (Node, D17's differential tests) order the same program differently. So D142's implementation-dependent orders still count, and the check still proves commutativity under all of them.
- **What changes:** a racing program no longer flakes under tsnc; it differs from Node in D17's differential tests instead. The user kept D133 unchanged (D236). With arrival order (D232), tsnc's own runs can again show different orders.
