import { Array } from "effect";
import { describe, expect, test } from "bun:test";
import { installAesGcm } from "./aes-gcm.ts";

type Ciphering = Pick<SubtleCrypto, "decrypt" | "encrypt" | "importKey">;
type Uses = ReadonlyArray<"decrypt" | "encrypt">;

type Sealing = {
  readonly name: string;
  readonly iv: Uint8Array<ArrayBuffer> | ArrayBuffer;
  readonly additionalData?: Uint8Array<ArrayBuffer>;
  readonly tagLength?: number;
};

const { subtle } = crypto;
const BOTH: Uses = ["encrypt", "decrypt"];

const ciphering = (): Ciphering => ({
  decrypt: subtle.decrypt.bind(subtle),
  encrypt: subtle.encrypt.bind(subtle),
  importKey: subtle.importKey.bind(subtle),
});

const own = ciphering();
const fast = ciphering();
installAesGcm(fast);

const bytes = (length: number, first = 1): Uint8Array<ArrayBuffer> =>
  Uint8Array.from({ length }, (_, index) => (first + 7 * index) % 256);

const outcomeOf = async (work: Promise<ArrayBuffer>): Promise<string> => {
  try {
    return Buffer.from(await work).toString("hex");
  } catch (error) {
    return String(error);
  }
};

const altered = (sealed: Uint8Array<ArrayBuffer>, at: number): Uint8Array<ArrayBuffer> => {
  const other = sealed.slice();
  other[at] = (other[at] ?? 0) ^ 1;
  return other;
};

const PARAMETERS: ReadonlyArray<Sealing> = [
  { name: "AES-GCM", iv: bytes(12) },
  { name: "AES-GCM", iv: bytes(12).buffer, tagLength: 128 },
  { name: "AES-GCM", iv: bytes(12), additionalData: bytes(9, 3) },
  { name: "AES-GCM", iv: bytes(12), additionalData: bytes(0) },
  { name: "AES-GCM", iv: bytes(16), additionalData: bytes(5) },
  { name: "AES-GCM", iv: bytes(12), tagLength: 96 },
  { name: "aes-gcm", iv: bytes(12) },
];

const importOf = (api: Ciphering, length: number, uses: Uses = BOTH): Promise<CryptoKey> =>
  api.importKey("raw", bytes(length), "AES-GCM", false, [...uses]);

describe("AES-GCM in one call", () => {
  test("seals and opens to the bytes of WebCrypto, for each key length, parameter, and size", async () => {
    for (const length of [16, 24, 32]) {
      const key = await importOf(fast, length);
      const usual = await importOf(own, length);
      for (const parameters of PARAMETERS) {
        for (const size of [0, 1, 40]) {
          const sealed = await outcomeOf(fast.encrypt(parameters, key, bytes(size)));
          expect(sealed).toBe(await outcomeOf(own.encrypt(parameters, usual, bytes(size))));
          const again = Uint8Array.from(Buffer.from(sealed, "hex"));
          expect(await outcomeOf(fast.decrypt(parameters, key, again))).toBe(
            Buffer.from(bytes(size)).toString("hex"),
          );
        }
      }
    }
  });

  test("refuses what WebCrypto refuses, with its error", async () => {
    const key = await importOf(fast, 32);
    const usual = await importOf(own, 32);
    const [parameters = { name: "AES-GCM", iv: bytes(12) }] = PARAMETERS;
    const sealed = new Uint8Array(await own.encrypt(parameters, usual, bytes(20)));
    const refused = [
      altered(sealed, 0),
      altered(sealed, sealed.length - 1),
      sealed.subarray(0, 15),
      bytes(0),
    ];
    for (const data of refused) {
      const outcome = await outcomeOf(fast.decrypt(parameters, key, data));
      expect(outcome).toContain("Error");
      expect(outcome).toBe(await outcomeOf(own.decrypt(parameters, usual, data)));
    }
    const other = { ...parameters, iv: bytes(12, 9) };
    expect(await outcomeOf(fast.decrypt(other, key, sealed))).toBe(
      await outcomeOf(own.decrypt(other, usual, sealed)),
    );
    const sealing = await importOf(fast, 32, ["encrypt"]);
    expect(await outcomeOf(fast.decrypt(parameters, sealing, sealed))).toBe(
      await outcomeOf(own.decrypt(parameters, await importOf(own, 32, ["encrypt"]), sealed)),
    );
  });

  test("uses the key as it was imported, and answers after the work of the same turn", async () => {
    const raw = bytes(32);
    const key = await fast.importKey("raw", raw, "AES-GCM", false, [...BOTH]);
    raw.fill(0);
    const [parameters = { name: "AES-GCM", iv: bytes(12) }] = PARAMETERS;
    const usual = await importOf(own, 32);
    const order: Array<string> = [];
    const answers = Array.map([bytes(3), bytes(4)], async (data) => {
      const sealed = await outcomeOf(fast.encrypt(parameters, key, data));
      order.push(`${data.length} bytes`);
      expect(sealed).toBe(await outcomeOf(own.encrypt(parameters, usual, data)));
    });
    await Promise.resolve();
    order.push("same turn");
    await Promise.all(answers);
    expect(order).toEqual(["same turn", "3 bytes", "4 bytes"]);
  });
});
