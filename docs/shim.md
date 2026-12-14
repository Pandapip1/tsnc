# The C shim ABI

The C shim (`packages/runtime/shim`, D123) is the runtime's only C: page mapping, writes, process exit and, once CVI is answered, the condvar interface (D226, D231: plain libc, no libuv). This page is its ABI until the runtime's typed tables (D122) carry these rows. The declarations are in `packages/runtime/shim/include/tsm_shim.h`.

## Pages

`TSM_PAGE_SIZE` is 64 KiB (`1 << TSM_PAGE_SHIFT`, D121).

| Function | Result |
| --- | --- |
| `void *tsm_pages_map(size_t count)` | the base of `count` contiguous pages, aligned to `TSM_PAGE_SIZE`, readable, writable and zero-filled; `NULL` when `count` is 0, when `count` pages overflow `size_t`, or when the OS cannot map them |
| `int32_t tsm_pages_unmap(void *base, size_t count)` | releases a whole run that `tsm_pages_map(count)` returned at `base` (D189: no partial unmap). The runtime's page table checks that `base` and `count` name exactly a run it mapped before it calls the shim, and raises the not-mapped error itself (D209, PT3 B replacing D193's OS query); the shim keeps no run table and makes no query. `0` on success; `-EINVAL` when `base` is not page-aligned or `count` is 0 or overflows; otherwise the OS's error as a negative errno. The result type is pending PT2a |

One implementation per OS family, chosen from the target triple by `packages/tsnc/src/link/link.ts`:

| File | Map | OSes |
| --- | --- | --- |
| `pages_posix.c` | mmap, trimmed to alignment | Linux, iOS, tvOS, watchOS, visionOS, NetBSD, OpenBSD, DragonFly, illumos, Solaris |
| `pages_darwin.c` | `mach_vm_map` with an alignment mask | macOS (the other Apple SDKs make `mach/mach_vm.h` an `#error`) |
| `pages_freebsd.c` | mmap with `MAP_ALIGNED` | FreeBSD |
| `pages_windows.c` | VirtualAlloc (64 KiB allocation granularity, D189) | Windows, Cygwin |
| `pages_arena.c` with `arena_wasi.c` | `memory.grow`, then an address-ordered free list of released runs (first fit, coalescing) | wasi (D191) |
| `pages_arena.c` with `arena_baremetal.c` | the heap between the linker symbols `tsm_heap_start` and `tsm_heap_end`, then the same free list | bare metal (`none` triples, D191) |

On wasi and bare metal memory is never returned: a released run goes on the free list and is zeroed when it is reused.

### What has been built

