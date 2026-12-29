import { Array, Function, Order, String } from "effect";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";

const MAGIC = new TextEncoder().encode("STSE1\0");
const HEADER_BYTES = 4;

const isHidden = (name: string): boolean =>
  String.startsWith(".")(name) || String.endsWith(".lock")(name);

const collectFiles = (root: string, current: string = root): ReadonlyArray<string> =>
  Array.sort(
    Array.flatMap(readdirSync(current, { withFileTypes: true }), (entry): ReadonlyArray<string> => {
      if (isHidden(entry.name)) {
        return [];
      }
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        return collectFiles(root, path);
      }
      return entry.isFile() ? [String.replaceAll("\\", "/")(relative(root, path))] : [];
    }),
    Order.String,
  );

const isSafePath = (path: string): boolean =>
  path.length > 0 &&
  !isAbsolute(path) &&
  !String.includes("\0")(path) &&
  Array.every(
    String.split(path, "/"),
    (segment) => segment !== "" && segment !== "." && segment !== "..",
  );

export const placeEngineFiles: {
  (targetDir: string, mainName: string): (staging: string) => void;
  (staging: string, targetDir: string, mainName: string): void;
} = Function.dual(3, (staging: string, targetDir: string, mainName: string): void => {
  const files = collectFiles(staging);
  if (!files.includes(mainName)) {
    throw new Error(`engine build produced no ${mainName}`);
  }
  mkdirSync(targetDir, { recursive: true });
  for (const entry of readdirSync(targetDir)) {
    if (!isHidden(entry)) {
      rmSync(join(targetDir, entry), { recursive: true, force: true });
    }
  }
  for (const file of files) {
    if (file !== mainName) {
      const target = join(targetDir, file);
      mkdirSync(dirname(target), { recursive: true });
      renameSync(join(staging, file), target);
    }
  }
  renameSync(join(staging, mainName), join(targetDir, mainName));
});

export const packEngine = (directory: string): Uint8Array => {
  const encoder = new TextEncoder();
  const entries = Array.map(collectFiles(directory), (name) => ({
    name: encoder.encode(name),
    data: readFileSync(join(directory, name)),
  }));
  const total = Array.reduce(
    entries,
    MAGIC.byteLength,
    (sum, { name, data }) => sum + HEADER_BYTES + name.byteLength + HEADER_BYTES + data.byteLength,
  );
  const packed = new Uint8Array(total);
  const view = new DataView(packed.buffer);
  packed.set(MAGIC, 0);
  let offset = MAGIC.byteLength;
  for (const { name, data } of entries) {
    view.setUint32(offset, name.byteLength, false);
    offset += HEADER_BYTES;
    packed.set(name, offset);
    offset += name.byteLength;
    view.setUint32(offset, data.byteLength, false);
    offset += HEADER_BYTES;
    packed.set(data, offset);
    offset += data.byteLength;
  }
  return packed;
};

type ParsedEntry = readonly [name: string, data: Uint8Array];

const parseArchive = (bytes: Uint8Array): ReadonlyArray<ParsedEntry> | undefined => {
  if (bytes.byteLength < MAGIC.byteLength) {
    return undefined;
  }
  for (let index = 0; index < MAGIC.byteLength; index += 1) {
    if (bytes[index] !== MAGIC[index]) {
      return undefined;
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries: Array<ParsedEntry> = [];
  let offset = MAGIC.byteLength;
  while (offset < bytes.byteLength) {
    if (offset + HEADER_BYTES > bytes.byteLength) {
      return undefined;
    }
    const nameLength = view.getUint32(offset, false);
    offset += HEADER_BYTES;
    if (offset + nameLength + HEADER_BYTES > bytes.byteLength) {
      return undefined;
    }
    let name: string;
    try {
      name = decoder.decode(bytes.subarray(offset, offset + nameLength));
    } catch {
      return undefined;
    }
    offset += nameLength;
    if (!isSafePath(name)) {
      return undefined;
    }
    const dataLength = view.getUint32(offset, false);
    offset += HEADER_BYTES;
    if (offset + dataLength > bytes.byteLength) {
      return undefined;
    }
    entries.push([name, bytes.subarray(offset, offset + dataLength)]);
    offset += dataLength;
  }
  return entries;
};

export const unpackEngine: {
  (directory: string, mainName: string): (bytes: Uint8Array) => boolean;
  (bytes: Uint8Array, directory: string, mainName: string): boolean;
} = Function.dual(3, (bytes: Uint8Array, directory: string, mainName: string): boolean => {
  const entries = parseArchive(bytes);
  if (entries === undefined || !Array.some(entries, ([name]) => name === mainName)) {
    return false;
  }
  mkdirSync(directory, { recursive: true });
  const staging = join(directory, `.unpack.${process.pid}`);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  try {
    for (const [name, data] of entries) {
      const path = join(staging, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, data);
    }
    if (!existsSync(join(staging, mainName))) {
      return false;
    }
    placeEngineFiles(staging, directory, mainName);
    return true;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
});
