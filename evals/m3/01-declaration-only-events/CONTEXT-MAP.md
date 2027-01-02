# Acme context map

| Workspace                              | Kind      | Owns                                            |
| :------------------------------------- | :-------- | :---------------------------------------------- |
| `apps/worker`                          | `service` | The worker that registers the verification jobs |
| `packages/domains/membership`          | `domain`  | Membership Requests and the events they send    |
| `packages/shared/membership-contracts` | `shared`  | The two job-queue events of a verification      |
| `packages/shared/event-contracts`      | `shared`  | The `event()` factory                           |
