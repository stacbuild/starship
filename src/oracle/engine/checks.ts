import { Array, Result, Schema } from "effect";
import type { EngineTimings } from "../timings.ts";
import type { KeptFile } from "./kept-file-schema.ts";
import { isKeptFiles } from "./kept-file-schema.ts";

export type LawClaims = {
  readonly file: string;
  readonly id: string;
  readonly owns: ReadonlyArray<string>;
};

export type PackageCheck = {
  readonly root: string;
  readonly directory: string;
  readonly args: ReadonlyArray<string>;
  readonly oracleFiles: ReadonlyArray<string>;
  readonly laws: ReadonlyArray<LawClaims>;
  readonly kept: ReadonlyArray<KeptFile>;
  readonly isExhaustive: boolean;
  readonly isSubset: boolean;
  readonly allowsSqlite: boolean;
};

export type EndedCheck = {
  readonly check: number;
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly inputs?: ReadonlyArray<string>;
  readonly fileReads?: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly timings?: EngineTimings;
};

const isTextList = (value: unknown): value is ReadonlyArray<string> =>
  Array.isArray(value) && Array.every(value, (item) => typeof item === "string");

const isLawClaims = (value: unknown): value is LawClaims =>
  typeof value === "object" &&
  value !== null &&
  "file" in value &&
  typeof value.file === "string" &&
  "id" in value &&
  typeof value.id === "string" &&
  "owns" in value &&
  isTextList(value.owns);

const isPackageCheck = (value: unknown): value is PackageCheck =>
  typeof value === "object" &&
  value !== null &&
  "root" in value &&
  typeof value.root === "string" &&
  "directory" in value &&
  typeof value.directory === "string" &&
  "args" in value &&
  isTextList(value.args) &&
  "oracleFiles" in value &&
  isTextList(value.oracleFiles) &&
  "laws" in value &&
  Array.isArray(value.laws) &&
  Array.every(value.laws, isLawClaims) &&
  "kept" in value &&
  isKeptFiles(value.kept) &&
  "isExhaustive" in value &&
  typeof value.isExhaustive === "boolean" &&
  "isSubset" in value &&
  typeof value.isSubset === "boolean" &&
  "allowsSqlite" in value &&
  typeof value.allowsSqlite === "boolean";

export const readChecks = (text: string): ReadonlyArray<PackageCheck> => {
  const checks: unknown = Result.getOrThrow(
    Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(text),
  );
  if (!Array.isArray(checks) || !Array.every(checks, isPackageCheck)) {
    throw new Error("the engine reads a JSON list of package checks from its standard input");
  }
  return checks;
};

export const checksText = (checks: ReadonlyArray<PackageCheck>): string =>
  Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(checks));
