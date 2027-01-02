import { Array, Order, Record } from "effect";
import { describe, expect, test } from "bun:test";
import type { StarshipConfigInput } from "../core/index.ts";
import type { LintProject } from "./project.testkit.ts";
import {
  hitsFrom,
  lines,
  lintTogether,
  messageOf,
  pkg,
  ROOT,
  starshipConfig,
  TSCONFIG,
} from "./project.testkit.ts";

const TARGETS = "starship(runtime-targets)";

const IO = "starship(io-imports)";

const EXTERNAL = "starship(external-imports)";

const PURE_MODULE = "starship(no-pure-modules-in-shell)";

const PACKAGES: StarshipConfigInput["workspaces"]["packages"] = {
  "@acme/model": { kind: "shared", targets: ["browser", "hermes"] },
  "@acme/edge": { kind: "shared", targets: ["workerd", "node"] },
  "@acme/anywhere": { kind: "shared" },
  "@acme/orders": { kind: "domain" },
  "@acme/web": {
    kind: "ui",
    targets: ["browser"],
    ui: { serverPaths: ["src/server"], allowServer: [] },
  },
  "@acme/mobile": { kind: "ui", targets: ["hermes"] },
  "@acme/kiosk": { kind: "ui" },
  "@acme/kit": { kind: "ui", ui: { library: true }, targets: ["browser", "hermes"] },
};

const DIRS = {
  "@acme/model": "packages/model",
  "@acme/edge": "packages/edge",
  "@acme/anywhere": "packages/anywhere",
  "@acme/orders": "packages/orders",
  "@acme/web": "apps/web",
  "@acme/mobile": "apps/mobile",
  "@acme/kiosk": "apps/kiosk",
  "@acme/kit": "packages/kit",
};

const project = (files: Readonly<Record<string, string>>): LintProject => ({
  config: starshipConfig({
    workspaces: { packages: PACKAGES },
    packs: [{ pack: "core" }, { pack: "thinShell", checkUiBrowserPureModules: true }],
  }),
  files: {
    "package.json": ROOT("packages/*", "apps/*"),
    "tsconfig.json": TSCONFIG,
    ...Record.fromEntries(
      Array.map(Record.toEntries(DIRS), ([name, dir]) => [`${dir}/package.json`, pkg(name)]),
    ),
    ...files,
  },
});

const within = (
  dir: string,
  files: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.map(Record.toEntries(files), ([name, text]) => [`${dir}/src/${name}`, text]),
  );

const value = (expression: string): string => `export const value = ${expression};\n`;

const using = (specifier: string, name = "x"): string =>
  `import { ${name} } from "${specifier}";\nexport const run = () => ${name};\n`;

const linted = lintTogether();

