# Acme context map

| Workspace                          | Kind       | Owns                                                                                        |
| :--------------------------------- | :--------- | :------------------------------------------------------------------------------------------ |
| `apps/worker`                      | `service`  | The scheduled job that recovers checks                                                      |
| `packages/domains/membership`      | `domain`   | Membership Requests and their verification outbox                                           |
| `packages/platform/observability`  | `platform` | The `Reporter` port for exceptions                                                          |
| `packages/platform/worker-runtime` | `platform` | The scheduled-job contract, and the shared retry, polling, and crash-recovery sweep helpers |
