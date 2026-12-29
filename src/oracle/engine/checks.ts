import { Array, Result, Schema } from "effect";
import type { EngineTimings } from "../timings.ts";

export type PackageCheck = {
  readonly root: string;
  readonly directory: string;
  readonly args: ReadonlyArray<string>;
  readonly oracleFiles: ReadonlyArray<string>;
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
  readonly timings?: EngineTimings;
};

const isTextList = (value: unknown): value is ReadonlyArray<string> =>
  Array.isArray(value) && Array.every(value, (item) => typeof item === "string");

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
