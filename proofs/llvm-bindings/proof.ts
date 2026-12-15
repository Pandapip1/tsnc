import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import llvm from "@designliquido/llvm-bindings";

type Check = { readonly name: string; readonly ok: boolean; readonly detail: string };

type Host = { readonly triple: string; readonly cpu: string; readonly features: string };

type Program = {
  readonly name: string;
  readonly build: (context: llvm.LLVMContext, module: llvm.Module) => void;
  readonly passes: string | null;
  readonly linker: string;
  readonly stdout: string;
  readonly exitCode: number;
};

type ObjectFormat = "elf" | "macho" | "coff";

type CrossTarget = { readonly triple: string; readonly format: ObjectFormat };

type Run = { readonly status: number | null; readonly stdout: string; readonly stderr: string };

const outDir: string = join(import.meta.dirname, "out");

const crossTargets: readonly CrossTarget[] = [
  { triple: "x86_64-unknown-linux-gnu", format: "elf" },
  { triple: "aarch64-unknown-linux-gnu", format: "elf" },
  { triple: "x86_64-pc-windows-msvc", format: "coff" },
  { triple: "arm64-apple-macosx15.0.0", format: "macho" },
];

const disposeIterations: number = 1000;

const deploymentTarget = (): string => {
  const version: string | undefined = process.env["MACOSX_DEPLOYMENT_TARGET"];
  if (version === undefined || version === "") {
    throw new Error("MACOSX_DEPLOYMENT_TARGET is not set: run inside the nix dev shell, whose toolchain sets it (D175)");
  }
  return version;
};

const hostTriple = (): string => {
  const running: llvm.Triple = new llvm.Triple(llvm.sys.getProcessTriple());
  return running.isOSDarwin() ? `${running.getArch()}-apple-macosx${deploymentTarget()}` : running.str();
};

const host = (): Host => ({
  triple: hostTriple(),
  cpu: llvm.sys.getHostCPUName(),
  features: llvm.sys.getHostCPUFeatures(),
});

const targetMachine = (triple: string, cpu: string, features: string): llvm.TargetMachine => {
  const target: llvm.Target | null = llvm.TargetRegistry.lookupTarget(triple);
  if (target === null) {
    throw new Error(`no LLVM target for ${triple}`);
  }
  return target.createTargetMachine(triple, cpu, features, llvm.Reloc.PIC_);
};

const declare = (module: llvm.Module, name: string, result: llvm.Type, params: readonly llvm.Type[], isVarArg: boolean): llvm.FunctionCallee =>
  module.getOrInsertFunction(name, llvm.FunctionType.get(result, [...params], isVarArg));

const define = (module: llvm.Module, name: string, result: llvm.Type, params: readonly llvm.Type[]): llvm.Function =>
  llvm.Function.Create(llvm.FunctionType.get(result, [...params], false), llvm.Function.LinkageTypes.ExternalLinkage, name, module);

const block = (context: llvm.LLVMContext, fn: llvm.Function, name: string): llvm.BasicBlock => llvm.BasicBlock.Create(context, name, fn);

const buildHello = (context: llvm.LLVMContext, module: llvm.Module): void => {
  const builder: llvm.IRBuilder = new llvm.IRBuilder(context);
  const puts: llvm.FunctionCallee = declare(module, "puts", builder.getInt32Ty(), [builder.getPtrTy()], false);
  const main: llvm.Function = define(module, "main", builder.getInt32Ty(), []);
  builder.SetInsertPoint(block(context, main, "entry"));
  builder.CreateCall(puts, [builder.CreateGlobalString("hello from tsnc through llvm-bindings", "greeting", 0, module)]);
  builder.CreateRet(builder.getInt32(42));
};

