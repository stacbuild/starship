export type Environment = Readonly<Record<string, string | undefined>>;

const OFF: ReadonlySet<string> = new Set(["", "0", "false"]);

export const isOn = (value: string | undefined): boolean => !OFF.has(value ?? "");
