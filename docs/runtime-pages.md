# Runtime page table (U1f; D121, D123, D189, D193, D209, D210)

Draft for review. Where its state lives waits on RS1, how runtime code finds a cell's page waits on RW2, and how its tests run under Node waits on NB1 (all sent to the user 2026-12-15).

## What it does

The runtime maps every page run through the page table, never through the shim directly. The shim (`tsm_pages_map(count)`, `tsm_pages_unmap(base, count)`) keeps no run table (D210), so the page table is the only place that knows which runs exist.

- **map(count)** calls `tsm_pages_map(count)`. A null result is returned as null. Otherwise the run `(base, count)` is recorded, then `base` is returned.
- **unmap(base, count)** looks up `base`. It is refused, without calling the shim, when no run starts at `base` (a double unmap, or a partial unmap that starts inside a run) or when the recorded count differs from `count` (a partial unmap from a run's start). The refusal returns the shim's own error, `-EINVAL`, so callers see one contract whichever layer refused (D193). Otherwise the record is removed and the shim is called.
- **Runs are released whole on every OS** (D189): this check is the enforcement, identical on every target (D209, principle 7).

## Data

- A run is `(first page number, page count)`; the page number is `base >> 16` (64 KiB pages, `TSM_PAGE_SHIFT`).
- The run table is an open-addressing hash table keyed by first page number, with linear probing and backward-shift deletion (no tombstones), held in a run the runtime maps for it.
- It grows by doubling when it passes 3/4 full: map a run for the new table, reinsert, then unmap the old run through the page table itself, so the table's own runs follow the same check.
- Bootstrap: the first table run is mapped before the table exists and is inserted as the table's first entry.

## Tests (once NB1 is answered)

Against a recording shim on the simulated memory:

1. map then unmap of the same run reaches the shim once each, in order.
2. Partial unmap: map 2 pages; unmap(base, 1) and unmap(base + 64 KiB, 1) both return `-EINVAL` and the shim sees no unmap call; the run then unmaps whole.
3. Double unmap: the second unmap returns `-EINVAL` and the shim sees one unmap call only.
4. A null map result records nothing.
5. Growth: enough runs to force two table growths; every run still unmaps whole, the shim's unmap calls are exactly the user runs plus the retired table runs.
