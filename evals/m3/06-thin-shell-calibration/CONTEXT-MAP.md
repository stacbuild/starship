# Acme context map

| Workspace                           | Kind       | Owns                                                     |
| :---------------------------------- | :--------- | :------------------------------------------------------- |
| `apps/api`                          | `service`  | The HTTP routes of an Account and the boot of the server |
| `packages/ui/account`               | `ui`       | The Account card and its copy                            |
| `packages/domains/account`          | `domain`   | Accounts and their storage                               |
| `packages/platform/observability`   | `platform` | The `Reporter` port for exceptions                       |
| `packages/shared/account-contracts` | `shared`   | The wire schemas that the API and the Account card share |
