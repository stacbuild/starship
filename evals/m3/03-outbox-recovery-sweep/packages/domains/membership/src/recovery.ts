import { Reporter } from "@acme/observability";
import { Cause, Effect, Exit, Schema } from "effect";

export class OutboxFailure extends Schema.TaggedError<
  OutboxFailure,
  { readonly brand: unique symbol }
>()("OutboxFailure", { cause: Schema.Defect() }) {}

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const sweep = <Item extends { readonly id: string }, A, R>(
  operation: string,
  items: ReadonlyArray<Item>,
  finish: (item: Item) => Effect.Effect<A, OutboxFailure, R>,
) =>
  Effect.gen(function* () {
    const reporter = yield* Reporter;
    const finished: A[] = [];
    for (const item of items) {
      const exit = yield* finish(item).pipe(
        Effect.mapError(({ cause }) => cause),
        Effect.exit,
      );
      if (Exit.isSuccess(exit)) {
        finished.push(exit.value);
        continue;
      }
      const error = Cause.squash(exit.cause);
      yield* Effect.logWarning(
        `Membership Request ${item.id}: ${operation} failed and is retried next run: ${said(error)}`,
      );
      yield* reporter.exception(error, {
        tags: { operation },
        extra: { requestId: item.id },
      });
    }
    return { finished, failed: items.length - finished.length };
  });
