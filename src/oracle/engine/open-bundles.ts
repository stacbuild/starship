import { Array } from "effect";
import { bundleFile, bundleFiles, failingBundle } from "./bundling.ts";
import { buildProblemOf } from "./error-text.ts";
import type { Bundle } from "./messages.ts";
import type { PackageClient } from "./package-client.ts";
import { isRefusal } from "./refusals.ts";

const UNREAD =
  "it has no oracleProperty call with an owns list that the engine can read, so none of its laws judges a mutant";

const unlessRefused = async <Value>(
  building: Promise<Value>,
  otherwise: (problem: string) => Value | Promise<Value>,
): Promise<Value> => {
  try {
    return await building;
  } catch (error) {
    if (isRefusal(error)) {
      throw error;
    }
    return otherwise(buildProblemOf(error).message);
  }
};

type Bundling = {
  readonly code: ReadonlyMap<string, string>;
  readonly onLoaded: PackageClient["loaded"];
};

const bundleOrFail = (file: string, { code, onLoaded }: Bundling): Promise<Bundle> =>
  unlessRefused(bundleFile({ file, replaced: code, onLoaded }), (problem) =>
    failingBundle(file, problem),
  );

export const bundleAll = ({
  files,
  pkg,
  ...bundling
}: Bundling & {
  readonly files: ReadonlyArray<string>;
  readonly pkg: string;
}): Promise<ReadonlyArray<Bundle>> =>
  unlessRefused(bundleFiles(files, pkg, bundling.code, bundling.onLoaded), () =>
    Promise.all(Array.map(files, (file) => bundleOrFail(file, bundling))),
  );

export const whyUnread = ({
  file,
  code,
}: Pick<Bundling, "code"> & { readonly file: string }): Promise<string> =>
  unlessRefused(
    bundleFile({ file, replaced: code }).then(() => UNREAD),
    (problem) => problem,
  );
