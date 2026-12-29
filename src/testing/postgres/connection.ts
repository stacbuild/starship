import { Function } from "effect";
import { SQL } from "bun";

export const urlOf: {
  (name: string): (host: string) => string;
  (host: string, name: string): string;
} = Function.dual(
  2,
  (host: string, name: string): string =>
    `postgres://postgres@localhost:5432/${name}?host=${encodeURIComponent(host)}`,
);

export const connectTo: {
  (name: string, max?: number): (host: string) => SQL;
  (host: string, name: string, max?: number): SQL;
} = Function.dual(
  (args) => args.length >= 3 || (args.length === 2 && typeof args[1] === "string"),
  (host: string, name: string, max: number = 10): SQL =>
    new SQL({ url: urlOf(host, name), database: name, username: "postgres", port: 5432, max }),
);
