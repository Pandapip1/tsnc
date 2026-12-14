import type ts from "typescript";

export type Clause = { readonly id: string; readonly title: string };

export type EarlyError = {
  readonly clause: Clause;
  readonly message: string;
  readonly start: number;
  readonly end: number;
};

export type { Goal } from "../goal.js";
import type { Goal } from "../goal.js";

export type Label = { readonly name: string; readonly iteration: boolean };

export type Context = {
  readonly file: ts.SourceFile;
  readonly goal: Goal;
  readonly strict: boolean;
  readonly yield: boolean;
  readonly await: boolean;
  readonly awaitToken: boolean;
  readonly return: boolean;
  readonly parameters: Clause | null;
  readonly superProperty: boolean;
  readonly superCall: boolean;
  readonly newTarget: boolean;
  readonly arguments: boolean;
  readonly labels: readonly Label[];
  readonly breakable: boolean;
  readonly continuable: boolean;
  readonly privateNames: ReadonlySet<string>;
  readonly enclosing: Clause;
};

export const clause = (id: string, title: string): Clause => ({ id, title });

export const error = (
  rule: Clause,
  file: ts.SourceFile,
  node: ts.Node,
  message: string,
): EarlyError => ({ clause: rule, message, start: node.getStart(file), end: node.getEnd() });
