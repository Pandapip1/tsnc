import llvm from "@designliquido/llvm-bindings";

llvm.InitializeAllTargetInfos();
llvm.InitializeAllTargets();
llvm.InitializeAllTargetMCs();
llvm.InitializeAllAsmPrinters();

export type Target = { readonly triple: string; readonly cpu: string; readonly features: string };

export const TRACKED_ADDRESS_SPACE = 64;

export type EhModel = { readonly k: "landingPads"; readonly personality: string } | { readonly k: "funclets" };

export const ehModel = (triple: string): EhModel => {
  const parsed = new llvm.Triple(triple);
  if (!parsed.isOSWindows()) return { k: "landingPads", personality: "__gxx_personality_v0" };
  return parsed.getEnvironment() === "msvc" ? { k: "funclets" } : { k: "landingPads", personality: "__gxx_personality_seh0" };
};

export const createTargetMachine = (target: Target): llvm.TargetMachine => {
  const found = llvm.TargetRegistry.lookupTarget(target.triple);
  if (found === null) throw new Error(`llvm emission: LLVM has no target for ${target.triple}`);
  return found.createTargetMachine(target.triple, target.cpu, target.features, llvm.Reloc.PIC_);
};

export const withNonIntegralTracked = (layout: string): string => {
  const parts = layout.split("-");
  const ni = parts.findIndex((p) => p.startsWith("ni:"));
  if (ni < 0) return [...parts, `ni:${TRACKED_ADDRESS_SPACE}`].join("-");
  const spaces = parts[ni]!.slice(3).split(":");
  return spaces.includes(String(TRACKED_ADDRESS_SPACE))
    ? layout
    : parts.map((p, i) => (i === ni ? `ni:${[...spaces, String(TRACKED_ADDRESS_SPACE)].join(":")}` : p)).join("-");
};
