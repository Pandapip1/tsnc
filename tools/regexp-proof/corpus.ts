import { execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export const walk = (dir: string, keep: (name: string) => boolean): readonly string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path, keep) : keep(name) ? [path] : [];
  });

export type Verdict = { readonly valid: boolean; readonly detail: string };

export const hostVerdict = (body: string, flags: string): Verdict => {
  try {
    new RegExp(body, flags);
    return { valid: true, detail: "ok" };
  } catch (failure) {
    return { valid: false, detail: failure instanceof Error ? failure.message : String(failure) };
  }
};

export const suiteRevision = (suite: string): string => execFileSync("git", ["-C", suite, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
