import { Array, Function, Option } from "effect";
import { CORE_RULE_META } from "./diagnostics.ts";
import type { PolicyFinding } from "./diagnostics.ts";
import { globCovers, matchGlobWithin } from "./glob.ts";
import type { CompiledPolicy, ZoneRule } from "./schema.ts";

export type ShadowedZonePath = {
  readonly zone: string;
  readonly path: string;
  readonly coveringZone: string;
  readonly coveringPath: string;
};

function zoneOf(zones: ReadonlyArray<ZoneRule>, file: string): ZoneRule | undefined {
  return Option.getOrUndefined(
    Array.findFirst(zones, (zone) => Array.some(zone.paths, (path) => matchGlobWithin(path, file))),
  );
}

export const evaluateZoneImport: {
  (
    fromFileRelative: string,
    toFileRelative: string,
  ): (zones: ReadonlyArray<ZoneRule>) => PolicyFinding | undefined;
  (
    zones: ReadonlyArray<ZoneRule>,
    fromFileRelative: string,
    toFileRelative: string,
  ): PolicyFinding | undefined;
} = Function.dual(
  3,
  (
    zones: ReadonlyArray<ZoneRule>,
    fromFileRelative: string,
    toFileRelative: string,
  ): PolicyFinding | undefined => {
    const from = zoneOf(zones, fromFileRelative);
    const to = zoneOf(zones, toFileRelative);
    if (from === undefined || from === to) {
      return undefined;
    }
    const blocked =
      to === undefined
        ? from.allowExternal === false
        : (from.denyZones ?? []).includes(to.name) ||
          (from.allowZones !== undefined && !from.allowZones.includes(to.name));
    return blocked
      ? {
          rule: "starship/import-zone",
          detail: `${fromFileRelative} in zone "${from.name}" must not import ${toFileRelative}`,
          meta: CORE_RULE_META["starship/import-zone"],
        }
      : undefined;
  },
);

export function shadowedZonePaths(zones: ReadonlyArray<ZoneRule>): ReadonlyArray<ShadowedZonePath> {
  return Array.flatMap(zones, (zone, index) =>
    Array.flatMap(zone.paths, (path) => {
      const covering = Option.getOrUndefined(
        Array.findFirst(
          Array.flatMap(zones.slice(0, index), (earlier) =>
            Array.map(earlier.paths, (earlierPath) => ({ zone: earlier.name, path: earlierPath })),
          ),
          (candidate) => globCovers(candidate.path, path),
        ),
      );
      return covering === undefined
        ? []
        : [{ zone: zone.name, path, coveringZone: covering.zone, coveringPath: covering.path }];
    }),
  );
}

export function evaluateZones(policy: CompiledPolicy): ReadonlyArray<PolicyFinding> {
  return Array.flatMap(policy.workspaces, (workspace) =>
    Array.map(shadowedZonePaths(workspace.zones ?? []), (shadowed) => ({
      rule: "starship/shadowed-zone",
      file: "starship.config.ts",
      detail: `"${workspace.name}": zone "${shadowed.zone}" path "${shadowed.path}" is never reached: zone "${shadowed.coveringZone}" path "${shadowed.coveringPath}" comes first and holds every file it holds`,
      meta: CORE_RULE_META["starship/shadowed-zone"],
    })),
  );
}
