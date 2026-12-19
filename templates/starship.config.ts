import type { StarshipConfigInput } from "@stacbuild/starship";

export default {
  workspaces: {
    packages: {},
    globs: {},
  },
  packs: [{ pack: "core" }, { pack: "sunsets" }, { pack: "papercuts" }, { pack: "context" }],
} satisfies StarshipConfigInput;
