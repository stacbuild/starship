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
  return scan.references.some((reference) => TEST_RUNNERS.has(reference.specifier));
}

export function findMisnamedTests(input: MisnamedInput): ReadonlyArray<string> {
  const candidates = input.candidates.filter(({ file }) => !isTestSupportFile(file));
  const named = candidates.filter(({ file }) => E2E_NAME.test(file)).map(({ file }) => file);
  const runners = candidates.filter(importsRunner).map(({ file }) => file);
  const roots = new Set([...named, ...runners.filter((file) => !input.imported.has(file))]);
  const unreached = new Set(runners.length === 0 ? [] : input.deadWith([...roots]));
  return candidates
    .map(({ file }) => file)
    .filter((file) => roots.has(file) || (runners.includes(file) && unreached.has(file)));
}

export function misnamedTestDetail(file: string): string {
  const name = posix.basename(file);
  const target = E2E_NAME.test(name)
    ? name.replace(E2E_NAME, ".e2e.test$1")
    : "a *.e2e.test.*, *.contract.test.*, or *.oracle.test.* name";
  return `${file} is a test file under a name Starship does not recognize; do not delete it: rename it to ${target}, or list it in Starship.deadCode({ entry }) while you migrate`;
}
