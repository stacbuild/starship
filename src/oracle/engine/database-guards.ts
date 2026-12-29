import { Array } from "effect";
import { refuseCall } from "./refused-calls.ts";
import type { Callable } from "./wrap.ts";
import { checkMember, checked, checkedClass, wrapMember } from "./wrap.ts";

const FIX =
  "An oracle judges code in memory. Give the driver a fake Layer that keeps its state in memory, and test the real database in a *.contract.test.ts file.";
const SQLITE_FIX = `${FIX} When this package ships a client-side SQLite store, its owner can list it in Starship.oracle({ allowEmbeddedSqlite }).`;
const SQLITE = "sqlite";

const BUN_CLIENTS = ["sql", "RedisClient"];

const SQLITE_CLASSES: ReadonlyArray<readonly [module: string, classes: ReadonlyArray<string>]> = [
  ["bun:sqlite", ["Database", "default"]],
  ["node:sqlite", ["Database", "DatabaseSync"]],
];

export const SQLITE_MODULES: ReadonlyArray<string> = Array.map(
  SQLITE_CLASSES,
  ([module]) => module,
);

let allowsSqlite = false;

export const allowSqlite = (allows: boolean): void => {
  allowsSqlite = allows;
};

const refuseDatabase = (name: string, fix = FIX): never =>
  refuseCall(`opens a database (${name})`, fix);

const refusing = (name: string) => (): void => {
  refuseDatabase(name);
};

const needingSqlite = (name: string) => (): void => {
  if (!allowsSqlite) {
    refuseDatabase(name, SQLITE_FIX);
  }
};

const openSqlite = (sql: typeof Bun.SQL, args: ConstructorParameters<typeof Bun.SQL>): Bun.SQL => {
  needingSqlite("Bun.SQL")();
  const client = new sql(...args);
  return client.options.adapter === SQLITE ? client : refuseDatabase("Bun.SQL");
};

export const guardDatabases = (): void => {
  Reflect.set(globalThis, "__oracleGuardDatabase", (client: Callable, name: string) =>
    checkedClass(client, refusing(name)),
  );
  for (const name of BUN_CLIENTS) {
    checkMember(Bun, name, refusing(`Bun.${name}`));
  }
  Reflect.set(Bun, "postgres", Bun.sql);
  for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(Bun.redis))) {
    wrapMember(Bun.redis, name, checked(refusing("Bun.redis")));
  }
  Bun.SQL = new Proxy(Bun.SQL, {
    apply: (sql, _self, args: ConstructorParameters<typeof Bun.SQL>) => openSqlite(sql, args),
    construct: openSqlite,
  });
  for (const [name, classes] of SQLITE_CLASSES) {
    const module = process.getBuiltinModule(name) ?? {};
    for (const member of classes) {
      checkMember(module, member, needingSqlite(name));
    }
  }
};
