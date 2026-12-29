import { Array, Function, Order, String } from "effect";
import { messageOf } from "./error-text.ts";
import type { FoundOwners, OwnersReply, OwnersRequest, PackageOwners } from "./owners-request.ts";
import type { PackageAnswer } from "./package-messages.ts";
import type { TypeProject } from "./type-errors.ts";
import { findTypeErrors } from "./type-errors.ts";

type Asked<Value> = { readonly package: number; readonly request: Value };

type Gathering<Value> = {
  readonly add: (owner: number, request: Value | undefined) => void;
};

type Analyses = {
  readonly owners: Gathering<OwnersRequest>["add"];
  readonly types: Gathering<ReadonlyArray<TypeProject>>["add"];
  readonly leave: (owner: number) => void;
};

const gather = <Value>(
  packages: number,
  start: (asked: ReadonlyArray<Asked<Value>>) => void,
): Gathering<Value> => {
  const heard = new Set<number>();
  const asked: Array<Asked<Value>> = [];
  return {
    add: (owner, request) => {
      if (heard.has(owner)) {
        return;
      }
      heard.add(owner);
      if (request !== undefined) {
        asked.push({ package: owner, request });
      }
      if (heard.size === packages && asked.length > 0) {
        start(asked);
      }
    },
  };
};

export const createAnalyses: {
  (post: (owner: number, answer: PackageAnswer) => void): (packages: number) => Analyses;
  (packages: number, post: (owner: number, answer: PackageAnswer) => void): Analyses;
} = Function.dual(
  2,
  (packages: number, post: (owner: number, answer: PackageAnswer) => void): Analyses => {
    const findOwners = (asked: ReadonlyArray<PackageOwners>): void => {
      const ownersUrl = new URL(
        String.endsWith(".ts")(import.meta.url) ? "./owners.ts" : "./owners.js",
        import.meta.url,
      ).href;
      const thread = new Worker(ownersUrl);
      const waiting = new Set(Array.map(asked, (each) => each.package));
      const answer = (owner: number, reply: OwnersReply): void => {
        waiting.delete(owner);
        post(owner, { kind: "owners", reply });
        if (waiting.size === 0) {
          void thread.terminate();
        }
      };
      thread.onmessage = ({ data }: MessageEvent<FoundOwners>) => {
        answer(data.package, data.reply);
      };
      thread.onerror = ({ message }) => {
        const error = `the ownership thread failed: ${message}`;
        for (const owner of waiting) {
          answer(owner, { kind: "failed", error });
        }
      };
      thread.postMessage(asked);
    };

    const findTypes = async (
      asked: ReadonlyArray<Asked<ReadonlyArray<TypeProject>>>,
    ): Promise<void> => {
      const found = await findTypeErrors(Array.map(asked, ({ request }) => request));
      for (const [index, { package: owner }] of asked.entries()) {
        const errors = found[index];
        if (errors !== undefined) {
          post(owner, { kind: "types", errors });
        }
      }
    };

    const owners = gather<OwnersRequest>(packages, (asked) => {
      findOwners(
        Array.sort(
          asked,
          Order.make<Asked<OwnersRequest>>((a, b) => {
            const diff = a.request.roots.length - b.request.roots.length;
            return diff < 0 ? -1 : diff > 0 ? 1 : 0;
          }),
        ),
      );
    });
    const types = gather<ReadonlyArray<TypeProject>>(packages, (asked) => {
      findTypes(asked).catch((error: unknown) => {
        for (const { package: owner } of asked) {
          post(owner, { kind: "types", errors: { kind: "failed", error: messageOf(error) } });
        }
      });
    });

    return {
      owners: owners.add,
      types: types.add,
      leave: (owner) => {
        owners.add(owner, undefined);
        types.add(owner, undefined);
      },
    };
  },
);
