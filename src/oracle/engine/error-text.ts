import { Array } from "effect";
type ErrorLike = {
  readonly name?: unknown;
  readonly message?: unknown;
  readonly cause?: unknown;
  readonly stack?: unknown;
  readonly errors?: unknown;
  readonly position?: unknown;
};

type Position = { readonly line: number; readonly column: number };

type BuildProblem = { readonly message: string; readonly position: Position | undefined };

const readError = (error: unknown): ErrorLike =>
  typeof error === "object" && error !== null ? error : {};

const isPosition = <Value>(value: Value): value is Value & Position =>
  typeof value === "object" && value !== null && "line" in value && "column" in value;

const nameAndMessage = ({ name, message }: ErrorLike): string => `${name ?? ""}: ${message ?? ""}`;

export const messageOf = (error: unknown): string => String(readError(error).message ?? error);

export const stackOf = (error: unknown): string => String(readError(error).stack ?? error);

export const describeFailure = (error: unknown): string => {
  const read = readError(error);
  const cause = readError(read.cause);
  return nameAndMessage(cause.message === undefined || cause.message === "" ? read : cause);
};

export const buildProblemOf = (error: unknown): BuildProblem => {
  const { errors } = readError(error);
  const first: unknown = Array.isArray(errors) ? errors[0] : undefined;
  const { position } = readError(first);
  return {
    message: messageOf(first ?? error),
    position: isPosition(position) ? position : undefined,
  };
};
