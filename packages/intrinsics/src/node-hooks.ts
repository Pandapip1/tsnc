import { registerHooks } from "node:module";
import { MODULE_NAME } from "./declarations.js";
import { INTRINSICS } from "./table.js";

const buildUrl = new URL("./node-env.js", import.meta.url).href;

export const intrinsicsModuleSource = (): string =>
  [
    `import { NODE_BUILD } from ${JSON.stringify(buildUrl)};`,
    ...INTRINSICS.map((d) => `export const ${d.name} = NODE_BUILD.intrinsics.get(${JSON.stringify(d.name)});`),
    "",
  ].join("\n");

registerHooks({
  resolve: (specifier, context, nextResolve) => (specifier === MODULE_NAME ? { url: MODULE_NAME, shortCircuit: true } : nextResolve(specifier, context)),
  load: (url, context, nextLoad) => (url === MODULE_NAME ? { format: "module", source: intrinsicsModuleSource(), shortCircuit: true } : nextLoad(url, context)),
});
