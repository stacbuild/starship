import { Array, Record } from "effect";
const WATCHED_GLOBALS: ReadonlyArray<string> = [
  "AbortController",
  "AbortSignal",
  "Date",
  "Error",
  "EventSource",
  "Headers",
  "Intl",
  "JSON",
  "Math",
  "Promise",
  "Request",
  "Response",
  "Symbol",
  "URL",
  "WebSocket",
  "Worker",
  "clearImmediate",
  "clearInterval",
  "clearTimeout",
  "console",
  "crypto",
  "fetch",
  "navigator",
  "performance",
  "process",
  "queueMicrotask",
  "setImmediate",
  "setInterval",
  "setTimeout",
  "structuredClone",
];

type Watched = ReadonlyArray<readonly [name: string, property: PropertyDescriptor | undefined]>;

const watchedNow = (): Watched =>
  Array.map(WATCHED_GLOBALS, (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);

const restoreEnvironment = (before: NodeJS.ProcessEnv): void => {
  for (const name of Array.filter(
    Reflect.ownKeys(process.env),
    (key): key is string => typeof key === "string",
  )) {
    if (!(name in before)) {
      delete process.env[name];
    }
  }
  for (const [name, value] of Record.toEntries(before)) {
    if (process.env[name] !== value) {
      process.env[name] = value;
    }
  }
};

const restoreWatched = (before: Watched): void => {
  for (const [name, property] of before) {
    const current = Object.getOwnPropertyDescriptor(globalThis, name);
    if (
      property !== undefined &&
      (current?.value !== property.value || current?.get !== property.get)
    ) {
      Object.defineProperty(globalThis, name, property);
    }
  }
};

const deleteAdded = (names: ReadonlyArray<string | symbol>): void => {
  const after = Reflect.ownKeys(globalThis);
  if (after.length === names.length) {
    return;
  }
  const known = new Set(names);
  for (const name of after) {
    if (!known.has(name)) {
      Reflect.deleteProperty(globalThis, name);
    }
  }
};

export const rememberGlobals = (): (() => void) => {
  const names = Reflect.ownKeys(globalThis);
  const watched = watchedNow();
  const environment = { ...process.env };
  return () => {
    restoreWatched(watched);
    deleteAdded(names);
    restoreEnvironment(environment);
  };
};
