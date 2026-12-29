# Acme

Acme verifies that a user manages an Organization. This repository is a Bun workspace on Effect 4.

- [CONTEXT-MAP.md](CONTEXT-MAP.md): what each workspace owns.
- [GLOSSARY.md](GLOSSARY.md): the shared vocabulary.
- [starship.config.ts](starship.config.ts): the kind of each workspace and the Starship packs.

## Commands

- `bun test`: the contract tests and the oracles on Bun's test runner.
- `bunx tsc --noEmit`: the types of every workspace.
- `bunx starship check`: every architecture, lint, type, and oracle check.
- `bunx starship explain <rule-id>`: why a rule exists and how to fix a finding.
- `bun fmt`: format every file.
