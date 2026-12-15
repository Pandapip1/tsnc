/*
How LIR-to-LLVM emission can break, and what this file checks:
- the module fails LLVM's verifier, or an object cannot be made for one of the targets (x86_64 linux, aarch64 linux,
  x86_64 windows-gnu, arm64 macOS; wasm32 waits on the WA1 fork work);
- the non-integral tracked space (D63) is gone before codegen, or still there at codegen, which LLVM rejects (DL2):
  the verified IR carries ni:64 and the same module then compiles;
- a value encoding is wrong (ir.md 3.1: the tag tests on fixed words, boxing round trips, NaN canonicalisation,
  spec-exact ToInt32), which only running the code shows;
- edges that pass different arguments to one block lose an argument, so the switch test sends three cases to one block;
- the landing pad, personality, calling conventions, tracked address space and IC data differ from ir.md 6.2 and
  13.1 to 13.4 (golden IR);
- the emitter leaves LLVM objects alive (D229: counted through the binding after garbage collection).
*/
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import llvm from "@designliquido/llvm-bindings";
import { INTRINSICS } from "tsnc-intrinsics/table";
import { parseLir, verifyLirCountedModule } from "../src/ir/index.js";
import { emitIr, emitObject } from "../src/llvm/index.js";
import type { EmitInput, Target } from "../src/llvm/index.js";

const fixtures = join(import.meta.dirname, "..", "..", "test", "llvm");

const header = (extra: { readonly icSites?: string; readonly layouts?: string; readonly runtimeFns?: string; readonly externals?: string }): string => `lir
strings [s"emit.ts", s"app", s"1.0.0", s"rt_may_throw", s"rt_quiet"]
files [(id=file0 path=s"emit.ts" importsIntrinsics=true package=s"app" version=s"1.0.0")]
shapes []
icSites [${extra.icSites ?? ""}]
layouts [${extra.layouts ?? ""}]
staticCells []
runtimeFns [${extra.runtimeFns ?? ""}]
externals [${extra.externals ?? ""}]
resumePoints []
`;

const sp = " @0:0..1";

const func = (id: number, name: string, linkage: string, sig: string, kind: string, body: string): string => `
func fn${id} name=(mangled="${name}") linkage=${linkage} sig=${sig} kind=${kind} span=@0:0..1 {
${body}
}
`;

const exportC = (id: number, name: string, params: readonly string[], ret: string, body: string): string =>
  func(id, name, "exportC", `(params=[${params.map((p) => `(ty=${p} conv=borrowed)`).join(", ")}] ret=(ty=${ret} conv=owned))`, "plain", body);

const tagNames = ["int32", "double", "number", "cell", "undefined", "null", "undefinedOrNull", "bool", "empty"] as const;

const tagsBody = (param: string, box: string | null): string => {
  const lines: string[] = [`b0(%0: ${param}): normal`];
  const subject = box === null ? 0 : 1;
  if (box !== null) lines.push(`  %1 = ${box} %0${sp}`);
  let next = subject + 1;
  lines.push(`  %${next} = int i32, 0${sp}`);
  let acc = next;
  next += 1;
  tagNames.forEach((name, bit) => {
    const t = next;
    lines.push(`  %${t} = tagTest %${subject}, ${name}${sp}`);
    lines.push(`  %${t + 1} = conv zext, %${t} to=i32${sp}`);
    lines.push(`  %${t + 2} = int i32, ${bit}${sp}`);
    lines.push(`  %${t + 3} = iarith shl, %${t + 1}, %${t + 2}${sp}`);
    lines.push(`  %${t + 4} = iarith or, %${acc}, %${t + 3}${sp}`);
    acc = t + 4;
    next = t + 5;
  });
  lines.push(`  return %${acc}`);
  return lines.join("\n");
};

const nextId = (text: string): number => Math.max(...[...text.matchAll(/%(\d+)/g)].map((m) => Number(m[1]))) + 1;

const withFallback = (head: string, fallback: string): string => {
  const id = nextId(head);
  return `${head}\nb2(): normal\n  %${id} = ${fallback}${sp}\n  return %${id}`;
};

const unboxBody = (param: string, test: string, unbox: string, after: string, fallback: string): string =>
  withFallback(
    `b0(%0: ${param}): normal
  %1 = tagTest %0, ${test}${sp}
  branch %1, b1(), b2(), none
b1(): normal
  %2 = ${unbox} %0${sp}
${after}`,
    fallback,
  );

const boxedBody = (param: string, box: string, test: string, unbox: string, after: string, fallback: string): string =>
  withFallback(
    `b0(%0: ${param}): normal
  %1 = ${box} %0${sp}
  %2 = tagTest %1, ${test}${sp}
  branch %2, b1(), b2(), none
b1(): normal
  %3 = ${unbox} %1${sp}
${after}`,
    fallback,
  );

