# Acme context map

| Workspace                                | Kind       | Owns                                                                  |
| :--------------------------------------- | :--------- | :-------------------------------------------------------------------- |
| `apps/api`                               | `service`  | The HTTP routes of Entitlements and the Layers they run on            |
| `apps/web`                               | `ui`       | The usage table                                                       |
| `packages/domains/entitlements`          | `domain`   | Plans, Grants, Meters, and Entitlement Tokens                         |
| `packages/platform/sealing`              | `platform` | The `Sealer` that signs and opens a text                              |
| `packages/platform/http-kit`             | `platform` | The in-memory state of an HTTP service: the TTL cache                 |
| `packages/platform/worker-runtime`       | `platform` | Retries of a transient failure                                        |
| `packages/platform/observability`        | `platform` | The `Reporter` port for exceptions                                    |
| `packages/shared/entitlements-contracts` | `shared`   | The wire schemas and the usage label that the API and the web app use |