| OS | State | Why not further |
| --- | --- | --- |
| Linux x86_64 | built and run (`npm test`) | |
| Windows x86_64, mingw | built and run under wine (`npm run test:cross`), including a program linked by `link()` through `clang --target=x86_64-w64-mingw32 --sysroot` (D192) | no Windows machine |
| Windows x86_64, MSVC | not built | no MSVC SDK on the build machine |
| macOS arm64 | `pages_test.c` with `pages_darwin.c` run on a Mac: 71/71 (reviewer's run, 2026-12-14); the other host tests (`npm test`) not yet run on a Mac | the Mac was overloaded; only the llc link test meets MAC1 |
| iOS, tvOS, visionOS arm64; watchOS arm64_32 | By hand (reviewer, 2026-12-14, at 2e4cd52, Xcode 27.2): ios, tvos and xros arm64 and watchos arm64_32 compiled and linked against the SDKs; `npm run test:apple` not yet run. | the Mac was overloaded; no device or simulator runner |
| FreeBSD x86_64, NetBSD x86_64 | compiled and linked (`npm run test:cross`) | no VM runner in nixpkgs |
| OpenBSD x86_64 | compiled only | nixpkgs' OpenBSD cross wrapper cannot find `compiler_rt`, so linking fails |
| Cygwin x86_64 | not built | nixpkgs' cross newlib-cygwin 3.6.4 fails to build with gcc 16 |
| wasi (wasm32) | page and arena tests built and run under wasmtime (`npm run test:cross`) | |
| bare metal, hosted on Linux x86_64 | page and arena tests run on a linker-provided heap (`npm run test:cross`) | |
| bare metal, arm-none-eabi | page and arena tests compiled and linked (newlib, rdimon specs) | no board or emulator runner |
| DragonFly | not built | nixpkgs has no DragonFly cross toolchain |
| illumos, Solaris | not built | nixpkgs has no illumos or Solaris cross toolchain |

## Exit

| Function | Result |
| --- | --- |
| `_Noreturn void tsm_exit(int32_t status)` | exits the process with `status` (libc `exit`) |

## Condvar operations (CVI B)

`cv_posix.c` implements the operation interface on the POSIX targets (Linux, Apple OSes, the BSDs, illumos): read, write, accept, connect, timer and child-exit operations, each issued with a token, and a wait that returns (token, result) completions in arrival order (D232) into memory the caller provides; buffers stay runtime-owned raw memory (D185). Descriptors are set nonblocking; an operation runs at issue and completes then, or waits in `poll` and is attempted again when its descriptor is ready; timers use `CLOCK_MONOTONIC`, and the sleep's timeout is the earliest deadline; child exits arrive through a `SIGCHLD` self-pipe. In one wake-up, due timers complete first (deadline order, then issue order), then ready descriptors in issue order.

Its public C signatures wait on PT2a (the result type), so today the functions live in the internal header `src/cv.h` with an internal outcome record (token, value, errno). Windows (CV7), regular files and `getaddrinfo` (CV8) go through platform helper subpackages, not built yet; wasi and bare metal have no implementation yet. `hasCondvar(target)` in link.ts says which targets have one; the compiler raises D126's error when a program needs the loop on a target without one (CVa).

## Writes

`int32_t tsm_write(int32_t fd, const uint8_t *data, size_t length, size_t *written)` writes all `length` bytes to `fd`, in chunks of at most 1 GiB: macOS `write(2)` refuses more than `INT_MAX`, Linux shortens writes at `MAX_RW_COUNT` (0x7ffff000), and `WriteFile` takes a `DWORD`.

- `io_posix.c` (Linux, Apple OSes, the BSDs, illumos, wasi through wasi-libc, bare metal through newlib) calls libc `write`; a write interrupted by a signal (`EINTR`) is issued again.
- `io_windows.c` calls `WriteFile` on the descriptor's handle (`_get_osfhandle`): bytes go out unchanged (no text-mode translation), and a nonblocking pipe's short or zero-byte write is reported as Microsoft documents it rather than as the C runtime's error. A failed `WriteFile` becomes an errno through `os_error_windows.c`, which follows the C runtime's own mapping (`__acrt_errno_from_os_error` in the UCRT's `misc/errno.cpp`): the same table, `ERROR_WRITE_PROTECT` to `ERROR_SHARING_BUFFER_EXCEEDED` as `EACCES`, `ERROR_INVALID_STARTING_CODESEG` to `ERROR_INFLOOP_IN_RELOC_CHAIN` as `ENOEXEC`, anything else `EINVAL`.

A program calling the shim through LLVM IR passes `size_t` at the target's C width (i32 on wasm32); the intrinsic rows keep it i64 and the C-call lowering converts (D201).

| Result | Meaning |
| --- | --- |
| `0` | every byte was written |
| positive | a shim error: `TSM_ERROR_NO_PROGRESS` (1), a write that wrote no bytes for a non-empty request |
| negative | a negative `errno` (`-EBADF`, `-EFBIG`, ...) |

`*written` is always the number of bytes written before the result, so a partial write followed by an error reports both.

## Linking

`link()` in `packages/tsnc/src/link/link.ts` links one program object with the shim and the C runtime for a target through a clang driver (`clang`/`clang++` by default) with `--target=<triple>` and an optional `--sysroot` (D192). Nothing else is linked: libuv is gone (D231). A target that is not the driver's own needs a sysroot. Each target names its default linker, and a linker given to `link()` overrides it (LK1, rustc's model):

| Target | Default linker |
| --- | --- |
| windows-gnu (`<arch>-w64-windows-gnu`, `<arch>-w64-mingw32`) | `<arch>-w64-mingw32-ld` (`--ld-path`) |
| windows-msvc | lld (`-fuse-ld=lld`) |
| wasi, bare metal | lld |

A linker given as a program is passed with `--ld-path`, except on wasi, where clang's WebAssembly driver honours only `-fuse-ld`, so the program's absolute path (looked up on `PATH` when it is a bare name) is passed as `-fuse-ld`.
| every other OS | the driver's default |

The linker program comes with the target's toolchain, not from the dev shell's PATH.
