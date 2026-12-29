import { Array, String } from "effect";
import { posix } from "node:path";
import { isTestSupportFile } from "../core/index.ts";
import type { ScannedModule } from "./scan.ts";

type MisnamedCandidate = {
  readonly file: string;
  readonly scan: ScannedModule;
};

type MisnamedInput = {
  readonly candidates: ReadonlyArray<MisnamedCandidate>;
  readonly imported: ReadonlySet<string>;
  readonly deadWith: (seeds: ReadonlyArray<string>) => ReadonlyArray<string>;
};

const E2E_NAME = /\.e2e(?:-(?:test|spec))?(\.(?:[cm]?[jt]s|[jt]sx))$/i;

const TEST_RUNNERS: ReadonlySet<string> = new Set([
  "bun:test",
  "@playwright/test",
  "@stacbuild/starship/testing",
  "@stacbuild/starship/oracle",
  "vitest",
  "node:test",
  "@jest/globals",
  "@effect/vitest",
]);

function importsRunner({ scan }: MisnamedCandidate): boolean {
  return Array.some(scan.references, (reference) => TEST_RUNNERS.has(reference.specifier));
}

export function findMisnamedTests(input: MisnamedInput): ReadonlyArray<string> {
  const candidates = Array.filter(input.candidates, ({ file }) => !isTestSupportFile(file));
  const named = Array.map(
    Array.filter(candidates, ({ file }) => E2E_NAME.test(file)),
    ({ file }) => file,
  );
  const runners = Array.map(Array.filter(candidates, importsRunner), ({ file }) => file);
  const roots = new Set([...named, ...Array.filter(runners, (file) => !input.imported.has(file))]);
  const unreached = new Set(runners.length === 0 ? [] : input.deadWith([...roots]));
  return Array.filter(
    Array.map(candidates, ({ file }) => file),
    (file) => roots.has(file) || (runners.includes(file) && unreached.has(file)),
  );
}

export function misnamedTestDetail(file: string): string {
  const name = posix.basename(file);
  const target = E2E_NAME.test(name)
    ? String.replace(E2E_NAME, ".e2e.test$1")(name)
    : "a *.e2e.test.*, *.contract.test.*, or *.oracle.test.* name";
  return `${file} is a test file under a name Starship does not recognize; do not delete it: rename it to ${target}, or list it in Starship.deadCode({ entry }) while you migrate`;
}