// Itanium zero-cost exceptions: main invokes a function that throws an int through the C++ runtime and catches it.
const buildException = (context: llvm.LLVMContext, module: llvm.Module): void => {
  const builder: llvm.IRBuilder = new llvm.IRBuilder(context);
  const i32: llvm.IntegerType = builder.getInt32Ty();
  const ptr: llvm.PointerType = builder.getPtrTy();
  const voidTy: llvm.Type = builder.getVoidTy();
  const typeInfo: llvm.GlobalVariable = new llvm.GlobalVariable(module, ptr, true, llvm.Function.LinkageTypes.ExternalLinkage, null, "_ZTIi");
  const allocate: llvm.FunctionCallee = declare(module, "__cxa_allocate_exception", ptr, [builder.getInt64Ty()], false);
  const throwException: llvm.FunctionCallee = declare(module, "__cxa_throw", voidTy, [ptr, ptr, ptr], false);
  const beginCatch: llvm.FunctionCallee = declare(module, "__cxa_begin_catch", ptr, [ptr], false);
  const endCatch: llvm.FunctionCallee = declare(module, "__cxa_end_catch", voidTy, [], false);
  const personality: llvm.FunctionCallee = declare(module, "__gxx_personality_v0", i32, [], true);
  const printf: llvm.FunctionCallee = declare(module, "printf", i32, [ptr], true);
  const typeIdFor: llvm.Function = llvm.Intrinsic.getDeclaration(module, llvm.Intrinsic.eh_typeid_for, [ptr]);

  const thrower: llvm.Function = define(module, "thrower", voidTy, [i32]);
  builder.SetInsertPoint(block(context, thrower, "entry"));
  const exception: llvm.Value = builder.CreateCall(allocate, [builder.getInt64(4)], "exception");
  builder.CreateStore(thrower.getArg(0), exception);
  builder.CreateCall(throwException, [exception, typeInfo, llvm.ConstantPointerNull.get(ptr)]);
  builder.CreateUnreachable();

  const main: llvm.Function = define(module, "main", i32, []);
  main.setPersonalityFn(personality.getCallee() as llvm.Constant);
  const entry: llvm.BasicBlock = block(context, main, "entry");
  const normal: llvm.BasicBlock = block(context, main, "normal");
  const landing: llvm.BasicBlock = block(context, main, "landing");
  const handler: llvm.BasicBlock = block(context, main, "handler");
  const rethrow: llvm.BasicBlock = block(context, main, "rethrow");
  builder.SetInsertPoint(entry);
  builder.CreateInvoke(thrower, normal, landing, [builder.getInt32(7)]);
  builder.SetInsertPoint(normal);
  builder.CreateRet(builder.getInt32(0));
  builder.SetInsertPoint(landing);
  const pad: llvm.LandingPadInst = builder.CreateLandingPad(llvm.StructType.get(context, [ptr, i32]), 1, "pad");
  pad.addClause(typeInfo);
  const selector: llvm.Value = builder.CreateExtractValue(pad, [1], "selector");
  const matches: llvm.Value = builder.CreateICmpEQ(selector, builder.CreateCall(typeIdFor, [typeInfo], "typeId"), "matches");
  builder.CreateCondBr(matches, handler, rethrow);
  builder.SetInsertPoint(handler);
  const payload: llvm.Value = builder.CreateCall(beginCatch, [builder.CreateExtractValue(pad, [0], "exception")], "payload");
  const caught: llvm.Value = builder.CreateLoad(i32, payload, "caught");
  builder.CreateCall(printf, [builder.CreateGlobalString("caught %d\n", "format", 0, module), caught]);
  builder.CreateCall(endCatch, []);
  builder.CreateRet(builder.CreateAdd(caught, builder.getInt32(10)));
  builder.SetInsertPoint(rethrow);
  builder.CreateResume(pad);
};

