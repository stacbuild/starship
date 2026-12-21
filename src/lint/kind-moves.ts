import type { FixWay, RuleMeta, StarshipKind } from "../core/index.ts";
import { describeWorkspace } from "./rules/scope.ts";

type KindEnd = {
  readonly name: string;
  readonly kind: StarshipKind;
};

type KindEdge = {
  readonly from: KindEnd;
  readonly to: KindEnd;
};

type KindMoveRow = {
  readonly rule: string;
  readonly from: ReadonlyArray<StarshipKind>;
  readonly to: ReadonlyArray<StarshipKind>;
  readonly text: string;
};

const EVERY_KIND: ReadonlyArray<StarshipKind> = [
  "app",
  "domain",
  "vendor",
  "platform",
  "shared",
  "tooling",
];

const KIND_MOVES: ReadonlyArray<KindMoveRow> = [
  {
    rule: "starship/kind-matrix",
    from: ["shared"],
    to: ["platform", "domain", "vendor", "app"],
    text: "Keep {from} pure: move the values it needs from {to} into {from}, and make {to} depend on {from} instead.",
  },
  {
    rule: "starship/kind-matrix",
    from: ["platform"],
    to: ["domain", "vendor", "app"],
    text: "Invert the edge: {from} exposes a generic service or port, and {to} or the app supplies the business-specific part.",
  },
  {
    rule: "starship/kind-matrix",
    from: ["domain", "vendor"],
    to: ["app"],
    text: "Move what {from} needs from {to} down into {from} or a shared package; the app keeps only wiring and calls {from}.",
  },
  {
    rule: "starship/kind-matrix",
    from: ["app"],
    to: ["app"],
    text: "Move the code both apps need into a domain package (rules) or a shared package (values), and have both apps depend on it.",
  },
  {
    rule: "starship/domain-vendor-isolation",
    from: ["domain"],
    to: ["vendor"],
    text: "Declare a port (a Context.Service) in {from} for what it needs from {to}, and let the app provide it with a Layer built on {to}.",
  },
  {
    rule: "starship/domain-vendor-isolation",
    from: ["domain"],
    to: ["domain"],
    text: "Declare a port in {from} for the capability it needs from {to}, let the app wire {to} into it, and move shared values into a shared package.",
  },
  {
    rule: "starship/domain-vendor-isolation",
    from: ["vendor"],
    to: ["domain"],
    text: "Move the types {from} needs from {to} into a shared package, or let {to} declare the port {from} implements and the app wire it.",
  },
  {
    rule: "starship/domain-vendor-isolation",
    from: ["vendor"],
    to: ["vendor"],
    text: "Move the values both vendors share into a shared or platform package, and let the app compose {from} and {to}.",
  },
  {
    rule: "starship/tooling-no-prod-import",
    from: EVERY_KIND,
    to: ["tooling"],
    text: "Import {to} only from tests and list it in devDependencies, or move the code production needs out of {to} into a platform or shared package.",
  },
];

export function kindMove(rule: string, from: KindEnd, to: KindEnd): FixWay | undefined {
  const row = KIND_MOVES.find(
    (move) => move.rule === rule && move.from.includes(from.kind) && move.to.includes(to.kind),
  );
  return row === undefined
    ? undefined
    : {
        safety: "care",
        text: row.text
          .replaceAll("{from}", describeWorkspace(from))
          .replaceAll("{to}", describeWorkspace(to)),
      };
}

export function withKindMove(meta: RuleMeta, edge: KindEdge): RuleMeta {
  const move = kindMove(meta.id, edge.from, edge.to);
  return move === undefined ? meta : { ...meta, ways: [move, ...meta.ways] };
}
