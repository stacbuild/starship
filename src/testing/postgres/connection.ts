import { SQL } from "bun";

export const urlOf = (host: string, name: string): string =>
  `postgres://postgres@localhost:5432/${name}?host=${encodeURIComponent(host)}`;

export const connectTo = (host: string, name: string, max = 10): SQL =>
  new SQL({ url: urlOf(host, name), database: name, username: "postgres", port: 5432, max });