describe("starship/runtime-targets", () => {
  test(
    "reports an API one declared target lacks, through every way of reaching it",
    linted(
      project(
        within("packages/model", {
          "segmenter.ts": value("new Intl.Segmenter()"),
          "computed.ts": value('new Intl["Segmenter"]()'),
          "through-global.ts": value("new globalThis.Intl.Segmenter()"),
          "destructured.ts": "const { Segmenter } = Intl;\nexport const value = new Segmenter();\n",
          "nested.ts":
            "const { Intl: { Segmenter } } = globalThis;\nexport const value = Segmenter;\n",
          "temporal.ts": value("Temporal.Now.instant()"),
          "from-async.ts": value("Array.fromAsync([1])"),
          "buffer.ts": value('Buffer.from("a")'),
          "parser.ts": value("new DOMParser()"),
          "extends.ts": "export class Card extends HTMLElement {}\n",
        }),
      ),
      (diags) => {
        expect(hitsFrom(diags, TARGETS)).toEqual({
          "packages/model/src/segmenter.ts": 1,
          "packages/model/src/computed.ts": 1,
          "packages/model/src/through-global.ts": 1,
          "packages/model/src/destructured.ts": 1,
          "packages/model/src/nested.ts": 1,
          "packages/model/src/temporal.ts": 1,
          "packages/model/src/from-async.ts": 1,
          "packages/model/src/buffer.ts": 1,
          "packages/model/src/parser.ts": 1,
          "packages/model/src/extends.ts": 1,
        });
        const message = messageOf(diags, TARGETS, "packages/model/src/segmenter.ts");
        expect(message).toContain(
          "packages/model/src/segmenter.ts uses `Intl.Segmenter`, which is missing on hermes; @acme/model (shared) targets browser and hermes.",
        );
        expect(message).toContain("(run `starship explain starship/runtime-targets`)");
        expect(messageOf(diags, TARGETS, "packages/model/src/buffer.ts")).toContain(
          "which is missing on browser and hermes",
        );
      },
    ),
  );

  test(
    "passes types, typeof checks, shadowed names, ponyfills, portable APIs, and tests",
    linted(
      project(
        within("packages/model", {
          "types.ts": "export type Split = Intl.Segmenter | HTMLElement | Buffer;\n",
          "typeof.ts": value('typeof Intl.Segmenter === "function" && typeof Temporal'),
          "parameter.ts":
            "export const clip = (Temporal: { readonly now: number }) => Temporal.now;\n",
          "ponyfill.ts": lines(
            'import { Temporal } from "temporal-polyfill";',
            "export const value = Temporal.Now;",
          ),
          "members.ts": lines(
            "enum Node { CSS = 1 }",
            "export const value = { location: 1, history: Node.CSS };",
            "export abstract class Place { abstract location(): string; history = 1; }",
          ),
          "portable.ts": value('new Intl.NumberFormat("en").format(Object.keys({}).length)'),
          "env.ts": value("process.env.NODE_ENV"),
          "clip.testkit.ts": value("new Intl.Segmenter()"),
        }),
      ),
      (diags) => {
        expect(hitsFrom(diags, TARGETS)).toEqual({});
      },
    ),
  );

  test(
    "judges each workspace by its own targets, and leaves workspaces without targets alone",
    linted(
      project({
        ...within("packages/edge", {
          "segmenter.ts": value("new Intl.Segmenter()"),
          "buffer.ts": value('Buffer.from("a")'),
          "parser.ts": value("new DOMParser()"),
          "rewriter.ts": value("new HTMLRewriter()"),
        }),
        ...within("packages/anywhere", {
          "segmenter.ts": value("new Intl.Segmenter()"),
          "parser.ts": value("new DOMParser()"),
        }),
        ...within("apps/kiosk", { "view.ts": value("[Buffer, document.title]") }),
      }),
      (diags) => {
        expect(hitsFrom(diags, TARGETS)).toEqual({
          "packages/edge/src/parser.ts": 1,
          "packages/edge/src/rewriter.ts": 1,
        });
        expect(messageOf(diags, TARGETS, "packages/edge/src/rewriter.ts")).toContain(
          "which is missing on node",
        );
      },
    ),
  );

  test(
    "holds a mobile ui to hermes, a web ui to browsers except under ui.serverPaths, and a ui library to every target it lists",
    linted(
      project({
        ...within("apps/mobile", {
          "title.ts": value("document.title"),
          "store.ts": value('window.localStorage.getItem("a")'),
          "socket.ts": value('[new WebSocket("wss://x"), window]'),
        }),
        ...within("apps/web", {
          "title.ts": value('[document.title, localStorage.getItem("a"), new Intl.Segmenter()]'),
          "bytes.ts": value('Buffer.from("a")'),
          "server/bytes.ts": value('Buffer.from("a")'),
        }),
        ...within("packages/kit", {
          "title.ts": value("document.title"),
          "server/bytes.ts": value('Buffer.from("a")'),
          "socket.ts": value('new WebSocket("wss://x")'),
        }),
      }),
      (diags) => {
        expect(hitsFrom(diags, TARGETS)).toEqual({
          "apps/mobile/src/title.ts": 1,
          "apps/mobile/src/store.ts": 1,
          "apps/web/src/bytes.ts": 1,
          "packages/kit/src/title.ts": 1,
          "packages/kit/src/server/bytes.ts": 1,
        });
      },
    ),
  );
});

const NATIVE = {
  "sqlite.ts": using("expo-sqlite", "openDatabaseSync"),
  "haptics.ts": using("expo-haptics", "impactAsync"),
  "async-storage.ts": using("@react-native-async-storage/async-storage", "getItem"),
  "mmkv.ts": using("react-native-mmkv", "MMKV"),
  "fetch.ts": using("expo/fetch", "fetch"),
  "nitro.ts": using("nitro-sqlite", "open"),
  "navigation.ts": using("@react-navigation/native", "useNavigation"),
};

