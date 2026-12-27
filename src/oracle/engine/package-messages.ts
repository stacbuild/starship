import type { EngineTimings } from "../timings.ts";
import type { CaseTable } from "./case-table.ts";
import type { PackageCheck } from "./checks.ts";
import type { Bundle, PackageSetup, Task, TaskReply } from "./messages.ts";
import type { OwnersReply, OwnersRequest } from "./owners-request.ts";
import type { TimeLimit } from "./scheduler.ts";
import type { TypeErrors, TypeProject } from "./type-errors.ts";

export type PackageTimings = Pick<EngineTimings, "phases" | "slowestTests">;

export type CheckRequest = {
  readonly kind: "check";
  readonly check: PackageCheck;
  readonly workers: number;
};

export type PackageAnswer =
  | { readonly kind: "reply"; readonly id: number; readonly reply: TaskReply }
  | { readonly kind: "owners"; readonly reply: OwnersReply }
  | { readonly kind: "types"; readonly errors: TypeErrors };

export type PackageMessage =
  | { readonly kind: "setup"; readonly setup: PackageSetup }
  | { readonly kind: "bundle"; readonly bundle: Bundle }
  | { readonly kind: "cases"; readonly bundle: string; readonly table: CaseTable }
  | { readonly kind: "drop"; readonly bundle: string }
  | {
      readonly kind: "task";
      readonly id: number;
      readonly cost: number;
      readonly limit: TimeLimit;
      readonly isExclusive?: boolean | undefined;
      readonly task: Task;
    }
  | { readonly kind: "cancel"; readonly id: number }
  | { readonly kind: "find owners"; readonly request: OwnersRequest | undefined }
  | { readonly kind: "loaded"; readonly paths: ReadonlyArray<string> }
  | { readonly kind: "find types"; readonly projects: ReadonlyArray<TypeProject> }
  | {
      readonly kind: "ended";
      readonly code: number;
      readonly stdout: string;
      readonly stderr: string;
      readonly isRepeatable: boolean;
      readonly timings?: PackageTimings | undefined;
    };
