const NUMBER_TAG = 0xfffe_0000_0000_0000n;
const DOUBLE_OFFSET = 0x0002_0000_0000_0000n;

export const EMPTY_BITS = 0x0n;
export const NULL_BITS = 0x2n;
export const FALSE_BITS = 0x6n;
export const TRUE_BITS = 0x7n;
export const UNDEFINED_BITS = 0xan;

const doubleOf = (bits: bigint): number => {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, bits);
  return view.getFloat64(0);
};

const isInt32 = (d: number): boolean => Number.isInteger(d) && d >= -0x8000_0000 && d <= 0x7fff_ffff && !Object.is(d, -0);

const bitsOf = (d: number): bigint => {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, d);
  return view.getBigUint64(0);
};

export const numberValueBits = (d: number): bigint => (isInt32(d) ? NUMBER_TAG | BigInt.asUintN(32, BigInt(d)) : bitsOf(d) + DOUBLE_OFFSET);

export const numberBits = (bits: bigint): bigint => numberValueBits(doubleOf(bits));