// Switch-resumed coroutine lowered by LLVM's coroutine passes: counter(n) prints n, then n + 1 on each resume.
const buildCoroutine = (context: llvm.LLVMContext, module: llvm.Module): void => {
  const builder: llvm.IRBuilder = new llvm.IRBuilder(context);
  const i8: llvm.IntegerType = builder.getInt8Ty();
  const i32: llvm.IntegerType = builder.getInt32Ty();
  const ptr: llvm.PointerType = builder.getPtrTy();
  const voidTy: llvm.Type = builder.getVoidTy();
  const none: llvm.ConstantTokenNone = llvm.ConstantTokenNone.get(context);
  const nullPtr: llvm.ConstantPointerNull = llvm.ConstantPointerNull.get(ptr);
  const printf: llvm.FunctionCallee = declare(module, "printf", i32, [ptr], true);
  const malloc: llvm.FunctionCallee = declare(module, "malloc", ptr, [builder.getInt64Ty()], false);
  const free: llvm.FunctionCallee = declare(module, "free", voidTy, [ptr], false);
  const intrinsic = (id: number, types: readonly llvm.Type[]): llvm.Function => llvm.Intrinsic.getDeclaration(module, id, [...types]);
  const format: llvm.GlobalVariable = builder.CreateGlobalString("%d\n", "format", 0, module);

  const counter: llvm.Function = define(module, "counter", ptr, [i32]);
  counter.addFnAttr(llvm.Attribute.AttrKind.PresplitCoroutine);
  const entry: llvm.BasicBlock = block(context, counter, "entry");
  const loop: llvm.BasicBlock = block(context, counter, "loop");
  const resume: llvm.BasicBlock = block(context, counter, "resume");
  const cleanup: llvm.BasicBlock = block(context, counter, "cleanup");
  const suspend: llvm.BasicBlock = block(context, counter, "suspend");
  builder.SetInsertPoint(entry);
  const id: llvm.Value = builder.CreateCall(intrinsic(llvm.Intrinsic.coro_id, []), [builder.getInt32(0), nullPtr, nullPtr, nullPtr], "id");
  const size: llvm.Value = builder.CreateCall(intrinsic(llvm.Intrinsic.coro_size, [builder.getInt64Ty()]), [], "size");
  const frame: llvm.Value = builder.CreateCall(malloc, [size], "frame");
  const handle: llvm.Value = builder.CreateCall(intrinsic(llvm.Intrinsic.coro_begin, []), [id, frame], "handle");
  builder.CreateBr(loop);
  builder.SetInsertPoint(loop);
  const value: llvm.PHINode = builder.CreatePHI(i32, 2, "value");
  builder.CreateCall(printf, [format, value]);
  const state: llvm.Value = builder.CreateCall(intrinsic(llvm.Intrinsic.coro_suspend, []), [none, builder.getFalse()], "state");
  const dispatch: llvm.SwitchInst = builder.CreateSwitch(state, suspend, 2);
  dispatch.addCase(llvm.ConstantInt.get(i8, 0), resume);
  dispatch.addCase(llvm.ConstantInt.get(i8, 1), cleanup);
  builder.SetInsertPoint(resume);
  const next: llvm.Value = builder.CreateAdd(value, builder.getInt32(1), "next");
  builder.CreateBr(loop);
  value.addIncoming(counter.getArg(0), entry);
  value.addIncoming(next, resume);
  builder.SetInsertPoint(cleanup);
  builder.CreateCall(free, [builder.CreateCall(intrinsic(llvm.Intrinsic.coro_free, []), [id, handle], "memory")]);
  builder.CreateBr(suspend);
  builder.SetInsertPoint(suspend);
  builder.CreateCall(intrinsic(llvm.Intrinsic.coro_end, []), [handle, builder.getFalse(), none]);
  builder.CreateRet(handle);

  const main: llvm.Function = define(module, "main", i32, []);
  builder.SetInsertPoint(block(context, main, "entry"));
  const coroutine: llvm.Value = builder.CreateCall(counter, [builder.getInt32(10)], "coroutine");
  builder.CreateCall(intrinsic(llvm.Intrinsic.coro_resume, []), [coroutine]);
  builder.CreateCall(intrinsic(llvm.Intrinsic.coro_resume, []), [coroutine]);
  builder.CreateCall(intrinsic(llvm.Intrinsic.coro_destroy, []), [coroutine]);
  builder.CreateRet(builder.getInt32(3));
};