const valuesProgram =
  header({ icSites: "(id=ic0 access=get key=none capacity=4 span=@0:0..1)" }) +
  exportC(0, "tsnc_tags", ["value"], "i32", tagsBody("value", null)) +
  exportC(1, "tsnc_box_int32_tags", ["i32"], "i32", tagsBody("i32", "boxInt32")) +
  exportC(2, "tsnc_box_f64_tags", ["f64"], "i32", tagsBody("f64", "boxF64")) +
  exportC(3, "tsnc_box_bool_tags", ["i1"], "i32", tagsBody("i1", "boxBool")) +
  exportC(4, "tsnc_unbox_int32", ["value"], "i32", unboxBody("value", "int32", "unboxInt32", "  return %2", "int i32, -7")) +
  exportC(5, "tsnc_unbox_f64", ["value"], "f64", unboxBody("value", "double", "unboxF64", "  return %2", "float f64, 0")) +
  exportC(
    6,
    "tsnc_roundtrip_f64",
    ["f64"],
    "i64",
    boxedBody("f64", "boxF64", "double", "unboxF64", `  %4 = conv bitcast, %3 to=i64${sp}\n  return %4`, "int i64, -1"),
  ) +
  exportC(7, "tsnc_roundtrip_int32", ["i32"], "i32", boxedBody("i32", "boxInt32", "int32", "unboxInt32", "  return %3", "int i32, -7")) +
  exportC(
    8,
    "tsnc_roundtrip_bool",
    ["i1"],
    "i32",
    boxedBody("i1", "boxBool", "bool", "unboxBool", `  %4 = conv zext, %3 to=i32${sp}\n  return %4`, "int i32, -7"),
  ) +
  exportC(9, "tsnc_to_int32", ["f64"], "i32", `b0(%0: f64): normal\n  %1 = conv toInt32, %0 to=i32${sp}\n  return %1`) +
  exportC(
    10,
    "tsnc_add_overflows",
    ["i32", "i32"],
    "i32",
    `b0(%0: i32, %1: i32): normal
  %2 = iarithOvf sadd, %0, %1${sp}
  %3 = extract %2, 1${sp}
  %4 = conv zext, %3 to=i32${sp}
  return %4`,
  ) +
  exportC(
    11,
    "tsnc_switch",
    ["i32"],
    "i32",
    `b0(%0: i32): normal
  %1 = int i32, 10${sp}
  %2 = int i32, 20${sp}
  %3 = int i32, 30${sp}
  switchInt %0 cases=[(v=1 edge=b1(%1)), (v=2 edge=b1(%2))] dflt=b1(%3)
b1(%4: i32): normal
  return %4`,
  ) +
  exportC(12, "tsnc_ic_slot", [], "i32", `b0(): normal\n  %0 = icRead ic0, 0, slot${sp}\n  return %0`);

const unwindProgram =
  header({
    icSites: "(id=ic0 access=get key=none capacity=4 span=@0:0..1)",
    layouts: "(id=layout0 kind=stackObject fields=[(ty=i64 offset=0), (ty=f64 offset=8)] tail=none)",
    runtimeFns:
      '(id=rt0 name=s"rt_may_throw" sig=(params=[(ty=value conv=borrowed)] ret=(ty=value conv=owned)) mayThrow=true mayCallJs=false allocates=false reads=false writes=false), (id=rt1 name=s"rt_quiet" sig=(params=[(ty=raw conv=borrowed)] ret=none) mayThrow=false mayCallJs=false allocates=false reads=false writes=false)',
    externals: '(sym=(mangled="puts") sig=(params=[(ty=raw conv=borrowed)] ret=(ty=i32 conv=owned)) mayThrow=false)',
  }) +
  func(
    0,
    "_ZN3app4emit5run.direct.0Ev",
    "internal",
    "(params=[(ty=value conv=borrowed), (ty=raw conv=borrowed)] ret=(ty=value conv=owned))",
    "plain",
    `b0(%0: value, %1: raw): normal
  %2 = allocStack layout0${sp}
  %3 = loadField %2, layout0, 1${sp}
  %4 = fcmp uno, %3, %3${sp}
  %5 = loadRaw %1, 8 ty=i64${sp}
  storeRaw %1, 16, %5${sp}
  %6 = icRead ic0, 3, shape${sp}
  callRuntimeNT rt1 args=[%6]${sp}
  invoke callee=external(sym=(mangled="puts")) args=[%1] normal=b1() unwind=none
b1(%7: i32): normal
  invoke callee=runtime(fn=rt0) args=[%0] normal=b2() unwind=b3
b2(%8: value): normal
  return %8
b3(%9: exn): cleanup
  resume %9`,
  );

const input = (text: string): EmitInput => {
  const parsed = parseLir(text);
  const diagnostics = verifyLirCountedModule(parsed.module, { strings: parsed.strings, intrinsics: INTRINSICS });
  assert.deepEqual(diagnostics, []);
  return { strings: parsed.strings, module: parsed.module, intrinsics: INTRINSICS };
};

