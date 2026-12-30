import { type EntitlementsView, usageLabel } from "@acme/entitlements-contracts";

export function UsageTable({ entitlements }: { readonly entitlements: EntitlementsView }) {
  return (
    <table>
      <tbody>
        {entitlements.meters.map((meter) => (
          <tr key={meter.meter}>
            <th scope="row">{meter.meter}</th>
            <td>{usageLabel(meter)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
