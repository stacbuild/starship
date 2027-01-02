import { Array, Function } from "effect";

export type Shape = {
  readonly error: string | undefined;
  readonly result: boolean;
  readonly exit: boolean;
  readonly cause: boolean;
  readonly effect: Shape | undefined;
  readonly element: Shape | undefined;
  readonly fields: ReadonlyMap<string, Shape> | undefined;
};

export const CLEAN: Shape = {
  error: undefined,
  result: false,
  exit: false,
  cause: false,
  effect: undefined,
  element: undefined,
  fields: undefined,
};

export const RESULT: Shape = { ...CLEAN, result: true };

export const EXIT: Shape = { ...CLEAN, exit: true };

export const CAUSE: Shape = { ...CLEAN, cause: true };

const MAX_DEPTH = 6;

function joinPart(
  left: Shape | undefined,
  right: Shape | undefined,
  depth: number,
): Shape | undefined {
  return left === undefined || right === undefined ? (left ?? right) : joinAt(left, right, depth);
}

function joinFields(
  left: ReadonlyMap<string, Shape>,
  right: ReadonlyMap<string, Shape>,
  depth: number,
): ReadonlyMap<string, Shape> {
  const joined = new Map(left);
  let changed = false;
  for (const [name, shape] of right) {
    const before = left.get(name);
    const after = before === undefined ? shape : joinAt(before, shape, depth);
    changed ||= after !== before;
    joined.set(name, after);
  }
  return changed ? joined : left;
}

function joinAt(left: Shape, right: Shape, depth: number): Shape {
  if (left === right || right === CLEAN || depth === MAX_DEPTH) {
    return left;
  }
  if (left === CLEAN) {
    return right;
  }
  const error = left.error ?? right.error;
  const result = left.result || right.result;
  const exit = left.exit || right.exit;
  const cause = left.cause || right.cause;
  const effect = joinPart(left.effect, right.effect, depth + 1);
  const element = joinPart(left.element, right.element, depth + 1);
  const fields =
    left.fields === undefined || right.fields === undefined
      ? (left.fields ?? right.fields)
      : joinFields(left.fields, right.fields, depth + 1);
  return error === left.error &&
    result === left.result &&
    exit === left.exit &&
    cause === left.cause &&
    effect === left.effect &&
    element === left.element &&
    fields === left.fields
    ? left
    : { error, result, exit, cause, effect, element, fields };
}

export const joinShapes: {
  (right: Shape): (left: Shape) => Shape;
  (left: Shape, right: Shape): Shape;
} = Function.dual(2, (left: Shape, right: Shape): Shape => joinAt(left, right, 0));

export function joinAll(shapes: ReadonlyArray<Shape>): Shape {
  return Array.reduce(shapes, CLEAN, (joined, shape) => joinAt(joined, shape, 0));
}

export function listOf(element: Shape): Shape {
  return element === CLEAN ? CLEAN : { ...CLEAN, element };
}

export function effectOf(effect: Shape): Shape {
  return effect === CLEAN ? CLEAN : { ...CLEAN, effect };
}

export function recordOf(entries: ReadonlyArray<readonly [string, Shape]>): Shape {
  const held = Array.filter(entries, ([, shape]) => shape !== CLEAN);
  return held.length === 0
    ? CLEAN
    : Array.reduce(held, CLEAN, (joined, [name, shape]) =>
        joinAt(joined, { ...CLEAN, fields: new Map([[name, shape]]) }, 0),
      );
}

export function anyMember({ element, fields }: Shape): Shape {
  return joinAll([element ?? CLEAN, ...(fields?.values() ?? [])]);
}

export function failureOf(error: string): Shape {
  return { ...CLEAN, error };
}

function reifiedIn({ result, exit, cause }: Shape): string | undefined {
  if (result) {
    return "a nested `Result`";
  }
  if (exit) {
    return "a nested `Exit`";
  }
  return cause ? "a nested `Cause`" : undefined;
}

export function carriedError({ error, element, fields }: Shape): string | undefined {
  if (error !== undefined) {
    return error;
  }
  for (const shape of [...(element === undefined ? [] : [element]), ...(fields?.values() ?? [])]) {
    const carried = carriedError(shape) ?? reifiedIn(shape);
    if (carried !== undefined) {
      return carried;
    }
  }
  return undefined;
}
