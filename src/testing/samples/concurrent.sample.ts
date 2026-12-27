import { test } from "bun:test";

test.concurrent("one", () => Bun.spawn(["sleep", "0.1"]).exited);
test.concurrent("two", () => Bun.spawn(["sleep", "0.1"]).exited);
test.concurrent("three", () => Bun.spawn(["sleep", "0.1"]).exited);
test.concurrent("four", () => Bun.spawn(["sleep", "0.1"]).exited);
