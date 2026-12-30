# Acme context map

| Workspace                            | Kind       | Owns                                                                             |
| :----------------------------------- | :--------- | :------------------------------------------------------------------------------- |
| `apps/api`                           | `service`  | The HTTP routes of the Waitlist and the Layers they run on                       |
| `packages/domains/waitlist`          | `domain`   | Entries, Invites, and Seats                                                      |
| `packages/platform/http-kit`         | `platform` | The client address, and the in-memory state of an HTTP service: the rate limiter |
| `packages/platform/observability`    | `platform` | The `Reporter` port for exceptions                                               |
| `packages/shared/waitlist-contracts` | `shared`   | The wire schemas and events of the Waitlist                                      |
