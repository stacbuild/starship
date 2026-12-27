import { beforeAll, test } from "bun:test";

beforeAll(() => Bun.sleep(150));

test("runs after a beforeAll that slept", () => undefined);
