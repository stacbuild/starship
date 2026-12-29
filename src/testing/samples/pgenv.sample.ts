import { writeFileSync } from "node:fs";
import { SQL } from "bun";
import { Array, Config, Effect, Record, Schema, String } from "effect";
import { it } from "../it.ts";
import { database } from "../postgres/index.ts";

const pgEnvKeys = Array.filter(Record.keys({ ...process.env }), (name) =>
  String.startsWith("PG")(name),
);

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

it.effect("reports its environment and its database", () =>
  Effect.gen(function* () {
    const db = yield* database();
    const current = yield* Effect.promise(async () => {
      const sql = new SQL(db.url);
      const [row] = await sql<Array<{ name: string }>>`select current_database() as name`;
      await sql.close();
      return row?.name;
    });
    const outPath = yield* Config.String("STARSHIP_SAMPLE_OUT").pipe(Config.withDefault(""));
    const payload = yield* encodeJson({ pg: pgEnvKeys, current, own: db.name });
    writeFileSync(outPath, payload);
  }),
);
