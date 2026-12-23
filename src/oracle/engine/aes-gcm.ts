import { createCipheriv, createDecipheriv } from "node:crypto";
import { types } from "node:util";
import type { Wrap } from "./wrap.ts";
import { wrapMember } from "./wrap.ts";

type Bytes = Uint8Array<ArrayBuffer>;
type Cipher = "aes-128-gcm" | "aes-192-gcm" | "aes-256-gcm";

type Call = {
  readonly cipher: Cipher;
  readonly raw: Bytes;
  readonly iv: Bytes;
  readonly additional: Bytes | undefined;
  readonly data: Bytes;
};

const NAME = "AES-GCM";
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const TAG_BITS = 128;
const FIELDS: ReadonlySet<PropertyKey> = new Set(["name", "iv", "additionalData", "tagLength"]);
const CIPHERS = new Map<number, Cipher>([
  [16, "aes-128-gcm"],
  [24, "aes-192-gcm"],
  [32, "aes-256-gcm"],
]);

const { setImmediate } = globalThis;

const rawKeys = new WeakMap<object, Bytes>();

const isOwnBuffer = (view: ArrayBufferView): view is ArrayBufferView<ArrayBuffer> =>
  types.isArrayBuffer(view.buffer);

const bytesOf = (value: unknown): Bytes | undefined => {
  if (types.isArrayBuffer(value)) {
    return new Uint8Array(value);
  }
  return ArrayBuffer.isView(value) && isOwnBuffer(value)
    ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    : undefined;
};

const fieldsOf = (algorithm: unknown): ReadonlyMap<PropertyKey, unknown> | undefined => {
  if (
    typeof algorithm !== "object" ||
    algorithm === null ||
    Object.getPrototypeOf(algorithm) !== Object.prototype
  ) {
    return undefined;
  }
  const fields = new Map<PropertyKey, unknown>();
  for (const name of Reflect.ownKeys(algorithm)) {
    const field = Object.getOwnPropertyDescriptor(algorithm, name);
    if (!FIELDS.has(name) || field === undefined || !("value" in field)) {
      return undefined;
    }
    fields.set(name, field.value);
  }
  return fields;
};

const readCall = (
  algorithm: unknown,
  key: CryptoKey,
  given: unknown,
  use: "encrypt" | "decrypt",
): Call | undefined => {
  const raw = rawKeys.get(key);
  const fields = raw === undefined || !key.usages.includes(use) ? undefined : fieldsOf(algorithm);
  const tagLength = fields?.get("tagLength") ?? TAG_BITS;
  if (raw === undefined || fields?.get("name") !== NAME || tagLength !== TAG_BITS) {
    return undefined;
  }
  const cipher = CIPHERS.get(raw.length);
  const iv = bytesOf(fields.get("iv"));
  const additional = bytesOf(fields.get("additionalData"));
  const data = bytesOf(given);
  const isOdd = additional === undefined && fields.get("additionalData") !== undefined;
  if (cipher === undefined || iv?.length !== IV_LENGTH || data === undefined || isOdd) {
    return undefined;
  }
  return { cipher, raw, iv, additional, data };
};

const open = ({ cipher, raw, iv, additional, data }: Call): ArrayBuffer => {
  const end = data.length - TAG_LENGTH;
  const decipher = createDecipheriv(cipher, raw, iv);
  if (additional !== undefined) {
    decipher.setAAD(additional);
  }
  decipher.setAuthTag(data.subarray(end));
  const opened = new Uint8Array(end);
  if (end > 0) {
    opened.set(decipher.update(data.subarray(0, end)));
  }
  decipher.final();
  return opened.buffer;
};

const seal = ({ cipher, raw, iv, additional, data }: Call): ArrayBuffer => {
  const encipher = createCipheriv(cipher, raw, iv);
  if (additional !== undefined) {
    encipher.setAAD(additional);
  }
  const sealed = new Uint8Array(data.length + TAG_LENGTH);
  if (data.length > 0) {
    sealed.set(encipher.update(data));
  }
  encipher.final();
  sealed.set(encipher.getAuthTag(), data.length);
  return sealed.buffer;
};

const inLaterTurn = (bytes: ArrayBuffer): Promise<ArrayBuffer> =>
  new Promise((resolve) => {
    setImmediate(resolve, bytes);
  });

const attempt = (call: Call | undefined, work: (call: Call) => ArrayBuffer) => {
  try {
    return call === undefined ? undefined : work(call);
  } catch {
    return undefined;
  }
};

const rememberRawKeys: Wrap = (run) =>
  function (...args) {
    const [format, data, algorithm] = args;
    const name = typeof algorithm === "string" ? algorithm : fieldsOf(algorithm)?.get("name");
    const raw = format === "raw" && name === NAME ? bytesOf(data)?.slice() : undefined;
    const imported = run.apply(this, args);
    if (raw !== undefined && types.isPromise(imported)) {
      imported.then(
        (key) => {
          if (types.isCryptoKey(key)) {
            rawKeys.set(key, raw);
          }
        },
        () => undefined,
      );
    }
    return imported;
  };

type Ciphering = Pick<SubtleCrypto, "decrypt" | "encrypt" | "importKey">;

export const installAesGcm = (subtle: Ciphering): void => {
  const decrypt = subtle.decrypt.bind(subtle);
  const encrypt = subtle.encrypt.bind(subtle);
  wrapMember(subtle, "importKey", rememberRawKeys);
  subtle.decrypt = (algorithm, key, data) => {
    const call = readCall(algorithm, key, data, "decrypt");
    const opened =
      call === undefined || call.data.length < TAG_LENGTH ? undefined : attempt(call, open);
    return opened === undefined ? decrypt(algorithm, key, data) : inLaterTurn(opened);
  };
  subtle.encrypt = (algorithm, key, data) => {
    const sealed = attempt(readCall(algorithm, key, data, "encrypt"), seal);
    return sealed === undefined ? encrypt(algorithm, key, data) : inLaterTurn(sealed);
  };
};
