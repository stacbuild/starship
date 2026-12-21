#!/usr/bin/env bun
import { runLint } from "./commands.ts";

process.exit(await runLint(process.argv.slice(2), process.cwd()));
