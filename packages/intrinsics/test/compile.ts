import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { declarationFile } from "../src/declarations.js";
import type { IntrinsicDef } from "../src/def.js";

export const compile = async (table: readonly IntrinsicDef[], runtime: string): Promise<readonly string[]> => {
  const dir = await mkdtemp(join(tmpdir(), "tsnc-intrinsics-"));
  try {
    const files = [join(dir, "tsnc-intrinsics.d.ts"), join(dir, "runtime.ts")];
    await writeFile(files[0]!, declarationFile(table));
    await writeFile(files[1]!, runtime);
    const program = ts.createProgram(files, { strict: true, noEmit: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, types: [] });
    return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
  } finally {
    await rm(dir, { recursive: true });
  }
};

