import { Array, Function, Option, String } from "effect";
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

const KIND_MOVES: ReadonlyArray<KindMoveRow> = [
  {
    rule: "starship/kind-matrix",
    from: ["shared"],
    to: ["platform", "domain", "vendor", "service", "ui"],
    text: "Keep {from} pure: move the values it needs from {to} into {from}, and make {to} depend on {from} instead.",
  },
  {
    rule: "starship/kind-matrix",
    from: ["platform"],
    to: ["domain", "vendor", "service", "ui"],
    text: "Invert the edge: {from} exposes a generic service or port, and {to} or the service supplies the business-specific part.",
  },
  {
    rule: "starship/kind-matrix",
    from: ["domain", "vendor"],
    to: ["platform"],
    text: "Return a typed failure or a value from {from}, and let the service that calls it retry, poll, or report with {to}. Do not declare a port in {from} that copies {to}.",
  },
  {
    rule: "starship/kind-matrix",
    from: ["platform"],
    to: ["platform"],
    text: "Take what {from} needs from {to} as a parameter or a Layer that the service provides, or declare platform: { serviceOnly: true } on {from} too when only services use it.",
  },
  {
    rule: "starship/kind-matrix",
    from: ["domain", "vendor"],
    to: ["service", "ui"],
    text: "Move what {from} needs from {to} down into {from} or a shared package; {to} keeps only wiring.",
  },
  {
    rule: "starship/kind-matrix",
    from: ["service"],
    to: ["service"],
    text: "Move the code both services need into a domain package (rules) or a shared package (values), and have both services depend on it.",
  },
  {
    rule: "starship/kind-matrix",
    from: ["ui"],
    to: ["ui"],
    text: "Move the components both need into a ui package that declares ui: { library: true }, move plain values into a shared package, and have {from} and {to} depend on them.",
  },
  {
    rule: "starship/kind-matrix",
    from: ["ui"],
    to: ["domain", "vendor", "platform"],
    text: "Keep {from} a ui library: take what it needs from {to} as props from the app that renders it, and move plain values into a shared package.",
  },
  {
    rule: "starship/kind-matrix",
    from: ["service", "ui"],
    to: ["service", "ui"],
    text: "Move the values both need into a shared package, and have {from} and {to} depend on it.",
  },
  {
    rule: "starship/domain-vendor-isolation",
    from: ["domain"],
    to: ["vendor"],
    text: "Declare a port (a Context.Service) in {from} for what it needs from {to}, and let the service provide it with a Layer built on {to}.",
  },
  {
    rule: "starship/domain-vendor-isolation",
    from: ["domain"],
    to: ["domain"],
    text: "Declare a port in {from} for the capability it needs from {to}, let the service wire {to} into it, and move shared values into a shared package.",
  },
  {
    rule: "starship/domain-vendor-isolation",
    from: ["vendor"],
    to: ["domain"],
    text: "Move the types {from} needs from {to} into a shared package, or let {to} declare the port {from} implements and the service wire it.",
  },
  {
    rule: "starship/domain-vendor-isolation",
    from: ["vendor"],
    to: ["vendor"],
    text: "Move the values both vendors share into a shared or platform package, and let the service compose {from} and {to}.",
  },
];

export const kindMove: {
  (from: KindEnd, to: KindEnd): (rule: string) => FixWay | undefined;
  (rule: string, from: KindEnd, to: KindEnd): FixWay | undefined;
} = Function.dual(3, (rule: string, from: KindEnd, to: KindEnd): FixWay | undefined => {
  const row = Option.getOrUndefined(
    Array.findFirst(
      KIND_MOVES,
      (move) => move.rule === rule && move.from.includes(from.kind) && move.to.includes(to.kind),
    ),
  );
  return row === undefined
    ? undefined
    : {
        safety: "care",
        text: String.replaceAll(
          "{to}",
          describeWorkspace(to),
        )(String.replaceAll("{from}", describeWorkspace(from))(row.text)),
      };
});

export const withKindMove: {
  (edge: KindEdge): (meta: RuleMeta) => RuleMeta;
  (meta: RuleMeta, edge: KindEdge): RuleMeta;
} = Function.dual(2, (meta: RuleMeta, edge: KindEdge): RuleMeta => {
  const move = kindMove(meta.id, edge.from, edge.to);
  if (move === undefined) {
    return meta;
  }
  const safe = Array.filter(meta.ways, (way) => way.safety === "safe");
  const rest = Array.filter(meta.ways, (way) => way.safety !== "safe");
  const [first, ...others] = [...safe, move, ...rest];
  return first === undefined ? meta : { ...meta, ways: [first, ...others] };
});
