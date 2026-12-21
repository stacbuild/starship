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
  return zones.find((zone) => zone.paths.some((path) => matchGlobWithin(path, file)));
}

export function evaluateZoneImport(
  zones: ReadonlyArray<ZoneRule>,
  fromFileRelative: string,
  toFileRelative: string,
): PolicyFinding | undefined {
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
}

export function shadowedZonePaths(zones: ReadonlyArray<ZoneRule>): ReadonlyArray<ShadowedZonePath> {
  return zones.flatMap((zone, index) =>
    zone.paths.flatMap((path) => {
      const covering = zones
        .slice(0, index)
        .flatMap((earlier) =>
          earlier.paths.map((earlierPath) => ({ zone: earlier.name, path: earlierPath })),
        )
        .find((candidate) => globCovers(candidate.path, path));
      return covering === undefined
        ? []
        : [{ zone: zone.name, path, coveringZone: covering.zone, coveringPath: covering.path }];
    }),
  );
}

export function evaluateZones(policy: CompiledPolicy): ReadonlyArray<PolicyFinding> {
  return policy.workspaces.flatMap((workspace) =>
    shadowedZonePaths(workspace.zones ?? []).map((shadowed) => ({
      rule: "starship/shadowed-zone",
      file: "starship.config.ts",
      detail: `"${workspace.name}": zone "${shadowed.zone}" path "${shadowed.path}" is never reached: zone "${shadowed.coveringZone}" path "${shadowed.coveringPath}" comes first and holds every file it holds`,
      meta: CORE_RULE_META["starship/shadowed-zone"],
    })),
  );
}
