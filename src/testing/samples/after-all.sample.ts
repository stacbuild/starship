import { afterAll, test } from "bun:test";

afterAll(() => Bun.sleep(150));

test("runs before an afterAll that sleeps", () => undefined);
