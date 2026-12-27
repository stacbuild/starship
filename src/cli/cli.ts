#!/usr/bin/env bun
import {
  findRepoRoot,
  processIo,
  runCheckCommand,
  runCli,
  runLint,
  runOracleCommand,
} from "./commands.ts";
import { runNextCommand } from "./next.ts";
import { runTypecheck } from "./typecheck.ts";

const args = process.argv.slice(2);
if (args[0] === "check") {
  process.exitCode = await runCheckCommand(args.slice(1), process.cwd());
} else if (args[0] === "next") {
  process.exitCode = await runNextCommand(args.slice(1), process.cwd());
} else if (args[0] === "typecheck") {
  process.exitCode = await runTypecheck(args.slice(1), findRepoRoot(process.cwd()), processIo);
} else if (args[0] === "lint") {
  process.exitCode = await runLint(args.slice(1), process.cwd());
} else if (args[0] === "oracle" && args[1] !== "lock") {
  process.exitCode = await runOracleCommand(args.slice(1), process.cwd());
} else {
  const result = runCli(args, process.cwd(), {
    color: process.stdout.isTTY && process.stdout.hasColors(),
  });
  if (result.stdout.length > 0) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr.length > 0) {
    process.stderr.write(result.stderr);
  }
  process.exitCode = result.exitCode;
}
