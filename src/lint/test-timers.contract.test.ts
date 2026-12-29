import { Array, Record } from "effect";
import { describe, expect, test } from "bun:test";
import {
  baseConfig,
  hitsFrom,
  lines,
  lintTogether,
  messageOf,
  TSCONFIG,
} from "./project.testkit.ts";

const RULE = "starship(no-real-timers-in-tests)";

const linted = lintTogether();

const EFFECT = 'import { Effect } from "effect";';

const CLOCK = 'import { TestClock } from "effect/testing";';

const BUN = 'import { expect, test } from "bun:test";';

const IT = 'import { it } from "@acme/testing";';

const files = (sources: Readonly<Record<string, string>>) => ({
  config: baseConfig(),
  files: { "tsconfig.json": TSCONFIG, ...sources },
});

const once = (sources: Readonly<Record<string, string>>): Readonly<Record<string, number>> =>
  Record.fromEntries(Array.map(Record.keys(sources), (name) => [name, 1]));

describe("no-real-timers-in-tests on the live clock", () => {
  const live = {
    "plain.test.ts": lines(
      EFFECT,
      BUN,
      'test("waits", () => Effect.runPromise(Effect.sleep("1 second")));',
    ),
    "modifier.test.ts": lines(
      EFFECT,
      BUN,
      'test.concurrent("waits", async () => { await run(Effect.void.pipe(Effect.delay("1 second"))); });',
    ),
    "each.test.ts": lines(EFFECT, BUN, 'test.each([1])("waits", (n) => run(Effect.sleep(n)));'),
    "hook.test.ts": lines(EFFECT, 'beforeEach(() => run(Effect.sleep("1 second")));'),
    "sibling.test.ts": lines(
      EFFECT,
      CLOCK,
      BUN,
      'test("virtual", () => run(TestClock.adjust("1 second")));',
      'test("live", () => run(Effect.sleep("1 second")));',
    ),
    "unused-clock.test.ts": lines(
      EFFECT,
      CLOCK,
      'const nap = Effect.sleep("1 second");',
      "export { nap };",
    ),
    "live.test.ts": lines(
      EFFECT,
      CLOCK,
      IT,
      'it.live("waits", () => Effect.gen(function* () {',
      '  yield* Effect.sleep("1 second");',
      '  yield* TestClock.adjust("1 second");',
      "}));",
    ),
    "live-only.test.ts": lines(EFFECT, IT, 'it.live.only("waits", () => Effect.sleep(1));'),
    "renamed-live.test.ts": lines(
      EFFECT,
      'import { effectTest } from "@acme/testing";',
      'effectTest.live("waits", () => Effect.sleep(1));',
      'effectTest.effect("virtual", () => Effect.sleep(1));',
    ),
    "nested-run.test.ts": lines(
      EFFECT,
      IT,
      'it.effect("waits", () => Effect.promise(() => Effect.runPromise(Effect.sleep(1))));',
    ),
    "top.contract.test.ts": lines(
      EFFECT,
      BUN,
      'const nap = Effect.sleep("1 second");',
      'test("naps", () => run(nap));',
    ),
    "layer.test.ts": lines(
      'import { Effect, Layer } from "effect";',
      "export const slow = Layer.effect(Tag, Effect.sleep(1));",
    ),
    "named.test.ts": lines(
      'import { sleep } from "effect/Effect";',
      BUN,
      'test("waits", () => run(sleep("1 second")));',
    ),
    "aliased.test.ts": lines(
      'import { delay as later, sleep as wait } from "effect/Effect";',
      BUN,
      'test("waits", () => run(wait(1)));',
      "export const word = (later: string) => later;",
    ),
    "aliased-object.test.ts": lines(
      'import { Effect as E } from "effect";',
      BUN,
      'test("waits", () => E.runPromise(E.sleep(1)));',
    ),
    "namespace.test.ts": lines(
      'import * as E from "effect/Effect";',
      BUN,
      'test("waits", () => E.runPromise(E.sleep(1)));',
    ),
    "root-namespace.test.ts": lines(
      'import * as Fx from "effect";',
      BUN,
      'test("waits", () => run(Fx.Effect.sleep(1)));',
    ),
    "run.testkit.ts": lines(
      EFFECT,
      'export const settle = () => Effect.runPromise(Effect.sleep("1 second"));',
    ),
    "piped.testkit.ts": lines(
      EFFECT,
      "export const settle = () => Effect.sleep(1).pipe(Effect.runPromise);",
    ),
    "with.testkit.ts": lines(
      EFFECT,
      "export const settle = (services) => Effect.runForkWith(services)(Effect.sleep(1));",
    ),
    "named-run.testkit.ts": lines(
      'import { runPromiseExit as go, sleep } from "effect/Effect";',
      "export const settle = () => go(sleep(1));",
    ),
    "managed.testkit.ts": lines(
      'import { Effect, Layer, ManagedRuntime } from "effect";',
      "const runtime = ManagedRuntime.make(Layer.empty);",
      "export const settle = () => runtime.runPromise(Effect.sleep(1));",
    ),
    "run.oracle.test.ts": lines(
      EFFECT,
      'export const run = () => Effect.runPromise(Effect.sleep("1 second"));',
    ),
  };

  test(
    "reports every wait that can only run on the live clock, once",
    linted(files(live), (diags) => {
      expect(hitsFrom(diags, RULE)).toEqual(once(live));
      expect(messageOf(diags, RULE, "plain.test.ts")).toBe(
        "Tests never wait on the live clock with `Effect.sleep` (use `it.effect` or `TestClock.layer()`). [safe] Run Effect sleeps under it.effect or TestClock.layer() and advance TestClock instead of waiting on the live clock. (run `starship explain starship/no-real-timers-in-tests`)",
      );
      expect(messageOf(diags, RULE, "modifier.test.ts")).toStartWith(
        "Tests never wait on the live clock with `Effect.delay`",
      );
    }),
  );
});

