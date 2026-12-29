import { Starship } from "@stacbuild/starship";

export default Starship.define({
  workspaces: {
    packages: {
      "@acme/worker": { kind: "service" },
      "@acme/membership": { kind: "domain" },
      "@acme/observability": { kind: "platform", platform: { serviceOnly: true } },
      "@acme/worker-runtime": { kind: "platform", platform: { serviceOnly: true } },
    },
  },
  packs: [
    Starship.boundaries(),
    Starship.effect(),
    Starship.oracle({ lock: false }),
    Starship.thinShell(),
    Starship.e2e({ disabled: true, why: "The fixture has no deployed worker to drive." }),
    Starship.sunsets(),
    Starship.papercuts(),
    Starship.context(),
    Starship.oxlint({
      overrides: [
        {
          files: ["apps/worker/src/membership/*.contract.test.ts"],
          rules: { "starship/contract-boundary": "off" },
        },
      ],
    }),
  ],
});
