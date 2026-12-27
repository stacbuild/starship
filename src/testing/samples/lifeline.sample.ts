import { test } from "bun:test";
import { writeFileSync } from "node:fs";

test(
  "starts a process, and blocks",
  () => {
    const child = Bun.spawn(["sleep", "300"]);
    writeFileSync(process.env.STARSHIP_SAMPLE_PIDS ?? "", `${child.pid} ${process.pid}\n`);
    let spins = 0;
    while (spins >= 0) {
      spins += 1;
    }
  },
  { timeout: 120_000 },
);
