import { Array, Function, String } from "effect";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { sep } from "node:path";
import { fileURLToPath } from "node:url";

type OnRead = (path: string | undefined) => void;

const INSTALLED = "/node_modules/";
const FILE_URL = "file:";
const WHOLE_TREE = /^cp(?:Sync)?$/;

export const FILE_READ = /^(?:access|copyFile|cp|exists|lstat|open|read|realpath|stat)/;

const root = process.cwd();
const temporary = [tmpdir(), realpathSync(tmpdir())];
const reads = new Map<string, Set<string>>();
let seen = new Set<string>();
let tell: OnRead = () => undefined;

const isWithin = (path: string, directory: string): boolean =>
  path === directory || String.startsWith(`${directory}${sep}`)(path);

const isTemporary = (path: string): boolean =>
  Array.some(
    temporary,
    (directory) =>
      isWithin(path, directory) && (isWithin(directory, root) || !isWithin(path, root)),
  );

const pathOf = (file: unknown): string | undefined => {
  if (typeof file === "string") {
    return file;
  }
  if (Buffer.isBuffer(file)) {
    return file.toString();
  }
  const href = typeof file === "object" && file !== null && "href" in file ? file.href : undefined;
  return typeof href === "string" && String.startsWith(FILE_URL)(href)
    ? fileURLToPath(href)
    : undefined;
};

const isRecursive = (options: unknown): boolean =>
  typeof options === "object" &&
  options !== null &&
  "recursive" in options &&
  options.recursive === true;

export const onFileRead = (listener: OnRead): void => {
  tell = listener;
};

export const enterReader = (oracleFile: string): void => {
  seen = reads.get(oracleFile) ?? new Set();
  reads.set(oracleFile, seen);
};

const noteRead = (file: unknown): void => {
  const path = pathOf(file);
  if (path !== undefined && !seen.has(path)) {
    seen.add(path);
    if (!String.includes(INSTALLED)(path) && !isTemporary(path)) {
      tell(path);
    }
  }
};

export const noteUntracedRead = (): void => {
  tell(undefined);
};

export const noteFileCall: {
  (args: ReadonlyArray<unknown>): (call: string) => void;
  (call: string, args: ReadonlyArray<unknown>): void;
} = Function.dual(2, (call: string, args: ReadonlyArray<unknown>): void => {
  noteRead(args[0]);
  if (WHOLE_TREE.test(call) || Array.some(args, isRecursive)) {
    noteUntracedRead();
  }
});
