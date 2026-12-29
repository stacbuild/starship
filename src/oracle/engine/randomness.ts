import { Array, Option, String } from "effect";
const PRIME = 16_777_619;

const stream = { seed: 0, drawn: 0 };

export const seedOf = (text: string): number => {
  let seed = 2_166_136_261;
  for (let index = 0; index < text.length; index += 1) {
    seed = Math.imul(
      seed ^ Option.getOrElse(String.charCodeAt(index)(text), () => Number.NaN),
      PRIME,
    );
  }
  return seed;
};

const next = (): number => {
  stream.drawn = (stream.drawn + 1) | 0;
  const seed = (stream.seed + Math.imul(stream.drawn, 0x6d_2b_79_f5)) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
};

const hexDigit = (value: number): string => value.toString(16);

const drawUuid = (): `${string}-${string}-${string}-${string}-${string}` => {
  const digits = globalThis.Array.from({ length: 32 }, () => Math.floor(next() * 16));
  digits[12] = 4;
  digits[16] = ((digits[16] ?? 0) & 3) | 8;
  const text = Array.join(Array.map(digits, hexDigit), "");
  return `${String.slice(0, 8)(text)}-${String.slice(8, 12)(text)}-${String.slice(12, 16)(text)}-${String.slice(16, 20)(text)}-${String.slice(20)(text)}`;
};

const drawBytes = <Values extends ArrayBufferView | null>(array: Values): Values => {
  if (array !== null) {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(next() * 256);
    }
  }
  return array;
};

export const restartRandomness = (seed: number): void => {
  stream.seed = seed;
  stream.drawn = 0;
  Math.random = next;
};

export const seedRandomness = (text: string): void => {
  restartRandomness(seedOf(text));
  crypto.getRandomValues = drawBytes;
  crypto.randomUUID = drawUuid;
};

export const enterHistoryRandomness = (index: number): (() => void) => {
  const { seed, drawn } = stream;
  stream.seed = Math.imul(seed ^ index, PRIME);
  stream.drawn = 0;
  return () => {
    stream.seed = seed;
    stream.drawn = drawn;
  };
};
