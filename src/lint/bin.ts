#!/usr/bin/env bun
import { runStarshipLint } from "./runner.ts";

process.exit(await runStarshipLint(process.argv.slice(2)));
