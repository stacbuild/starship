export type Wrap = <This, Args extends Array<unknown>, Result>(
  run: (this: This, ...args: Args) => Result,
) => (this: This, ...args: Args) => Result;

type Callable = Parameters<Wrap>[0];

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

export const wrapMember = <Owner extends object>(owner: Owner, name: string, wrap: Wrap): void => {
  const member = memberOf(owner, name);
  if (member !== undefined) {
    Reflect.set(owner, name, withPropertiesOf(member, wrap(member)));
  }
};
