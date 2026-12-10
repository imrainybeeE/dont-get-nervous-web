/** Where a grid cell sits in the layout, relative to the grid, ignoring any animation on it. */
export interface Place { left: number; top: number; width: number; height: number }
/** How a cell is drawn right now relative to its layout box: the running animation's offset, scale and opacity. */
export interface Drawn { x: number; y: number; scale: number; opacity: number }
export type GridStep =
  | { kind: "glide"; key: string; from: Drawn; previous: Place }
  | { kind: "enter"; key: string }
  | { kind: "leave"; key: string; place: Place };

export const still: Drawn = { x: 0, y: 0, scale: 1, opacity: 1 };

/** What each cell does after the grid changes. A cell that moved glides to its new place from wherever it is drawn now
 * (so a second change mid-glide continues from there, by the shortest path); a new cell enters where it lands; a cell
 * that is gone leaves from its last place. Nothing enters until the grid has been shown once. */
export function planGrid(before: ReadonlyMap<string, Place>, after: ReadonlyMap<string, Place>,
  drawn: (key: string) => Drawn, { primed, skip }: { primed: boolean; skip?: string }): GridStep[] {
  const steps: GridStep[] = [];
  if (!primed) return steps;
  for (const [key, place] of after) {
    if (key === skip) continue;
    const previous = before.get(key);
    if (!previous) { steps.push({ kind: "enter", key }); continue; }
    const dx = previous.left - place.left, dy = previous.top - place.top;
    if (Math.abs(dx) < .5 && Math.abs(dy) < .5) continue;
    const now = drawn(key);
    steps.push({ kind: "glide", key, from: { ...now, x: dx + now.x, y: dy + now.y }, previous });
  }
  for (const [key, place] of before) if (!after.has(key) && key !== skip) steps.push({ kind: "leave", key, place });
  return steps;
}
