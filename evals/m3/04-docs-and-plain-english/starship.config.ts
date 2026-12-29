import { Starship } from "@stacbuild/starship";

export default Starship.define({
  workspaces: {
    packages: {
      "@acme/membership": { kind: "domain" },
    },
  },
  packs: [
    Starship.boundaries(),
    Starship.effect(),
    Starship.oracle({ lock: false }),
    Starship.sunsets(),
    Starship.papercuts(),
    Starship.context(),
  ],
});
