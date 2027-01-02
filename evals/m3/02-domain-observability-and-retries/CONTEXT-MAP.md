# Acme context map

| Workspace                          | Kind       | Owns                                                                                                       |
| :--------------------------------- | :--------- | :--------------------------------------------------------------------------------------------------------- |
| `apps/worker`                      | `service`  | The job that checks a Membership Request                                                                   |
| `packages/domains/membership`      | `domain`   | Membership Requests and their verification                                                                 |
| `packages/platform/observability`  | `platform` | The `Reporter` port for exceptions                                                                         |
| `packages/platform/worker-runtime` | `platform` | The job-runner (worker function) contract, and the shared retry, polling, and crash-recovery sweep helpers |
