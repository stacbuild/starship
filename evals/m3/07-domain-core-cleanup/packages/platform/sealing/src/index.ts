import { Context, Effect, Layer, Option, Redacted, Result } from "effect";
import { Mac } from "effect/crypto";
import { Base64Url } from "effect/encoding";

const encoder = new TextEncoder();

export class Sealer extends Context.Service<Sealer>()("@acme/sealing/Sealer", {
  make: (secret: Redacted.Redacted<string>) =>
    Effect.gen(function* () {
      const mac = yield* Mac.Mac;
      const key = yield* Mac.key(Mac.hmacSha256, encoder.encode(Redacted.value(secret)));
      const seal = Effect.fn("Sealer.seal")(function* (text: string) {
        const body = Base64Url.encode(text);
        const tag = yield* mac.sign(key, encoder.encode(body)).pipe(Effect.orDie);
        return `${body}.${Base64Url.encode(tag)}`;
      });
      const open = Effect.fn("Sealer.open")(function* (sealed: string) {
        const [body = "", tag = ""] = sealed.split(".");
        const signature = Base64Url.decode(tag);
        const isSigned =
          Result.isSuccess(signature) &&
          (yield* mac.verify(key, signature.success, encoder.encode(body)).pipe(Effect.orDie));
        return isSigned ? Result.getSuccess(Base64Url.decodeString(body)) : Option.none<string>();
      });
      return { seal, open };
    }),
}) {
  static readonly layer = (secret: Redacted.Redacted<string>) =>
    Layer.effect(this, this.make(secret));
}