const programs: readonly Program[] = [
  { name: "hello", build: buildHello, passes: null, linker: "cc", stdout: "hello from tsnc through llvm-bindings\n", exitCode: 42 },
  { name: "exception", build: buildException, passes: null, linker: "c++", stdout: "caught 7\n", exitCode: 17 },
  { name: "coroutine", build: buildCoroutine, passes: "default<O0>", linker: "cc", stdout: "10\n11\n12\n", exitCode: 3 },
];

const run = (command: string, args: readonly string[]): Run => {
  const result = spawnSync(command, [...args], { encoding: "utf8" });
  if (result.error !== undefined) {
    throw result.error;
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

const nativeChecks = (target: Host, program: Program): readonly Check[] => {
  using context: llvm.LLVMContext = new llvm.LLVMContext();
  using machine: llvm.TargetMachine = targetMachine(target.triple, target.cpu, target.features);
  using module: llvm.Module = new llvm.Module(program.name, context);
  module.setTargetTriple(target.triple);
  module.setDataLayout(machine.createDataLayout());
  program.build(context, module);
  const broken: boolean = llvm.verifyModule(module);
  if (program.passes !== null) {
    llvm.runPasses(module, program.passes, machine);
  }
  const brokenAfterPasses: boolean = llvm.verifyModule(module);
  const assembly: Buffer = machine.emitToBuffer(module, llvm.CodeGenFileType.Assembly);
  const object: Buffer = machine.emitToBuffer(module, llvm.CodeGenFileType.Object);
  const objectPath: string = join(outDir, `${program.name}.o`);
  const exePath: string = join(outDir, program.name);
  writeFileSync(join(outDir, `${program.name}.ll`), module.print());
  writeFileSync(join(outDir, `${program.name}.s`), assembly);
  writeFileSync(objectPath, object);
  const link: Run = run(program.linker, ["-o", exePath, objectPath]);
  const result: Run = link.status === 0 ? run(exePath, []) : { status: null, stdout: "", stderr: "not linked" };
  return [
    { name: `${program.name}: verify`, ok: !broken && !brokenAfterPasses, detail: program.passes === null ? "valid" : `valid before and after ${program.passes}` },
    { name: `${program.name}: emit`, ok: object.length > 0 && assembly.length > 0, detail: `object ${object.length} bytes, assembly ${assembly.length} bytes` },
    { name: `${program.name}: link with ${program.linker}`, ok: link.status === 0 && link.stderr === "", detail: `status ${link.status}${link.stderr === "" ? "" : `, stderr ${link.stderr.trim()}`}` },
    { name: `${program.name}: stdout`, ok: result.stdout === program.stdout, detail: JSON.stringify(result.stdout) },
    { name: `${program.name}: exit code`, ok: result.status === program.exitCode, detail: `${result.status}, expected ${program.exitCode}` },
  ];
};

const magics: Readonly<Record<ObjectFormat, readonly number[]>> = {
  elf: [0x7f, 0x45, 0x4c, 0x46],
  macho: [0xcf, 0xfa, 0xed, 0xfe],
  coff: [0x64, 0x86],
};

const startsWith = (bytes: Buffer, magic: readonly number[]): boolean =>
  magic.every((byte: number, index: number): boolean => bytes[index] === byte);

const crossCheck = (cross: CrossTarget): Check => {
  const triple: llvm.Triple = new llvm.Triple(cross.triple);
  using context: llvm.LLVMContext = new llvm.LLVMContext();
  using machine: llvm.TargetMachine = targetMachine(cross.triple, "generic", "");
  using module: llvm.Module = new llvm.Module("cross", context);
  module.setTargetTriple(cross.triple);
  module.setDataLayout(machine.createDataLayout());
  buildHello(context, module);
  const object: Buffer = machine.emitToBuffer(module, llvm.CodeGenFileType.Object);
  return {
    name: `cross object ${cross.triple}`,
    ok: !llvm.verifyModule(module) && triple.getObjectFormat() === cross.format && startsWith(object, magics[cross.format]),
    detail: `Triple says ${triple.getArch()} ${triple.getOS()} ${triple.getObjectFormat()}, ${object.length} bytes, magic ${object.subarray(0, 4).toString("hex")}`,
  };
};

// eval path: ORC JIT inside the running process; square() calls strlen from the host process.
const jitCheck = (): Check => {
  using jit: llvm.LLJIT = new llvm.LLJIT();
  using context: llvm.LLVMContext = new llvm.LLVMContext();
  using module: llvm.Module = new llvm.Module("jit", context);
  module.setTargetTriple(jit.getTargetTriple());
  module.setDataLayout(jit.getDataLayoutStr());
  const builder: llvm.IRBuilder = new llvm.IRBuilder(context);
  const i32: llvm.IntegerType = builder.getInt32Ty();
  const strlen: llvm.FunctionCallee = declare(module, "strlen", builder.getInt64Ty(), [builder.getPtrTy()], false);
  const square: llvm.Function = define(module, "square", i32, [i32]);
  builder.SetInsertPoint(block(context, square, "entry"));
  const length: llvm.Value = builder.CreateTrunc(builder.CreateCall(strlen, [builder.CreateGlobalString("eval", "text", 0, module)]), i32);
  builder.CreateRet(builder.CreateAdd(builder.CreateMul(square.getArg(0), square.getArg(0)), length));
  jit.addModule(module);
  const result: number = jit.runAsIntFunction("square", 12);
  return { name: "jit: square(12) + strlen(\"eval\") through ORC LLJIT", ok: result === 148, detail: `${result}, expected 148, square at 0x${jit.lookup("square").toString(16)}` };
};

const collectGarbage = (): void => {
  const gc: (() => void) | undefined = globalThis.gc;
  if (gc === undefined) {
    throw new Error("run with node --expose-gc");
  }
  gc();
  gc();
};

const buildAndDispose = (machine: llvm.TargetMachine, index: number): void => {
  using context: llvm.LLVMContext = new llvm.LLVMContext();
  using module: llvm.Module = new llvm.Module(`dispose${index}`, context);
  module.setDataLayout(machine.createDataLayout());
  buildHello(context, module);
  machine.emitToBuffer(module, llvm.CodeGenFileType.Object);
};

const disposeLoop = (target: Host): void => {
  using machine: llvm.TargetMachine = targetMachine(target.triple, target.cpu, target.features);
  Array.from({ length: disposeIterations }, (_: unknown, index: number): number => index).forEach((index: number): void => {
    buildAndDispose(machine, index);
  });
};

const liveObjectsCheck = (target: Host): Check => {
  disposeLoop(target);
  collectGarbage();
  const live: readonly (readonly [string, number])[] = Object.entries(llvm.getLiveObjectCounts());
  const remaining: readonly (readonly [string, number])[] = live.filter(([, count]: readonly [string, number]): boolean => count !== 0);
  return {
    name: `no live LLVM objects after every check and ${disposeIterations} contexts and modules built, emitted and disposed, then garbage collection`,
    ok: remaining.length === 0,
    detail: remaining.length === 0 ? `all ${live.length} counts are 0` : remaining.map(([kind, count]: readonly [string, number]): string => `${kind} ${count}`).join(", "),
  };
};

const report = (checks: readonly Check[]): boolean => {
  checks.forEach((check: Check): void => {
    console.log(`${check.ok ? "PASS" : "FAIL"} ${check.name}: ${check.detail}`);
  });
  return checks.every((check: Check): boolean => check.ok);
};

mkdirSync(outDir, { recursive: true });
llvm.InitializeAllTargetInfos();
llvm.InitializeAllTargets();
llvm.InitializeAllTargetMCs();
llvm.InitializeAllAsmPrinters();
const target: Host = host();
const passed: boolean = report([
  { name: "llvm version", ok: llvm.config.LLVM_VERSION_MAJOR >= 23, detail: llvm.config.LLVM_VERSION_STRING },
  { name: "host", ok: target.triple !== "" && target.cpu !== "", detail: `${target.triple}, cpu ${target.cpu}` },
  ...programs.flatMap((program: Program): readonly Check[] => nativeChecks(target, program)),
  ...crossTargets.map(crossCheck),
  jitCheck(),
  liveObjectsCheck(target),
]);
process.exitCode = passed ? 0 : 1;
