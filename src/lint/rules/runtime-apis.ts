import { Array } from "effect";
import type { RuntimeTarget } from "../../core/index.ts";

export const BROWSER_STATE: ReadonlySet<string> = new Set([
  "document",
  "window",
  "navigator",
  "location",
  "history",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "caches",
  "cookieStore",
]);

export const SHARED_IO: ReadonlySet<string> = new Set([...BROWSER_STATE, "XMLHttpRequest"]);

type Availability = {
  readonly on: ReadonlyArray<RuntimeTarget>;
  readonly apis: ReadonlyArray<string>;
};

const AVAILABILITY: ReadonlyArray<Availability> = [
  {
    on: ["node", "workerd", "browser"],
    apis: [
      "Intl.DisplayNames",
      "Intl.DurationFormat",
      "Intl.ListFormat",
      "Intl.Locale",
      "Intl.PluralRules",
      "Intl.RelativeTimeFormat",
      "Intl.Segmenter",
      "Intl.supportedValuesOf",
      "Temporal",
      "Array.fromAsync",
      "SharedArrayBuffer",
      "Atomics",
      "WebAssembly",
      "crypto",
      "ReadableStream",
      "WritableStream",
      "TransformStream",
      "CompressionStream",
      "DecompressionStream",
      "TextDecoderStream",
      "TextEncoderStream",
      "MessageChannel",
      "URLPattern",
    ],
  },
  { on: ["node", "browser"], apis: ["BroadcastChannel"] },
  { on: ["workerd", "browser"], apis: ["caches", "EventSource"] },
  { on: ["browser", "hermes"], apis: ["window", "XMLHttpRequest", "FileReader"] },
  { on: ["browser", "hermes"], apis: ["requestAnimationFrame", "cancelAnimationFrame", "alert"] },
  {
    on: ["browser"],
    apis: [
      "document",
      "location",
      "history",
      "localStorage",
      "sessionStorage",
      "indexedDB",
      "cookieStore",
      "confirm",
      "prompt",
      "matchMedia",
      "getComputedStyle",
      "customElements",
      "HTMLElement",
      "Element",
      "Node",
      "Document",
      "DOMParser",
      "XMLSerializer",
      "MutationObserver",
      "ResizeObserver",
      "Image",
      "ImageData",
      "Path2D",
      "OffscreenCanvas",
      "Audio",
      "AudioContext",
      "MediaRecorder",
      "Notification",
      "CSS",
      "Worker",
      "SharedWorker",
    ],
  },
  { on: ["node", "workerd", "hermes"], apis: ["global", "setImmediate", "clearImmediate"] },
  { on: ["node", "workerd"], apis: ["Buffer", "process"] },
  { on: ["node"], apis: ["__dirname", "__filename"] },
  { on: ["workerd"], apis: ["HTMLRewriter", "WebSocketPair"] },
];

export function runtimeGaps(
  targets: ReadonlyArray<RuntimeTarget>,
): ReadonlyMap<string, ReadonlyArray<RuntimeTarget>> {
  return new Map(
    Array.flatMap(AVAILABILITY, ({ on, apis }) => {
      const missing = Array.filter([...new Set(targets)], (target) => !on.includes(target));
      return missing.length === 0 ? [] : Array.map(apis, (api) => [api, missing] as const);
    }),
  );
}
