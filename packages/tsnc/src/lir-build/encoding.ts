import { DOUBLE_OFFSET, NUMBER_TAG } from "tsnc-intrinsics/def";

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
