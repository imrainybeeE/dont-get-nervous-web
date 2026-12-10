// The editor shows the script one line per element, styled the way the reading view shows it. A heading is the first
// line of a block that starts with "#", as ScriptDocument reads it; a blank line is the break between paragraphs.
export type LineKind = "heading" | "blank" | "text";

const isBlank = (line: string) => line.trim() === "";

export function lineKinds(lines: readonly string[]): LineKind[] {
  return lines.map((line, i) => isBlank(line) ? "blank"
    : line.trim().startsWith("#") && (i === 0 || isBlank(lines[i - 1]!)) ? "heading" : "text");
}

/** Where a text offset falls: its line and the column within it. Past the end lands at the end. */
export function lineAt(lines: readonly string[], offset: number): { line: number; column: number } {
  let start = 0;
  for (let line = 0; line < lines.length; line++) {
    const length = lines[line]!.length;
    if (offset <= start + length) return { line, column: Math.max(0, offset - start) };
    start += length + 1;
  }
  const last = Math.max(0, lines.length - 1);
  return { line: last, column: lines[last]?.length ?? 0 };
}

export function offsetOf(lines: readonly string[], line: number, column: number): number {
  let offset = 0;
  for (let i = 0; i < line && i < lines.length; i++) offset += lines[i]!.length + 1;
  return offset + column;
}
