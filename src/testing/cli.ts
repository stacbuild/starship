#!/usr/bin/env bun
import { runTests } from "./test-run.ts";

process.exit(await runTests(process.argv.slice(2)));
