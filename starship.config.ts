import { Array } from "effect";
import { Starship } from "@stacbuild/starship";

const CORE = "core";

const LIBRARIES = [
  "dag",
  "lint",
  "effect",
  "oracle",
  "context",
  "papercut",
  "sunset",
  "tsconfig",
  "deadcode",
  "testing",
];

export default Starship.define({
  workspaces: {
    packages: {
      "@stacbuild/starship": {
        kind: "tooling",
        allowedPaths: ["src", "actions", "templates", "scripts", "evals", "*.config.ts"],
        zones: [
          { name: "core", paths: ["src/core"], allowZones: [], allowExternal: false },
          { name: "dag", paths: ["src/dag"], allowZones: ["core"], allowExternal: false },
          { name: "lint", paths: ["src/lint"], allowZones: ["core"], allowExternal: false },
          { name: "effect", paths: ["src/effect"], allowZones: [], allowExternal: false },
          { name: "oracle", paths: ["src/oracle"], allowZones: ["core"], allowExternal: false },
          { name: "context", paths: ["src/context"], allowZones: ["core"], allowExternal: false },
          { name: "papercut", paths: ["src/papercut"], allowZones: [], allowExternal: false },
          { name: "sunset", paths: ["src/sunset"], allowZones: [], allowExternal: false },
          {
            name: "tsconfig",
            paths: ["src/tsconfig"],
            allowZones: ["core", "dag"],
            allowExternal: false,
          },
          {
            name: "deadcode",
            paths: ["src/deadcode"],
            allowZones: ["core", "dag", "tsconfig"],
            allowExternal: false,
          },
          { name: "testing", paths: ["src/testing"], allowZones: ["core"], allowExternal: false },
          {
            name: "cli",
            paths: ["src/cli"],
            allowZones: [CORE, ...LIBRARIES],
            allowExternal: false,
          },
        ],
      },
    },
  },
  packs: [
    Starship.core(),
    Starship.tsconfig({ exclude: ["evals/m3/**"] }),
    Starship.deadCode({
      entry: ["actions/oracle-cache/github.ts", "actions/oracle-cache/source.ts", "evals/run.ts"],
      ignore: ["actions/oracle-cache/bundle/**", "templates/**", "evals/m3/**"],
      packageExports: "public",
    }),
    Starship.oxlint({ ignorePatterns: ["actions/oracle-cache/bundle/**", "evals/m3/**"] }),
    Starship.prose({ exclude: ["actions/oracle-cache/bundle/**", "evals/m3/**"] }),
    Starship.effect(),
    Starship.oracle({
      strict: [
        {
          packages: ["@stacbuild/starship"],
          exclude: ["src/cli", ...Array.map(LIBRARIES, (name) => `src/${name}`)],
        },
      ],
    }),
    Starship.sunsets({ file: "sunsets.yaml" }),
    Starship.papercuts({ file: "papercuts.yaml" }),
    Starship.context({ allowMarkdown: ["evals/**"] }),
    Starship.fileSize({
      budgets: [
        { max: 700, paths: ["src/cli/commands.ts", "src/oracle/lock.ts"] },
        { max: 900, paths: ["src/effect/plugin.ts"] },
        { max: 1500, paths: ["src/oracle/plugin.ts"] },
        { max: 1400, paths: ["src/oracle/runner.ts"] },
      ],
    }),
  ],
});
