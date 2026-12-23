export type PackageCheck = {
  readonly root: string;
  readonly directory: string;
  readonly args: ReadonlyArray<string>;
  readonly isExhaustive: boolean;
  readonly confirmsRejections: boolean;
};

export type EndedCheck = {
  readonly check: number;
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
};

const isPackageCheck = (value: unknown): value is PackageCheck =>
  typeof value === "object" &&
  value !== null &&
  "root" in value &&
  typeof value.root === "string" &&
  "directory" in value &&
  typeof value.directory === "string" &&
  "args" in value &&
  Array.isArray(value.args) &&
  value.args.every((arg) => typeof arg === "string") &&
  "isExhaustive" in value &&
  typeof value.isExhaustive === "boolean" &&
  "confirmsRejections" in value &&
  typeof value.confirmsRejections === "boolean";

export const readChecks = (text: string): ReadonlyArray<PackageCheck> => {
  const checks: unknown = JSON.parse(text);
  if (!Array.isArray(checks) || !checks.every(isPackageCheck)) {
    throw new Error("the engine reads a JSON list of package checks from its standard input");
  }
  return checks;
};

export const checksText = (checks: ReadonlyArray<PackageCheck>): string => JSON.stringify(checks);
