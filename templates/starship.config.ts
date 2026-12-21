import { Starship } from "@stacbuild/starship";

export default Starship.define({
  workspaces: {
    packages: {},
  },
  packs: [
    Starship.boundaries(),
    Starship.tsconfig(),
    Starship.lintBugs(),
    Starship.lintStyle(),
    Starship.deadCode(),
    Starship.testing(),
    Starship.prose(),
    Starship.sunsets(),
    Starship.papercuts(),
    Starship.context(),
  ],
});
