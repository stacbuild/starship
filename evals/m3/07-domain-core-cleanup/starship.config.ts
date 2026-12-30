import { Starship } from "@stacbuild/starship";

export default Starship.define({
  workspaces: {
    packages: {
      "@acme/api": { kind: "service" },
      "@acme/web": { kind: "ui" },
      "@acme/entitlements": { kind: "domain" },
      "@acme/entitlements-contracts": { kind: "shared" },
      "@acme/sealing": { kind: "platform" },
      "@acme/http-kit": { kind: "platform", platform: { serviceOnly: true } },
      "@acme/worker-runtime": { kind: "platform", platform: { serviceOnly: true } },
      "@acme/observability": { kind: "platform", platform: { serviceOnly: true } },
    },
  },
  packs: [
    Starship.boundaries(),
    Starship.deadCode({ ignore: ["apps/web/src/usage-table.tsx", "packages/platform/**"] }),
    Starship.effect(),
    Starship.oracle({ lock: false }),
    Starship.thinShell(),
    Starship.e2e({ disabled: true, why: "The fixture has no deployed API to drive." }),
    Starship.sunsets(),
    Starship.papercuts(),
    Starship.context(),
    Starship.oxlint({
      overrides: [
        {
          files: ["apps/api/src/*.contract.test.ts"],
          rules: { "starship/contract-boundary": "off" },
        },
      ],
    }),
  ],
});
