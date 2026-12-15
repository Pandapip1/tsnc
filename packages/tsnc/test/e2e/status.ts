import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, pathsIn, programs } from "./runner.js";
import { statusLine } from "./statusLine.js";

const work = await mkdtemp(join(tmpdir(), "tsnc-e2e-status-"));
try {
  const paths = pathsIn(work);
  console.log(statusLine(programs().map((program) => check(paths, program))));
} finally {
  await rm(work, { recursive: true, force: true });
}
