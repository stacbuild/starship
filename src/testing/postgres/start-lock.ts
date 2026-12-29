import { Function, String } from "effect";
import { join } from "node:path";
import { toolEnv } from "./binaries.ts";

const WAIT_MS = 3 * 60_000;

const FLOCK_UNTIL_STDIN_CLOSES = globalThis.String
  .raw`open(my $f, ">>", $ARGV[0]) or die "$ARGV[0]: $!\n"; flock($f, LOCK_EX) or die "flock: $!\n"; $| = 1; print "locked\n"; <STDIN>;`;

async function saysLocked(stdout: ReadableStream<Uint8Array>): Promise<boolean> {
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!String.includes("locked\n")(text)) {
    const { done, value } = await reader.read();
    if (done) {
      return false;
    }
    text += decoder.decode(value);
  }
  reader.releaseLock();
  return true;
}

export const withStartLock: {
  <A>(body: () => Promise<A>): (folder: string) => Promise<A>;
  <A>(folder: string, body: () => Promise<A>): Promise<A>;
} = Function.dual(2, async <A>(folder: string, body: () => Promise<A>): Promise<A> => {
  const file = join(folder, "start.lock");
  const holder = Bun.spawn(["perl", "-MFcntl=:flock", "-e", FLOCK_UNTIL_STDIN_CLOSES, file], {
    env: toolEnv(),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), WAIT_MS);
  });
  try {
    const outcome = await Promise.race([saysLocked(holder.stdout), timedOut]);
    clearTimeout(timer);
    if (outcome === "timeout") {
      throw new Error(
        `Another run has held the test server's start lock (${file}) for ${WAIT_MS / 60_000} minutes.`,
      );
    }
    if (!outcome) {
      const reason = String.trim(await new Response(holder.stderr).text());
      throw new Error(`Taking the test server's start lock failed: ${reason}`);
    }
    return await body();
  } finally {
    clearTimeout(timer);
    void holder.stdin.end();
    holder.kill();
    await holder.exited;
  }
});