const emitIrOk = (text: string, target: Target): string => {
  const result = emitIr(input(text), target);
  assert.equal(result.kind, "ok", result.kind === "err" ? JSON.stringify(result.error) : "");
  return result.kind === "ok" ? result.value : "";
};

const emitOk = (text: string, target: Target): { readonly ir: string; readonly object: Buffer } => {
  const result = emitObject(input(text), target);
  assert.equal(result.kind, "ok", result.kind === "err" ? JSON.stringify(result.error) : "");
  return result.kind === "ok" ? result.value : { ir: "", object: Buffer.alloc(0) };
};

type Format = "elf" | "coff" | "macho";

const MAGIC: Readonly<Record<Format, string>> = { elf: "7f454c46", coff: "6486", macho: "cffaedfe" };

const crossTargets: readonly { readonly triple: string; readonly format: Format; readonly personality: string }[] = [
  { triple: "x86_64-unknown-linux-gnu", format: "elf", personality: "__gxx_personality_v0" },
  { triple: "aarch64-unknown-linux-gnu", format: "elf", personality: "__gxx_personality_v0" },
  { triple: "x86_64-w64-windows-gnu", format: "coff", personality: "__gxx_personality_seh0" },
  { triple: "arm64-apple-macosx15.0.0", format: "macho", personality: "__gxx_personality_v0" },
];

const hostTarget = (): Target => {
  const running = new llvm.Triple(llvm.sys.getProcessTriple());
  const version = process.env["MACOSX_DEPLOYMENT_TARGET"];
  if (running.isOSDarwin() && (version === undefined || version === "")) {
    throw new Error("MACOSX_DEPLOYMENT_TARGET is not set: run inside the nix dev shell, whose toolchain sets it (D175)");
  }
  const triple = running.isOSDarwin() ? `${running.getArch()}-apple-macosx${version}` : running.str();
  return { triple, cpu: llvm.sys.getHostCPUName(), features: llvm.sys.getHostCPUFeatures() };
};

describe("LLVM emission", () => {
  for (const target of crossTargets) {
    test(`verified IR, then an object, for ${target.triple}`, () => {
      for (const text of [valuesProgram, unwindProgram]) {
        const emitted = emitOk(text, { triple: target.triple, cpu: "generic", features: "" });
        assert.ok(emitted.ir.includes(`target triple = "${target.triple}"`));
        assert.ok(emitted.ir.includes("ni:64"), "the IR keeps D63's non-integral tracked space up to codegen");
        assert.equal(emitted.object.subarray(0, MAGIC[target.format].length / 2).toString("hex"), MAGIC[target.format]);
      }
      assert.ok(emitIrOk(unwindProgram, { triple: target.triple, cpu: "generic", features: "" }).includes(`personality ptr @${target.personality}`));
    });
  }

  test("golden IR: calling conventions, landing pads, IC data and the tracked address space (D156)", () => {
    const target: Target = { triple: "x86_64-unknown-linux-gnu", cpu: "generic", features: "" };
    assert.equal(emitIrOk(unwindProgram, target), readFileSync(join(fixtures, "unwind.ll"), "utf8"));
  });

  test("the emitted code runs: encodings, ToInt32, overflow and edges", () => {
    const target = hostTarget();
    const dir = mkdtempSync(join(tmpdir(), "tsnc-llvm-"));
    try {
      const object = join(dir, "values.o");
      const exe = join(dir, "values");
      writeFileSync(object, emitOk(valuesProgram, target).object);
      const link = spawnSync("cc", ["-o", exe, join(fixtures, "driver.c"), object], { encoding: "utf8" });
      assert.equal(link.status, 0, link.stderr);
      const run = spawnSync(exe, [], { encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(
        run.stdout,
        [
          "tags 100 060 080 080 050 008 005 006",
          "box_tags 005 006 006 080 080",
          "unbox 42 -1 1.5 0",
          "roundtrip_f64 3ff8000000000000 8000000000000000 7ff0000000000000 fff0000000000000 7ff8000000000000 7ff8000000000000",
          "roundtrip -2147483648 7 0 1",
          "to_int32 0 0 1 -1 -2147483648 -2147483648 2147483647 0 0 5 -1 0 2 -2 1661992960 0 0 0 0 0",
          "add_overflows 1 0",
          "switch 10 20 30",
          "ic_slot 0",
          "",
        ].join("\n"),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("no LLVM object stays alive after emission (D229)", () => {
    emitIrOk(valuesProgram, { triple: "x86_64-unknown-linux-gnu", cpu: "generic", features: "" });
    emitOk(unwindProgram, { triple: "x86_64-w64-windows-gnu", cpu: "generic", features: "" });
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    gc();
    gc();
    const live = Object.entries(llvm.getLiveObjectCounts()).filter(([, count]) => count !== 0);
    assert.deepEqual(live, []);
  });
});
