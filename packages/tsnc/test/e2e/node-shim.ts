import { registerHooks } from "node:module";
import { MODULE_NAME } from "tsnc-intrinsics/declarations";
import { NODE_TEST_RUNTIME } from "tsnc-intrinsics/node";

const SHIM_URL = "tsnc-e2e-shim:intrinsics";

const constantSource = (name: string, value: unknown): string => {
  if (typeof value !== "bigint") throw new TypeError(`the Node build of ${name} must return a bigint constant`);
  return `exports.${name} = () => ${value}n;`;
};

const shimSource = [...NODE_TEST_RUNTIME].map(([name, fn]) => constantSource(name, fn())).join("\n");

registerHooks({
  resolve: (specifier, context, next) =>
    specifier === MODULE_NAME ? { url: SHIM_URL, format: "commonjs", shortCircuit: true } : next(specifier, context),
  load: (url, context, next) =>
    url === SHIM_URL ? { format: "commonjs", source: shimSource, shortCircuit: true } : next(url, context),
});
