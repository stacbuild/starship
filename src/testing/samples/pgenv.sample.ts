import { writeFileSync } from "node:fs";
import { SQL } from "bun";
import { Effect } from "effect";
import { it } from "../it.ts";
import { database } from "../postgres/index.ts";

it.effect("reports its environment and its database", () =>
  Effect.gen(function* () {
    const db = yield* database();
    const current = yield* Effect.promise(async () => {
      const sql = new SQL(db.url);
      const [row] = await sql<Array<{ name: string }>>`select current_database() as name`;
      await sql.close();
      return row?.name;
    });
    const pg = Object.keys(process.env).filter((name) => name.startsWith("PG"));
    writeFileSync(
      process.env.STARSHIP_SAMPLE_OUT ?? "",
      JSON.stringify({ pg, current, own: db.name }),
    );
  }),
);
