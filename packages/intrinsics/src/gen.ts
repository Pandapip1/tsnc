import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { declarationFile } from "./declarations.js";
import { INTRINSICS } from "./table.js";

const out = resolve(process.argv[2] ?? resolve(import.meta.dirname, "..", "tsnc-intrinsics.d.ts"));
await mkdir(dirname(out), { recursive: true });
await writeFile(out, declarationFile(INTRINSICS));
