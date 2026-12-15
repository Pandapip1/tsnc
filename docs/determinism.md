# Synchronous non-determinism (D246)

The user: "we should also flag non-determinisms in non-async too (like iterating across an object's keys in a non-commutative way)". D133 proves that concurrent activities commute; D246 extends that to synchronous code: wherever a result depends on an order or a value that is not fixed, tsnc flags it. Like D133, the check comes after self-hosting (D134). The open choices are ND1 to ND7 in [questions-pending.md](questions-pending.md); none is decided here.

## What is already deterministic by spec

These orders are fixed by ECMA-262, the same on every conforming engine, so under R5's rule (D142: only orders that depend on the implementation or the environment count) they are not flagged. Whether the user wants them flagged anyway is ND1.

- **Ordinary-object key order.** OrdinaryOwnPropertyKeys gives integer-like keys in ascending numeric order, then string keys in creation order, then symbols in creation order. `Object.keys`, `Object.entries`, `Object.getOwnPropertyNames`, `Reflect.ownKeys`, `JSON.stringify`, object spread and `Object.assign` all follow it. `for-in` follows it too for an object that is not changed during the loop (EnumerateObjectProperties, since ES2020).
- **Map and Set** iterate in insertion order.
- **Array iteration and `Array.prototype.sort` with a consistent comparator**: `sort` has been stable since ES2019, so equal elements keep their order.
- **Module namespace objects** list exports in a fixed (sorted) order.

The example in the user's words, iterating an object's keys, is therefore deterministic when the object is ordinary and unchanged during the iteration; it becomes non-deterministic only through the cases below, or if ND1 counts spec-fixed incidental orders too.

## Real sources of synchronous non-determinism

Each is a place where the spec leaves the result to the implementation or the environment:

- **`for-in` with properties added or deleted during the enumeration.** The spec leaves it open whether an added property is visited and fixes only that a deleted, unvisited one is not. (ND5)
- **`Array.prototype.sort` with an inconsistent comparator** (one that is not a consistent total order, for example `() => Math.random() - 0.5`). The sort order is implementation-defined. (ND3)
- **`Math.random`, `Date.now`, `new Date()`, `performance.now`**: values from the environment. (ND2)
- **WeakRef and FinalizationRegistry timing**: when a target is collected depends on the collector; under D232 and 19.5 it can also depend on I/O arrival order.
- **Locale-dependent behaviour**: `Intl`, `localeCompare`, `toLocaleString`; the results depend on the locale and on the ICU version (D182, D203). (ND4)
- **`ownKeys` of exotic objects and Proxies**: a Proxy's `ownKeys` trap is user code (deterministic if the trap is); host exotic objects may order keys as the host chooses.
- **Implementation-defined results the spec allows engines to choose:** `Date.parse` for strings outside the ISO format, `Error.prototype.stack`, `Function.prototype.toString` for built-ins, the digits of some `Number` conversions beyond what the spec requires. tsnc gives one answer, other engines give others. (ND6)

## How this relates to D133, D142 and R5

- **D133** proves commutativity between concurrent activities; D246 asks the same of a single activity's results: a result must not depend on anything the program does not fix.
- **D142 (R5)** counts as concurrent only orders that depend on the implementation or the environment, not those ECMA-262 or Node fix. Applied to D246 it gives the list above: spec-fixed orders are not flagged; implementation-defined and environment-defined ones are. ND1 asks whether that line holds for D246 too.
- **D234** makes tsnc's own nextTick and promise-job order differ from Node's; for D133 that order became implementation-dependent (docs/condvar.md). D246 adds no new case there.
- **What "flag" means** (an error, as D133 does for races, or a warning) is ND7. As for D133, tsnc's own source must pass whatever D246 decides once the check exists.

## Shape of the analysis

The check reuses D133's machinery (points-to, D161; future reads, section 16; the solver, D138):

1. Mark each non-deterministic source above as an input with unknown value or order.
2. Follow its value through the program (the same data-flow D133 uses for effects).
3. Flag each place where such a value reaches state or output (D139's observables: each output channel's bytes, the exit status, the final state), unless the solver proves the result is the same for every value (a commutative use, for example summing an object's values).
