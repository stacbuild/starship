import { Function } from "effect";
export type Wrap = <This, Args extends Array<unknown>, Result>(
  run: (this: This, ...args: Args) => Result,
) => (this: This, ...args: Args) => Result;

export type Callable = Parameters<Wrap>[0];

const isCallable = (value: unknown): value is Callable => typeof value === "function";

const memberOf = <Owner extends object>(owner: Owner, name: string): Callable | undefined => {
  const own = Object.getOwnPropertyDescriptor(owner, name);
  const inherited = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(owner) ?? {}, name);
  const member: unknown = (own ?? inherited)?.value;
  return isCallable(member) ? member : undefined;
};

const withPropertiesOf = (original: Callable, wrapped: Callable): Callable => {
  for (const key of Reflect.ownKeys(original)) {
    const property = Object.getOwnPropertyDescriptor(original, key);
    const own = Object.getOwnPropertyDescriptor(wrapped, key);
    if (property !== undefined && own?.configurable !== false) {
      Object.defineProperty(wrapped, key, property);
    }
  }
  return wrapped;
};

export const wrapMember: {
  (name: string, wrap: Wrap): <Owner extends object>(owner: Owner) => void;
  <Owner extends object>(owner: Owner, name: string, wrap: Wrap): void;
} = Function.dual(3, <Owner extends object>(owner: Owner, name: string, wrap: Wrap): void => {
  const member = memberOf(owner, name);
  if (member !== undefined) {
    Reflect.set(owner, name, withPropertiesOf(member, wrap(member)));
  }
});

export const checked =
  (check: () => void): Wrap =>
  (run) =>
    function (...args) {
      check();
      return run.apply(this, args);
    };

export const checkedClass: {
  (check: () => void): (original: Callable) => Callable;
  (original: Callable, check: () => void): Callable;
} = Function.dual(2, (original: Callable, check: () => void): Callable => {
  for (const name of Object.getOwnPropertyNames(original)) {
    wrapMember(original, name, checked(check));
  }
  return new Proxy(original, {
    apply: (run, self, args) => {
      check();
      const result: unknown = run.apply(self, args);
      return result;
    },
    construct: (made, args, created) => {
      check();
      const instance: unknown = Reflect.construct(made, args, created);
      if (typeof instance !== "object" || instance === null) {
        throw new TypeError(`${original.name} made no object`);
      }
      return instance;
    },
  });
});

export const checkMember: {
  (name: string, check: () => void): <Owner extends object>(owner: Owner) => void;
  <Owner extends object>(owner: Owner, name: string, check: () => void): void;
} = Function.dual(
  3,
  <Owner extends object>(owner: Owner, name: string, check: () => void): void => {
    const member = memberOf(owner, name);
    if (member !== undefined) {
      Reflect.set(owner, name, checkedClass(member, check));
    }
  },
);
