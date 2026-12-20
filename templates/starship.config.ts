import { Starship } from "@stacbuild/starship";

export default Starship.define({
  workspaces: {
    packages: {},
  },
  packs: [Starship.core(), Starship.sunsets(), Starship.papercuts(), Starship.context()],
});
