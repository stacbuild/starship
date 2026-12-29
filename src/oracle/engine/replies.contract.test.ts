import { Array, Result, Schema, String } from "effect";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LARGER_THAN_A_PIPE = 4_000_000;

const program = `
import { createReplies } from ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(join(import.meta.dir, "replies.ts")))};
const replies = createReplies();
replies.send({ check: 0, stdout: "x".repeat(${LARGER_THAN_A_PIPE}) });
replies.send({ check: 1, stdout: "é" });
await replies.sent();
process.exit(0);
`;

describe("the engine's replies", () => {
  test("arrive whole and in order when the pipe is full", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "engine-replies-")), "program.ts");
    writeFileSync(file, program);
    const child = Bun.spawn([process.execPath, file], { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const replies = String.split(String.trimEnd(stdout), "\n");
    expect({ code, stderr, lengths: Array.map(replies, (reply) => reply.length) }).toEqual({
      code: 0,
      stderr: "",
      lengths: [
        LARGER_THAN_A_PIPE + '{"check":0,"stdout":""}'.length,
        '{"check":1,"stdout":"é"}'.length,
      ],
    });
  });
});