const FRAMEWORKS = {
  "native.ts": using("react-native", "Platform"),
  "router.ts": using("expo-router", "router"),
  "atoms.ts": using("@effect/atom-react", "useAtomValue"),
};

const named = (dir: string, files: Readonly<Record<string, string>>): Record<string, number> =>
  Record.fromEntries(Array.map(Record.keys(files), (name) => [`${dir}/src/${name}`, 1]));

describe("native modules and browser state", () => {
  test(
    "a shared package imports no native module, once per import, whether or not it declares targets",
    linted(
      project({
        ...within("packages/anywhere", { ...NATIVE, ...FRAMEWORKS }),
        ...within("packages/model", {
          ...NATIVE,
          "types.ts": lines(
            'import type { ViewStyle } from "react-native";',
            'import type { SQLiteDatabase } from "expo-sqlite";',
            "export type Both = ViewStyle | SQLiteDatabase;",
          ),
        }),
      }),
      (diags) => {
        expect(hitsFrom(diags, IO)).toEqual({
          ...named("packages/anywhere", NATIVE),
          ...named("packages/model", NATIVE),
        });
        expect(Array.sort(Record.keys(hitsFrom(diags, EXTERNAL)), Order.String)).toEqual([
          "packages/anywhere/src/atoms.ts",
          "packages/anywhere/src/native.ts",
          "packages/anywhere/src/router.ts",
          "packages/model/src/types.ts",
        ]);
        expect(messageOf(diags, IO, "packages/model/src/haptics.ts")).toContain(
          '@acme/model (shared) must not reach a native module ("expo-haptics" in packages/model/src/haptics.ts)',
        );
      },
    ),
  );

  test(
    "a shared package reads no browser state, reported by io-imports alone",
    linted(
      project(
        within("packages/model", {
          "title.ts": value("document.title"),
          "store.ts": value('globalThis.localStorage.getItem("a")'),
          "window.ts": value("window.innerWidth"),
          "agent.ts": "const { userAgent } = navigator;\nexport const value = userAgent;\n",
          "request.ts": value("new XMLHttpRequest()"),
          "guard.ts": value('typeof window === "undefined"'),
          "local.ts":
            "export const place = (location: string, history: string) => location + history;\n",
          "types.ts": "export type Doc = typeof document | Document;\n",
        }),
      ),
      (diags) => {
        expect(hitsFrom(diags, IO)).toEqual({
          "packages/model/src/title.ts": 1,
          "packages/model/src/store.ts": 1,
          "packages/model/src/window.ts": 1,
          "packages/model/src/agent.ts": 1,
          "packages/model/src/request.ts": 1,
        });
        expect(hitsFrom(diags, TARGETS)).toEqual({});
        expect(messageOf(diags, IO, "packages/model/src/title.ts")).toContain(
          "@acme/model (shared) must not reach browser state (`document` in packages/model/src/title.ts): a shared package stays free of I/O. [care] Move native modules and browser state into the ui workspace",
        );
      },
    ),
  );

  test(
    "a domain package opens native SQLite only in src/repo/, and other kinds keep their browser globals",
    linted(
      project({
        ...within("packages/orders", {
          "drafts.ts": using("expo-sqlite", "openDatabaseSync"),
          "repo/drafts.ts": using("expo-sqlite", "openDatabaseSync"),
          "title.ts": value("document.title"),
        }),
        ...within("apps/kiosk", { "title.ts": value("document.title") }),
      }),
      (diags) => {
        expect(hitsFrom(diags, IO)).toEqual({ "packages/orders/src/drafts.ts": 1 });
      },
    ),
  );

  test(
    "native adapters and screens in a ui workspace are shell modules without browserPackages",
    linted(
      project(
        within("apps/kiosk", {
          ...NATIVE,
          ...FRAMEWORKS,
          "style.ts": lines(
            'import type { ViewStyle } from "react-native";',
            "export const box = (width: number): ViewStyle => ({ width });",
          ),
          "total.ts": "export const total = (a: number): number => a + 1;\n",
          "lookalike.ts": using("react-nativeish"),
        }),
      ),
      (diags) => {
        expect(hitsFrom(diags, PURE_MODULE)).toEqual({
          "apps/kiosk/src/total.ts": 1,
          "apps/kiosk/src/lookalike.ts": 1,
        });
      },
    ),
  );
});
