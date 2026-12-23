const seedOf = (text: string): number => {
  let seed = 2_166_136_261;
  for (let index = 0; index < text.length; index += 1) {
    seed = Math.imul(seed ^ text.charCodeAt(index), 16_777_619);
  }
  return seed;
};

const randomFrom = (text: string): (() => number) => {
  let seed = seedOf(text);
  return () => {
    seed = (seed + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const hexDigit = (value: number): string => value.toString(16);

const uuidFrom = (next: () => number): `${string}-${string}-${string}-${string}-${string}` => {
  const digits = Array.from({ length: 32 }, () => Math.floor(next() * 16));
  digits[12] = 4;
  digits[16] = ((digits[16] ?? 0) & 3) | 8;
  const text = digits.map(hexDigit).join("");
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
};

export const seedRandomness = (text: string): void => {
  const next = randomFrom(text);
  Math.random = next;
  crypto.getRandomValues = (array) => {
    if (ArrayBuffer.isView(array)) {
      const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      for (let index = 0; index < bytes.length; index += 1) {
        bytes[index] = Math.floor(next() * 256);
      }
    }
    return array;
  };
  crypto.randomUUID = () => uuidFrom(next);
};