describe("no-real-timers-in-tests on the virtual clock", () => {
  test(
    "allows waits in it.effect and it.scoped, under TestClock, in lazy testkit helpers, and in helpers those tests share",
    linted(
      files({
        "effect.test.ts": lines(
          EFFECT,
          IT,
          'it.effect("waits", () => Effect.gen(function* () { yield* Effect.sleep(1); }));',
          'it.scoped("waits", () => Effect.void.pipe(Effect.delay(1)));',
          'it.effect.only("waits", () => Effect.sleep(1));',
          'it.effect.each([1])("waits", (n) => Effect.sleep(n));',
        ),
        "test-effect.test.ts": lines(
          EFFECT,
          'import { test } from "@acme/testing";',
          'test.effect("waits", () => Effect.sleep(1));',
          'test.scoped("waits", () => Effect.sleep(1));',
        ),
        "aliased-harness.test.ts": lines(
          EFFECT,
          'import { it as check } from "@stacbuild/starship/testing";',
          "check.effect(title, () => Effect.sleep(1));",
        ),
        "layer.test.ts": lines(
          EFFECT,
          CLOCK,
          BUN,
          'test("waits", () => Effect.runPromise(Effect.gen(function* () {',
          "  const fiber = yield* Effect.forkChild(Effect.sleep(1));",
          '  yield* TestClock.adjust("1 second");',
          "  yield* Fiber.join(fiber);",
          "}).pipe(Effect.provide(TestClock.layer()))));",
        ),
        "aliased-clock.test.ts": lines(
          EFFECT,
          'import { TestClock as Clock } from "effect/testing";',
          BUN,
          'test("waits", () => run(Effect.sleep(1).pipe(Effect.provide(Clock.layer()))));',
        ),
        "namespace-clock.test.ts": lines(
          EFFECT,
          'import * as Testing from "effect/testing";',
          BUN,
          'test("waits", () => run(Effect.sleep(1).pipe(Effect.provide(Testing.TestClock.layer()))));',
        ),
        "context.test.ts": lines(
          'import { Effect, TestContext } from "effect";',
          BUN,
          'test("waits", () => run(Effect.sleep(1).pipe(Effect.provide(TestContext.TestContext))));',
        ),
        "shared.test.ts": lines(
          EFFECT,
          IT,
          "const nap = () => Effect.sleep(1);",
          'it.effect("naps", () => nap());',
        ),
        "shared-clock.test.ts": lines(
          EFFECT,
          CLOCK,
          BUN,
          "const nap = () => Effect.sleep(1);",
          'test("naps", () => run(nap().pipe(Effect.provide(TestClock.layer()))));',
        ),
        "source.testkit.ts": lines(
          EFFECT,
          "export const slow = Effect.gen(function* () { yield* Effect.sleep(1); return 1; });",
        ),
        "driver.oracle.test.ts": lines(
          EFFECT,
          "export const driver = () =>",
          "  play(() => Effect.gen(function* () { yield* Effect.sleep(1); }));",
        ),
        "clocked.testkit.ts": lines(
          EFFECT,
          CLOCK,
          "export const settle = () => {",
          "  const layer = TestClock.layer();",
          "  return Effect.runPromise(Effect.sleep(1).pipe(Effect.provide(layer)));",
          "};",
        ),
        "eager.testkit.ts": lines(
          EFFECT,
          "export const slow = Effect.provide(Effect.sleep(1), make(Effect.runSync(build)));",
        ),
        "foreign.test.ts": lines(
          'import { Effect } from "@acme/audio";',
          'import { sleep } from "@acme/device";',
          BUN,
          'test("plays", () => run(Effect.delay(1), sleep(1)));',
        ),
        "shadowed.test.ts": lines(
          'import { sleep } from "effect/Effect";',
          BUN,
          'test("plays", () => run((sleep: () => number) => sleep()));',
          "export type Sleep = typeof sleep;",
        ),
        "src/production.ts": lines(EFFECT, "export const nap = Effect.sleep(1);"),
      }),
      (diags) => {
        expect(hitsFrom(diags, RULE)).toEqual({});
      },
    ),
  );
});
