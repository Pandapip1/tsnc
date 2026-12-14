export const swap = (text: string, from: string | RegExp, to: string): string => {
  const hit = typeof from === "string" ? text.includes(from) : new RegExp(from.source, from.flags.replace("g", "")).test(text);
  if (!hit) throw new Error(`swap: ${String(from)} matches nothing`);
  return text.replace(from, to);
};
