import { Array, Order } from "effect";
import { readFileSync, readdirSync, statSync } from "node:fs";

export const sha256 = (...parts: ReadonlyArray<string | Uint8Array>): string => {
  const hash = new Bun.CryptoHasher("sha256");
  for (const part of parts) {
    hash.update(part).update("\0");
  }
  return hash.digest("hex");
};

export const digestOf = (path: string): string => {
  try {
    return statSync(path).isDirectory()
      ? `directory ${sha256(...Array.sort(readdirSync(path), Order.String))}`
      : sha256(readFileSync(path));
  } catch {
    return "missing";
  }
};
