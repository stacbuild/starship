import type { EffectFixWay, EffectRuleMeta } from "./meta.ts";

const MOVE_CLIENT =
  "Move the imperative SDK client into src/http/ or src/repo/ of a `domain` package, or into an existing `vendor` or `platform` package";

const LIST_SDK =
  "When a src/http/ file wraps a third-party SDK and calls neither `fetch` nor `HttpClient` itself, list the SDK in Starship.ioWalls({ httpPackages: [...] }).";

const NO_NEW_PACKAGE =
  "Do not create a new package. Any previously locked law removed during cleanup still goes through oracles.lock human review.";

export const DOMAIN_IMPORT_WAYS = {
  move: {
    safety: "care",
    text: `Move the code that needs this to an existing \`platform\` or \`service\` package, and reach it from here through a Context.Service port. ${NO_NEW_PACKAGE}`,
  },
  argument: {
    safety: "care",
    text: `Read the value in an existing \`platform\` or \`service\` package, and take it here as an argument or through a Context.Service port. ${NO_NEW_PACKAGE}`,
  },
  bridge: {
    safety: "care",
    text: `Return an Effect or a plain value here. ${MOVE_CLIENT}, and turn its Promise into an Effect there with Effect.tryPromise. ${LIST_SDK} ${NO_NEW_PACKAGE}`,
  },
  named: {
    safety: "safe",
    text: `Import each pure module by name, and move code that needs any other module to an existing \`platform\` or \`service\` package. ${NO_NEW_PACKAGE}`,
  },
} satisfies Readonly<Record<string, EffectFixWay>>;

export const DOMAIN_STATE_WAYS = {
  compute: {
    safety: "care",
    text: "Compute the value in one `const` expression, or keep a local accumulator inside the function that returns it.",
  },
  lookup: {
    safety: "safe",
    text: "Type a static table as `const NAMES: ReadonlySet<string> = new Set([...])` or `ReadonlyMap<K, V>`, and never change it.",
  },
  port: {
    safety: "care",
    text: `Pass the state in and return the next value, or put it behind a Context.Service port that an existing \`platform\` or \`service\` package implements. ${NO_NEW_PACKAGE}`,
  },
} satisfies Readonly<Record<string, EffectFixWay>>;

export const DOMAIN_SIGNATURE_WAYS = {
  readonly: {
    safety: "safe",
    text: "Write the read-only type in the signature, and keep mutable collections local to one function body.",
  },
  effect: {
    safety: "care",
    text: `Write \`Effect.Effect<A, E>\` or the plain value in the signature. ${MOVE_CLIENT}, and turn its Promise into an Effect there. ${LIST_SDK} ${NO_NEW_PACKAGE}`,
  },
  copy: {
    safety: "care",
    text: "Return a new value, such as `{ ...order, status }` or Array.map(items, update), instead of writing to the argument.",
  },
} satisfies Readonly<Record<string, EffectFixWay>>;

