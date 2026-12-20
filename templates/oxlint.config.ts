import { toOxlintConfig } from "@stacbuild/starship/lint";
import config from "./starship.config.ts";

export default toOxlintConfig(config, { root: import.meta.dir });
