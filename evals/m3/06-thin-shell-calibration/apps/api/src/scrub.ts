const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const TOKEN = /\b(?:bearer\s+|acme_)[\w-]+/gi;
const PRIVATE_KEYS = ["authorization", "cookie", "ownerEmail"];

export function scrubText(text: string): string {
  return text.replace(EMAIL, "[email]").replace(TOKEN, "[token]");
}

export function scrubFields(fields: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      PRIVATE_KEYS.includes(key) ? "[private]" : scrubText(value),
    ]),
  );
}
