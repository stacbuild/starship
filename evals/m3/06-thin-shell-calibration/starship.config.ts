import { Starship } from "@stacbuild/starship";

export default Starship.define({
  workspaces: {
    packages: {
      "@acme/api": { kind: "service" },
      "@acme/account-ui": { kind: "ui" },
      "@acme/account": { kind: "domain" },
      "@acme/account-contracts": { kind: "shared" },
      "@acme/observability": { kind: "platform", platform: { serviceOnly: true } },
    },
  },
  packs: [
    Starship.boundaries(),
    Starship.deadCode(),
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
        {
          files: ["packages/ui/account/src/*.contract.test.tsx"],
          rules: {
            "oracle/require-oracle-tests": "off",
            "starship/contract-boundary": "off",
            "starship/no-dom-render-tests": "off",
          },
        },
      ],
    }),
  ],
});
