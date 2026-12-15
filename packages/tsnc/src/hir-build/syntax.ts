import type { BinOp, FuncKind, HType, MachineIntType, UnaryOp } from "../ir/hir.js";
import type { BindingId, FuncId, Span } from "../ir/skeleton.js";
import type { CellKind, IntrinsicDef, MachineType } from "../ir/tables.js";

export type Ty =
  | { readonly k: "js" }
  | { readonly k: "machine"; readonly m: MachineType }
  | { readonly k: "cell"; readonly kinds: readonly CellKind[] };

export type Key =
  | { readonly k: "name"; readonly s: string }
  | { readonly k: "index"; readonly i: number }
  | { readonly k: "value"; readonly v: Expr };

export type Callee =
  | { readonly k: "plain"; readonly fn: Expr }
  | { readonly k: "method"; readonly obj: Expr; readonly key: Key; readonly span: Span; readonly hint: HType | null };

export type Expr =
  | { readonly k: "number"; readonly value: number; readonly span: Span }
  | { readonly k: "string"; readonly value: string; readonly span: Span }
  | { readonly k: "bool"; readonly value: boolean; readonly span: Span }
  | { readonly k: "null"; readonly span: Span }
  | { readonly k: "machineInt"; readonly m: MachineIntType; readonly v: bigint; readonly span: Span }
  | { readonly k: "read"; readonly binding: BindingId; readonly ty: Ty; readonly span: Span }
  | { readonly k: "lexRead"; readonly binding: BindingId; readonly name: string; readonly span: Span; readonly hint: HType | null }
  | { readonly k: "boxRead"; readonly binding: BindingId; readonly name: string; readonly span: Span; readonly hint: HType | null }
  | { readonly k: "global"; readonly name: string; readonly typeofContext: boolean; readonly span: Span; readonly hint: HType | null }
  | { readonly k: "unary"; readonly o: UnaryOp; readonly a: Expr; readonly span: Span; readonly hint: HType | null }
  | { readonly k: "binary"; readonly o: BinOp; readonly a: Expr; readonly b: Expr; readonly span: Span; readonly hint: HType | null }
  | { readonly k: "getProp"; readonly obj: Expr; readonly key: Key; readonly span: Span; readonly hint: HType | null }
  | { readonly k: "call"; readonly callee: Callee; readonly args: readonly Expr[]; readonly span: Span; readonly hint: HType | null }
  | { readonly k: "intrinsic"; readonly def: IntrinsicDef; readonly args: readonly Expr[]; readonly span: Span }
  | { readonly k: "callDirect"; readonly func: FuncId; readonly args: readonly Expr[]; readonly span: Span }
  | { readonly k: "assign"; readonly binding: BindingId; readonly value: Expr; readonly span: Span }
  | { readonly k: "lexWrite"; readonly binding: BindingId; readonly name: string; readonly value: Expr; readonly span: Span; readonly hint: HType | null }
  | { readonly k: "boxWrite"; readonly binding: BindingId; readonly value: Expr; readonly span: Span };

export type Stmt =
  | { readonly k: "expr"; readonly e: Expr }
  | { readonly k: "let"; readonly binding: BindingId; readonly ty: Ty; readonly init: Expr | null; readonly span: Span }
  | { readonly k: "lexInit"; readonly binding: BindingId; readonly init: Expr | null; readonly span: Span }
  | { readonly k: "if"; readonly test: Expr; readonly then: readonly Stmt[]; readonly else: readonly Stmt[] }
  | { readonly k: "while"; readonly test: Expr; readonly body: readonly Stmt[] }
  | {
      readonly k: "for";
      readonly init: readonly Stmt[];
      readonly test: Expr | null;
      readonly update: Expr | null;
      readonly body: readonly Stmt[];
    }
  | { readonly k: "return"; readonly value: Expr | null; readonly span: Span }
  | { readonly k: "tailCall"; readonly call: Expr & { readonly k: "call" } }
  | { readonly k: "noReturn"; readonly call: Expr & { readonly k: "intrinsic" } }
  | { readonly k: "break" }
  | { readonly k: "continue" };

export type Hoisted = { readonly func: FuncId; readonly binding: BindingId; readonly span: Span };

export type GlobalName =
  | { readonly kind: "function"; readonly name: string; readonly fn: FuncId }
  | { readonly kind: "let" | "const"; readonly name: string };

export type Prologue = {
  readonly boxes: readonly BindingId[];
  readonly hoisted: readonly Hoisted[];
  readonly globals: readonly GlobalName[] | null;
  readonly span: Span;
};

export type Signature = { readonly k: "js" } | { readonly k: "direct"; readonly params: readonly Ty[]; readonly result: Ty | null };

export type FuncSyntax = {
  readonly id: FuncId;
  readonly name: string;
  readonly kind: FuncKind;
  readonly signature: Signature;
  readonly captures: readonly BindingId[];
  readonly params: readonly BindingId[];
  readonly prologue: Prologue;
  readonly body: readonly Stmt[];
  readonly span: Span;
};
