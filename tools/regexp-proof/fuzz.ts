import { parsePatternErrors } from "../../packages/tsnc/dist/src/early-errors/regexp/index.js";
import { hostVerdict } from "./corpus.ts";

const [countArgument, seedArgument] = process.argv.slice(2);
if (countArgument === undefined || seedArgument === undefined) throw new Error("usage: node tools/regexp-proof/fuzz.ts <count> <seed>");

const pieces: readonly string[] = [
  "(", ")", "[", "]", "{", "}", "|", "^", "$", "\\", ".", "*", "+", "?", "-", "--", "&&", ",", "!", "=", "<", ">", ":",
  "(?", "(?<", "(?<a>", "(?<b>", "\\k<a>", "\\k", "d", "D", "b", "B", "k", "p{L}", "p{RGI_Emoji}", "P{Lu}", "q{", "u",
  "c", "x", "0", "1", "2", "3", "4", "8", "9", "a", "A", "i", "m", "s", "_", "/", "u{1F600}", "uD83D", "\\uDE00", "x4",
  "{1}", "{2,1}", "{1,}", "😀", " ", "#", "##", "~",
];

const flagSets: readonly string[] = ["", "u", "v"];

const next = (seed: number): number => (seed * 1103515245 + 12345) % 2147483648;

type State = { readonly seed: number; readonly total: number; readonly disagree: number; readonly disagreements: ReadonlyMap<string, string> };

const pattern = (seed: number): { readonly body: string; readonly seed: number } => {
  const lengthSeed = next(seed);
  const length = 1 + (lengthSeed % 8);
  return Array.from({ length }).reduce<{ readonly body: string; readonly seed: number }>(
    (built) => {
      const pieceSeed = next(built.seed);
      return { body: built.body + (pieces[pieceSeed % pieces.length] ?? ""), seed: pieceSeed };
    },
    { body: "", seed: lengthSeed },
  );
};

const step = (state: State): State => {
  const { body, seed } = pattern(state.seed);
  const disagreements = new Map(state.disagreements);
  let disagree = state.disagree;
  for (const flags of flagSets) {
    const host = hostVerdict(body, flags);
    const ours = parsePatternErrors(body, flags === "u", flags === "v");
    if (host.valid === (ours.length === 0)) continue;
    disagree += 1;
    const key = `${flags}|${host.detail}|${ours.map((error) => error.message).join(";") || "ok"}`;
    const known = disagreements.get(key);
    if (known === undefined || known.length > body.length) disagreements.set(key, body);
  }
  return { seed, total: state.total + flagSets.length, disagree, disagreements };
};

const run = (count: number, start: State): State => {
  let state = start;
  for (let index = 0; index < count; index += 1) state = step(state);
  return state;
};

const final = run(Number(countArgument), { seed: Number(seedArgument), total: 0, disagree: 0, disagreements: new Map() });

process.stdout.write(`${JSON.stringify({ node: process.version, unicode: process.versions.unicode, total: final.total, disagree: final.disagree, kinds: final.disagreements.size })}\n`);
process.stdout.write([...final.disagreements].map(([key, body]) => `${JSON.stringify(body)} ${key}`).join("\n") + (final.disagreements.size > 0 ? "\n" : ""));
process.exitCode = final.disagree > 0 ? 1 : 0;
