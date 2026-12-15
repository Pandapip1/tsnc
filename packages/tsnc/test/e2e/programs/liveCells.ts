const { liveCellsAfterCollection } = require("tsnc:intrinsics");
const make = (n: number) => {
  const cell = { n };
  return cell.n + 1;
};
console.log(make(1) + make(2));
console.log(liveCellsAfterCollection() === 0n);
