import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import type { Observation, OracleLaw } from "@stacbuild/starship/oracle";
import { Array, Option, Order, Record, Result, Schema } from "effect";
import { packLayers, PYRAMID_TAGS } from "./layers.ts";
import type { PackLayers } from "./layers.ts";
import type { Pack } from "./packs.ts";
import { Starship, StarshipConfig } from "./starship.ts";

const LAW = {
  statement: Array.join(
    [
      "Each pyramid layer resolves to one pack or to nothing.",
      "- A pack the config declares for the layer wins.",
      "- Without one, the core pack supplies the layer's default.",
      "- Without either, the layer has no pack.",
      "The layers are boundaries, tsconfig, lint bugs, lint style, testing, prose, and dead code.",
      "Packs outside the pyramid never change the result.",
      "A config resolves the same way after a JSON round trip.",
    ],
    "\n",
  ),
  authority:
    "Starship M2 blueprint, sections 0 (D2: Starship.core() is every pyramid pack at its defaults, and an explicit pack replaces that one default) and 1.1 (pack table and packLayers).",
  limits:
    "One shared workspace; each pyramid pack is absent, built bare, or built with a fixed set of options; up to five packs outside the pyramid; pack order varies by rotation.",
} satisfies OracleLaw;

const TAGS = [
  "boundaries",
  "tsconfig",
  "lintBugs",
  "lintStyle",
  "testing",
  "prose",
  "deadCode",
] as const;

type Tag = (typeof TAGS)[number];

type Mode = "absent" | "bare" | "full";

type LayersHistory = {
  readonly core: boolean;
  readonly modes: Readonly<Record<Tag, Mode>>;
  readonly others: ReadonlyArray<number>;
  readonly rotation: number;
};

type Resolved = ReadonlyArray<readonly [string, Pack | null]>;

const FULL: Readonly<Record<Tag, Pack>> = {
  boundaries: Starship.boundaries(),
  tsconfig: Starship.tsconfig({ relax: ["isolatedModules"], exclude: ["legacy/tsconfig.json"] }),
  lintBugs: Starship.lintBugs({ typeAware: false }),
  lintStyle: Starship.lintStyle(),
  testing: Starship.testing({ testBlocks: ["it.prop"] }),
  prose: Starship.prose({ exclude: ["changes/**"], comments: false }),
  deadCode: Starship.deadCode({
    entry: ["scripts/seed.ts"],
    ignore: ["templates/**"],
    exports: false,
    types: false,
    packageExports: "internal",
  }),
};

const OTHERS: ReadonlyArray<Pack> = [
  Starship.effect({ hosts: ["@acme/a"] }),
  Starship.sunsets(),
  Starship.papercuts({ file: "ops/papercuts.yaml" }),
  Starship.context({ agentsMaxLines: 200 }),
  Starship.oxlint({ rules: { "no-console": "off" } }),
];

const attempt = <A>(run: () => A): A | "threw" => {
  try {
    return run();
  } catch {
    return "threw";
  }
};

const observed = (
  observations: ReadonlyArray<Observation>,
  checkpoint: string,
): Observation | undefined =>
  Option.getOrUndefined(
    Array.findFirst(observations, (observation) => observation.checkpoint === checkpoint),
  );

const modeOf = (history: LayersHistory, tag: Tag): Mode =>
  tag === "boundaries" && !history.core && history.modes.boundaries === "absent"
    ? "bare"
    : history.modes[tag];

const declaredPack = (tag: Tag, mode: Mode): Pack | null =>
  mode === "absent" ? null : mode === "bare" ? { pack: tag } : FULL[tag];

const packsOf = (history: LayersHistory): ReadonlyArray<Pack> => {
  const packs = [
    ...(history.core ? [Starship.core()] : []),
    ...Array.flatMap(TAGS, (tag) => {
      const pack = declaredPack(tag, modeOf(history, tag));
      return pack === null ? [] : [pack];
    }),
    ...Array.flatMap(history.others, (index) => OTHERS.slice(index, index + 1)),
  ];
  const cut = history.rotation % packs.length;
  return [...packs.slice(cut), ...packs.slice(0, cut)];
};

const configOf = (packs: ReadonlyArray<Pack>): StarshipConfig =>
  Starship.define({ workspaces: { packages: { "@acme/a": { kind: "shared" } } }, packs });

const byTag = Order.mapInput(Order.String, ([tag]: readonly [string, Pack | null]) => tag);

const resolvedOf = (layers: PackLayers): Resolved =>
  Array.sort(
    Array.map(Record.toEntries(layers), ([tag, pack]): readonly [string, Pack | null] => [
      tag,
      pack ?? null,
    ]),
    byTag,
  );

const modelResolved = (history: LayersHistory): Resolved =>
  Array.sort(
    Array.map(TAGS, (tag): readonly [string, Pack | null] => [
      tag,
      declaredPack(tag, modeOf(history, tag)) ?? (history.core ? { pack: tag } : null),
    ]),
    byTag,
  );

