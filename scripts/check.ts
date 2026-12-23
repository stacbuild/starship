const STEPS: ReadonlyArray<string> = [
  "typecheck",
  "effect",
  "lint",
  "test",
  "oracle",
  "build",
  "build:action:check",
  "format:check",
  "docs:rules:check",
  "starship:check",
];

const failed: Array<string> = [];
for (const step of STEPS) {
  process.stdout.write(`\n$ bun run ${step}\n`);
  const child = Bun.spawn([process.execPath, "run", step], {
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await child.exited) !== 0) {
    failed.push(step);
  }
}

process.stdout.write(
  failed.length === 0
    ? `\n✓ check: ${STEPS.length} step(s) passed\n`
    : `\n✗ check: ${failed.join(", ")} failed\n`,
);
process.exitCode = failed.length === 0 ? 0 : 1;
