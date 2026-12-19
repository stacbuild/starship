import { createEffectJsPlugin } from "@stacbuild/starship/effect";
import { toOxlintConfig } from "@stacbuild/starship/lint";
import { createOracleJsPlugin } from "@stacbuild/starship/oracle/lint";
import {
  quarantinedPaths,
  sunsetImportWaivers,
  sunsetLintOverrides,
} from "@stacbuild/starship/sunset";
import config from "./starship.config.ts";

const root = import.meta.dir;

export default toOxlintConfig(config, {
  root,
  waivers: sunsetImportWaivers(root),
  quarantinePaths: quarantinedPaths(root),
  lintOverrides: sunsetLintOverrides(root),
  jsPlugins: [createEffectJsPlugin(), createOracleJsPlugin()],
});
