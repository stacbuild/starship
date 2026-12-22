# Domain: <domain-name>

Concise orientation for a `domain` or stateful `vendor` package (capped at 300
lines). Delete with the package if it is retired.

## Purpose

<What business capability this domain owns, and what it explicitly does NOT own.>

## Public contract

- Entry points and Effect Services exposed to `kind: "service"` composition roots.
- Typed error channels (`Schema.TaggedError`) returned for expected domain refusals.

## Invariants and oracles

- Authoritative laws live in this package's oracle files (`*.oracle.test.ts`), checked by `starship oracle`.
- Database constraints enforced in the database package's `schema/<db>` slice.

## Persistence and external vendors

- Owned tables: `<table_a>`, `<table_b>` (only via `@<org>/db/schema/<db>`, the `db` slice `starship.config.ts` declares). Deleting this package removes these tables and nothing else.
- External vendors reached through ports the service wires: `<vendor>` (or none).
