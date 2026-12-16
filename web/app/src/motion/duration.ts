// The production CSS minifier rewrites `583ms` as `.583s`, so a token's unit must be read, not assumed.
export function durationMs(style: CSSStyleDeclaration, name: string): number {
  const value = style.getPropertyValue(name).trim();
  return Number.parseFloat(value) * (value.endsWith("ms") ? 1 : 1000);
}