const STATE_DECLARED_OVER_CORE = "declared-pack-replaces-core-default";
const STATE_CORE_DEFAULT = "core-fills-undeclared-tag";
const STATE_NOTHING = "undeclared-tag-without-core-is-empty";
const STATE_DECLARED_ALONE = "declared-pack-without-core";
const STATE_OTHERS = "packs-outside-the-pyramid-present";

const historyStates = (history: LayersHistory): ReadonlyArray<string> => [
  ...Array.map(TAGS, (tag) => {
    const mode = modeOf(history, tag);
    return mode === "absent"
      ? history.core
        ? STATE_CORE_DEFAULT
        : STATE_NOTHING
      : history.core
        ? STATE_DECLARED_OVER_CORE
        : STATE_DECLARED_ALONE;
  }),
  ...(history.others.length > 0 ? [STATE_OTHERS] : []),
];

const modeArbitrary: fc.Arbitrary<Mode> = fc.constantFrom("absent", "bare", "full");

const historyArbitrary: fc.Arbitrary<LayersHistory> = fc.record({
  core: fc.boolean(),
  modes: fc.record({
    boundaries: modeArbitrary,
    tsconfig: modeArbitrary,
    lintBugs: modeArbitrary,
    lintStyle: modeArbitrary,
    testing: modeArbitrary,
    prose: modeArbitrary,
    deadCode: modeArbitrary,
  }),
  others: fc.uniqueArray(fc.nat({ max: OTHERS.length - 1 }), { maxLength: OTHERS.length }),
  rotation: fc.nat({ max: 20 }),
});

oracleProperty({
  id: "pack-layers",
  owns: ["src/core/layers.ts"],
  law: LAW,
  histories: {
    arbitrary: historyArbitrary,
    runs: 100,
    fixedSeeds: [1],
    states: [
      STATE_DECLARED_OVER_CORE,
      STATE_CORE_DEFAULT,
      STATE_NOTHING,
      STATE_DECLARED_ALONE,
      STATE_OTHERS,
    ],
    constructed: [
      {
        name: "core with some declared pyramid packs and packs outside the pyramid",
        enters: [STATE_DECLARED_OVER_CORE, STATE_CORE_DEFAULT, STATE_OTHERS],
        build: () => ({
          core: true,
          modes: {
            boundaries: "absent",
            tsconfig: "full",
            lintBugs: "bare",
            lintStyle: "absent",
            testing: "full",
            prose: "absent",
            deadCode: "full",
          },
          others: [0, 2, 4],
          rotation: 3,
        }),
      },
      {
        name: "boundaries and prose without core leave the other tags empty",
        enters: [STATE_DECLARED_ALONE, STATE_NOTHING],
        build: () => ({
          core: false,
          modes: {
            boundaries: "bare",
            tsconfig: "absent",
            lintBugs: "absent",
            lintStyle: "absent",
            testing: "absent",
            prose: "full",
            deadCode: "absent",
          },
          others: [],
          rotation: 1,
        }),
      },
    ],
  },
  model: (history): Resolved => modelResolved(history),
  driver: (history, observe) => {
    const config = attempt(() => configOf(packsOf(history)));
    observe("tags", Array.sort([...PYRAMID_TAGS], Order.String));
    observe("layers", config === "threw" ? "threw" : attempt(() => resolvedOf(packLayers(config))));
    observe(
      "pyramid-only",
      config === "threw"
        ? "threw"
        : attempt(() =>
            resolvedOf(
              packLayers({
                packs: Array.filter(
                  config.packs,
                  (pack) => !Array.some(OTHERS, (other) => other.pack === pack.pack),
                ),
              }),
            ),
          ),
    );
    observe(
      "round-trip",
      config === "threw"
        ? "threw"
        : attempt(() => {
            const codec = Schema.fromJsonString(StarshipConfig);
            const encoded = Result.getOrThrow(Schema.encodeResult(codec)(config));
            const decoded = Result.getOrThrow(Schema.decodeResult(codec)(encoded));
            return resolvedOf(packLayers(decoded));
          }),
    );
  },
  check: (_history, observations, expected) =>
    differs(
      "tags",
      "pyramid tags",
      observed(observations, "tags")?.value,
      Array.sort([...TAGS], Order.String),
    ) ??
    differs("layers", "pack layers", observed(observations, "layers")?.value, expected) ??
    differs(
      "pyramid-only",
      "packs outside the pyramid",
      observed(observations, "pyramid-only")?.value,
      expected,
    ) ??
    differs(
      "round-trip",
      "json round trip",
      observed(observations, "round-trip")?.value,
      expected,
    ) ??
    pass,
  reached: (history) => historyStates(history),
  calibrations: [
    {
      name: "dropping the core defaults fails",
      law: "pack layers",
      history: {
        constructed: "core with some declared pyramid packs and packs outside the pyramid",
      },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "layers"
            ? {
                ...observation,
                value: Array.map(Array.sort([...TAGS], Order.String), (tag) => [tag, null]),
              }
            : observation,
        ),
    },
  ],
});