export const DOMAIN_RULE_META = {
  "starship-effect/domain-core-imports": {
    id: "starship-effect/domain-core-imports",
    why: "The domain core and the shared packages it imports hold decisions and models that oracles replay, so everything they can reach has to be pure. The rule reads production files of domain packages outside src/repo/**, src/http/**, and src/live.*, and every production file of shared packages, src/index.* included in both. The src/live.* of a domain package is exempt because it wires live Layers, such as Mac.layerWebCrypto from effect/crypto. It also reads src/parsers/** of a vendor package that declares vendor: { parsers: true }, where contract tests replay fixtures. It lists what all of these files may import, in value and type imports alike: relative files, `#` subpaths, workspace packages (starship/boundary-imports judges those), the pure modules of effect, SecureRandom from effect/crypto, and Base64Url and Hex from effect/encoding. A shared package that no-http-api-below-shell lets declare the HTTP contract (one with `wire: true`, or any while no package declares it) may also import HttpApi, HttpApiGroup, HttpApiEndpoint, HttpApiError, HttpApiSchema, HttpApiMiddleware, and HttpApiSecurity. Files in src/parsers/** may also import Base64 from effect/encoding and third-party packages such as cheerio, linkedom, and unpdf, but no @effect/* package. Streams, caches, schedules, refs, queues, fibers, scopes, config, Node builtins, and, outside src/parsers/**, third-party packages belong to the packages that run the program. So do combinators that wait, time out, retry, repeat, cache, fork, or hold a resource, and reads of crypto.subtle, process.env, and process.argv. A Promise starts work when it is created, hides its error type, and ignores interruption, so Effect.promise, Effect.tryPromise, Effect.callback*, Effect.async*, `new Promise`, and Promise.* belong in the adapter that calls the SDK.",
    ways: [
      DOMAIN_IMPORT_WAYS.move,
      DOMAIN_IMPORT_WAYS.argument,
      DOMAIN_IMPORT_WAYS.bridge,
      DOMAIN_IMPORT_WAYS.named,
      {
        safety: "care",
        text: "Declare the few fields the code reads as its own type or Schema instead of importing a third-party type.",
      },
    ],
    example: {
      finding: "charge(order).pipe(Effect.retry(policy)) in the core of @acme/orders",
      fixed: "@acme/orders returns charge(order), and the service package retries it",
    },
  },
  "starship-effect/no-domain-mutable-state": {
    id: "starship-effect/no-domain-mutable-state",
    why: "State that outlives a call makes a domain or shared function depend on earlier calls, so an oracle that replays one history no longer predicts the next. In production files of a domain package outside src/repo/** and src/http/**, and in every production file of a shared package, src/index.* and src/live.* included in both, and in src/parsers/** of a vendor package that declares vendor: { parsers: true }, the rule bans module-scope `let` and `var`, changes to module-scope bindings, module-scope Map, Set, WeakMap, and WeakSet instances, and returned closures, returned object methods, and class methods that change what they captured. A `const` typed ReadonlyMap or ReadonlySet that nothing changes passes, and so does an accumulator that one call creates, fills, and returns.",
    ways: [DOMAIN_STATE_WAYS.compute, DOMAIN_STATE_WAYS.lookup, DOMAIN_STATE_WAYS.port],
    example: {
      finding: 'const HOSTS = new Set(["acme.test"])',
      fixed: 'const HOSTS: ReadonlySet<string> = new Set(["acme.test"])',
    },
  },
  "starship-effect/immutable-domain-signatures": {
    id: "starship-effect/immutable-domain-signatures",
    why: "A mutable collection in a signature lets the caller and the function change each other's data after the call, and a raw Promise hides the error type and starts work outside Effect. In production files of a domain package outside src/repo/** and src/http/**, and in every production file of a shared package, src/index.* and src/live.* included in both, and in src/parsers/** of a vendor package that declares vendor: { parsers: true }, the rule bans Map, Set, WeakMap, WeakSet, Array<T>, T[], Promise, and PromiseLike at any depth of parameter types, return types, exported types, interfaces, and constants, and Context.Service shapes. It also bans writing to or deleting a property of a parameter. Method calls pass, so a repository port keeps its `delete` and `set` methods.",
    ways: [
      DOMAIN_SIGNATURE_WAYS.readonly,
      DOMAIN_SIGNATURE_WAYS.effect,
      DOMAIN_SIGNATURE_WAYS.copy,
    ],
    example: {
      finding: "(lines: Line[]) => Effect.Effect<Array<Refund>>",
      fixed: "(lines: ReadonlyArray<Line>) => Effect.Effect<ReadonlyArray<Refund>>",
    },
  },
  "starship-effect/compose-domain-layers": {
    id: "starship-effect/compose-domain-layers",
    why: "When a domain package's src/index.* exports three or more repository Layers one by one, every service package has to list and wire them all, and a new repository breaks each caller. One composed Layer keeps that wiring in the domain package. The rule counts the `*Live` Layers that src/index.* re-exports from src/repo/** and allows two at most, beside a composed Layer or alone. A composed Layer does not excuse a third raw one, and src/live.* is never checked.",
    ways: [
      {
        safety: "care",
        text: "Compose the repository Layers once, `export const OrdersReposLive = Layer.mergeAll(OrdersRepoLive, RefundsRepoLive, ...)`, in src/live.ts or src/index.ts, and export that Layer with at most two raw ones for tests or overrides.",
      },
    ],
    example: {
      finding: 'export { OrdersRepoLive } from "./repo/orders.ts", and two more like it',
      fixed: 'export { OrdersReposLive } from "./live.ts"',
    },
  },
} satisfies { readonly [id: string]: EffectRuleMeta };
