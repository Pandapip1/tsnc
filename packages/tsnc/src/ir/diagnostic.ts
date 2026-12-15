import type { BlockId, FrameStateId, FuncId, ValueId } from "./skeleton.js";

export type Where =
  | { readonly k: "func" }
  | { readonly k: "join"; readonly block: BlockId; readonly index: number }
  | { readonly k: "inst"; readonly block: BlockId; readonly index: number }
  | { readonly k: "term"; readonly block: BlockId }
  | { readonly k: "block"; readonly block: BlockId }
  | { readonly k: "frameState"; readonly state: FrameStateId };

export type HirWhy = {
  readonly H1: "order" | "tableId";
  readonly H2: "undefined" | "notDominated";
  readonly H3: "incomingCount" | "incomingFrom" | "incomingType" | "singlePred";
  readonly H4: "operandType" | "resultPresence" | "badRef" | "badType" | "constRange" | "neverFollow";
  readonly H5: "condType" | "caseNotConst" | "caseDuplicate";
  readonly H6: "handlerPhis" | "handlerStart" | "handlerIsEntry" | "handlerNormalEdge" | "caughtElsewhere";
  readonly H7: "handlerSees";
  readonly H8: "yieldKind" | "awaitKind" | "targetPhis" | "targetStart" | "targetIsHandler" | "resumedElsewhere";
  readonly H9: "tailCallKind" | "tailCallHandler";
  readonly H11: "badState" | "badResume" | "slotCount" | "slotUnavailable" | "badVirtual" | "afterLink" | "notCurrent" | "entryPoint" | "joinDisagree" | "badOrigin";
  readonly H12: "outerCycle" | "outerFunc" | "callResultCount" | "outerResume";
  readonly H13: "machineIntoJs" | "cellIntoJs" | "notIntrinsicModule";
  readonly H14: "ssaBoxed" | "contractHome";
  readonly H15: "badFunc" | "captureCount";
  readonly H16: "unreachable" | "badBlock";
  readonly H17: "emptyOperand";
  readonly H20: "nanNotCanonical";
  readonly H21: "badString";
  readonly H24: "restrictedRow";
  readonly H25: "badWord" | "notIntrinsicModule";
};
export type HirRule = keyof HirWhy;

export type HirFuncDiagnostic = {
  readonly [R in HirRule]: {
    readonly rule: R;
    readonly why: HirWhy[R];
    readonly at: { readonly k: "func"; readonly func: FuncId; readonly where: Where };
    readonly values: readonly ValueId[];
  };
}[HirRule];

export type HirTable =
  | "files"
  | "bindings"
  | "shapes"
  | "icSites"
  | "envLayouts"
  | "evalContracts"
  | "assumptions"
  | "heapLocs";

export type HirModuleDiagnostic =
  | {
      readonly rule: "H21";
      readonly why: "badString";
      readonly at: { readonly k: "module"; readonly table: HirTable; readonly index: number };
      readonly values: readonly ValueId[];
    }
  | {
      readonly rule: "H25";
      readonly why: "tableId" | "badType" | "initRange" | "badWord" | "staticKind";
      readonly at: { readonly k: "module"; readonly table: "staticWords" | "bindings"; readonly index: number };
      readonly values: readonly ValueId[];
    };

export type HirDiagnostic = HirFuncDiagnostic | HirModuleDiagnostic;

export type LirWhy = {
  readonly L1: "order" | "entryParams";
  readonly L2: "undefined" | "notDominated";
  readonly L3: "argCount" | "argType";
  readonly L3a: "tupleUse" | "extractIndex";
  readonly L4: "operandType" | "operandCount" | "resultPresence" | "badRef" | "callForm" | "rcResult" | "constRange" | "neverFollow";
  readonly L5: "unproven" | "kindUnproven";
  readonly L6: "stackEscapes" | "stackAcrossSuspend";
  readonly L7: "entry" | "unwindTarget" | "exnParam" | "cleanupExit" | "catchExit" | "exnValueInNormal" | "catchRetOutside" | "resumeOutside";
  readonly L8: "suspendInHandler" | "tailCallInHandler";
  readonly L9: "suspendOutsideCoroutine";
  readonly L10: "ownedArgs" | "notGenericCallee" | "callerNotJsEntry";
  readonly L11: "notIntrinsicModule";
  readonly L12: "twinCaller" | "twinParams" | "twinResume" | "twinUnusedSlot";
  readonly L13: "consumedNotOwned" | "borrowInvalid" | "joinMismatch" | "leakAtExit" | "retainInvalid";
  readonly L14: "nanNotCanonical";
  readonly L15: "rcProducer";
  readonly L16: "storeRawRc";
};
export type LirRule = keyof LirWhy;

export type LirFuncDiagnostic = {
  readonly [R in LirRule]: {
    readonly rule: R;
    readonly why: LirWhy[R];
    readonly at: { readonly k: "func"; readonly func: FuncId; readonly where: Where };
    readonly values: readonly ValueId[];
  };
}[LirRule];

export type LirModuleDiagnostic =
  | {
      readonly rule: "L12";
      readonly why: "resumeSigOrder" | "resumeSigConflict";
      readonly at: { readonly k: "module"; readonly table: "resumePoints"; readonly index: number };
      readonly values: readonly ValueId[];
    }
  | {
      readonly rule: "L18";
      readonly why: "badString";
      readonly at: {
        readonly k: "module";
        readonly table: "files" | "shapes" | "icSites" | "staticCells" | "runtimeFns";
        readonly index: number;
      };
      readonly values: readonly ValueId[];
    }
  | {
      readonly rule: "L17";
      readonly why: "duplicateString" | "badRef" | "notString" | "notImmediate";
      readonly at: { readonly k: "module"; readonly table: "staticCells"; readonly index: number };
      readonly values: readonly ValueId[];
    };

export type LirDiagnostic = LirFuncDiagnostic | LirModuleDiagnostic;
