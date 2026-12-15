export const internal = (what: string): never => {
  throw new Error(`internal: ${what}`);
};
