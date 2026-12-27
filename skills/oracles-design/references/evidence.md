# Show the evidence

Read this before you fix a defect, refactor owned code, or write the pull
request (steps 7 and 9).

| Work | Evidence |
| :--- | :--- |
| **Fix a defect** | The extended oracle fails on unchanged production (RED). The repaired production passes (GREEN). Neighboring laws still pass. The original defect, as a mutant, fails the oracle. |
| **Refactor without changing behavior** | The oracle files are unchanged, or only strengthened, and pass on old and new production with the same seed. Every mutant key present in both gap runs that was killed on the old code is still killed. Every new key in a changed function is killed, or its directive is acted on. No RED is expected. |
| **Add or strengthen an oracle over correct production** | Production passes. A calibration and a mutant fail the intended law. No RED is expected. |

A refactor that needs a changed law, check, or history is not a pure
refactor: treat the law change first (step 1).

**To fix a defect:**

1. Run the extended oracle on **unchanged** production with `starship oracle`.
   It must fail on the defect. This is RED. A setup failure (`load`, or a
   refusal) is not RED: fix the oracle first. A failing law judges nothing,
   and blocks only the mutants no passing owner test reached.
2. Change production, and rerun the oracle after each attempt.
3. Run the oracle again. It passes. This is GREEN.
4. Show that a mutant, such as the original defect, fails the oracle.

For a defect fix, do not change production before step 1. A later run does not
make up for a skipped RED.

**Clean up production once GREEN.** The oracle now protects the law, so use it
to simplify:

- Refactor the code around the change. Do not insert a new branch beside an
  old one that does almost the same thing.
- Remove states, flags, branches, and recovery paths that no law needs. Before
  you remove one, use the mutant gap search card to rule out a missing
  history, observation, or law, and give the contract's reason that no legal
  history can observe it. A green rerun of the same oracle is not that reason.
- Prefer a change that shrinks the code, or leaves its size the same.
- For a larger cleanup, draft two or three designs that pass the same oracle,
  take the one that fits the task best, and name the others and their trade-offs
  in the pull request.
- Rerun the oracle and the gap check after each cleanup.

## Report the evidence

The evidence counts only as a set. Give the items that fit the kind of change
(step 7).

- **Law:** the law and its authority, and whether it was reused, changed, or
  new.
- **Reach:** each declared state and how many histories entered it.
- **Before and after:** for a defect fix, RED on unchanged production and
  GREEN after the change. For a refactor, the same oracle passing on old and
  new production with the same seed. For a new oracle over correct code,
  production passing.
- **Mutant:** a mutant, such as the original defect, and the law that
  rejected it, plus the calibrations that fail. For a refactor, the shared keys
  still killed, and each new key killed or acted on.
- **Gaps:** the gap check's totals, and any gap reported as a framework bug.
- **Limits:** the states, paths, and observations the evidence does not
  cover.

Put the evidence block in the pull request description. When a change claims
that an oracle is new, repaired, or fully audited (ORC-012), also keep the
evidence in a versioned record tied to the reviewed commit.

When review findings arrive, load `oracles-evaluate-review`.
