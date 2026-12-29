import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Array, Function, Result, Schema, String } from "effect";
import type { Papercut, PapercutAreaValue } from "./schema.ts";
import { PapercutsFile } from "./schema.ts";

export type PapercutFinding = {
  readonly level: "fail" | "warn";
  readonly kind: "schema" | "stale";
  readonly id: string;
  readonly detail: string;
  readonly fix?: string;
};

export type PapercutsReport = {
  readonly count: number;
  readonly entries: ReadonlyArray<Papercut>;
  readonly findings: ReadonlyArray<PapercutFinding>;
};

export type CheckPapercutsOptions = {
  readonly today: string;
  readonly file?: string;
  readonly staleDays?: number;
};

export type PapercutGroup = {
  readonly area: PapercutAreaValue;
  readonly entries: ReadonlyArray<Papercut>;
};

export const DEFAULT_PAPERCUTS_FILE = "papercuts.yaml";

const MS_PER_DAY = 86_400_000;
const DEFAULT_STALE_DAYS = 30;

function parseUtcDateMs(date: string): number | undefined {
  const parts = Array.map(String.split(date, "-"), Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (year === undefined || month === undefined || day === undefined) {
    return undefined;
  }
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return undefined;
  }
  return parsed.getTime();
}

export const checkPapercuts: {
  (options: CheckPapercutsOptions): (root: string) => PapercutsReport;
  (root: string, options: CheckPapercutsOptions): PapercutsReport;
} = Function.dual(2, (root: string, options: CheckPapercutsOptions): PapercutsReport => {
  const file = options.file ?? DEFAULT_PAPERCUTS_FILE;
  const todayMs = parseUtcDateMs(options.today);
  if (todayMs === undefined) {
    return {
      count: 0,
      entries: [],
      findings: [
        {
          level: "fail",
          kind: "schema",
          id: file,
          detail: `invalid today date passed to checkPapercuts: ${options.today}`,
        },
      ],
    };
  }

  const filePath = join(root, file);
  if (!existsSync(filePath)) {
    return {
      count: 0,
      entries: [],
      findings: [
        {
          level: "fail",
          kind: "schema",
          id: file,
          detail: "missing",
          fix: `Create \`${file}\` (write \`[]\` explicitly when no papercuts exist); \`starship init\` scaffolds the default \`${DEFAULT_PAPERCUTS_FILE}\`.`,
        },
      ],
    };
  }

  let parsed: unknown;
  try {
    const raw = readFileSync(filePath, "utf8");
    if (String.trim(raw).length === 0) {
      return {
        count: 0,
        entries: [],
        findings: [
          {
            level: "fail",
            kind: "schema",
            id: file,
            detail: "empty file (write `[]` explicitly when no papercuts exist)",
          },
        ],
      };
    }
    parsed = Bun.YAML.parse(raw);
  } catch (error) {
    return {
      count: 0,
      entries: [],
      findings: [
        {
          level: "fail",
          kind: "schema",
          id: file,
          detail: `invalid YAML: ${error instanceof Error ? error.message : globalThis.String(error)}`,
        },
      ],
    };
  }

  const decoded = Schema.decodeUnknownResult(PapercutsFile)(parsed, { onExcessProperty: "error" });
  if (Result.isFailure(decoded)) {
    return {
      count: 0,
      entries: [],
      findings: [
        {
          level: "fail",
          kind: "schema",
          id: file,
          detail: `schema mismatch: ${decoded.failure.message}`,
        },
      ],
    };
  }

  const staleDays = options.staleDays ?? DEFAULT_STALE_DAYS;
  const entries = decoded.success;
  const findings: Array<PapercutFinding> = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    if (seen.has(entry.id)) {
      findings.push({
        level: "fail",
        kind: "schema",
        id: entry.id,
        detail: "duplicate papercut id",
      });
      continue;
    }
    seen.add(entry.id);

    const entryMs = parseUtcDateMs(entry.date);
    if (entryMs === undefined) {
      findings.push({
        level: "fail",
        kind: "schema",
        id: entry.id,
        detail: `invalid calendar date: ${entry.date}`,
      });
      continue;
    }

    const ageDays = Math.floor((todayMs - entryMs) / MS_PER_DAY);
    if (ageDays > staleDays) {
      findings.push({
        level: "warn",
        kind: "stale",
        id: entry.id,
        detail: `open for ${ageDays} days (${entry.area}: ${entry.where})`,
        fix: "Triage with `starship papercut triage`: promote to a structural fix or delete if obsolete.",
      });
    }
  }

  return { count: entries.length, entries, findings };
});

export function triagePapercuts(entries: ReadonlyArray<Papercut>): ReadonlyArray<PapercutGroup> {
  const byArea = new Map<PapercutAreaValue, Array<Papercut>>();
  for (const entry of entries) {
    const existing = byArea.get(entry.area);
    if (existing !== undefined) {
      existing.push(entry);
    } else {
      byArea.set(entry.area, [entry]);
    }
  }

  return Array.map([...byArea.entries()], ([area, group]) => ({
    area,
    entries: [...group].sort(
      (a, b) => String.localeCompare(b.date)(a.date) || String.localeCompare(b.id)(a.id),
    ),
  })).sort((a, b) => b.entries.length - a.entries.length || String.localeCompare(b.area)(a.area));
}
