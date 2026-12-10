/** A UUID, as uppercase text. */
export type UUID = string;

const pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function newUUID(): UUID {
  return crypto.randomUUID().toUpperCase();
}

/** Any case in, uppercase out; undefined if it isn't a UUID. */
export function parseUUID(text: string): UUID | undefined {
  return pattern.test(text) ? text.toUpperCase() : undefined;
}
