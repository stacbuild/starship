import type { StandardSchemaV1 } from "@standard-schema/spec";

export type CreatedEvent<Name extends string, Data> = {
  readonly name: Name;
  readonly data: Data;
  readonly id?: string;
  readonly ts?: number;
  readonly v?: string;
  readonly validate: () => Promise<void>;
};

export type EventContract<Name extends string, Data extends Record<string, unknown>> = {
  readonly event: Name;
  readonly name: Name;
  readonly schema: StandardSchemaV1<Data>;
  readonly create: (
    ...args: [data: Data, options?: Pick<CreatedEvent<Name, Data>, "id" | "ts" | "v">]
  ) => CreatedEvent<Name, Data>;
};

export const event =
  <Data extends Record<string, unknown>>() =>
  <const Name extends string>(name: Name): EventContract<Name, Data> => ({
    event: name,
    name,
    schema: {
      "~standard": {
        version: 1,
        vendor: "acme",
        validate: (value) => ({ value: value as Data }),
      },
    },
    create: (data, options) => ({
      ...options,
      name,
      data,
      validate: async () => {
        if (!data) throw new Error("data is required");
      },
    }),
  });
